/**
 * RTL/LTR aware text layout on top of PDFKit.
 *
 * PDFKit draws a glyph array left-to-right in the order returned by fontkit.
 * fontkit returns Arabic glyphs in visual (left-to-right) order for RTL runs,
 * but has no notion of run ordering or line breaking, so mixed-direction text
 * comes out with words in the wrong order. This module computes Unicode bidi
 * embedding levels (bidi-js), splits text into runs, wraps at spaces and places
 * every word with explicit x positions. Latin words, digits and mixed text keep
 * their natural reading order inside Arabic paragraphs (and vice versa).
 *
 * Trade-off: glyphs are drawn as real text (font embedded, selectable), not outlines.
 */
import bidiFactory from "bidi-js";

const bidi = bidiFactory();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

const MIRROR: Record<string, string> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
  "<": ">",
  ">": "<",
  "«": "»",
  "»": "«",
};

export type FontName = string;
export type Run = { text: string; rtl: boolean };

export type ParagraphOptions = {
  font: FontName;
  bold?: boolean;
  size: number;
  color?: string;
  align?: "start" | "end" | "left" | "right" | "center";
  lineHeight?: number;
  maxLines?: number;
  rtl?: boolean;
};

/** Split one line into runs of uniform direction using the Unicode bidi algorithm. */
export function bidiRuns(line: string, forceRtl?: boolean): { runs: Run[]; rtl: boolean } {
  if (!line) return { runs: [], rtl: forceRtl ?? true };
  const info = bidi.getEmbeddingLevels(line, forceRtl === undefined ? "auto" : forceRtl ? "rtl" : "ltr");
  const levels: Uint8Array = info.levels;
  const paraLevel = info.paragraphs[0]?.level ?? 0;
  const rtl = forceRtl ?? paraLevel % 2 === 1;
  const runs: Run[] = [];
  let start = 0;
  const odd = (i: number) => ((levels[i] ?? paraLevel) & 1) === 1;
  for (let i = 1; i <= line.length; i++) {
    if (i === line.length || odd(i - 1) !== odd(i)) {
      let text = line.slice(start, i);
      if (odd(start)) text = text.replace(/[()[\]{}<>«»]/g, (c) => MIRROR[c] ?? c);
      if (text.length) runs.push({ text, rtl: odd(start) });
      start = i;
    }
  }
  return { runs, rtl };
}

const ARABIC_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** Pick a font that has glyphs for the run: Cairo covers Arabic + Latin, Inter covers Latin. */
export function fontForRun(font: FontName, text: string): FontName {
  const bold = font.endsWith("Bold");
  const base = font.replace(/Bold$/, "");
  const family = ARABIC_RE.test(text) ? "Cairo" : base;
  return bold ? `${family}Bold` : family;
}

function runWidth(doc: Doc, run: Run, font: FontName, size: number): number {
  const f = fontForRun(font, run.text);
  doc.font(f).fontSize(size);
  const m = run.text.match(/\s+$/);
  const trailing = m ? m[0].length : 0;
  const body = trailing ? run.text.slice(0, run.text.length - trailing) : run.text;
  return doc.widthOfString(body) + trailing * doc.widthOfString(" ");
}

type Word = { text: string; width: number };

function splitWords(line: string, doc: Doc, font: FontName, size: number, maxWidth: number): string[] {
  const words = line.match(/\S+\s*/g) ?? [];
  const out: string[] = [];
  for (const w of words) {
    doc.font(font).fontSize(size);
    if (doc.widthOfString(w) <= maxWidth) {
      out.push(w);
      continue;
    }
    // hard-break an oversized word into chunks that fit
    let chunk = "";
    for (const ch of w) {
      if (chunk && doc.widthOfString(chunk + ch) > maxWidth) {
        out.push(chunk);
        chunk = ch;
      } else chunk += ch;
    }
    if (chunk) out.push(chunk);
  }
  return out;
}

function wrapParagraph(
  doc: Doc,
  text: string,
  font: FontName,
  size: number,
  maxWidth: number,
  forceRtl?: boolean,
): { lines: string[]; rtl: boolean } {
  const paragraphs = String(text ?? "").split(/\r?\n/);
  const out: string[] = [];
  let rtl = forceRtl ?? true;
  for (const para of paragraphs) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    rtl = forceRtl ?? bidiRuns(para, forceRtl).rtl;
    const words = splitWords(para, doc, font, size, maxWidth);
    let line = "";
    for (const w of words) {
      doc.font(font).fontSize(size);
      const candidate = line + w;
      if (line && doc.widthOfString(candidate) > maxWidth) {
        out.push(line.replace(/\s+$/, ""));
        line = w;
      } else line = candidate;
    }
    if (line.trim()) out.push(line.replace(/\s+$/, ""));
  }
  return { lines: out, rtl };
}

