import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Building, Copy, Crown, LogOut, MessageSquare, Plus, Share2, UserMinus, Users } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, EmptyState, ErrorState, Field, Note, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtRel } from "@/lib/format";
import { emirateLabel } from "./Sites";

const joinLink = (code: string) => `${window.location.origin}/app/neighbourhood?tab=building&join=${code}`;

/**
 * «حارتي» › «بنايتي»: the building account. The manager (owners' committee or building manager) creates the building,
 * invites residents with a link and shares requests with them; residents follow the requests, join the group ones and
 * write notes under them.
 */
export function BuildingTab({ joinCode, onJoined }: { joinCode: string | null; onJoined: () => void }) {
  const { L } = useI18n();
  const mine = trpc.building.mine.useQuery();
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = mine.data ?? [];
  const current = list.find((b) => b.id === picked) ?? list[0] ?? null;

  if (mine.isLoading) return <SkeletonRows rows={3} />;
  if (mine.error) return <ErrorState error={mine.error} onRetry={() => void mine.refetch()} />;
  return (
    <div className="space-y-4" data-testid="hood-building">
      {joinCode && <JoinCard code={joinCode} onJoined={(id) => { setPicked(id); onJoined(); }} />}
      {list.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={L("بناياتي", "My buildings")}>
          {list.map((b) => <Button key={b.id} size="sm" variant={current?.id === b.id ? "default" : "outline"} onClick={() => setPicked(b.id)}>{b.name}</Button>)}
        </div>
      )}
      {creating ? <CreateForm onClose={(id) => { setCreating(false); if (id) setPicked(id); }} />
        : !current ? (
          !joinCode && <EmptyState icon={<Building className="size-6" aria-hidden />} title={L("لا تتابع أي بناية بعد", "You are not in a building yet")}
            hint={L("إن كنت مدير البناية أو من لجنة الملاك، أنشئ حساب البناية وادعُ السكان برابط. وإن كنت ساكناً، افتح رابط الدعوة الذي أرسله المدير.", "If you manage the building or sit on the owners' committee, create the building account and invite residents with a link. If you are a resident, open the invitation link your manager sent.")}
            action={<Button onClick={() => setCreating(true)} data-testid="building-new"><Plus className="size-4" aria-hidden />{L("أنشئ حساب البناية", "Create the building account")}</Button>} />
        ) : <BuildingView key={current.id} b={current} />}
      {current && !creating && <Button size="sm" variant="ghost" onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />{L("أنشئ حساب بناية أخرى", "Create another building account")}</Button>}
      <Note>{L("طلبات البناية طلبات عادية باسم المدير، فلا يتغيّر شيء عند المزوّدين. يرى السكان حالة كل طلب وعدد العروض والمزوّد المختار بعد الترسية، وينضمون إلى الطلبات الجماعية بوحداتهم. لا يرى السكان أرقام شقق بعضهم.", "Building requests are ordinary requests in the manager's name, so nothing changes for providers. Residents see each request's status, offer count and the chosen provider after award, and join group requests with their own units. Residents never see each other's apartment numbers.")}</Note>
    </div>
  );
}

function JoinCard({ code, onJoined }: { code: string; onJoined: (id: string) => void }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.building.byCode.useQuery({ code });
  const [unit, setUnit] = useState("");
  const join = trpc.building.join.useMutation({ onSuccess: (r) => { toast.success(L("انضممتَ إلى البناية", "You joined the building")); void utils.building.invalidate(); onJoined(r.id); }, onError: (e) => toast.error(errMsg(e)) });
  if (q.isLoading) return <SkeletonRows rows={1} />;
  if (!q.data) return <p className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive" role="alert">{L("رابط الدعوة غير صالح أو انتهى. اطلب رابطاً جديداً من مدير البناية.", "This invitation link is not valid any more. Ask the building manager for a new one.")}</p>;
  if (q.data.joined) return null;
  return (
    <section className="surface space-y-3 border-teal/40 p-4 shadow-xs" data-testid="building-join">
      <p className="font-semibold">{L(`دعوة للانضمام إلى «${q.data.name}»`, `Invitation to join «${q.data.name}»`)}</p>
      <p className="text-sm text-muted-foreground">{[emirateLabel(q.data.emirateCode, L), q.data.area, q.data.communityName].filter(Boolean).join(" · ")} · {L(`${q.data.members} سكان`, `${q.data.members} residents`)}</p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={L("رقم شقتك (اختياري، يراه المدير فقط)", "Your apartment (optional, seen by the manager only)")} htmlFor="bld-unit"><Input id="bld-unit" value={unit} onChange={(e) => setUnit(e.target.value)} className="w-48" placeholder={L("مثل: 1204", "e.g. 1204")} /></Field>
        <Button onClick={() => join.mutate({ code, unitLabel: unit.trim() || undefined })} disabled={join.isPending} data-testid="building-join-go">{join.isPending && <Spinner />}{L("انضم إلى البناية", "Join the building")}</Button>
      </div>
    </section>
  );
}

