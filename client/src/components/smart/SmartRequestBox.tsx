import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Building2, Check, User, FileText, Image as ImageIcon, Paperclip, Sheet, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/app/ui";
import { VoiceRecorder } from "./VoiceRecorder";
import { ORG_ROLES_THAT_REQUEST } from "@/lib/orgRoles";
import { deleteBlob, emptyDraft, getBlob, loadDraft, putBlob, saveDraft, type DraftFile, type SmartDraft, type SmartKind } from "@/lib/guestDraft";
import { SIGN_IN_TO_CONTINUE_REQUEST } from "@/lib/requestLinks";

/** The same file types the upload endpoint accepts (checked again on the server by their content). */
export const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.csv,.pptx";
const ACCEPT_RE = /\.(pdf|png|jpe?g|webp|docx|xlsx|csv|pptx)$/i;
export const MAX_FILES = 10;
export const MAX_FILE_MB = 10;

export const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export function FileGlyph({ name, className }: { name: string; className?: string }) {
  if (/\.(png|jpe?g|webp)$/i.test(name)) return <ImageIcon className={className} aria-hidden />;
  if (/\.(xlsx|csv)$/i.test(name)) return <Sheet className={className} aria-hidden />;
  return <FileText className={className} aria-hidden />;
}

/** Name, size, status and delete for each attached file. */
export function DraftFileList({ files, uploaded, onRemove }: { files: DraftFile[]; uploaded?: Record<string, string>; onRemove?: (key: string) => void }) {
  const { L } = useI18n();
  if (!files.length) return null;
  return (
    <ul className="space-y-1.5">
      {files.map((f) => (
        <li key={f.key} className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm">
          <FileGlyph name={f.name} className="size-4 shrink-0 text-teal" />
          <span className="min-w-0 flex-1 truncate text-foreground" dir="auto">{f.name}</span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground" dir="ltr">{fmtSize(f.size)}</span>
          <span className={cn("shrink-0 text-[11px]", uploaded?.[f.key] ? "text-teal" : "text-muted-foreground")}>{uploaded?.[f.key] ? <span className="inline-flex items-center gap-1"><Check className="size-3" aria-hidden />{L("مرفوع", "Uploaded")}</span> : L("على جهازك", "On your device")}</span>
          {onRemove && <button type="button" onClick={() => onRemove(f.key)} className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={L(`حذف ${f.name}`, `Remove ${f.name}`)}><X className="size-4" aria-hidden /></button>}
        </li>
      ))}
    </ul>
  );
}

/**
 * The smart request box: describe the need in your own words (or by voice), attach files, start.
 * Nothing is sent to the server here; the draft lives on this device and the request page takes it from there.
 */
