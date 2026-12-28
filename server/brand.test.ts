import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { brandDefaults } from "./domain/constants";
import { brandLogoFile } from "./pdf/doc";
import { renderNotificationEmail } from "./services/email/template";

const root = path.resolve(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");

describe("brand: LabiBid / لبيبد", () => {
  it("defaults carry the new name", () => {
    expect(brandDefaults().brandName).toBe("LabiBid");
    expect(brandDefaults().arabicMarketingName).toBe("لبيبد");
  });

  it("page shell: title, share name, icons and manifest", () => {
    const html = read("client/index.html");
    expect(html).toContain("<title>لبيبد");
    expect(html).toContain('og:site_name" content="LabiBid"');
    for (const f of ["favicon.ico", "favicon-32.png", "apple-touch-icon.png", "site.webmanifest", "labibid-logo.png", "labibid-logo-dark.png", "labibid-icon.png", "labibid-icon-192.png", "labibid-icon-512.png", "og-labibid.jpg"]) {
      expect(fs.existsSync(path.join(root, "client/public", f)), f).toBe(true);
      if (!f.endsWith(".webmanifest")) expect(html.includes(`/${f}`) || f.startsWith("labibid") || f.startsWith("og-"), f).toBe(true);
    }
    expect(JSON.parse(read("client/public/site.webmanifest")).short_name).toBe("LabiBid");
  });

  it("documents and emails use the logo", () => {
    expect(brandLogoFile()).toMatch(/labibid-logo\.png$/);
    const mail = renderNotificationEmail({ locale: "ar", brand: "LabiBid", baseUrl: "https://labibid.com", category: "offers", unsubscribeUrl: null, settingsPath: "/x", notification: { titleAr: "ع", titleEn: "t", bodyAr: null, bodyEn: null, link: null } as never });
    expect(mail.html).toContain('src="https://labibid.com/labibid-logo.png"');
    expect(mail.subject).toContain("LabiBid");
  });

  it("no visible text still says labbio (technical keys such as labbio-theme or x-labbio-account are fine)", () => {
    // the same folders with or without git (the demo image's pre-deploy gate has no git and no .git)
    const listed = (() => {
      try { return execSync("git ls-files client/src client/index.html server shared", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n"); }
      catch {
        const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true })
          .flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
        return [...walk("client/src"), "client/index.html", ...walk("server"), ...walk("shared")];
      }
    })();
    const files = listed
      .filter((f) => /\.(tsx?|html)$/.test(f) && !f.endsWith(".test.ts") && f !== "server/_core/env.ts" && f !== "server/seed.ts");
    const hits: string[] = [];
    for (const f of files) {
      read(f).split("\n").forEach((line, i) => {
        // a line that only compares with the old value in order to replace it says so explicitly
        if (line.trimEnd().endsWith("// brand-test: old value being replaced")) return;
        if (line.includes("لابيو")) hits.push(`${f}:${i + 1}`);
        for (const m of line.matchAll(/labbio/gi)) {
          const s = m.index!, e = s + m[0].length;
          if (/[-_./@:$A-Za-z0-9]/.test(line[s - 1] ?? "") || /[-_/A-Za-z0-9@]/.test(line[e] ?? "") || (line[e] === ":" && /\S/.test(line[e + 1] ?? " ")) || (line[e] === "." && /\w/.test(line[e + 1] ?? "")) || m[0] === m[0].toUpperCase()) continue;
          hits.push(`${f}:${i + 1}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
