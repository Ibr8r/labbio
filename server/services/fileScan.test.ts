import { describe, expect, it } from "vitest";
import { builtInScan, scanUpload, zipEntryNames } from "./fileScan";

/** A minimal zip with one stored entry (central directory included). */
function zipWith(name: string): Buffer {
  const n = Buffer.from(name);
  const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(22), Buffer.from([n.length, 0, 0, 0]), n]);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(n.length, 28);
  return Buffer.concat([local, central, n, Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
}

describe("upload checks", () => {
  it("reads zip entry names", () => { expect(zipEntryNames(zipWith("word/document.xml"))).toEqual(["word/document.xml"]); });
  it("refuses a PDF that runs code, Office macros and programs inside archives", () => {
    expect(builtInScan(Buffer.from("%PDF-1.7 /OpenAction << /S /JavaScript /JS (app.alert(1)) >>"), "pdf")?.status).toBe("rejected");
    expect(builtInScan(Buffer.from("%PDF-1.7 /Launch /F (cmd.exe)"), "pdf")?.status).toBe("rejected");
    expect(builtInScan(zipWith("word/vbaProject.bin"), "ooxml")?.status).toBe("rejected");
    expect(builtInScan(zipWith("invoice.pdf.exe"), "zip")?.status).toBe("rejected");
    expect(builtInScan(zipWith("inner.zip"), "zip")?.status).toBe("quarantined");
  });
  it("lets an ordinary file through as pending without an antivirus engine (never 'clean' without one)", async () => {
    delete process.env.CLAMAV_HOST;
    expect(builtInScan(Buffer.from("%PDF-1.7 plain text page"), "pdf")).toBeNull();
    expect((await scanUpload(Buffer.from("%PDF-1.7 plain"), "pdf")).status).toBe("pending");
  });
  it("an unreachable engine does not block the upload", async () => {
    process.env.CLAMAV_HOST = "127.0.0.1:1";
    expect((await scanUpload(Buffer.from("%PDF-1.7 plain"), "pdf")).status).toBe("pending");
    delete process.env.CLAMAV_HOST;
  });
});