export function SmartRequestBox({ kind, buyerOrgId, preset, className, autoFocus, onStarted, askWho }: { askWho?: boolean; kind?: SmartKind | null; buyerOrgId?: string | null; preset?: Partial<Pick<SmartDraft, "categoryId" | "invite" | "emirateCode">>; className?: string; autoFocus?: boolean; onStarted?: (d: SmartDraft) => void }) {
  const { L, locale } = useI18n();
  const [, navigate] = useLocation();
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const caps = trpc.intake.capabilities.useQuery(undefined, { staleTime: 300_000 });
  const me = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const [draft, setDraft] = useState<SmartDraft>(() => {
    const d = loadDraft();
    return d && d.step === "write" ? { ...d, kind: kind ?? d.kind } : d ?? emptyDraft(kind ?? null);
  });
  const [voice, setVoice] = useState<{ blob: Blob; seconds: number } | null>(null);
  const [fileError, setFileError] = useState("");
  // on the home page, a person who can buy for a company says right here who the request is for
  const boot = trpc.me.bootstrap.useQuery(undefined, { enabled: Boolean(askWho && me.data), retry: false, staleTime: 60_000 });
  const myOrgs = askWho ? (boot.data?.memberships ?? []).filter((m) => m.type === "buyer_company" && ORG_ROLES_THAT_REQUEST.includes(m.role)) : [];
  const [who, setWho] = useState<string | null>(null); // "me" or a company id
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // restore the saved voice note of an unfinished draft
  useEffect(() => {
    if (draft.voice) void getBlob(draft.voice.key).then((b) => b && setVoice({ blob: b, seconds: draft.voice!.seconds }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (kind) setDraft((d) => ({ ...d, kind })); }, [kind]);

  const text = draft.text;
  const ready = text.trim().length >= 3;

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setFileError("");
    const next: DraftFile[] = [];
    for (const f of Array.from(list)) {
      if (draft.files.length + next.length >= MAX_FILES) { setFileError(L(`الحد الأقصى ${MAX_FILES} ملفات.`, `Up to ${MAX_FILES} files.`)); break; }
      if (!ACCEPT_RE.test(f.name)) { setFileError(L(`نوع الملف غير مدعوم: ${f.name}. المسموح: صور، PDF، Word، Excel، CSV.`, `Unsupported file type: ${f.name}. Allowed: images, PDF, Word, Excel, CSV.`)); continue; }
      if (f.size > MAX_FILE_MB * 1024 * 1024) { setFileError(L(`الملف ${f.name} أكبر من ${MAX_FILE_MB} ميغابايت.`, `${f.name} is larger than ${MAX_FILE_MB} MB.`)); continue; }
      const key = `${draft.clientRef}:f:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      if (!(await putBlob(key, f))) { setFileError(L("تعذّر حفظ الملف على هذا الجهاز (المتصفح لا يسمح بالتخزين).", "The file could not be kept on this device (browser storage is unavailable).")); continue; }
      next.push({ key, name: f.name, size: f.size, type: f.type });
    }
    if (next.length) setDraft((d) => { const u = { ...d, files: [...d.files, ...next] }; saveDraft(u); return u; });
    if (fileInput.current) fileInput.current.value = "";
  }

  function removeFile(key: string) {
    void deleteBlob(key);
    setDraft((d) => { const u = { ...d, files: d.files.filter((f) => f.key !== key) }; saveDraft(u); return u; });
  }

  async function setVoiceNote(v: { blob: Blob; seconds: number } | null) {
    setVoice(v);
    if (draft.voice) await deleteBlob(draft.voice.key);
    let meta: SmartDraft["voice"] = null;
    if (v) {
      const key = `${draft.clientRef}:voice`;
      if (await putBlob(key, v.blob)) meta = { key, seconds: v.seconds, type: v.blob.type };
    }
    setDraft((d) => { const u = { ...d, voice: meta }; saveDraft(u); return u; });
  }

  async function start() {
    if (!ready || busy) return;
    if (myOrgs.length && !who) { setError(L("اختر أولاً لمن هذا الطلب: لك شخصياً أم لشركتك.", "First choose who this request is for: you or your company.")); return; }
    setBusy(true);
    setError("");
    const chosen = myOrgs.length && who ? (who === "me" ? { buyerOrgId: "", decided: true, tender: false } : { buyerOrgId: who, decided: true, kind: "procurement" as const, companyType: "single" as const }) : {};
    const d: SmartDraft = { ...draft, ...preset, text: text.trim(), step: "understand", kind: kind ?? draft.kind, buyerOrgId: buyerOrgId ?? draft.buyerOrgId, ...chosen };
    if (!saveDraft(d)) setError(L("لا يمكن حفظ المسودة على هذا الجهاز؛ سنكمل بدون حفظ.", "The draft cannot be stored on this device; continuing without saving."));
    onStarted?.(d);
    // a visitor signs in (or creates an account) before the request goes on; the draft waits on this device
    if (!me.isLoading && !me.data) { navigate(SIGN_IN_TO_CONTINUE_REQUEST); return; }
    navigate(myOrgs.length && who ? (who === "me" ? "/request?for=me" : `/request?org=${who}`) : "/request");
  }

  return (
    <form
      className={cn("rounded-2xl bg-white p-2.5 text-foreground shadow-[0_18px_50px_-20px_rgba(11,30,53,0.45)] ring-1 ring-black/5 dark:bg-card sm:p-3", className)}
      onSubmit={(e) => { e.preventDefault(); void start(); }}
      aria-labelledby={`${id}-label`}
    >
      {myOrgs.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1 pt-0.5" role="radiogroup" aria-label={L("لمن هذا الطلب؟", "Who is this request for?")} data-testid="box-who">
          <span className="me-1 text-xs font-medium text-muted-foreground">{L("لمن الطلب؟", "For whom?")}</span>
          <button type="button" role="radio" aria-checked={who === "me"} data-testid="box-who-me" onClick={() => { setWho("me"); setError(""); }} className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition", who === "me" ? "border-teal bg-teal text-white" : "border-border text-foreground hover:border-teal")}><User className="size-3.5" aria-hidden />{L("لي شخصياً", "For me")}</button>
          {myOrgs.map((m) => (
            <button key={m.orgId} type="button" role="radio" aria-checked={who === m.orgId} data-testid="box-who-org" onClick={() => { setWho(m.orgId); setError(""); }} className={cn("inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition", who === m.orgId ? "border-navy bg-navy text-white dark:border-teal dark:bg-teal" : "border-border text-foreground hover:border-navy dark:hover:border-teal")}><Building2 className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{L("لشركتي", "My company")}: {(locale === "ar" ? m.nameAr : m.nameEn) || m.name}</span></button>
          ))}
        </div>
      )}
      <label id={`${id}-label`} htmlFor={`${id}-text`} className="sr-only">{L("صف احتياجك", "Describe what you need")}</label>
      <textarea
        id={`${id}-text`}
        value={text}
        onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value.slice(0, 4000) }))}
        onBlur={() => saveDraft(draft)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void start(); } }}
        rows={3}
        autoFocus={autoFocus}
        dir="auto"
        maxLength={4000}
        placeholder={draft.kind === "supply" ? L("مثال: أحتاج توريد 50 جهاز لابتوب لمكتب في أبوظبي خلال أسبوعين", "Example: I need 50 laptops delivered to an office in Abu Dhabi within two weeks") : draft.kind === "procurement" ? L("مثال: عقد صيانة سنوي لتكييف 3 فروع في دبي والشارقة", "Example: an annual AC maintenance contract for 3 branches in Dubai and Sharjah") : L("مثال: بدي أصبغ فيلا من طابقين في الشارقة، أو أحتاج صيانة 5 مكيفات في دبي", "Example: paint a two-floor villa in Sharjah, or service 5 AC units in Dubai")}
        className="block min-h-[96px] w-full resize-none rounded-xl border-0 bg-transparent px-3 py-2.5 text-base leading-relaxed text-foreground placeholder:text-muted-foreground/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal/40 sm:min-h-[104px]"
      />
      {(draft.files.length > 0 || voice) && (
        <div className="space-y-2 px-1.5 pb-2">
          <DraftFileList files={draft.files} onRemove={removeFile} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 border-t border-border/70 px-1 pt-2">
        <input ref={fileInput} type="file" multiple accept={ACCEPT} className="sr-only" id={`${id}-files`} onChange={(e) => void addFiles(e.target.files)} tabIndex={-1} aria-label={L("إرفاق ملفات", "Attach files")} />
        <Button type="button" variant="ghost" size="sm" onClick={() => fileInput.current?.click()} className="h-10 gap-1.5 px-3 text-muted-foreground hover:text-foreground" aria-label={L("إرفاق ملفات أو صور", "Attach files or photos")}>
          <Paperclip className="size-[18px]" aria-hidden /><span className="hidden sm:inline">{L("إرفاق", "Attach")}</span>
        </Button>
        <VoiceRecorder value={voice} onChange={(v) => void setVoiceNote(v)} onTranscript={(t) => setDraft((d) => ({ ...d, text: d.text ? `${d.text}\n${t}` : t }))} canTranscribe={!!caps.data?.transcription} signedIn={!!me.data} />
        <Button type="submit" disabled={!ready || busy} className="ms-auto h-11 rounded-xl bg-teal px-5 text-base font-semibold text-white hover:bg-teal-600 sm:px-6">
          {busy ? <Spinner /> : null}{L("ابدأ طلبك", "Start your request")}<ArrowLeft className="size-4 ltr:rotate-180" aria-hidden />
        </Button>
      </div>
      {(fileError || error) && <p role="alert" className="px-2 pt-2 text-xs text-destructive">{fileError || error}</p>}
      <span className="sr-only" aria-live="polite">{locale === "ar" ? `${draft.files.length} ملفات مرفقة` : `${draft.files.length} files attached`}</span>
    </form>
  );
}
