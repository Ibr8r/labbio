/**
 * Checks every uploaded file before it is stored (verification documents, request and offer attachments,
 * messages, deliveries).
 *
 * 1. Built-in checks (always on, no service needed): a PDF that runs JavaScript or launches programs, an Office
 *    file with macros, an archive holding programs or scripts. A file that fails is refused (never stored).
 * 2. An antivirus engine (ClamAV, the free open-source scanner) when the owner runs one and sets CLAMAV_HOST
 *    (host:port of clamd). Without it the file is "pending" (built-in checks passed, no antivirus); with it a clean
 *    file is "clean" and an infected file is refused. If the engine cannot be reached, the file stays "pending" and
 *    staff see it; uploads never fail because the scanner is down.
 *
 * Nothing here fakes a result: "clean" is only ever set by a real engine.
 */
import net from "node:net";

export type ScanResult = { status: "pending" | "clean" | "rejected" | "quarantined"; note: string; reasonAr?: string };

const DANGEROUS_IN_ARCHIVE = /\.(exe|bat|cmd|com|scr|pif|js|jse|vbs|vbe|wsf|wsh|ps1|psm1|jar|msi|msp|apk|dll|lnk|hta|cpl|sh|app|dmg|iso|reg)$/i;

/** File names stored in a zip's central directory (enough to look for programs, no decompression). */
export function zipEntryNames(buf: Buffer): string[] {
  const names: string[] = [];
  let i = 0;
  while (i < buf.length - 46 && names.length < 5000) {
    const at = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), i);
    if (at < 0 || at + 46 > buf.length) break;
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    names.push(buf.subarray(at + 46, at + 46 + nameLen).toString("utf8"));
    i = at + 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

export function builtInScan(buf: Buffer, family: "pdf" | "image" | "ooxml" | "zip" | "text"): ScanResult | null {
  if (family === "pdf") {
    const text = buf.toString("latin1");
    if (/\/(JavaScript|JS)\b/.test(text)) return { status: "rejected", note: "PDF contains JavaScript", reasonAr: "ملف PDF يحتوي على شيفرة تعمل تلقائياً" };
    if (/\/Launch\b/.test(text)) return { status: "rejected", note: "PDF tries to launch a program", reasonAr: "ملف PDF يحاول تشغيل برنامج" };
    if (/\/EmbeddedFile\b/.test(text)) return { status: "quarantined", note: "PDF carries embedded files; held for staff review", reasonAr: "ملف PDF يحمل ملفات مضمّنة" };
  }
  if (family === "ooxml" || family === "zip") {
    const names = zipEntryNames(buf);
    if (names.some((n) => /vbaProject\.bin$/i.test(n))) return { status: "rejected", note: "Office file contains macros", reasonAr: "ملف Office يحتوي على وحدات ماكرو" };
    const bad = names.find((n) => DANGEROUS_IN_ARCHIVE.test(n));
    if (bad) return { status: "rejected", note: `Archive contains a program or script (${bad.slice(0, 80)})`, reasonAr: "الملف المضغوط يحتوي على برنامج أو نص برمجي" };
    if (family === "zip" && names.some((n) => /\.(zip|rar|7z)$/i.test(n))) return { status: "quarantined", note: "Archive inside an archive; held for staff review", reasonAr: "ملف مضغوط داخل ملف مضغوط" };
  }
  return null;
}

export const clamavConfigured = () => Boolean(process.env.CLAMAV_HOST?.trim());

/** clamd INSTREAM: "stream: OK" or "stream: <name> FOUND". Resolves null when the engine cannot answer. */
function clamdScan(buf: Buffer, timeoutMs = 15_000): Promise<{ infected: boolean; name?: string } | null> {
  const [host, portStr] = (process.env.CLAMAV_HOST ?? "").trim().split(":");
  const port = Number(portStr || 3310);
  return new Promise((resolve) => {
    let reply = "";
    let done = false;
    const finish = (v: { infected: boolean; name?: string } | null) => { if (!done) { done = true; sock.destroy(); resolve(v); } };
    const sock = net.createConnection({ host, port }, () => {
      sock.write("zINSTREAM\0");
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024);
        const len = Buffer.alloc(4); len.writeUInt32BE(chunk.length);
        sock.write(len); sock.write(chunk);
      }
      sock.write(Buffer.alloc(4));
    });
    sock.setTimeout(timeoutMs, () => finish(null));
    sock.on("data", (d) => { reply += d.toString("utf8"); if (reply.includes("\0") || reply.includes("\n")) sock.end(); });
    sock.on("end", () => {
      const r = reply.replace(/\0/g, "").trim();
      if (/OK$/.test(r)) finish({ infected: false });
      else { const m = r.match(/:\s*(.+)\s+FOUND$/); finish(m ? { infected: true, name: m[1] } : null); }
    });
    sock.on("error", () => finish(null));
  });
}

export async function scanUpload(buf: Buffer, family: "pdf" | "image" | "ooxml" | "zip" | "text"): Promise<ScanResult> {
  const own = builtInScan(buf, family);
  if (own) return own;
  if (!clamavConfigured()) return { status: "pending", note: "Built-in checks passed. No antivirus engine is configured (CLAMAV_HOST)." };
  const r = await clamdScan(buf);
  if (!r) return { status: "pending", note: "Built-in checks passed. The antivirus engine did not answer; staff can review the file." };
  if (r.infected) return { status: "rejected", note: `Antivirus: ${r.name ?? "threat found"}`, reasonAr: "اكتشف برنامج مكافحة الفيروسات تهديداً في الملف" };
  return { status: "clean", note: "Built-in checks and antivirus passed." };
}
