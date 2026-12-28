/**
 * Dynamic request fields per specialty.
 *
 * Fields live in category_fields on any level. A specialty uses its own fields and those of its subcategory and
 * section (the nearest one wins for the same key), so a family of specialties shares one set of fields
 * (e.g. every vehicle: make, model, year, specifications, condition) and staff can still add or override one
 * field on a single specialty from the admin catalog.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { newId } from "../domain/ids";
import type { DbOrTx } from "./core";

type Field = typeof s.categoryFields.$inferSelect;

/** The category and its ancestors, nearest first. */
export async function categoryChain(tx: DbOrTx, categoryId: string): Promise<string[]> {
  const chain: string[] = [];
  let id: string | null = categoryId;
  for (let i = 0; id && i < 6; i++) {
    chain.push(id);
    const [row] = await tx.select({ parentId: s.categories.parentId }).from(s.categories).where(eq(s.categories.id, id)).limit(1);
    id = row?.parentId ?? null;
  }
  return chain;
}

/** Fields of a category including the ones it inherits (nearest level wins per key), in display order. */
export async function fieldsForCategory(tx: DbOrTx, categoryId: string, opts: { activeOnly?: boolean } = { activeOnly: true }): Promise<Field[]> {
  const chain = await categoryChain(tx, categoryId);
  const rows = await tx.select().from(s.categoryFields)
    .where(opts.activeOnly === false ? inArray(s.categoryFields.categoryId, chain) : and(inArray(s.categoryFields.categoryId, chain), eq(s.categoryFields.isActive, true)))
    .orderBy(asc(s.categoryFields.sortOrder));
  const depth = (f: Field) => chain.indexOf(f.categoryId);
  const byKey = new Map<string, Field>();
  for (const f of rows) {
    const have = byKey.get(f.key);
    if (!have || depth(f) < depth(have)) byKey.set(f.key, f);
  }
  // the specialty's own fields first, then the subcategory's, then the section's
  return [...byKey.values()].sort((a, b) => depth(a) - depth(b) || a.sortOrder - b.sortOrder);
}

type Opt = { ar: string; en: string };
type T = [key: string, type: Field["type"], ar: string, en: string, required: boolean, options?: Opt[] | null, validation?: Record<string, unknown> | null];
const o = (...pairs: Array<[string, string]>): Opt[] => pairs.map(([ar, en]) => ({ ar, en }));
const LOCATION: T = ["site_location", "location", "الموقع", "Location", true];
const CONDITION = o(["جديد", "New"], ["مستعمل", "Used"], ["مجدد", "Refurbished"]);

