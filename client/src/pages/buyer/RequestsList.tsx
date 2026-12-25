import { JoinedGroups } from "./GroupRequest";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/app/ui";
import { RequestsBoard } from "./RequestsBoard";

export default function RequestsList() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  // the personal account lists personal requests only; an old "?org=" link opens that company's own list
  const [orgId] = useState(() => new URLSearchParams(window.location.search).get("org") ?? "");
  const memberships = (me.data?.memberships ?? []).filter((m) => m.type === "buyer_company");
  const validOrg = memberships.some((m) => m.orgId === orgId) ? orgId : "";
  useEffect(() => { if (validOrg) nav(`/company/requests?org=${validOrg}`, { replace: true }); }, [validOrg, nav]);
  return <>
    <PageHeader title={t("nav.requests")} subtitle={L("طلباتك من المسودة إلى المقارنة والترسية والتنفيذ.", "Your requests from draft through comparison, award and delivery.")} actions={<Button asChild><Link href="/request?for=me"><Plus className="size-4" aria-hidden />{L("طلب شخصي جديد", "New personal request")}</Link></Button>} />
    <div className="mb-4"><JoinedGroups /></div>
    <RequestsBoard base="/app" exportName={L("طلباتي", "my-requests")} />
  </>;
}
