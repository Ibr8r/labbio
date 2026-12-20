import type { inferRouterOutputs } from "@trpc/server";
import { useSearchParams } from "wouter";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useEffect } from "react";
import { useMe } from "@/lib/me";
import { getActiveOrg, pickOrg, setActiveOrg } from "@/lib/activeOrg";

export type SupplierOutputs = inferRouterOutputs<AppRouter>["supplier"];
export type SupplierCap = SupplierOutputs["myOrgs"][number]["capabilities"][number];

/** The supplier organization in use (?org=, else the one chosen last, else the first) and what the user's role allows there. Affordance only: the server enforces every action. */
export function useSupplierOrg() {
  const orgs = trpc.supplier.myOrgs.useQuery(undefined, { retry: false });
  const [search, setSearch] = useSearchParams();
  const wanted = search.get("org");
  const userId = useMe().data?.user.id;
  const current = pickOrg(orgs.data ?? [], wanted, getActiveOrg(userId, "supplier"));
  useEffect(() => { if (current?.orgId) setActiveOrg(userId, "supplier", current.orgId); }, [userId, current?.orgId]);
  const can = (cap: SupplierCap) => Boolean(current?.capabilities.includes(cap));
  const select = (id: string) => { setActiveOrg(userId, "supplier", id); const p = new URLSearchParams(search.toString()); p.set("org", id); setSearch(p, { replace: true }); };
  return { orgs, current, orgId: current?.orgId, can, select, input: current ? { orgId: current.orgId } : undefined };
}

export function movementLabel(type: string, L: (ar: string, en: string) => string) {
  const m: Record<string, string> = {
    receipt: L("استلام", "Receipt"), adjustment: L("تسوية", "Adjustment"), transfer_in: L("تحويل وارد", "Transfer in"), transfer_out: L("تحويل صادر", "Transfer out"),
    reservation: L("حجز", "Reservation"), release: L("فك حجز", "Release"), shipment: L("شحن", "Shipment"), return: L("مرتجع", "Return"),
  };
  return m[type] ?? type;
}

export function returnStatusLabel(status: string, L: (ar: string, en: string) => string) {
  const m: Record<string, string> = { requested: L("بانتظار القرار", "Requested"), approved: L("موافق عليه", "Approved"), rejected: L("مرفوض", "Rejected"), received: L("تم الاستلام", "Received"), closed: L("مغلق", "Closed") };
  return m[status] ?? status;
}

export const returnTone = (s: string) => (s === "approved" || s === "received" ? "teal" : s === "rejected" ? "red" : s === "closed" ? "neutral" : "amber") as "teal" | "red" | "neutral" | "amber";

export const n4 = (v: string | number | null | undefined) => (v == null ? "—" : String(Number(v)));
