/**
 * Two small menus used across the work pages:
 *  - AddToCalendar: an .ics file (Apple Calendar, Outlook, Google) and, for one event, a Google Calendar link.
 *  - ShareLink: WhatsApp (a wa.me link the person opens), the phone's own share sheet when there is one, copy link.
 * Neither sends anything from the platform: the person chooses where it goes.
 */
import { CalendarPlus, Copy, MessageCircle, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/i18n";
import { downloadIcs, googleCalendarUrl, type CalEvent } from "@/lib/calendar";

export function AddToCalendar({ events, filename, calName, label, size = "sm", variant = "outline", testId = "add-to-calendar" }: { events: CalEvent[]; filename: string; calName?: string; label?: string; size?: "sm" | "default"; variant?: "outline" | "ghost"; testId?: string }) {
  const { L } = useI18n();
  if (!events.length) return null;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button size={size} variant={variant} data-testid={testId}><CalendarPlus className="size-4" aria-hidden />{label ?? L("أضف إلى تقويمي", "Add to my calendar")}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {events.length === 1 && <DropdownMenuItem asChild><a href={googleCalendarUrl(events[0])} target="_blank" rel="noreferrer" data-testid={`${testId}-google`}>{L("تقويم Google", "Google Calendar")}</a></DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => downloadIcs(events, filename, calName)} data-testid={`${testId}-ics`}>{events.length === 1 ? L("ملف تقويم (آيفون وOutlook)", "Calendar file (iPhone, Outlook)") : L(`تنزيل ${events.length} مواعيد (ملف تقويم)`, `Download ${events.length} dates (calendar file)`)}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

/** Share a link inside the platform. The text should carry nothing private (no address, no prices, no contact details). */
export function ShareLink({ path, text, label, note, testId = "share-link" }: { path: string; text: string; label?: string; note?: string; testId?: string }) {
  const { L } = useI18n();
  const url = `${window.location.origin}${path}`;
  const message = `${text}\n${url}`;
  const canNative = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button size="sm" variant="outline" data-testid={testId}><Share2 className="size-4" aria-hidden />{label ?? L("مشاركة", "Share")}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-w-72">
      <DropdownMenuItem asChild><a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" data-testid={`${testId}-whatsapp`}><MessageCircle className="size-4" aria-hidden />{L("واتساب", "WhatsApp")}</a></DropdownMenuItem>
      {canNative && <DropdownMenuItem onSelect={() => { void navigator.share({ text, url }).catch(() => undefined); }}><Share2 className="size-4" aria-hidden />{L("مشاركة عبر الهاتف", "Share from this device")}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => { void navigator.clipboard?.writeText(url).then(() => toast.success(L("نُسخ الرابط", "Link copied")), () => toast.error(L("تعذّر النسخ", "Could not copy"))); }} data-testid={`${testId}-copy`}><Copy className="size-4" aria-hidden />{L("نسخ الرابط", "Copy link")}</DropdownMenuItem>
      {note && <p className="px-2 py-1.5 text-xs text-muted-foreground">{note}</p>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