/** Apply UBA rule L2: reorder runs into visual left-to-right order. */
function visualRuns(line: string, forceRtl?: boolean): { runs: Run[]; rtl: boolean } {
  const info = bidi.getEmbeddingLevels(line, forceRtl === undefined ? "auto" : forceRtl ? "rtl" : "ltr");
  const levels: Uint8Array = info.levels;
  const paraLevel = info.paragraphs[0]?.level ?? 0;
  const rtl = forceRtl ?? paraLevel % 2 === 1;
  type R = { start: number; end: number; level: number };
  const runs: R[] = [];
  for (let i = 0; i < line.length; i++) {
    const lv = levels[i] ?? paraLevel;
    const last = runs[runs.length - 1];
    if (last && last.level === lv) last.end = i + 1;
    else runs.push({ start: i, end: i + 1, level: lv });
  }
  const maxLevel = runs.reduce((m, r) => Math.max(m, r.level), paraLevel);
  let lowestOdd = Infinity;
  for (const r of runs) if (r.level % 2 === 1) lowestOdd = Math.min(lowestOdd, r.level);
  for (let L = maxLevel; L > lowestOdd; L--) {
    let i = 0;
    while (i < runs.length) {
      if (runs[i].level >= L) {
        let j = i;
        while (j + 1 < runs.length && runs[j + 1].level >= L) j++;
        // reverse runs i..j
        const slice = runs.splice(i, j - i + 1);
        slice.reverse();
        runs.splice(i, 0, ...slice);
        i += slice.length;
      } else i++;
    }
  }
  return {
    runs: runs.map((r) => {
      let text = line.slice(r.start, r.end);
      if (r.level % 2 === 1) text = text.replace(/[()[\]{}<>«»]/g, (c) => MIRROR[c] ?? c);
      return { text, rtl: r.level % 2 === 1 };
    }),
    rtl,
  };
}

export type LayoutResult = { height: number; lines: number };

/** Draw a paragraph. Returns the consumed height in points. */
export function drawParagraph(
  doc: Doc,
  text: string,
  x: number,
  y: number,
  width: number,
  opts: ParagraphOptions,
): LayoutResult {
  const rtlDoc = opts.rtl ?? true;
  const font = opts.bold ? `${opts.font}Bold` : opts.font;
  const size = opts.size;
  const lh = opts.lineHeight ?? Math.round(size * 1.6);
  const { lines } = wrapParagraph(doc, text, font, size, width, rtlDoc);
  let yy = y;
  let drawn = 0;
  for (const line of lines) {
    if (opts.maxLines && drawn >= opts.maxLines) break;
    if (!line.trim()) {
      yy += lh;
      drawn++;
      continue;
    }
    const { runs } = visualRuns(line, rtlDoc);
    let total = 0;
    for (const r of runs) total += runWidth(doc, r, font, size);
    const align = opts.align ?? "start";
    let lineStart = x;
    if (align === "center") lineStart = x + Math.max(0, (width - total) / 2);
    else if (align === "right" || align === "end" || (align === "start" && rtlDoc)) lineStart = x + Math.max(0, width - total);
    let rx = lineStart;
    for (const r of runs) {
      const rf = fontForRun(font, r.text);
      doc.font(rf).fontSize(size);
      if (opts.color) doc.fillColor(opts.color);
      const body = r.text.replace(/\s+$/, "");
      if (r.rtl && /\s/.test(body)) {
        // pdfkit shapes word by word and lays the words out left to right (spaces included), so a right-to-left
        // run is placed one word at a time from its right edge; each word's letters are ordered by the shaper
        let wx = rx + doc.widthOfString(body);
        for (const tok of body.split(/(\s+)/)) {
          if (!tok) continue;
          const w = doc.widthOfString(tok);
          wx -= w;
          if (tok.trim()) doc.text(tok, wx, yy, { lineBreak: false });
        }
      } else doc.text(body, rx, yy, { lineBreak: false });
      rx += runWidth(doc, r, font, size);
    }
    yy += lh;
    drawn++;
  }
  return { height: (opts.maxLines ? Math.min(lines.length, opts.maxLines) : lines.length) * lh, lines: drawn };
}