/** Field families by taxonomy path (a section or a subcategory). */
export const FIELD_TEMPLATES: Array<{ family: string; paths: string[]; fields: T[] }> = [
  {
    family: "vehicles", paths: ["06.01", "06.02", "06.03"], fields: [
      ["make", "text", "الشركة المصنعة", "Make", true],
      ["model", "text", "الطراز", "Model", true],
      ["year", "number", "سنة الصنع", "Year", false, null, { min: 1950, max: 2100, integer: true }],
      ["specs", "select", "المواصفات", "Specifications", false, o(["خليجية", "GCC"], ["أمريكية", "American"], ["أوروبية", "European"], ["يابانية", "Japanese"], ["أخرى", "Other"])],
      ["condition", "select", "الحالة", "Condition", true, CONDITION],
      ["mileage", "number", "عدد الكيلومترات (للمستعمل)", "Mileage, km (used)", false, null, { min: 0 }],
    ],
  },
  {
    family: "scaffolding", paths: ["01.05", "03.06"], fields: [
      ["scaffold_type", "select", "نوع السقالة", "Scaffold type", true, o(["معدنية", "Steel"], ["ألمنيوم", "Aluminium"], ["خشبية", "Timber"], ["كوب لوك", "Cuplock"], ["رينغ لوك", "Ringlock"])],
      ["quantity", "unit", "الكمية", "Quantity", true],
      ["dimensions", "text", "الأبعاد (الارتفاع × الطول أو المساحة)", "Dimensions (height × length, or area)", false],
      ["rental_duration", "unit", "مدة الإيجار", "Rental period", false],
      ["include_transport", "boolean", "يشمل النقل", "Includes transport", false],
      ["include_installation", "boolean", "يشمل التركيب", "Includes installation", false],
      ["include_dismantling", "boolean", "يشمل الفك", "Includes dismantling", false],
      LOCATION,
    ],
  },
  {
    family: "real_estate", paths: ["05.01", "05.02", "05.03", "05.04", "05.05"], fields: [
      ["deal", "select", "نوع الصفقة", "Deal", true, o(["شراء", "Buy"], ["إيجار", "Rent"])],
      ["site_location", "location", "الموقع المطلوب", "Preferred location", true],
      ["area_size", "unit", "المساحة", "Area", false],
      ["rooms", "number", "عدد الغرف", "Rooms", false, null, { min: 0, max: 100, integer: true }],
    ],
  },
  {
    family: "building_materials", paths: ["03"], fields: [
      ["material_type", "text", "نوع المادة", "Material type", true],
      ["quantity", "number", "الكمية", "Quantity", true, null, { min: 0 }],
      ["unit", "select", "وحدة القياس", "Unit", true, o(["طن", "Ton"], ["متر مكعب", "Cubic metre"], ["متر مربع", "Square metre"], ["متر طولي", "Linear metre"], ["قطعة", "Piece"], ["كيس", "Bag"], ["لوح", "Sheet"])],
      ["specification", "text", "المواصفات والمقاسات", "Specification and sizes", false],
      ["delivery_date", "date", "تاريخ التوريد", "Delivery date", false],
      ["delivery_location", "location", "موقع التوريد", "Delivery location", false],
    ],
  },
  {
    family: "maintenance", paths: ["02"], fields: [
      ["problem", "text", "نوع المشكلة أو العمل المطلوب", "Problem or work needed", true],
      LOCATION,
      ["preferred_date", "date", "الموعد المفضل", "Preferred date", false],
      ["contract_length", "select", "مدة العقد", "Contract length", false, o(["مرة واحدة", "One-off"], ["3 أشهر", "3 months"], ["6 أشهر", "6 months"], ["سنة", "1 year"], ["أكثر من سنة", "More than a year"])],
      ["photos", "file", "صور المشكلة", "Photos of the problem", false],
    ],
  },
  {
    family: "air_conditioning", paths: ["02.01"], fields: [
      ["ac_units", "number", "عدد الأجهزة", "Number of units", true, null, { min: 1, max: 1000, integer: true }],
      ["ac_type", "select", "النوع", "Type", true, o(["سبليت", "Split"], ["شباك", "Window"], ["مركزي", "Central"], ["VRF", "VRF"], ["مبرد مياه", "Chiller"])],
      ["capacity", "select", "القدرة", "Capacity", false, o(["1 طن", "1 ton"], ["1.5 طن", "1.5 tons"], ["2 طن", "2 tons"], ["3 طن", "3 tons"], ["أخرى", "Other"])],
    ],
  },
  {
    family: "heavy_equipment", paths: ["07.01", "07.02", "07.03", "07.04", "07.05"], fields: [
      ["equipment_type", "text", "نوع المعدة", "Equipment type", true],
      ["capacity", "text", "السعة أو القدرة", "Capacity or power", false],
      ["load_tons", "number", "الحمولة (طن)", "Load (tons)", false, null, { min: 0 }],
      ["usage_period", "unit", "مدة الاستخدام", "Usage period", true],
      ["operator_needed", "boolean", "مع مشغل", "With operator", false],
      LOCATION,
    ],
  },
];

/** Add the family fields that are missing (by category and key). Never changes or removes a field staff edited. */
export async function seedFieldTemplates(tx: DbOrTx): Promise<number> {
  const paths = [...new Set(FIELD_TEMPLATES.flatMap((t) => t.paths))];
  const cats = await tx.select({ id: s.categories.id, path: s.categories.path }).from(s.categories).where(inArray(s.categories.path, paths));
  const idOf = new Map(cats.map((c) => [c.path, c.id]));
  const have = await tx.select({ categoryId: s.categoryFields.categoryId, key: s.categoryFields.key }).from(s.categoryFields).where(inArray(s.categoryFields.categoryId, cats.map((c) => c.id).concat("-")));
  const haveSet = new Set(have.map((h) => `${h.categoryId}:${h.key}`));
  let added = 0;
  for (const t of FIELD_TEMPLATES) {
    for (const p of t.paths) {
      const categoryId = idOf.get(p);
      if (!categoryId) continue;
      for (const [i, [key, type, labelAr, labelEn, required, options, validation]] of t.fields.entries()) {
        if (haveSet.has(`${categoryId}:${key}`)) continue;
        await tx.insert(s.categoryFields).values({ id: newId(), categoryId, key, type, labelAr, labelEn, required, options: options ?? null, validation: validation ?? null, conditional: null, sortOrder: i + 1, isActive: true });
        haveSet.add(`${categoryId}:${key}`);
        added++;
      }
    }
  }
  return added;
}
