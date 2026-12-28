import { useState } from "react";
import { Pin, PinOff, StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, Spinner } from "@/components/app/ui";
import { compactTime, useCan } from "./_shared";

/**
 * Notes staff keep on a person, a company or a request. Never shown to the customer.
 * Removing hides the note (kept in the database with who removed it and when).
 */
export function StaffNotes({ entityType, entityId, compact = false }: { entityType: "user" | "organization" | "request"; entityId: string; compact?: boolean }) {
  const { t, L } = useI18n();
  const can = useCan("support.manage");
  const utils = trpc.useUtils();
  const key = { entityType, entityId };
  const q = trpc.adminTools.notes.useQuery(key, { enabled: can });
  const [body, setBody] = useState("");
  const [pinned, setPinned] = useState(false);
  const refresh = () => utils.adminTools.notes.invalidate(key);
  const add = trpc.adminTools.addNote.useMutation({ onSuccess: async () => { setBody(""); setPinned(false); await refresh(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const pin = trpc.adminTools.setNotePinned.useMutation({ onSuccess: refresh, onError: (e) => toast.error(errMsg(e, t)) });
  const remove = trpc.adminTools.removeNote.useMutation({ onSuccess: refresh, onError: (e) => toast.error(errMsg(e, t)) });
  if (!can) return null;
  return (
    <div className="space-y-3" data-testid="staff-notes">
      <p className="flex items-center gap-2 text-sm font-medium"><StickyNote className="size-4 text-muted-foreground" aria-hidden />{L("ملاحظات الفريق الداخلية", "Internal staff notes")}<span className="text-xs font-normal text-muted-foreground">{L("لا يراها العميل", "Not shown to the customer")}</span></p>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Spinner /> : (
        <ul className="space-y-2">
          {(q.data ?? []).map((n) => (
            <li key={n.id} className={`rounded-md border p-2.5 text-sm ${n.pinned ? "border-[var(--st-warn-fg)]/40 bg-[var(--st-warn-bg)]" : "bg-muted/40"}`}>
              <p className="whitespace-pre-wrap break-words">{n.body}</p>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{n.authorName ?? "—"} · {compactTime(n.createdAt)}</span>
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => pin.mutate({ id: n.id, pinned: !n.pinned })} aria-label={n.pinned ? L("إلغاء التثبيت", "Unpin") : L("تثبيت", "Pin")}>{n.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}</Button>
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => remove.mutate({ id: n.id })} aria-label={L("حذف الملاحظة", "Remove note")}><Trash2 className="size-3.5" /></Button>
                </span>
              </div>
            </li>
          ))}
          {!q.data?.length && <li className="text-sm text-muted-foreground">{L("لا ملاحظات بعد.", "No notes yet.")}</li>}
        </ul>
      )}
      <div className="space-y-2">
        <Textarea rows={compact ? 2 : 3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={L("اكتب ملاحظة للفريق: ما تم مع العميل، أو ما يجب الانتباه له…", "Write a note for the team: what was done with the customer, or what to watch for…")} data-testid="staff-note-input" maxLength={4000} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs"><Checkbox checked={pinned} onCheckedChange={(v) => setPinned(Boolean(v))} />{L("تثبيت في الأعلى", "Pin to top")}</label>
          <Button size="sm" disabled={body.trim().length < 2 || add.isPending} onClick={() => add.mutate({ ...key, body: body.trim(), pinned })} data-testid="staff-note-add">{add.isPending ? <Spinner /> : null}{L("إضافة ملاحظة", "Add note")}</Button>
        </div>
      </div>
    </div>
  );
}
