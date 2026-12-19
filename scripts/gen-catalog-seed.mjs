// Generates seed/catalog.json from Appendix A of the labbio master spec.
// Arabic names are copied verbatim from the spec; English names/slugs are produced by the built-in LLM
// (strict JSON schema) and then stored in the repository so the seed is deterministic and offline-runnable.
// Usage: node scripts/gen-catalog-seed.mjs [/path/to/spec.txt]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { LlmClient, messageText } = await import(pathToFileURL("/home/ubuntu/skills/builtin-llm-models/lib/llm.mjs").href);
const MODEL = "gpt-6-luna";
const specPath = process.argv[2] ?? "/home/ubuntu/upload/pasted_content.txt";
const outPath = path.resolve(process.cwd(), "seed/catalog.json");

const lines = fs.readFileSync(specPath, "utf8").split(/\r?\n/);
const start = lines.findIndex((l) => l.includes("APPENDIX A"));
if (start < 0) throw new Error("Appendix A not found");
const body = lines.slice(start);

function splitItems(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if ("([{".includes(ch)) depth++;
    if (")]}|".includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === "،" && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean).map((x) => x.replace(/[.。]$/, "").replace(/^"|"$/g, "").trim());
}

// regulated subcategories (market / licensing review required before contracting is enabled)
const REGULATED = [
  "المالية والمحاسبة والقانون",
  "الخدمات الصحية",
  "الحراسة",
  "الموارد البشرية",
  "الخدمات القانونية",
  "التمويل والتأمين",
];
const REQUIRES_LICENSE = ["الوساطة والتسويق", "العمالة المنزلية", "الخدمات الصحية", "الحراسة", "المقاولات العامة", "تأسيس الأعمال", "الشحن", "التخليص الجمركي", "تأجير السيارات"];

const ICONS = ["Hammer", "Paintbrush", "Zap", "Umbrella", "Wrench", "DraftingCompass", "Code", "Megaphone", "Camera", "Briefcase", "Scale", "Truck", "Car", "PartyPopper", "Package", "Factory", "HeartPulse", "House", "ShieldCheck", "Building2", "Sun", "MoreHorizontal"];

