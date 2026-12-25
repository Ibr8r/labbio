import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Building2, Flag, Gift, ImagePlus, MapPin, MessageCircle, Package, Plus, ShieldCheck, Store, Truck, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Field, Note, SimpleSelect, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtMoney, fmtRel } from "@/lib/format";
import { uploadFiles } from "@/lib/upload";
import { emirateLabel } from "./Sites";

type Point = { lat: number; lng: number };
export type HoodWhere = { near: Point | null; radius: 1 | 2 | 5; emirate: string; area: string; community: string };
type L = (ar: string, en: string) => string;

export const SECTIONS = ["furniture", "appliances", "ac", "electronics", "leftovers", "kids", "other"] as const;
type Section = (typeof SECTIONS)[number];
export const sectionLabel = (s: string, L: L) => ({
  furniture: L("أثاث", "Furniture"), appliances: L("أجهزة منزلية", "Appliances"), ac: L("مكيّفات", "Air conditioners"), electronics: L("إلكترونيات", "Electronics"),
  leftovers: L("باقيات المواد", "Leftover materials"), kids: L("أغراض أطفال", "Kids' things"), other: L("أخرى", "Other"),
} as Record<string, string>)[s] ?? s;
const conditionLabel = (c: string, L: L) => ({ new: L("جديد", "New"), good: L("بحالة جيدة", "Good"), used: L("مستعمل", "Used"), needs_repair: L("يحتاج إلى إصلاح", "Needs repair") } as Record<string, string>)[c] ?? c;

/** The search area as the server reads it (same as the other «حارتي» tabs). */
export const whereQuery = (w: HoodWhere) => ({ near: w.near, radiusKm: w.radius, emirateCode: w.near ? undefined : w.emirate || undefined, area: w.near ? undefined : w.area.trim() || undefined, community: w.community.trim() || undefined });
/** Where a new post is kept: the same area the person chose at the top of «حارتي». */
export const placeOf = (w: HoodWhere) => ({ near: w.near, emirateCode: w.near ? undefined : w.emirate || undefined, area: w.area.trim() || undefined, community: w.community.trim() || undefined });

/** The «move or install it» request, prefilled: an ordinary request through the smart request page. */
const moveLink = (title: string, L: L) => `/request?for=me&card=service&text=${encodeURIComponent(L(`نقل وتركيب: ${title}`, `Moving and installing: ${title}`))}`;

/**
 * «حارتي» › «سوق الحارة»: neighbours sell or give away used things and the leftovers of a job (tiles, paint…). Contact
 * through the site chat only; no names, phones or addresses. Whoever takes an item can ask for moving or installation.
 */
