/**
 * "Add to my calendar" without any outside service: an .ics file built in the browser (opens in Apple Calendar,
 * Outlook and Google Calendar) and, for a single event, a Google Calendar link the person opens themselves.
 * Times are written in UTC; all-day events use the date as shown in the UAE (Asia/Dubai).
 */
export type CalEvent = { uid: string; title: string; start: Date; end?: Date; allDay?: boolean; description?: string; url?: string };

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
/** The calendar day in Dubai (UTC+4, no daylight saving). */
const dubaiDay = (d: Date) => { const x = new Date(d.getTime() + 4 * 3600_000); return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}`; };
const nextDay = (ymd: string) => { const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + 1)); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`; };
/** RFC 5545 text: escape \ ; , and newlines, then fold lines at 75 octets. */
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function fold(line: string) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildIcs(events: CalEvent[], calName = "LabiBid"): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//labbio//projects//AR-EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc(calName)}`];
  const stamp = utc(new Date());
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@labbio`, `DTSTAMP:${stamp}`);
    if (e.allDay) {
      const day = dubaiDay(e.start);
      lines.push(`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${nextDay(day)}`);
    } else {
      lines.push(`DTSTART:${utc(e.start)}`, `DTEND:${utc(e.end ?? new Date(e.start.getTime() + 3600_000))}`);
    }
    lines.push(`SUMMARY:${esc(e.title)}`);
    if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

export function downloadIcs(events: CalEvent[], filename: string, calName?: string) {
  const blob = new Blob([buildIcs(events, calName)], { type: "text/calendar;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename.endsWith(".ics") ? filename : `${filename}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function googleCalendarUrl(e: CalEvent): string {
  const dates = e.allDay ? `${dubaiDay(e.start)}/${nextDay(dubaiDay(e.start))}` : `${utc(e.start)}/${utc(e.end ?? new Date(e.start.getTime() + 3600_000))}`;
  const p = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates, details: [e.description, e.url].filter(Boolean).join("\n") });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}
