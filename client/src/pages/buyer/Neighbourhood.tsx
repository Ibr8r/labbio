import { useState } from "react";
import { Link } from "wouter";
import { Building2, Clock, LocateFixed, MapPin, Plus, ShieldCheck, Users, UsersRound } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Field, Note, PageHeader, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtRel } from "@/lib/format";
import { emirateLabel } from "./Sites";

type Point = { lat: number; lng: number };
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
  const q = trpc.groupRequest.nearby.useQuery({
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

  const dist = (d: string, km: number | null) => d === "same" ? L("في مجمّعك نفسه", "In your compound")
    : d === "lt1" ? L("على بعد أقل من 1 كم", "Less than 1 km away") : d === "lt2" ? L("على بعد أقل من 2 كم", "Less than 2 km away")
    : d === "lt5" ? L(`على بعد نحو ${Math.round(km ?? 5)} كم`, `About ${Math.round(km ?? 5)} km away`) : L("في منطقتك", "In your area");

  return (
    <div className="space-y-5" data-testid="neighbourhood-page">
      <PageHeader
        title={<span className="flex items-center gap-2"><UsersRound className="size-6 text-teal" aria-hidden />{L("حارتي", "My neighbourhood")}</span>}
        subtitle={L("انضم إلى جيرانك في طلب واحد واحصلوا على سعر أفضل؛ كل واحد يدفع حصته ويوقّع عقده.", "Join your neighbours in one request for a better price; each pays their own share and signs their own contract.")}
        actions={<Button asChild><Link href="/request?for=me&card=service"><Plus className="size-4" aria-hidden />{L("ابدأ طلباً جماعياً", "Start a group request")}</Link></Button>}
      />

      <section className="surface space-y-3 p-4 shadow-xs sm:p-5" aria-labelledby="near-where">
        <h2 id="near-where" className="font-semibold">{L("طلبات جماعية قريبة منك", "Group requests near you")}</h2>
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
      </section>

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
      <Note>{L("ترى هنا الطلبات التي اختار أصحابها عرضها للجيران فقط. ولعرض طلبك الجماعي: افتح الطلب ثم اختر «اعرضه للجيران القريبين».", "You only see requests whose organizers chose to show them. To show your group request: open it and choose «Show to nearby neighbours».")}</Note>
    </div>
  );
}