export function HoodMarket({ where, ready, dist }: { where: HoodWhere; ready: boolean; dist: (d: string, km: number | null) => string }) {
  const { L, locale } = useI18n();
  const [view, setView] = useState<"near" | "mine">("near");
  const [section, setSection] = useState<Section | "">("");
  const [kind, setKind] = useState<"" | "sell" | "gift">("");
  const [creating, setCreating] = useState(false);
  const [contact, setContact] = useState<{ id: string; title: string } | null>(null);
  const [report, setReport] = useState<{ id: string } | null>(null);
  const q = trpc.hoodMarket.nearby.useQuery({ ...whereQuery(where), section: section || undefined, kind: kind || undefined }, { enabled: ready && view === "near" });
  const mine = trpc.hoodMarket.mine.useQuery(undefined, { enabled: view === "mine" });
  const utils = trpc.useUtils();
  const setStatus = trpc.hoodMarket.setStatus.useMutation({ onSuccess: () => { void utils.hoodMarket.invalidate(); toast.success(L("حُفظ", "Saved")); }, onError: (e) => toast.error(errMsg(e)) });
  const reportM = trpc.hoodMarket.report.useMutation({ onSuccess: (r) => { setReport(null); toast.success(r.hidden ? L("شكراً. أُخفي الإعلان حتى يراجعه الفريق", "Thank you. The listing is hidden until the team reviews it") : L("شكراً، أُرسل البلاغ للمراجعة", "Thank you, the report was sent for review")); void utils.hoodMarket.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });

  return (
    <div className="space-y-3" data-testid="hood-market">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1" role="group" aria-label={L("العرض", "View")}>
          <Button size="sm" variant={view === "near" ? "default" : "outline"} aria-pressed={view === "near"} onClick={() => setView("near")}>{L("حولي", "Around me")}</Button>
          <Button size="sm" variant={view === "mine" ? "default" : "outline"} aria-pressed={view === "mine"} onClick={() => setView("mine")} data-testid="market-mine">{L("إعلاناتي", "My listings")}</Button>
        </div>
        <Button size="sm" onClick={() => setCreating(true)} disabled={!ready} data-testid="market-new"><Plus className="size-4" aria-hidden />{L("اعرض غرضاً", "List an item")}</Button>
      </div>

      {view === "near" && <>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={L("القسم", "Section")}>
          <Button size="sm" variant={section === "" ? "secondary" : "ghost"} aria-pressed={section === ""} onClick={() => setSection("")}>{L("الكل", "All")}</Button>
          {SECTIONS.map((s) => <Button key={s} size="sm" variant={section === s ? "secondary" : "ghost"} aria-pressed={section === s} onClick={() => setSection(s)} data-testid={`market-section-${s}`}>{sectionLabel(s, L)}</Button>)}
          <span className="mx-1 hidden h-6 w-px self-center bg-border sm:block" aria-hidden />
          <Button size="sm" variant={kind === "gift" ? "secondary" : "ghost"} aria-pressed={kind === "gift"} onClick={() => setKind(kind === "gift" ? "" : "gift")}><Gift className="size-4" aria-hidden />{L("مجاناً فقط", "Free only")}</Button>
        </div>
        {!ready ? (
          <EmptyState icon={<MapPin className="size-6" aria-hidden />} title={L("أين تسكن؟", "Where do you live?")} hint={L("اختر منطقتك في الأعلى لترى ما يعرضه جيرانك.", "Choose your area above to see what your neighbours offer.")} />
        ) : q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.length ? (
          <EmptyState icon={<Store className="size-6" aria-hidden />} title={L("لا توجد إعلانات قريبة منك الآن", "No listings near you right now")}
            hint={L("عندك أثاث أو مكيّف لا تحتاجه، أو بلاط ودهان بقي من شغلة؟ اعرضه لجيرانك.", "Have furniture or an AC you no longer need, or tiles and paint left from a job? Offer them to your neighbours.")}
            action={<Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />{L("اعرض غرضاً", "List an item")}</Button>} />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="market-list">
            {q.data.map((it) => (
              <li key={it.id} className="surface flex flex-col overflow-hidden shadow-xs" data-testid="market-item">
                <Photo src={it.photos[0]} alt={it.title} />
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag tone={it.distance === "same" ? "green" : "teal"}>{it.distance === "same" ? <Building2 className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}{dist(it.distance, it.km)}</Tag>
                    <Tag>{sectionLabel(it.section, L)}</Tag>
                    {it.status === "reserved" && <Tag tone="amber">{L("محجوز", "Reserved")}</Tag>}
                  </div>
                  <p className="font-semibold leading-snug">{it.title}</p>
                  <p className="text-lg font-bold">{it.kind === "gift" ? <span className="text-emerald-700 dark:text-emerald-400">{L("هدية مجانية", "Free gift")}</span> : fmtMoney(it.priceAed)}</p>
                  <p className="text-xs text-muted-foreground">{conditionLabel(it.condition, L)} · {[emirateLabel(it.emirateCode, L), it.area, it.communityName].filter(Boolean).join(" · ")} · {fmtRel(it.createdAt, locale)}</p>
                  {it.description && <p className="line-clamp-3 text-sm text-muted-foreground">{it.description}</p>}
                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    <Button size="sm" onClick={() => setContact({ id: it.id, title: it.title })} data-testid="market-contact"><MessageCircle className="size-4" aria-hidden />{L("راسل صاحبه", "Message the owner")}</Button>
                    <Button asChild size="sm" variant="outline"><Link href={moveLink(it.title, L)}><Truck className="size-4" aria-hidden />{L("اطلب نقلاً أو تركيباً", "Request moving or installing")}</Link></Button>
                    <Button size="icon" variant="ghost" className="ms-auto size-8" onClick={() => setReport({ id: it.id })} aria-label={L("أبلغ عن الإعلان", "Report the listing")} title={L("أبلغ عن الإعلان", "Report the listing")}><Flag className="size-4" aria-hidden /></Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>}

      {view === "mine" && (mine.isLoading ? <SkeletonRows rows={3} /> : mine.error ? <ErrorState error={mine.error} onRetry={() => void mine.refetch()} /> : !mine.data?.length ? (
        <EmptyState icon={<Package className="size-6" aria-hidden />} title={L("لم تعرض شيئاً بعد", "You have not listed anything yet")} hint={L("ما تعرضه يظهر لجيرانك القريبين فقط مدة 30 يوماً.", "What you list shows to nearby neighbours only, for 30 days.")} />
      ) : (
        <ul className="space-y-2" data-testid="market-mine-list">
          {mine.data.map((it) => (
            <li key={it.id} className="surface flex flex-wrap items-center gap-3 p-3 shadow-xs">
              <div className="size-14 shrink-0 overflow-hidden rounded-lg bg-muted">{it.photos[0] ? <img src={it.photos[0]} alt="" className="size-full object-cover" /> : <Package className="m-4 size-6 text-muted-foreground" aria-hidden />}</div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{it.title}</p>
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <MyStatus status={it.status} expired={it.expired} L={L} />
                  {it.kind === "gift" ? L("هدية", "Gift") : fmtMoney(it.priceAed)}
                  {" · "}{L(`${it.chats} محادثة`, `${it.chats} chats`)}
                  {it.status !== "removed" && !it.expired && <> · {L("ينتهي", "Ends")} {fmtRel(it.expiresAt, locale)}</>}
                </p>
                {it.removedReason && <p className="text-xs text-destructive">{it.removedReason}</p>}
              </div>
              {it.status !== "removed" && <div className="flex flex-wrap gap-1.5">
                {it.chats > 0 && <Button asChild size="sm" variant="outline"><Link href="/app/messages"><MessageCircle className="size-4" aria-hidden />{L("الرسائل", "Messages")}</Link></Button>}
                {it.status === "active" && !it.expired && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: it.id, action: "reserve" })}>{L("محجوز", "Reserved")}</Button>}
                {it.status === "reserved" && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: it.id, action: "available" })}>{L("متاح مجدداً", "Available again")}</Button>}
                {it.status !== "done" && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: it.id, action: "done" })}>{it.kind === "gift" ? L("أُهدي", "Given") : L("بيع", "Sold")}</Button>}
                {(it.expired || it.status === "done") && <Button size="sm" variant="outline" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: it.id, action: "renew" })}>{L("أعد عرضه", "List again")}</Button>}
                <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: it.id, action: "remove" })}><X className="size-4" aria-hidden />{L("احذف", "Remove")}</Button>
              </div>}
            </li>
          ))}
        </ul>
      ))}

      <Note><span className="flex items-start gap-1.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{L("لا يظهر اسمك ولا رقمك ولا عنوانك. يتواصل معك جيرانك عبر المحادثة في الموقع فقط، والمنصة لا تتسلّم أي مبالغ: اتفقا على الاستلام بينكما.", "Your name, number and address never show. Neighbours contact you through the site chat only, and the platform takes no money: agree on the hand-over between you.")}</span></Note>

      {creating && <CreateListing where={where} onClose={() => setCreating(false)} onDone={() => { setCreating(false); setView("mine"); void utils.hoodMarket.invalidate(); }} />}
      {contact && <ContactDialog item={contact} onClose={() => setContact(null)} />}
      <ReportDialog open={Boolean(report)} pending={reportM.isPending} onClose={() => setReport(null)} onSend={(reason, details) => report && reportM.mutate({ id: report.id, reason, details })} />
    </div>
  );
}

