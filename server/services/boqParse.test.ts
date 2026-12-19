import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { BOQ_MAX_ROWS, BoqParseError, assertZipWithinLimits, readBoqFile } from "./boqParse";

async function xlsx(rows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOQ");
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("BOQ file reading (untrusted uploads)", () => {
  it("reads the first sheet of an .xlsx with Arabic headers, rich text and formulas", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("BOQ");
    ws.addRow(["البند", "الكمية", "الوحدة"]);
    ws.addRow(["سقالة معيارية", 400, "م²"]);
    ws.getCell("A3").value = { richText: [{ text: "Safety " }, { text: "nets" }] };
    ws.getCell("B3").value = { formula: "2*10", result: 20 };
    ws.getCell("C3").value = "roll";
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const { rows, truncated } = await readBoqFile(buf, "boq.XLSX");
    expect(truncated).toBe(false);
    expect(rows).toEqual([
      { البند: "سقالة معيارية", الكمية: 400, الوحدة: "م²" },
      { البند: "Safety nets", الكمية: 20, الوحدة: "roll" },
    ]);
  });

  it("reads CSV with a BOM and ignores blank lines", async () => {
    const buf = Buffer.from("\uFEFFdescription,quantity,unit\nPaint walls,120,m2\n\nClean site,1,lot\n", "utf8");
    const { rows } = await readBoqFile(buf, "boq.csv");
    expect(rows).toEqual([
      { description: "Paint walls", quantity: "120", unit: "m2" },
      { description: "Clean site", quantity: "1", unit: "lot" },
    ]);
  });

  it("treats a __proto__ header as a plain key (no prototype pollution)", async () => {
    const { rows } = await readBoqFile(Buffer.from("__proto__,description\nx,Item\n"), "evil.csv");
    expect(Object.prototype.hasOwnProperty.call(rows[0], "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("caps rows and reports truncation", async () => {
    const body = Array.from({ length: BOQ_MAX_ROWS + 25 }, (_, i) => [`Item ${i}`, 1]);
    const out = await readBoqFile(await xlsx([["description", "quantity"], ...body]), "big.xlsx");
    expect(out.rows).toHaveLength(BOQ_MAX_ROWS);
    expect(out.truncated).toBe(true);
    const csv = await readBoqFile(Buffer.from(["description,quantity", ...body.map((r) => r.join(","))].join("\n")), "big.csv");
    expect(csv.rows).toHaveLength(BOQ_MAX_ROWS);
    expect(csv.truncated).toBe(true);
  });

  it("rejects legacy .xls, other extensions and non-zip .xlsx", async () => {
    await expect(readBoqFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), "old.xls")).rejects.toThrow(/\.xlsx or \.csv/);
    await expect(readBoqFile(Buffer.from("a,b"), "boq.txt")).rejects.toBeInstanceOf(BoqParseError);
    await expect(readBoqFile(Buffer.from("not a zip at all"), "boq.xlsx")).rejects.toThrow(/valid \.xlsx/);
  });

  it("rejects zip archives that declare a huge uncompressed size (zip bomb guard)", async () => {
    const buf = await xlsx([["description", "quantity"], ["Item", 1]]);
    expect(() => assertZipWithinLimits(buf)).not.toThrow();
    // inflate the declared uncompressed size of the first central-directory entry
    const bomb = Buffer.from(buf);
    const cen = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bomb.writeUInt32LE(200 * 1024 * 1024, cen + 24);
    expect(() => assertZipWithinLimits(bomb)).toThrow(/too large/);
    await expect(readBoqFile(bomb, "bomb.xlsx")).rejects.toThrow(/too large/);
  });
});
