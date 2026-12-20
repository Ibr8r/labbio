import { useI18n } from "@/i18n";
import { Note } from "@/components/app/ui";
import { ContractsList } from "@/pages/shared/Contracts";
import { CompanyHeader, useOrg } from "./_shared";

/** The selected company's agreements as the client: service contracts and local purchase orders (LPO). */
export default function CompanyContracts() {
  const { L, t } = useI18n();
  const { orgId } = useOrg();
  return <>
    <CompanyHeader title={t("nav.contractsLpo")} subtitle={L("عقود الخدمات وأوامر الشراء المحلية (LPO) الصادرة باسم المنظمة المختارة بعد الترسية.", "Service contracts and local purchase orders (LPO) issued in the selected organization’s name after award.")} />
    {orgId ? <ContractsList scope="buyer" orgId={orgId} embedded key={orgId} /> : null}
    <Note className="mt-5">{t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
  </>;
}