function CreateForm({ onClose }: { onClose: (id?: string) => void }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [emirateCode, setEmirate] = useState("");
  const [area, setArea] = useState("");
  const [unit, setUnit] = useState("");
  const create = trpc.building.create.useMutation({ onSuccess: (r) => { toast.success(L("أُنشئ حساب البناية. انسخ رابط الدعوة وأرسله للسكان.", "The building account was created. Copy the invitation link and send it to residents.")); void utils.building.invalidate(); onClose(r.id); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <section className="surface space-y-3 p-4 shadow-xs sm:p-5" data-testid="building-form">
      <h3 className="font-semibold">{L("حساب البناية", "Building account")}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={L("اسم البناية", "Building name")} htmlFor="bld-name"><Input id="bld-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={L("مثل: برج المارينا", "e.g. Marina Tower")} /></Field>
        <Field label={L("الإمارة", "Emirate")} htmlFor="bld-em">
          <select id="bld-em" value={emirateCode} onChange={(e) => setEmirate(e.target.value)} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm">
            <option value="">{L("اختر", "Choose")}</option>
            {EMIRATE_PLACES.map((e) => <option key={e.code} value={e.code}>{L(e.ar, e.en)}</option>)}
          </select>
        </Field>
        <Field label={L("المنطقة (اختياري)", "Area (optional)")} htmlFor="bld-area"><Input id="bld-area" value={area} onChange={(e) => setArea(e.target.value)} /></Field>
        <Field label={L("صفتك أو مكتبك (اختياري)", "Your role or office (optional)")} htmlFor="bld-me"><Input id="bld-me" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder={L("مثل: لجنة الملاك", "e.g. Owners' committee")} /></Field>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => create.mutate({ name: name.trim(), emirateCode, area: area.trim() || undefined, community: name.trim() || undefined, unitLabel: unit.trim() || undefined })} disabled={name.trim().length < 3 || !emirateCode || create.isPending} data-testid="building-create">{create.isPending && <Spinner />}{L("أنشئ", "Create")}</Button>
        <Button variant="ghost" onClick={() => onClose()}>{L("إلغاء", "Cancel")}</Button>
      </div>
    </section>
  );
}

type B = { id: string; name: string; emirateCode: string; area: string | null; communityName: string | null; role: string; members: number; code: string | null };
function BuildingView({ b }: { b: B }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const manager = b.role === "manager";
  const reqs = trpc.building.requests.useQuery({ id: b.id });
  const [sharing, setSharing] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [openNotes, setOpenNotes] = useState<string | null>(null);
  const leave = trpc.building.leave.useMutation({ onSuccess: () => { toast.success(L("غادرتَ البناية", "You left the building")); setLeaving(false); void utils.building.invalidate(); }, onError: (e) => { setLeaving(false); toast.error(errMsg(e)); } });
  const newCode = trpc.building.newCode.useMutation({ onSuccess: () => { toast.success(L("أُنشئ رابط جديد؛ الرابط القديم لم يعد يعمل", "A new link was made; the old one no longer works")); void utils.building.mine.invalidate(); } });
  const copy = async () => { try { await navigator.clipboard.writeText(joinLink(b.code!)); toast.success(L("نُسخ رابط الدعوة", "Invitation link copied")); } catch { toast.error(joinLink(b.code!)); } };

  return (
    <section className="space-y-3" data-testid="building-view">
      <div className="surface flex flex-wrap items-start justify-between gap-3 p-4 shadow-xs">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-semibold"><Building className="size-5 text-teal" aria-hidden />{b.name}{manager && <Tag tone="gold"><Crown className="size-3.5" aria-hidden />{L("أنت المدير", "You manage it")}</Tag>}</p>
          <p className="text-sm text-muted-foreground">{[emirateLabel(b.emirateCode, L), b.area].filter(Boolean).join(" · ")} · <Users className="inline size-3.5" aria-hidden /> {L(`${b.members} سكان`, `${b.members} residents`)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manager && <>
            <Button size="sm" onClick={copy} data-testid="building-copy"><Copy className="size-4" aria-hidden />{L("انسخ رابط الدعوة", "Copy the invitation link")}</Button>
            <Button size="sm" variant="outline" onClick={() => setSharing((x) => !x)} data-testid="building-share-open"><Share2 className="size-4" aria-hidden />{L("شارك طلباً مع البناية", "Share a request with the building")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowMembers((x) => !x)}><Users className="size-4" aria-hidden />{L("السكان", "Residents")}</Button>
          </>}
          <Button size="sm" variant="ghost" onClick={() => setLeaving(true)}><LogOut className="size-4" aria-hidden />{L("غادر", "Leave")}</Button>
        </div>
      </div>
      {manager && sharing && <SharePicker buildingId={b.id} onDone={() => setSharing(false)} />}
      {manager && showMembers && <Members buildingId={b.id} onNewLink={() => newCode.mutate({ id: b.id })} />}

      <h3 className="font-semibold">{L("طلبات البناية", "Building requests")}</h3>
      {reqs.isLoading ? <SkeletonRows rows={2} /> : reqs.error ? <ErrorState error={reqs.error} onRetry={() => void reqs.refetch()} /> : !reqs.data?.length ? (
        <EmptyState icon={<Share2 className="size-6" aria-hidden />} title={L("لا توجد طلبات للبناية بعد", "No building requests yet")}
          hint={manager ? L("أنشئ طلباً كالمعتاد، مثل تنظيف الخزانات أو صيانة المصعد، ثم شاركه مع البناية من هنا.", "Create a request as usual, like water tank cleaning or lift maintenance, then share it with the building from here.") : L("حين يشارك المدير طلباً للبناية يظهر هنا، ويصلك إشعار.", "When the manager shares a request for the building it shows here and you are notified.")}
          action={manager ? <Button asChild><Link href="/request?for=me&card=service"><Plus className="size-4" aria-hidden />{L("طلب جديد", "New request")}</Link></Button> : undefined} />
      ) : (
        <ul className="space-y-3" data-testid="building-requests">
          {reqs.data.map((r) => (
            <li key={r.id} className="surface space-y-2 p-4 shadow-xs" data-testid="building-request">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge kind="request" status={r.status} />
                {r.category && <Tag>{locale === "ar" ? r.category.nameAr : r.category.nameEn}</Tag>}
                {r.groupCode && <Tag tone="teal"><Users className="size-3.5" aria-hidden />{L(`طلب جماعي · ${r.groupMembers} شقق`, `Group request · ${r.groupMembers} flats`)}</Tag>}
              </div>
              <p className="font-semibold leading-snug">{r.mine ? <Link href={`/app/requests/${r.id}`} className="hover:underline">{r.title}</Link> : r.title}</p>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span>{L(`${r.offers} عروض`, `${r.offers} offers`)}</span>
                {r.quotesDeadline && ["published", "draft"].includes(r.status) && <span>{L("يغلق", "Closes")} {fmtRel(r.quotesDeadline, locale)}</span>}
                {r.provider && <span>{L("المزوّد المختار:", "Chosen provider:")} <Link href={`/providers/${r.provider.id}`} className="font-medium text-foreground hover:underline">{r.provider.name}</Link></span>}
                {r.projectStatus && <StatusBadge kind="project" status={r.projectStatus} />}
              </p>
              <div className="flex flex-wrap gap-2">
                {r.groupCode && !r.mine && <Button asChild size="sm" variant={r.joined ? "outline" : "default"}><Link href={`/group/${r.groupCode}`}>{r.joined ? L("انضممتَ — عرض", "Joined — view") : L("انضم بوحدات شقتك", "Join with your flat's units")}</Link></Button>}
                <Button size="sm" variant="ghost" onClick={() => setOpenNotes(openNotes === r.id ? null : r.id)} data-testid="building-notes-open"><MessageSquare className="size-4" aria-hidden />{L(`الملاحظات (${r.notes})`, `Notes (${r.notes})`)}</Button>
              </div>
              {openNotes === r.id && <Notes buildingId={b.id} requestId={r.id} />}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={L("مغادرة البناية؟", "Leave the building?")}
        description={manager ? L("إن بقي سكان فسلّم الإدارة لأحدهم أولاً من «السكان». وإن كنت وحدك يُغلق حساب البناية.", "If residents remain, hand the building over to one of them first from «Residents». If you are alone, the building account is closed.") : L("لن ترى طلبات البناية بعد ذلك. يمكنك العودة برابط الدعوة.", "You will no longer see the building's requests. You can come back with the invitation link.")}
        confirmLabel={L("غادر", "Leave")} destructive pending={leave.isPending} onConfirm={() => leave.mutate({ id: b.id })} />
    </section>
  );
}

function SharePicker({ buildingId, onDone }: { buildingId: string; onDone: () => void }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.building.shareable.useQuery({ id: buildingId });
  const share = trpc.building.share.useMutation({ onSuccess: () => { toast.success(L("شوركَ الطلب مع البناية، وأُبلغ السكان", "The request is shared with the building and residents were told")); void utils.building.invalidate(); onDone(); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="surface space-y-2 p-4 shadow-xs" data-testid="building-share">
      <p className="text-sm font-medium">{L("اختر أحد طلباتك الشخصية:", "Choose one of your personal requests:")}</p>
      {q.isLoading ? <SkeletonRows rows={2} /> : !q.data?.length ? (
        <p className="text-sm text-muted-foreground">{L("لا توجد طلبات شخصية مفتوحة. ", "No open personal requests. ")}<Link href="/request?for=me&card=service" className="text-teal underline">{L("أنشئ طلباً", "Create a request")}</Link></p>
      ) : (
        <ul className="divide-y">
          {q.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0"><span className="font-medium">{r.title}</span> <span className="text-xs text-muted-foreground">{r.requestNo}</span></span>
              <Button size="sm" onClick={() => share.mutate({ id: buildingId, requestId: r.id, shared: true })} disabled={share.isPending} data-testid="building-share-go">{L("شارك", "Share")}</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Members({ buildingId, onNewLink }: { buildingId: string; onNewLink: () => void }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.building.members.useQuery({ id: buildingId });
  const remove = trpc.building.removeMember.useMutation({ onSuccess: () => { toast.success(L("أُزيل الساكن", "The resident was removed")); void utils.building.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  const hand = trpc.building.handOver.useMutation({ onSuccess: () => { toast.success(L("سُلّمت إدارة البناية", "The building was handed over")); void utils.building.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="surface space-y-2 p-4 shadow-xs" data-testid="building-members">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{L("السكان (يراهم المدير فقط)", "Residents (seen by the manager only)")}</p>
        <Button size="sm" variant="ghost" onClick={onNewLink}>{L("رابط دعوة جديد", "New invitation link")}</Button>
      </div>
      {q.isLoading ? <SkeletonRows rows={2} /> : (
        <ul className="divide-y">
          {(q.data ?? []).map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>{m.name ?? L("ساكن", "Resident")}{m.unitLabel && <span className="ms-2 text-muted-foreground">· {m.unitLabel}</span>}{m.role === "manager" && <Tag tone="gold" className="ms-2">{L("المدير", "Manager")}</Tag>}<span className="ms-2 text-xs text-muted-foreground">{fmtRel(m.joinedAt, locale)}</span></span>
              {!m.me && m.role !== "manager" && (
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => hand.mutate({ id: buildingId, memberId: m.id })} disabled={hand.isPending}><Crown className="size-4" aria-hidden />{L("سلّمه الإدارة", "Hand over")}</Button>
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => remove.mutate({ id: buildingId, memberId: m.id })} disabled={remove.isPending}><UserMinus className="size-4" aria-hidden />{L("أزل", "Remove")}</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Notes({ buildingId, requestId }: { buildingId: string; requestId: string }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.building.notes.useQuery({ id: buildingId, requestId });
  const [body, setBody] = useState("");
  const add = trpc.building.addNote.useMutation({ onSuccess: () => { setBody(""); void utils.building.notes.invalidate(); void utils.building.requests.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  return (
    <div className="space-y-2 rounded-lg bg-muted/40 p-3" data-testid="building-notes">
      {q.isLoading ? <SkeletonRows rows={1} /> : !(q.data ?? []).length ? <p className="text-xs text-muted-foreground">{L("لا ملاحظات بعد. اسأل عن الموعد أو اترك ملاحظة للمدير.", "No notes yet. Ask about the timing or leave a note for the manager.")}</p> : (
        <ul className="space-y-1.5">
          {(q.data ?? []).map((n) => (
            <li key={n.id} className="text-sm"><span className="font-medium">{n.me ? L("أنت", "You") : n.name ?? L("ساكن", "Resident")}</span>{n.manager && <Tag tone="gold" className="ms-1">{L("المدير", "Manager")}</Tag>}<span className="ms-2 text-xs text-muted-foreground">{fmtRel(n.at, locale)}</span><p className="whitespace-pre-wrap">{n.body}</p></li>
          ))}
        </ul>
      )}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (body.trim().length >= 2) add.mutate({ id: buildingId, requestId, body: body.trim() }); }}>
        <Input value={body} onChange={(e) => setBody(e.target.value)} placeholder={L("اكتب ملاحظة أو سؤالاً", "Write a note or a question")} maxLength={1000} aria-label={L("ملاحظة", "Note")} />
        <Button type="submit" size="sm" disabled={body.trim().length < 2 || add.isPending} data-testid="building-note-send">{add.isPending ? <Spinner /> : L("أرسل", "Send")}</Button>
      </form>
    </div>
  );
}
