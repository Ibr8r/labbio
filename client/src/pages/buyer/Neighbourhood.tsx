import { useState } from "react";
import { Link } from "wouter";
import { BadgePercent, Building, Building2, Clock, LocateFixed, MapPin, MessageSquareText, Pencil, Plus, ShieldCheck, Store, Sun, Users, UsersRound, X } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Field, Note, PageHeader, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtRel } from "@/lib/format";
import { emirateLabel } from "./Sites";
import { HoodOffers } from "./HoodOffers";
import { BuildingTab } from "./BuildingTab";
import { HoodMarket } from "./HoodMarket";
import { HoodAsk } from "./HoodAsk";

type Point = { lat: number; lng: number };
type HoodTab = "groups" | "offers" | "market" | "ask" | "building" | "campaigns";
const TABS: HoodTab[] = ["groups", "offers", "market", "ask", "building", "campaigns"];
const KEY = "labbio.nearby.v1";
/** The last search is remembered on this device only (rounded point, never sent anywhere else). */
const loadPrefs = (): { near: Point | null; emirate: string; area: string; community: string; radius: 1 | 2 | 5 } => {
  try { return { near: null, emirate: "", area: "", community: "", radius: 2, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return { near: null, emirate: "", area: "", community: "", radius: 2 }; }
};

/**
 * «حارتي»: what is happening around the person. First part: open group requests near them, which organizers chose to
 * show. The person's location is taken from the browser only when they press the button, rounded to about 100 m; the
 * list shows an approximate distance or «in your compound», never an address or a name.
 */
export default function Neighbourhood() {
  const { L, locale } = useI18n();
  const [prefs, setPrefs] = useState(loadPrefs);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const save = (p: typeof prefs) => { setPrefs(p); try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode */ } };
  const ready = Boolean(prefs.near || prefs.emirate || prefs.community.trim());
  const [service, setService] = useState<{ id: string; name: string } | null>(null);
  // one place for everything in «حارتي»: a tab per part, remembered in the link (?tab=)
  const [tab, setTabState] = useState<HoodTab>(() => { const t = new URLSearchParams(window.location.search).get("tab") as HoodTab | null; return t && TABS.includes(t) ? t : "groups"; });
  const setTab = (t: HoodTab) => { setTabState(t); const u = new URL(window.location.href); u.searchParams.set("tab", t); window.history.replaceState(null, "", u); };
  const [editArea, setEditArea] = useState(false);
  // a building invitation link: /app/neighbourhood?tab=building&join=CODE
  const [joinCode, setJoinCode] = useState<string | null>(() => new URLSearchParams(window.location.search).get("join"));
  const campaigns = trpc.campaign.active.useQuery(prefs.emirate ? { emirateCode: prefs.emirate } : undefined, { staleTime: 5 * 60_000 });
  const q = trpc.groupRequest.nearby.useQuery({ categoryId: service?.id,
    near: prefs.near, radiusKm: prefs.radius, emirateCode: prefs.near ? undefined : prefs.emirate || undefined,
    area: prefs.near ? undefined : prefs.area.trim() || undefined, community: prefs.community.trim() || undefined,
  }, { enabled: ready });

  const locate = () => {
    if (!navigator.geolocation) { setGeoError(L("متصفحك لا يدعم تحديد الموقع. اختر الإمارة والمنطقة بدلاً من ذلك.", "Your browser cannot share a location. Choose the emirate and area instead.")); return; }
    setLocating(true); setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); save({ ...prefs, near: { lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 } }); },
      () => { setLocating(false); setGeoError(L("لم نحصل على موقعك. اسمح بالوصول إلى الموقع، أو اختر الإمارة والمنطقة.", "We could not get your location. Allow location access, or choose the emirate and area.")); },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  };

  const areaLabel = prefs.near ? L(`موقعي التقريبي · ضمن ${prefs.radius} كم`, `My approximate location · within ${prefs.radius} km`)
    : [emirateLabel(prefs.emirate, L), prefs.area.trim()].filter(Boolean).join(" · ");
  const areaSummary = [areaLabel, prefs.community.trim()].filter(Boolean).join(" · ");
  const showAreaForm = !ready || editArea;

  const dist = (d: string, km: number | null) => d === "same" ? L("في مجمّعك نفسه", "In your compound")
    : d === "lt1" ? L("على بعد أقل من 1 كم", "Less than 1 km away") : d === "lt2" ? L("على بعد أقل من 2 كم", "Less than 2 km away")
    : d === "lt5" ? L(`على بعد نحو ${Math.round(km ?? 5)} كم`, `About ${Math.round(km ?? 5)} km away`) : L("في منطقتك", "In your area");

  return (
    <div className="space-y-5" data-testid="neighbourhood-page">
      <PageHeader
        title={<span className="flex items-center gap-2"><UsersRound className="size-6 text-teal" aria-hidden />{L("حارتي", "My neighbourhood")}</span>}
        subtitle={L("ما يجري حولك في مكان واحد: طلبات جماعية مع جيرانك، وعروض المزوّدين القادمين إلى حارتك بخصم، وسوق الحارة، وأسئلة الجيران، وطلبات بنايتك، وحملات الموسم.", "What is happening around you, in one place: group requests with your neighbours, discounted offers from providers coming to your neighbourhood, the neighbourhood market, neighbours' questions, your building's requests, and seasonal campaigns.")}
        actions={<Button asChild><Link href="/request?for=me&card=service"><Plus className="size-4" aria-hidden />{L("ابدأ طلباً جماعياً", "Start a group request")}</Link></Button>}
      />

      {tab === "building" ? null : !showAreaForm ? (
        <section className="surface flex flex-wrap items-center justify-between gap-2 px-4 py-3 shadow-xs" data-testid="near-area-summary">
          <p className="flex min-w-0 items-center gap-2 text-sm"><MapPin className="size-4 shrink-0 text-teal" aria-hidden /><span className="text-muted-foreground">{L("منطقتي:", "My area:")}</span><span className="truncate font-medium">{areaSummary}</span></p>
          <Button size="sm" variant="ghost" onClick={() => setEditArea(true)}><Pencil className="size-4" aria-hidden />{L("تغيير", "Change")}</Button>
        </section>
      ) : (
      <section className="surface space-y-3 p-4 shadow-xs sm:p-5" aria-labelledby="near-where">
        <h2 id="near-where" className="font-semibold">{L("أين تسكن؟", "Where do you live?")}</h2>
        <div className="flex flex-wrap items-end gap-2">
          <Button type="button" variant={prefs.near ? "secondary" : "default"} onClick={locate} disabled={locating} data-testid="near-locate">
            {locating ? <Spinner /> : <LocateFixed className="size-4" aria-hidden />}{prefs.near ? L("حدّث موقعي التقريبي", "Refresh my approximate location") : L("استخدم موقعي التقريبي", "Use my approximate location")}
          </Button>
          {prefs.near && <>
            <div className="flex gap-1" role="group" aria-label={L("المسافة", "Distance")}>
              {([1, 2, 5] as const).map((r) => <Button key={r} type="button" size="sm" variant={prefs.radius === r ? "default" : "outline"} onClick={() => save({ ...prefs, radius: r })} aria-pressed={prefs.radius === r}>{L(`${r} كم`, `${r} km`)}</Button>)}
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={() => save({ ...prefs, near: null })}>{L("ابحث بالمنطقة بدلاً من ذلك", "Search by area instead")}</Button>
          </>}
        </div>
        {!prefs.near && (
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label={L("الإمارة", "Emirate")} htmlFor="near-emirate">
              <select id="near-emirate" value={prefs.emirate} onChange={(e) => save({ ...prefs, emirate: e.target.value })} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm">
                <option value="">{L("اختر", "Choose")}</option>
                {EMIRATE_PLACES.map((e) => <option key={e.code} value={e.code}>{L(e.ar, e.en)}</option>)}
              </select>
            </Field>
            <Field label={L("المنطقة (اختياري)", "Area (optional)")} htmlFor="near-area"><Input id="near-area" value={prefs.area} onChange={(e) => save({ ...prefs, area: e.target.value })} placeholder={L("مثل: البرشاء", "e.g. Al Barsha")} /></Field>
            <Field label={L("اسم البناية أو المجمّع (اختياري)", "Building or compound (optional)")} htmlFor="near-community"><Input id="near-community" value={prefs.community} onChange={(e) => save({ ...prefs, community: e.target.value })} /></Field>
          </div>
        )}
        {prefs.near && <Field label={L("اسم البناية أو المجمّع (اختياري) — لترى طلبات مجمّعك أولاً", "Building or compound (optional) — to see your compound first")} htmlFor="near-community2"><Input id="near-community2" value={prefs.community} onChange={(e) => save({ ...prefs, community: e.target.value })} className="max-w-sm" /></Field>}
        {geoError && <p className="text-sm text-destructive" role="alert">{geoError}</p>}
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{L("نستخدم موقعاً تقريبياً (نحو 100 متر) للبحث فقط، ولا نعرض عنوان أحد ولا اسمه.", "We use an approximate location (about 100 m) for the search only, and never show anyone's address or name.")}</p>
        {ready && editArea && <Button size="sm" onClick={() => setEditArea(false)}>{L("تم", "Done")}</Button>}
      </section>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(v as HoodTab)}>
        <TabsList className="max-w-full overflow-x-auto">
          <TabsTrigger value="groups" data-testid="hood-tab-groups"><Users className="size-4" aria-hidden /><span className="sm:hidden">{L("الطلبات", "Requests")}</span><span className="hidden sm:inline">{L("طلبات الجيران", "Neighbours' requests")}</span></TabsTrigger>
          <TabsTrigger value="offers" data-testid="hood-tab-offers"><BadgePercent className="size-4" aria-hidden /><span className="sm:hidden">{L("العروض", "Offers")}</span><span className="hidden sm:inline">{L("عروض المزوّدين", "Provider offers")}</span></TabsTrigger>
          <TabsTrigger value="market" data-testid="hood-tab-market"><Store className="size-4" aria-hidden /><span className="sm:hidden">{L("السوق", "Market")}</span><span className="hidden sm:inline">{L("سوق الحارة", "Neighbourhood market")}</span></TabsTrigger>
          <TabsTrigger value="ask" data-testid="hood-tab-ask"><MessageSquareText className="size-4" aria-hidden /><span className="sm:hidden">{L("اسأل", "Ask")}</span><span className="hidden sm:inline">{L("اسأل جيرانك", "Ask your neighbours")}</span></TabsTrigger>
          <TabsTrigger value="building" data-testid="hood-tab-building"><Building className="size-4" aria-hidden /><span className="sm:hidden">{L("بنايتي", "Building")}</span><span className="hidden sm:inline">{L("بنايتي", "My building")}</span></TabsTrigger>
          <TabsTrigger value="campaigns" data-testid="hood-tab-campaigns"><Sun className="size-4" aria-hidden /><span className="sm:hidden">{L("الحملات", "Campaigns")}</span><span className="hidden sm:inline">{L("حملات الموسم", "Seasonal campaigns")}</span>{(campaigns.data?.length ?? 0) > 0 && <span className="ms-1 rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">{campaigns.data!.length}</span>}</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab === "building" ? (
        <BuildingTab joinCode={joinCode} onJoined={() => { setJoinCode(null); const u = new URL(window.location.href); u.searchParams.delete("join"); window.history.replaceState(null, "", u); }} />
      ) : tab === "offers" ? (
        <HoodOffers where={{ near: prefs.near, radius: prefs.radius, emirate: prefs.emirate, area: prefs.area, community: prefs.community }} ready={ready} dist={dist} />
      ) : tab === "market" ? (
        <HoodMarket where={{ near: prefs.near, radius: prefs.radius, emirate: prefs.emirate, area: prefs.area, community: prefs.community }} ready={ready} dist={dist} />
      ) : tab === "ask" ? (
        <HoodAsk where={{ near: prefs.near, radius: prefs.radius, emirate: prefs.emirate, area: prefs.area, community: prefs.community }} ready={ready} dist={dist} />
      ) : tab === "campaigns" ? (
        <div className="space-y-3" data-testid="hood-campaigns">
          {campaigns.isLoading ? <SkeletonRows rows={2} /> : !(campaigns.data ?? []).length ? (
            <EmptyState icon={<Sun className="size-6" aria-hidden />} title={L("لا توجد حملات في منطقتك الآن", "No campaigns in your area right now")} hint={L("حين تبدأ حملة موسمية، مثل تنظيف المكيفات قبل الصيف، تظهر هنا.", "When a seasonal campaign starts, like AC cleaning before summer, it shows here.")} />
          ) : null}
          {(campaigns.data ?? []).map((c) => {
            const name = c.category ? (locale === "ar" ? c.category.nameAr : c.category.nameEn) : null;
            return <section key={c.id} className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/30" data-testid="campaign-banner">
              <p className="flex items-center gap-2 font-semibold"><Sun className="size-5 text-amber-600" aria-hidden />{locale === "ar" ? c.titleAr : c.titleEn}</p>
              {(locale === "ar" ? c.bodyAr : c.bodyEn) && <p className="mt-1 text-sm text-muted-foreground">{locale === "ar" ? c.bodyAr : c.bodyEn}</p>}
              <p className="mt-1 text-xs text-muted-foreground">{L("حتى", "Until")} {fmtRel(c.endsAt, locale)}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button asChild size="sm"><Link href={`/request?for=me&card=service${c.category ? `&cat=${c.category.id}` : ""}`}><Plus className="size-4" aria-hidden />{L("ابدأ طلباً جماعياً", "Start a group request")}</Link></Button>
                {c.category && name && <Button size="sm" variant="outline" onClick={() => { setService({ id: c.category!.id, name }); setTab("groups"); }} data-testid="campaign-filter">{L(`الطلبات القريبة في «${name}»`, `Nearby requests in «${name}»`)}</Button>}
              </div>
            </section>;
          })}
        </div>
      ) : <>
      {service && <p className="flex items-center gap-2 text-sm" data-testid="hood-service-filter"><Tag tone="teal">{service.name}</Tag><Button type="button" size="sm" variant="ghost" onClick={() => setService(null)}><X className="size-4" aria-hidden />{L("كل الخدمات", "All services")}</Button></p>}
      {!ready ? (
        <EmptyState icon={<MapPin className="size-6" aria-hidden />} title={L("أين تسكن؟", "Where do you live?")} hint={L("استخدم موقعك التقريبي أو اختر الإمارة لترى الطلبات الجماعية حولك.", "Use your approximate location or choose the emirate to see group requests around you.")} />
      ) : q.isLoading ? <SkeletonRows rows={4} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={<Users className="size-6" aria-hidden />} title={L("لا توجد طلبات جماعية مفتوحة قريبة منك الآن", "No open group requests near you right now")}
          hint={L("كن أول من يبدأ: أنشئ طلبك، وافتحه للجيران، واعرضه لمن حولك.", "Be the first: create your request, open it to neighbours and show it to those around you.")}
          action={<Button asChild><Link href="/request?for=me&card=service"><Plus className="size-4" aria-hidden />{L("ابدأ طلباً جماعياً", "Start a group request")}</Link></Button>} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" data-testid="near-list">
          {q.data.map((g) => (
            <li key={g.code} className="surface flex flex-col gap-2 p-4 shadow-xs" data-testid="near-item">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={g.distance === "same" ? "green" : "teal"}>{g.distance === "same" ? <Building2 className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}{dist(g.distance, g.km)}</Tag>
                {g.category && <Tag>{locale === "ar" ? g.category.nameAr : g.category.nameEn}</Tag>}
              </div>
              <p className="font-semibold leading-snug">{g.title}</p>
              <p className="text-xs text-muted-foreground">{[emirateLabel(g.emirateCode, L), g.area, g.communityName].filter(Boolean).join(" · ")}</p>
              <p className="flex flex-wrap items-center gap-3 text-sm">
                <span className="flex items-center gap-1"><Users className="size-4 text-teal" aria-hidden />{L(`${g.members} جيران · ${g.totalUnits} ${g.unit ?? "وحدة"}`, `${g.members} neighbours · ${g.totalUnits} ${g.unit ?? "units"}`)}</span>
                {g.closesAt && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Clock className="size-3.5" aria-hidden />{g.status === "draft" ? L("يُنشر", "Publishes") : L("يغلق", "Closes")} {fmtRel(g.closesAt, locale)}</span>}
              </p>
              <div className="mt-auto pt-1">
                <Button asChild size="sm" variant={g.joined ? "outline" : "default"}><Link href={`/group/${g.code}`}>{g.joined ? L("انضممتَ — عرض", "Joined — view") : L("انضم بوحداتك", "Join with your units")}</Link></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      </>}
      {tab === "groups" && <Note>{L("ترى هنا الطلبات التي اختار أصحابها عرضها للجيران فقط. ولعرض طلبك الجماعي: افتح الطلب ثم اختر «اعرضه للجيران القريبين».", "You only see requests whose organizers chose to show them. To show your group request: open it and choose «Show to nearby neighbours».")}</Note>}
    </div>
  );
}