const tree = [];
let top = null, sub = null;
for (const raw of body) {
  const line = raw.trim();
  const m1 = line.match(/^###\s*(\d+)\)\s*(.+)$/);
  if (m1) {
    top = { no: Number(m1[1]), nameAr: m1[2].trim(), subs: [] };
    tree.push(top);
    sub = null;
    continue;
  }
  if (!line.startsWith("- ") || !top) continue;
  const content = line.slice(2);
  const idx = content.indexOf(":");
  if (idx < 0) {
    // free-form note line (e.g. section 15 RFQ note): make it its own subcategory with one service
    const text = content.replace(/[.。]$/, "").trim();
    top.subs.push({ nameAr: text, descAr: "", services: [{ nameAr: text, descAr: "" }] });
    continue;
  }
  const name = content.slice(0, idx).replace(/^"|"$/g, "").trim();
  const rest = content.slice(idx + 1).trim();
  const items = splitItems(rest);
  if (items.length === 0) {
    sub = { nameAr: name, descAr: rest, services: [{ nameAr: name, descAr: rest }] };
  } else if (rest.startsWith("المشتري") || rest.length > 60 && !rest.includes("،")) {
    // description rather than a list
    sub = { nameAr: name, descAr: rest, services: [{ nameAr: name, descAr: rest }] };
  } else {
    sub = { nameAr: name, descAr: "", services: items.map((it) => ({ nameAr: it, descAr: "" })) };
  }
  top.subs.push(sub);
}

// ---------- LLM English translation (strict JSON) ----------
const schema = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { ar: { type: "string" }, en: { type: "string" }, slug: { type: "string" } },
        required: ["ar", "en", "slug"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

const llm = new LlmClient({ timeoutMs: 180000, maxRetries: 3 });
const cache = fs.existsSync(outPath + ".cache.json") ? JSON.parse(fs.readFileSync(outPath + ".cache.json", "utf8")) : {};

async function translate(list) {
  const todo = [...new Set(list.filter((s) => !cache[s]))];
  for (let i = 0; i < todo.length; i += 40) {
    const batch = todo.slice(i, i + 40);
    const resp = await llm.chat({
      model: MODEL,
      messages: [
        {
          role: "system",
          content:
            "You translate service-marketplace category names from Arabic (UAE/Gulf business context) into concise, professional, SEO-friendly English used on a procurement marketplace. Keep product names (Google, Meta, TikTok, Snapchat, AWS, Azure, Wi-Fi, POS, ERP, CRM, BOQ, MEP, HSE, ISO, VRF, UPS, CNC, IoT, PRO, WPS, RFQ) in Latin script. Produce a URL slug: lowercase latin letters, digits and single hyphens, no leading/trailing hyphen, max 60 chars. Return exactly one entry per input, same order.",
        },
        { role: "user", content: JSON.stringify(batch) },
      ],
      max_completion_tokens: 4000,
      reasoning: { effort: "low" },
      response_format: { type: "json_schema", json_schema: { name: "tr", strict: true, schema } },
    });
    const data = JSON.parse(messageText(resp));
    batch.forEach((ar, j) => {
      const it = data.items[j];
      if (it && it.ar) cache[it.ar] = { en: it.en.trim(), slug: it.slug.trim().toLowerCase() };
      else cache[ar] = { en: "", slug: "" };
    });
    fs.writeFileSync(outPath + ".cache.json", JSON.stringify(cache, null, 1));
    console.log(`translated ${Math.min(i + 40, todo.length)}/${todo.length}`);
  }
  return list.map((s) => ({ ar: s, ...(cache[s] ?? { en: s, slug: "" }) }));
}

const allAr = [];
for (const t of tree) {
  allAr.push(t.nameAr);
  for (const s of t.subs) { allAr.push(s.nameAr); for (const v of s.services) allAr.push(v.nameAr); }
}
await translate(allAr);

// ---------- build output ----------
const used = new Map();
function slugify(s, fallbackPrefix) {
  let b = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
  let n = 2, slug = b;
  while (used.has(slug)) slug = `${b}-${n++}`;
  used.set(slug, 1);
  return slug;
}
const out = tree.map((t, ti) => {
  const tt = cache[t.nameAr];
  return {
    level: 1,
    path: String(t.no).padStart(2, "0"),
    slug: slugify(tt?.slug ? `${tt.slug}` : t.nameAr, "c"),
    nameAr: t.nameAr,
    nameEn: tt?.en || t.nameAr,
    icon: ICONS[ti] ?? "Tag",
    requiresLicense: REQUIRES_LICENSE.includes(t.nameAr),
    isRegulated: REGULATED.includes(t.nameAr),
    subs: t.subs.map((s, si) => {
      const ss = cache[s.nameAr];
      return {
        level: 2,
        path: `${String(t.no).padStart(2, "0")}.${String(si + 1).padStart(2, "0")}`,
        slug: slugify(ss?.slug || s.nameAr),
        nameAr: s.nameAr,
        nameEn: ss?.en || s.nameAr,
        descriptionAr: s.descAr || null,
        descriptionEn: null,
        requiresLicense: REQUIRES_LICENSE.includes(s.nameAr),
        isRegulated: REGULATED.includes(s.nameAr),
        services: s.services.map((v, vi) => {
          const vv = cache[v.nameAr];
          return {
            level: 3,
            path: `${String(t.no).padStart(2, "0")}.${String(si + 1).padStart(2, "0")}.${String(vi + 1).padStart(2, "0")}`,
            slug: slugify(vv?.slug || v.nameAr),
            nameAr: v.nameAr,
            nameEn: vv?.en || v.nameAr,
            descriptionAr: v.descAr || null,
          };
        }),
      };
    }),
  };
});
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
const count = (lv) => out.reduce((a, t) => a + (lv === 1 ? 1 : lv === 2 ? t.subs.length : t.subs.reduce((b, s) => b + s.services.length, 0)), 0);
console.log("categories", out.length, "subcategories", count(2), "services", count(3), "->", outPath);
