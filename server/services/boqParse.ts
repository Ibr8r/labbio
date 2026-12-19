/**
 * Safe reading of user-uploaded BOQ spreadsheets (untrusted input, parsed on the server).
 *
 * - .xlsx → exceljs, after a zip-bomb guard on the archive's declared uncompressed sizes.
 * - .csv  → csv-parse (arrays only; rows are built with Object.fromEntries so a "__proto__" header is a plain key).
 * - .xls (legacy binary Excel) is not accepted: the user is asked to save as .xlsx or .csv.
 *
 * Replaces the npm `xlsx@0.18.5` package, which has unpatched prototype-pollution and ReDoS advisories.
 */
import ExcelJS from "exceljs";
import { parse as parseCsv } from "csv-parse/sync";

export const BOQ_MAX_ROWS = 500;
const MAX_COLUMNS = 40;
const MAX_ZIP_ENTRIES = 2000;
const MAX_UNCOMPRESSED = 60 * 1024 * 1024;

export class BoqParseError extends Error {}

export type BoqRow = Record<string, unknown>;
export type BoqRead = { rows: BoqRow[]; truncated: boolean };

/**
 * Sum the uncompressed sizes declared in the zip central directory and reject archives that would
 * expand past MAX_UNCOMPRESSED, have too many entries, use ZIP64, or have no readable directory.
 */
export function assertZipWithinLimits(buf: Buffer): void {
  const EOCD = 0x06054b50;
  const CEN = 0x02014b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new BoqParseError("The file is not a valid .xlsx workbook");
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) throw new BoqParseError("The workbook is too large");
  if (entries > MAX_ZIP_ENTRIES) throw new BoqParseError("The workbook contains too many parts");
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN) throw new BoqParseError("The file is not a valid .xlsx workbook");
    const size = buf.readUInt32LE(p + 24);
    if (size === 0xffffffff) throw new BoqParseError("The workbook is too large");
    total += size;
    if (total > MAX_UNCOMPRESSED) throw new BoqParseError("The workbook is too large once uncompressed");
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
}

/** Plain value of an exceljs cell: rich text, formula results, hyperlinks and dates become strings/numbers. */
function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return cellValue((v as { result?: ExcelJS.CellValue }).result ?? "");
    if ("text" in v) return String((v as { text: unknown }).text ?? "");
    if ("error" in v) return "";
  }
  return "";
}

function toRows(table: unknown[][]): BoqRead {
  const [headerRow, ...body] = table;
  if (!headerRow) return { rows: [], truncated: false };
  const raw = headerRow.slice(0, MAX_COLUMNS).map((h) => String(h ?? "").trim());
  let width = raw.length;
  while (width > 0 && !raw[width - 1]) width--;
  const headers = raw.slice(0, width).map((h, i) => h || `column_${i + 1}`);
  const nonEmpty = body.filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
  const rows = nonEmpty.slice(0, BOQ_MAX_ROWS).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
  return { rows, truncated: nonEmpty.length > BOQ_MAX_ROWS };
}

export async function readBoqFile(buf: Buffer, filename: string): Promise<BoqRead> {
  const name = filename.toLowerCase();
  if (name.endsWith(".xls")) throw new BoqParseError("Legacy .xls files are not supported. Save the sheet as .xlsx or .csv and try again");
  if (name.endsWith(".csv")) {
    let table: string[][];
    try {
      table = parseCsv(buf, { bom: true, relax_column_count: true, skip_empty_lines: true, to_line: BOQ_MAX_ROWS + 2 }) as string[][];
    } catch {
      throw new BoqParseError("Could not parse the CSV file");
    }
    return toRows(table);
  }
  if (!name.endsWith(".xlsx")) throw new BoqParseError("Only .xlsx or .csv files are accepted");
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new BoqParseError("The file is not a valid .xlsx workbook");
  assertZipWithinLimits(buf);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    throw new BoqParseError("Could not parse the workbook");
  }
  const ws = wb.worksheets[0];
  if (!ws) return { rows: [], truncated: false };
  const table: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    if (table.length > BOQ_MAX_ROWS + 1) return;
    const cells: unknown[] = [];
    for (let c = 1; c <= MAX_COLUMNS; c++) cells.push(cellValue(row.getCell(c).value));
    table.push(cells);
  });
  // eachRow stops collecting at the cap above; one extra body row marks truncation
  return toRows(table);
}
