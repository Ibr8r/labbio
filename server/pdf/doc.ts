import fs from "node:fs";
import path from "node:path";
import * as fontkitNS from "fontkit";
import PDFDocument from "pdfkit";
import { drawParagraph } from "./textLayout";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

const fontkit: any = (fontkitNS as any).default ?? fontkitNS;

/** Resolve the font directory both in dev (server/assets) and in the built bundle (dist/assets). */
export function fontDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "server/assets/fonts"),
    path.resolve(process.cwd(), "assets/fonts"),
    path.resolve(import.meta.dirname ?? "", "../assets/fonts"),
    path.resolve(import.meta.dirname ?? "", "../../assets/fonts"),
    path.resolve(process.cwd(), "dist/assets/fonts"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "Cairo-Regular.ttf"))) return c;
  }
  return candidates[0];
}

// Static instances are generated from the OFL variable fonts (Cairo, Inter) at weights
// 400/600/700. PDFKit's subsetting mis-maps the space glyph of variable-font instances.
const cache = new Map<string, any>();
function staticFont(file: string): any {
  if (!cache.has(file)) cache.set(file, fontkit.openSync(path.join(fontDir(), file)));
  return cache.get(file);
}

export type DocLocale = "ar" | "en";

export type BuiltDoc = { buffer: Buffer; filename: string };

let logoPath: string | null | undefined;
/** The brand lockup for document headers (server/assets/brand), or null to fall back to the name in text. */
export function brandLogoFile(): string | null {
  if (logoPath !== undefined) return logoPath;
  const candidates = [
    path.resolve(process.cwd(), "server/assets/brand/labibid-logo.png"),
    path.resolve(process.cwd(), "assets/brand/labibid-logo.png"),
    path.resolve(import.meta.dirname ?? "", "../assets/brand/labibid-logo.png"),
    path.resolve(import.meta.dirname ?? "", "../../assets/brand/labibid-logo.png"),
  ];
  logoPath = candidates.find((c) => fs.existsSync(c)) ?? null;
  return logoPath;
}

export function registerFonts(doc: Doc): void {
  doc.registerFont("Cairo", staticFont("Cairo-Regular.ttf"));
  doc.registerFont("CairoSemiBold", staticFont("Cairo-SemiBold.ttf"));
  doc.registerFont("CairoBold", staticFont("Cairo-Bold.ttf"));
  doc.registerFont("Inter", staticFont("Inter-Regular.ttf"));
  doc.registerFont("InterSemiBold", staticFont("Inter-SemiBold.ttf"));
  doc.registerFont("InterBold", staticFont("Inter-Bold.ttf"));
}

export type DocContext = {
  doc: Doc;
  font: "Cairo" | "Inter";
  rtl: boolean;
  brandName: string;
  width: number;
  left: number;
};

export function createDoc(opts: {
  locale: DocLocale;
  brandName: string;
  meta: { title: string; subject?: string; author?: string; keywords?: string };
  margin?: number;
}): DocContext {
  const info: Record<string, string> = {
    Title: opts.meta.title,
    Author: opts.meta.author ?? opts.brandName,
    Creator: opts.brandName,
    Producer: opts.brandName,
  };
  if (opts.meta.subject) info.Subject = opts.meta.subject;
  if (opts.meta.keywords) info.Keywords = opts.meta.keywords;
  const doc = new PDFDocument({
    size: "A4",
    margin: opts.margin ?? 40,
    bufferPages: true,
    info,
  });
  registerFonts(doc);
  const rtl = opts.locale === "ar";
  doc.font(rtl ? "Cairo" : "Inter").fontSize(10);
  const m = opts.margin ?? 40;
  return {
    doc,
    font: rtl ? "Cairo" : "Inter",
    rtl,
    brandName: opts.brandName,
    width: doc.page.width - m * 2,
    left: m,
  };
}

/** Render a header block: wordmark, document title, number and meta lines. */
export function docHeader(
  ctx: DocContext,
  p: { title: string; number?: string; subtitle?: string; meta: string[]; confidentiality?: string },
): number {
  const { doc, rtl, font, width, left } = ctx;
  const align = rtl ? "right" : "left";
  doc.save();
  doc.fillColor("#10243D");
  // wordmark
  const logo = brandLogoFile();
  if (logo) {
    // the LabiBid lockup (2000x821), 24pt high, on the reading side
    const h = 24, w = (h * 2000) / 821;
    doc.image(logo, rtl ? left + width - w : left, left - 2, { width: w, height: h });
  } else {
    doc.font(rtl ? "CairoBold" : "InterBold").fontSize(20);
    doc.text(ctx.brandName, left, left, { width, align: rtl ? "right" : "left", lineBreak: false });
  }
  doc.fillColor("#10243D");
  let y = left + 30;
  const h1 = drawParagraph(doc, p.title, left, y, width, { font, bold: true, size: 16, color: "#10243D", align, rtl });
  y += h1.height;
  if (p.subtitle) {
    const h = drawParagraph(doc, p.subtitle, left, y, width, { font, size: 9.5, color: "#64748B", align, rtl });
    y += h.height;
  }
  if (p.number) {
    doc.font(rtl ? "CairoBold" : "InterBold").fontSize(10).fillColor("#0D9488");
    doc.text(p.number, left, y, { width, align, lineBreak: false });
    y += 16;
  }
  for (const m of p.meta) {
    const h = drawParagraph(doc, m, left, y, width, { font, size: 9, color: "#64748B", align, rtl });
    y += h.height - 2;
  }
  if (p.confidentiality) {
    y += 4;
    doc.save();
    doc.roundedRect(left, y, width, 22, 4).fill("#F0FDFA");
    drawParagraph(doc, p.confidentiality, left + 8, y + 3, width - 16, { font, size: 8.5, color: "#0F766E", align, rtl, lineHeight: 14 });
    doc.restore();
    y += 28;
  }
  return y + 6;
}

/** Add page numbers + brand footer to every page (call before end()). */
export function docFooters(ctx: DocContext, footerText: string): void {
  const { doc, rtl, font, width, left, brandName } = ctx;
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - doc.page.margins.bottom + 6;
    // avoid adding page on footer text
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.save();
    doc.lineWidth(0.5).strokeColor("#E2E8F0");
    doc.moveTo(left, y - 4).lineTo(left + width, y - 4).stroke();
    doc.restore();
    const label = `${footerText}  |  ${i + 1} / ${range.count}`;
    drawParagraph(doc, label, left, y, width, { font, size: 7.5, color: "#94A3B8", align: "center", rtl, lineHeight: 12 });
    doc.page.margins.bottom = bottom;
  }
}

export function finishDoc(doc: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}