export function measureParagraphHeight(
  doc: Doc,
  text: string,
  width: number,
  opts: ParagraphOptions,
): number {
  const rtlDoc = opts.rtl ?? true;
  const font = opts.bold ? `${opts.font}Bold` : opts.font;
  const lh = opts.lineHeight ?? Math.round(opts.size * 1.6);
  const { lines } = wrapParagraph(doc, text ?? "", font, opts.size, width, rtlDoc);
  const n = opts.maxLines ? Math.min(lines.length, opts.maxLines) : lines.length;
  return Math.max(1, n) * lh;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export type Column = {
  key: string;
  label: string;
  width: number; // fraction of table width (sum = 1)
  align?: "start" | "center" | "end";
  bold?: boolean;
};

export type CellValue = string | number | null | undefined;

export type TableOptions = {
  font: FontName;
  size?: number;
  rtl?: boolean;
  headerFill?: string;
  headerColor?: string;
  zebra?: boolean;
  padding?: number;
  minRowHeight?: number;
  borderColor?: string;
};

const fmt = (v: CellValue): string => (v === null || v === undefined ? "" : String(v));

/**
 * Draw a table starting at (x, y) with total width `width`.
 * Columns are laid out start-to-end (first column at the right in RTL).
 * Returns the y position after the table. Adds pages when needed.
 */
export function drawTable(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  columns: Column[],
  rows: CellValue[][],
  opts: TableOptions,
): number {
  const size = opts.size ?? 9;
  const pad = opts.padding ?? 5;
  const rtl = opts.rtl ?? true;
  const minRow = opts.minRowHeight ?? size * 1.6 + pad * 2;
  const font = opts.font;
  const bottom = doc.page.height - doc.page.margins.bottom;
  const cols = rtl ? [...columns].reverse() : columns;
  const colW = cols.map((c) => c.width * width);

  const drawRow = (row: CellValue[], header: boolean): number => {
    const lineH = Math.round(size * 1.5);
    const heights = row.map((v, i) =>
      measureParagraphHeight(doc, fmt(v), colW[i] - pad * 2, {
        font,
        bold: header || cols[i].bold,
        size,
        rtl,
        lineHeight: lineH,
      }),
    );
    const h = Math.max(minRow, Math.max(...heights) + pad * 2);
    if (y + h > bottom) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    if (header) {
      doc.save();
      doc.rect(x, y, width, h).fill(opts.headerFill ?? "#10243D");
      doc.restore();
    } else if (opts.zebra) {
      // zebra is handled by the caller toggling a flag; keep deterministic here
    }
    let cx = x;
    for (let i = 0; i < cols.length; i++) {
      const v = fmt(row[i]);
      drawParagraph(doc, v, cx + pad, y + pad, colW[i] - pad * 2, {
        font,
        bold: header || cols[i].bold,
        size,
        color: header ? opts.headerColor ?? "#FFFFFF" : "#18283B",
        align: header ? "start" : cols[i].align ?? "start",
        rtl,
        lineHeight: lineH,
      });
      cx += colW[i];
    }
    doc.save();
    doc.lineWidth(0.5).strokeColor(opts.borderColor ?? "#D5DCE6");
    doc.moveTo(x, y + h).lineTo(x + width, y + h).stroke();
    doc.restore();
    y += h;
    return h;
  };

  drawRow(cols.map((c) => c.label), true);
  let idx = 0;
  for (const given of rows) {
    // cells follow the columns' visual order (columns are mirrored for right-to-left)
    const row = rtl ? [...given].reverse() : given;
    if (opts.zebra && idx % 2 === 1) {
      // draw a faint background before text: measure row height first
      const heights = row.map((v, i) =>
        measureParagraphHeight(doc, fmt(v), colW[i] - pad * 2, { font, size, rtl, lineHeight: Math.round(size * 1.5) }),
      );
      const h = Math.max(minRow, Math.max(...heights) + pad * 2);
      if (y + h <= bottom) {
        doc.save();
        doc.rect(x, y, width, h).fill("#F5F7FA");
        doc.restore();
      }
    }
    drawRow(row, false);
    idx++;
  }
  return y;
}

/** Draw a horizontal rule. */
export function hr(doc: Doc, x: number, y: number, width: number, color = "#D5DCE6"): void {
  doc.save();
  doc.lineWidth(0.6).strokeColor(color);
  doc.moveTo(x, y).lineTo(x + width, y).stroke();
  doc.restore();
}

/** Draw a key/value pair block; returns consumed height. */
export function drawKeyValue(
  doc: Doc,
  x: number,
  y: number,
  width: number,
  items: { label: string; value: string }[],
  opts: { font: FontName; rtl: boolean; size?: number; cols?: 1 | 2 },
): number {
  const size = opts.size ?? 9.5;
  const cols = opts.cols ?? 2;
  const gap = 10;
  const colW = (width - gap * (cols - 1)) / cols;
  let yy = y;
  let i = 0;
  while (i < items.length) {
    const slice = items.slice(i, i + cols);
    let h = 0;
    slice.forEach((it, j) => {
      // in RTL, first item goes to the right
      const colIndex = opts.rtl ? cols - 1 - j : j;
      const cx = x + colIndex * (colW + gap);
      const lh = drawParagraph(doc, it.label, cx, yy, colW, { font: opts.font, size: size - 1.5, color: "#64748B", rtl: opts.rtl });
      drawParagraph(doc, it.value, cx, yy + lh.height, colW, { font: opts.font, size, color: "#18283B", bold: true, rtl: opts.rtl });
      h = Math.max(h, lh.height * 2 + 3);
    });
    yy += h;
    i += cols;
  }
  return yy;
}
