import { afterEach, describe, expect, it } from "vitest";
import { applyHead, indexingOn, subtreeOf } from "./servicePages";
import { findPlace, servicePagePath } from "../../shared/places";
import type { CatLite } from "./catalog";

const SHELL = `<html><head><title>labbio</title><meta name="description" content="old" /><meta property="og:title" content="labbio" /><meta property="og:description" content="old" /></head><body></body></html>`;
const head = { title: `تأجير سقالات في دبي <x>`, description: `اطلب "الآن"`, canonical: "https://labbio.app/categories/scaffolding-rental/dubai", index: true };

describe("service page addresses", () => {
  it("finds an emirate by its address or its code, and nothing else", () => {
    expect(findPlace("dubai")?.code).toBe("DXB");
    expect(findPlace("RAK")?.slug).toBe("ras-al-khaimah");
    expect(findPlace("mars")).toBeNull();
    expect(servicePagePath("scaffolding-rental", "SHJ")).toBe("/categories/scaffolding-rental/sharjah");
    expect(servicePagePath("scaffolding-rental", null)).toBe("/categories/scaffolding-rental");
  });
  it("takes the category and those under it by path (01.03 → 01.03.01, not 01.030)", () => {
    const c = (path: string, isActive = true) => ({ id: path, path, isActive }) as CatLite;
    const all = [c("01.03"), c("01.03.01"), c("01.03.02", false), c("01.030"), c("01.04")];
    expect(subtreeOf(all, { path: "01.03" }).map((x) => x.id)).toEqual(["01.03", "01.03.01"]);
  });
});

describe("head tags", () => {
  const prev = process.env.SEO_INDEX;
  afterEach(() => { if (prev === undefined) delete process.env.SEO_INDEX; else process.env.SEO_INDEX = prev; });
  it("puts the page's own title, description and canonical link in, escaped", () => {
    const out = applyHead(SHELL, head);
    expect(out).toContain("<title>تأجير سقالات في دبي &lt;x&gt;</title>");
    expect(out).toContain(`<meta name="description" content="اطلب &quot;الآن&quot;" />`);
    expect(out).toContain(`<meta property="og:title" content="تأجير سقالات في دبي &lt;x&gt;" />`);
    expect(out).toContain(`<link rel="canonical" href="https://labbio.app/categories/scaffolding-rental/dubai" />`);
    expect(out).not.toContain("noindex");
  });
  it("is noindex for a page with nothing to show, and everywhere unless indexing is switched on", () => {
    expect(applyHead(SHELL, { ...head, index: false })).toContain(`<meta name="robots" content="noindex" />`);
    delete process.env.SEO_INDEX;
    expect(indexingOn()).toBe(false);
    expect(applyHead(SHELL, null)).toContain("noindex");
    process.env.SEO_INDEX = "yes";
    expect(indexingOn()).toBe(true);
    expect(applyHead(SHELL, null)).toBe(SHELL);
  });
});

describe("link previews", () => {
  it("adds an absolute share image and the page address", async () => {
    const { applySocial } = await import("./servicePages");
    const out = applySocial("<html><head><title>x</title></head></html>", "https://labbio.example", "/services/cleaning");
    expect(out).toContain('<meta property="og:image" content="https://labbio.example/og-labibid.jpg" />');
    expect(out).toContain('<meta property="og:url" content="https://labbio.example/services/cleaning" />');
    expect(out).toContain('<meta name="twitter:image"');
    expect(out.indexOf("og:image")).toBeLessThan(out.indexOf("</head>"));
  });
});