function Photo({ src, alt }: { src?: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  return <div className="aspect-[4/3] w-full bg-muted">{src && !broken ? <img src={src} alt={alt} loading="lazy" className="size-full object-cover" onError={() => setBroken(true)} /> : <div className="flex size-full items-center justify-center"><Package className="size-10 text-muted-foreground/60" aria-hidden /></div>}</div>;
}

function MyStatus({ status, expired, L }: { status: string; expired: boolean; L: L }) {
  if (status === "removed") return <Tag tone="red">{L("محذوف أو مخفي", "Removed or hidden")}</Tag>;
  if (status === "done") return <Tag tone="neutral">{L("تم", "Done")}</Tag>;
  if (expired) return <Tag tone="neutral">{L("انتهت مدته", "Expired")}</Tag>;
  if (status === "reserved") return <Tag tone="amber">{L("محجوز", "Reserved")}</Tag>;
  return <Tag tone="green">{L("معروض", "Listed")}</Tag>;
}

function CreateListing({ where, onClose, onDone }: { where: HoodWhere; onClose: () => void; onDone: () => void }) {
  const { L } = useI18n();
  const [kind, setKind] = useState<"sell" | "gift">("sell");
  const [section, setSection] = useState<Section>("furniture");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [condition, setCondition] = useState<"new" | "good" | "used" | "needs_repair">("used");
  const [photos, setPhotos] = useState<Array<{ key: string; preview: string }>>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const create = trpc.hoodMarket.create.useMutation({ onSuccess: () => { toast.success(L("عُرض غرضك لجيرانك", "Your item is listed for your neighbours")); onDone(); }, onError: (e) => toast.error(errMsg(e)) });
  const addPhotos = async (files: FileList | null) => {
    const list = Array.from(files ?? []).slice(0, 4 - photos.length);
    if (!list.length) return;
    setUploading(true);
    try {
      const up = await uploadFiles(list, { context: "hood_photo" });
      setPhotos((p) => [...p, ...up.map((u, i) => ({ key: u.id, preview: URL.createObjectURL(list[i]) }))].slice(0, 4));
    } catch (e) { toast.error(errMsg(e)); } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  };
  const priceN = Number(price);
  const valid = title.trim().length >= 3 && (kind === "gift" || priceN >= 1);
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !create.isPending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{L("اعرض غرضاً لجيرانك", "List an item for your neighbours")}</DialogTitle>
          <DialogDescription>{L("يظهر لجيرانك القريبين فقط مدة 30 يوماً، دون اسمك أو رقمك أو عنوانك.", "Shows to nearby neighbours only, for 30 days, without your name, number or address.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2" role="group" aria-label={L("النوع", "Type")}>
            <Button type="button" variant={kind === "sell" ? "default" : "outline"} aria-pressed={kind === "sell"} onClick={() => setKind("sell")}><Store className="size-4" aria-hidden />{L("للبيع", "For sale")}</Button>
            <Button type="button" variant={kind === "gift" ? "default" : "outline"} aria-pressed={kind === "gift"} onClick={() => setKind("gift")} data-testid="market-kind-gift"><Gift className="size-4" aria-hidden />{L("هدية مجانية", "Free gift")}</Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={L("القسم", "Section")}><SimpleSelect value={section} onChange={(v) => setSection(v as Section)} ariaLabel={L("القسم", "Section")} options={SECTIONS.map((s) => ({ value: s, label: sectionLabel(s, L) }))} /></Field>
            <Field label={L("الحالة", "Condition")}><SimpleSelect value={condition} onChange={(v) => setCondition(v as typeof condition)} ariaLabel={L("الحالة", "Condition")} options={(["new", "good", "used", "needs_repair"] as const).map((c) => ({ value: c, label: conditionLabel(c, L) }))} /></Field>
          </div>
          {section === "leftovers" && <p className="rounded-lg bg-muted p-2 text-xs text-muted-foreground">{L("مثل: بلاط أو سيراميك زائد، علب دهان، أسلاك، أدوات صحية لم تُستعمل. اذكر الكمية والمقاس أو اللون.", "For example: spare tiles, paint tins, cables, unused fittings. Mention the quantity and the size or colour.")}</p>}
          <Field label={L("ماذا تعرض؟", "What are you offering?")} htmlFor="ml-title"><Input id="ml-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={section === "leftovers" ? L("مثل: 12 متر بلاط رمادي 60×60", "e.g. 12 m² grey tiles 60×60") : L("مثل: كنبة ثلاثية رمادية", "e.g. Grey three-seat sofa")} data-testid="ml-title" /></Field>
          <Field label={L("وصف (اختياري)", "Description (optional)")} htmlFor="ml-desc"><Textarea id="ml-desc" value={description} maxLength={1500} rows={3} onChange={(e) => setDescription(e.target.value)} /></Field>
          {kind === "sell" && <Field label={L("السعر المطلوب (درهم)", "Asking price (AED)")} htmlFor="ml-price"><Input id="ml-price" type="number" inputMode="decimal" min={1} value={price} onChange={(e) => setPrice(e.target.value)} className="max-w-40" data-testid="ml-price" /></Field>}
          <div className="space-y-1.5">
            <p className="text-sm font-medium">{L("صور (حتى 4)", "Photos (up to 4)")}</p>
            <div className="flex flex-wrap gap-2">
              {photos.map((p, i) => <div key={p.key} className="relative size-20 overflow-hidden rounded-lg border"><img src={p.preview} alt="" className="size-full object-cover" /><button type="button" className="absolute end-1 top-1 rounded-full bg-background/90 p-0.5" onClick={() => setPhotos((x) => x.filter((_, j) => j !== i))} aria-label={L("احذف الصورة", "Remove photo")}><X className="size-3.5" aria-hidden /></button></div>)}
              {photos.length < 4 && <Button type="button" variant="outline" className="size-20 flex-col gap-1 text-xs" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? <Spinner /> : <ImagePlus className="size-5" aria-hidden />}{L("أضف", "Add")}</Button>}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void addPhotos(e.target.files)} />
          </div>
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><MapPin className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{where.near ? L("مكانه: موقعك التقريبي (نحو 100 متر)", "Where: your approximate location (about 100 m)") : L(`مكانه: ${[emirateLabel(where.emirate, L), where.area].filter(Boolean).join(" · ")}`, `Where: ${[emirateLabel(where.emirate, L), where.area].filter(Boolean).join(" · ")}`)}{where.community.trim() ? ` · ${where.community.trim()}` : ""}</p>
          <p className="text-xs text-muted-foreground">{L("لا تكتب رقم هاتف أو بريداً أو رابطاً: يُرفض الإعلان، والتواصل عبر المحادثة فقط.", "Do not write a phone number, email or link: the listing is refused, and contact is through the chat only.")}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>{L("إلغاء", "Cancel")}</Button>
          <Button disabled={!valid || create.isPending || uploading} onClick={() => create.mutate({ kind, section, title: title.trim(), description: description.trim() || undefined, priceAed: kind === "sell" ? priceN : undefined, condition, photoKeys: photos.map((p) => p.key), place: placeOf(where) })} data-testid="ml-submit">
            {create.isPending && <Spinner />}{L("اعرضه", "List it")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ContactDialog({ item, onClose }: { item: { id: string; title: string }; onClose: () => void }) {
  const { L } = useI18n();
  const [, navigate] = useLocation();
  const [body, setBody] = useState(() => L(`مرحباً، هل «${item.title}» ما زال متاحاً؟`, `Hello, is «${item.title}» still available?`));
  const send = trpc.hoodMarket.contact.useMutation({
    onSuccess: (r) => { if (r.blocked) toast.warning(L("حُذفت بيانات التواصل من رسالتك: التواصل عبر المحادثة فقط", "Contact details were removed from your message: contact is through the chat only")); navigate(`/app/messages/${r.conversationId}`); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !send.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{L("راسل صاحب الغرض", "Message the owner")}</DialogTitle><DialogDescription>{L("محادثة خاصة بينكما في الموقع. لا يظهر رقمك ولا عنوانك.", "A private chat between you on the site. Your number and address never show.")}</DialogDescription></DialogHeader>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={1000} aria-label={L("الرسالة", "Message")} data-testid="market-contact-body" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={send.isPending}>{L("إلغاء", "Cancel")}</Button>
          <Button disabled={!body.trim() || send.isPending} onClick={() => send.mutate({ id: item.id, body: body.trim() })} data-testid="market-contact-send">{send.isPending && <Spinner />}{L("أرسل", "Send")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Report a «حارتي» post: a reason and optional details; three different neighbours hide it until staff review it. */
export function ReportDialog({ open, pending, onClose, onSend }: { open: boolean; pending: boolean; onClose: () => void; onSend: (reason: string, details?: string) => void }) {
  const { L } = useI18n();
  const reasons = [
    ["scam", L("احتيال أو خداع", "Scam or deception")], ["inappropriate", L("محتوى غير لائق", "Inappropriate content")], ["spam", L("إعلان تجاري أو مكرر", "Commercial or repeated post")],
    ["contact", L("فيه بيانات تواصل", "Contains contact details")], ["other", L("سبب آخر", "Other reason")],
  ] as const;
  const [reason, setReason] = useState<string>("scam");
  const [details, setDetails] = useState("");
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !pending) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{L("أبلغ عن إساءة", "Report abuse")}</DialogTitle><DialogDescription>{L("يراجع فريق المنصة البلاغ. لا يعرف صاحب المنشور من أبلغ.", "The platform team reviews the report. The author does not learn who reported it.")}</DialogDescription></DialogHeader>
        <Field label={L("السبب", "Reason")}><SimpleSelect value={reason} onChange={setReason} ariaLabel={L("السبب", "Reason")} options={reasons.map(([v, l]) => ({ value: v, label: l }))} /></Field>
        <Field label={L("تفاصيل (اختياري)", "Details (optional)")} htmlFor="hood-report-details"><Textarea id="hood-report-details" value={details} onChange={(e) => setDetails(e.target.value)} rows={2} maxLength={1000} /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>{L("إلغاء", "Cancel")}</Button>
          <Button variant="destructive" disabled={pending} onClick={() => onSend(reasons.find((r) => r[0] === reason)![1], details.trim() || undefined)} data-testid="hood-report-send">{pending && <Spinner />}{L("أرسل البلاغ", "Send report")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
