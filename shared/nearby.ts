// «طلبات جماعية قريبة منك»: distance without addresses. Shared by the server and its tests.
import { normalizeSearch } from "./search";

/** About 100 m: the only precision kept or compared. */
export const roundCoord = (x: number) => Math.round(x * 1000) / 1000;

/** The UAE, with a margin: a point outside is refused (a typo or a spoofed point). */
export const inUae = (lat: number, lng: number) => lat >= 22.4 && lat <= 26.5 && lng >= 51.0 && lng <= 56.6;

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** What a neighbour sees instead of an address. */
export type DistanceBucket = "same" | "lt1" | "lt2" | "lt5" | "area";
export function distanceBucket(km: number | null, sameCommunity: boolean): DistanceBucket {
  if (sameCommunity) return "same";
  if (km == null) return "area";
  return km < 1 ? "lt1" : km < 2 ? "lt2" : "lt5";
}

/** «Marina Gate 2» and «marina gate» are the same compound; very short names never match. */
export function sameCommunity(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeSearch(a ?? "").replace(/\s+/g, " ").trim(), y = normalizeSearch(b ?? "").replace(/\s+/g, " ").trim();
  if (x.length < 4 || y.length < 4) return false;
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}
