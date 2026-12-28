import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { Briefcase, CalendarDays, CheckCircle2, MapPin, ShieldCheck, Star } from "lucide-react";
import { EMIRATE_PLACES, servicePagePath } from "@shared/places";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { EmptyState, ErrorState, Note, Num, PageSkeleton, Tag } from "@/components/app/ui";
import { ResponseSpeed } from "@/components/app/ResponseSpeed";
import { RequestCta } from "./_shared";

/** Opt-in public page of a verified provider. No contact details: requests and offers go through the platform. */
export default function ProviderPublic() {
  const { id = "" } = useParams<{ id: string }>();
  const { t, L, locale } = useI18n();
  const valid = /^[0-9A-Za-z]{26}$/.test(id);
  const q = trpc.providerPage.get.useQuery({ id }, { enabled: valid, retry: false });
  const p = q.data;
  const name = p ? (locale === "ar" ? p.nameAr : p.nameEn) : "";
  useEffect(() => {
    if (p) document.title = `${name} | LabiBid`;
  }, [p, name]);
  if (!valid || (!q.isLoading && !q.isError && !p)) return <div className="container py-12"><EmptyState title={t("e.notFoundTitle")} hint={L("هذه الصفحة غير منشورة أو لم تعد متاحة.", "This page is not published or no longer available.")} action={<Link href="/categories" className="text-sm font-medium text-teal hover:underline">{L("تصفّح الخدمات", "Browse services")}</Link>} /></div>;
  if (q.isLoading) return <div className="container py-10"><PageSkeleton /></div>;
  if (q.isError) return <div className="container py-10"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  if (!p) return null;
  const about = locale === "ar" ? p.aboutAr || p.aboutEn : p.aboutEn || p.aboutAr;
  const emirates = p.emirates.map((code) => EMIRATE_PLACES.find((e) => e.code === code)).filter((e): e is (typeof EMIRATE_PLACES)[number] => !!e);
  const primary = p.services[0];
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("");
  return <div className="container max-w-5xl space-y-6 py-8 sm:py-10" data-testid="provider-public">
    <header className="surface flex flex-col gap-5 p-5 sm:flex-row sm:items-start sm:p-7">
      <span aria-hidden className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-2xl bg-teal/10 text-xl font-bold text-teal-700 dark:text-teal-300">{p.image ? <img src={p.image} alt="" className="size-full object-cover" data-testid="provider-public-image" /> : initials}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{name}</h1>
          <Tag tone="teal"><ShieldCheck className="size-3.5" aria-hidden />{L("مزود موثّق", "Verified provider")}</Tag>
        </div>
        {p.headline && <p className="text-muted-foreground">{p.headline}</p>}
        <p className="text-sm"><ResponseSpeed speed={p.response} className="text-muted-foreground" /></p>
      </div>
      <div className="sm:w-64"><RequestCta categoryId={primary?.id} label={L("اطلب عروض أسعار لهذه الخدمة", "Get quotes for this service")} /></div>
    </header>

    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="provider-facts">
      <Fact icon={<CheckCircle2 className="size-4" aria-hidden />} label={L("مشاريع مكتملة على لبيبد", "Projects completed on LabiBid")}><Num>{p.completedCount}</Num></Fact>
      <Fact icon={<Star className="size-4" aria-hidden />} label={t("r.rating")}>{p.rating != null ? <><Num>{p.rating}</Num> / 5 <span className="text-xs font-normal text-muted-foreground">(<Num>{p.reviewCount}</Num>)</span></> : <span className="text-sm font-normal text-muted-foreground">{t("r.noReviews")}</span>}</Fact>
      <Fact icon={<Briefcase className="size-4" aria-hidden />} label={L("سنوات الخبرة", "Years of experience")}>{p.experienceYears > 0 ? <Num>{p.experienceYears}</Num> : "—"}</Fact>
      <Fact icon={<CalendarDays className="size-4" aria-hidden />} label={L("على لبيبد منذ", "On LabiBid since")}><Num>{p.memberSince}</Num></Fact>
    </dl>

    {about && <section className="surface p-5 sm:p-6"><h2 className="text-lg font-semibold">{L("نبذة", "About")}</h2><p className="mt-2 whitespace-pre-line leading-relaxed text-muted-foreground">{about}</p></section>}

    <div className="grid gap-6 md:grid-cols-2">
      <section className="surface p-5 sm:p-6" data-testid="provider-services">
        <h2 className="text-lg font-semibold">{L("الخدمات", "Services")}</h2>
        {p.services.length ? <ul className="mt-3 flex flex-wrap gap-2">{p.services.map((c) => <li key={c.id}><Link href={servicePagePath(c.slug)} className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-sm hover:border-teal hover:text-teal">{locale === "ar" ? c.nameAr : c.nameEn}{c.isPrimary && <span className="text-xs text-teal">· {L("رئيسية", "main")}</span>}</Link></li>)}</ul> : <p className="mt-2 text-sm text-muted-foreground">—</p>}
      </section>
      <section className="surface p-5 sm:p-6" data-testid="provider-areas">
        <h2 className="text-lg font-semibold">{L("مناطق الخدمة", "Service areas")}</h2>
        {emirates.length ? <ul className="mt-3 flex flex-wrap gap-2">{emirates.map((e) => <li key={e.code} className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-sm">{primary ? <Link href={servicePagePath(primary.slug, e.slug)} className="inline-flex items-center gap-1 hover:text-teal"><MapPin className="size-3.5" aria-hidden />{locale === "ar" ? e.ar : e.en}</Link> : <><MapPin className="size-3.5" aria-hidden />{locale === "ar" ? e.ar : e.en}</>}</li>)}</ul> : <p className="mt-2 text-sm text-muted-foreground">—</p>}
      </section>
    </div>

    {p.portfolio.length > 0 && <section className="surface p-5 sm:p-6"><h2 className="text-lg font-semibold">{L("من أعماله", "Selected work")}</h2><ul className="mt-3 grid gap-3 sm:grid-cols-2">{p.portfolio.map((w) => <li key={w.id} className="rounded-xl border border-border p-3"><p className="font-medium">{w.title}</p>{w.summary && <p className="mt-1 text-sm text-muted-foreground">{w.summary}</p>}</li>)}</ul></section>}

    <Note tone="privacy">{L("التواصل والطلبات تتم عبر لبيبد: انشر طلبك، تصل العروض من المزودين المطابقين بأسماء مستعارة، وتُكشف الهوية بعد الترسية. لا تعرض هذه الصفحة بيانات تواصل.", "Contact and requests go through LabiBid: post your request, offers arrive from matching providers under aliases, and identities are revealed after award. This page shows no contact details.")}</Note>
  </div>;
}

function Fact({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return <div className="surface p-4"><dt className="flex items-center gap-1.5 text-xs text-muted-foreground">{icon}{label}</dt><dd className="mt-1.5 text-xl font-bold">{children}</dd></div>;
}
