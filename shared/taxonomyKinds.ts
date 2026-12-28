/**
 * Which parts of the taxonomy are goods (bought or supplied) rather than services, by path prefix.
 * Used to read a request: "25 laptops" is a supply, "repair 3 laptops" is a service. The request kind the
 * person chooses always wins; this only decides when nothing in the words says buy, hire or do.
 */
export const GOODS_PATHS = [
  "03", "10", "11", "12", "13", "14", "16", "32", "40", "42", "43",
  "06.01", "06.02", "06.03", "06.04", "06.05", "06.08",
  "07.07", "09.01", "09.02", "09.03", "15.07",
  "24.01", "24.02", "24.03", "24.04", "24.05",
  "25.01", "25.02", "25.03", "25.05",
  "26.03", "27.02", "27.03", "27.04",
  "28.01", "28.02", "28.03", "28.04",
  "29.05", "30.01", "30.02", "30.03", "30.04",
  "33.01", "33.04", "33.06", "34.04", "35.04",
  "38.03", "39.01", "39.02", "39.03",
];

export function isGoodsPath(path: string): boolean {
  return GOODS_PATHS.some((p) => path === p || path.startsWith(`${p}.`));
}

/** Building and finishing work, where the area and who supplies materials matter. */
export const BUILD_WORK_PATHS = ["01", "02.04", "02.05", "04.07"];
export function isBuildWorkPath(path: string): boolean {
  return BUILD_WORK_PATHS.some((p) => path === p || path.startsWith(`${p}.`));
}
