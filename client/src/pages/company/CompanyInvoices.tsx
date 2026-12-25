import { Link } from "wouter";
import { FileText } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, Section } from "@/components/app/ui";
import { InvoicesList } from "@/pages/shared/Billing";
import { CompanyHeader, orgCan, useOrg } from "./_shared";

/** The selected company's invoices as the buyer, in the shared «My requests»-style list (tabs, search, filter, cards or table). */
export default function CompanyInvoices() {
  const { L, t } = useI18n();
  const { orgId, role } = useOrg();
  const canView = orgCan(role, "invoice");
  return <>
    <CompanyHeader title={t("nav.invoices")} subtitle={L("تابع فواتير الشركة المختارة وحالة الدفع المؤكّد من الطرف الآخر.", "Track the selected organization’s invoices and payments confirmed by the other party.")} actions={<Button variant="outline" asChild><Link href="/app/invoices"><FileText className="size-4" aria-hidden />{L("الفواتير في مساحة المشتري", "Invoices in buyer workspace")}</Link></Button>} />
    {!canView ? <Section><ErrorState title={L("لا تملك صلاحية عرض الفواتير", "Invoice-viewing permission required")} className="border-dashed" /><p className="mt-3 text-center text-sm text-muted-foreground">{L("يمكن لمالك الشركة أو مديرها أو مسؤول المشتريات أو المالية عرض الفواتير حسب صلاحيات الحساب.", "Owners, managers, procurement users and finance can view invoices, according to the platform’s permissions.")}</p></Section>
      : orgId ? <InvoicesList scope="buyer" account={`company:${orgId}`} embedded key={orgId} /> : null}
    <Note className="mt-5">{t("m.noFunds")} {t("m.noTaxInvoice")} {t("flags.free")}</Note>
    <Note className="mt-3">{L("تُصدر شركتك كمزود فواتيرها الخاصة من مساحة المزود. هذه الصفحة تعرض فواتير الشركة بصفتها مشترية، وليست فواتير صادرة منها.", "Your organization issues its own provider invoices in the provider workspace. This page shows invoices where it is the buyer, not invoices issued by it.")}</Note>
  </>;
}
