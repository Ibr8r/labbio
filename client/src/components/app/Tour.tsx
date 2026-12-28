import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import type { Workspace } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { TOURS, TOUR_EVENT, TOUR_HOME, tourSeenKey, type TourStep } from "@/lib/tours";

/** The first visible element for a step's anchor (the side menu on a computer, the bottom bar on a phone). */
function visible(sel: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden") return el;
  }
  return null;
}

/** A menu item that is not in the phone's bottom bar is found under "More": point there instead. */
function findAnchor(anchor: string | undefined): { el: HTMLElement; viaMore: boolean } | null {
  if (!anchor) return null;
  if (!anchor.startsWith("nav:")) { const el = visible(`[data-tour="${anchor}"]`); return el ? { el, viaMore: false } : null; }
  const el = visible(`[data-nav="${anchor.slice(4)}"]`);
  if (el) return { el, viaMore: false };
  const more = visible(`[data-tour="more"]`);
  return more ? { el: more, viaMore: true } : null;
}

const seen = (userId: number, ws: Workspace) => { try { return localStorage.getItem(tourSeenKey(userId, ws)) === "1"; } catch { return true; } };
const markSeen = (userId: number, ws: Workspace) => { try { localStorage.setItem(tourSeenKey(userId, ws), "1"); } catch { /* private mode: the tour may show again */ } };

/**
 * A short tour of an account type: starts by itself on the first visit to its home page (once per
 * person and account type on this device), and again from the account menu ("Quick tour").
 */
export function WorkspaceTour({ ws, path, userId, seenOnAccount }: { ws: Workspace; path: string; userId: number; /** account types finished on any device */ seenOnAccount?: string[] | null }) {
  const steps = TOURS[ws];
  const utils = trpc.useUtils();
  const remember = trpc.me.markTourSeen.useMutation({ onSuccess: () => void utils.me.bootstrap.invalidate() });
  const done = seen(userId, ws) || Boolean(seenOnAccount?.includes(ws));
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);

  useEffect(() => {
    if (!steps || path !== TOUR_HOME[ws] || done) return;
    // let the page settle first, so the places it points at are on screen
    const t = setTimeout(() => { setI(0); setOpen(true); }, 900);
    return () => clearTimeout(t);
  }, [steps, path, ws, userId, done]);

  useEffect(() => {
    const start = () => { if (steps) { setI(0); setOpen(true); } };
    window.addEventListener(TOUR_EVENT, start);
    return () => window.removeEventListener(TOUR_EVENT, start);
  }, [steps]);

  // remembered on this device at once and on the account (every device)
  const close = useCallback(() => { markSeen(userId, ws); setOpen(false); if (!seenOnAccount?.includes(ws)) remember.mutate({ workspace: ws }); }, [userId, ws, seenOnAccount, remember]);
  if (!open || !steps) return null;
  return createPortal(<TourCard steps={steps} i={i} setI={setI} onClose={close} />, document.body);
}

function TourCard({ steps, i, setI, onClose }: { steps: TourStep[]; i: number; setI: (n: number) => void; onClose: () => void }) {
  const { L, locale } = useI18n();
  const step = steps[i];
  const [title, body] = locale === "ar" ? step.ar : step.en;
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [viaMore, setViaMore] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const last = i === steps.length - 1;

  useLayoutEffect(() => {
    const hit = findAnchor(step.anchor);
    if (hit) hit.el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => { const h = findAnchor(step.anchor); setRect(h?.el.getBoundingClientRect() ?? null); setViaMore(Boolean(h?.viaMore)); };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [step.anchor]);

  useEffect(() => { nextRef.current?.focus(); }, [i]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // keep the keyboard inside the tour while it is open
      if (e.key === "Tab" && cardRef.current) {
        const f = Array.from(cardRef.current.querySelectorAll<HTMLElement>("button"));
        if (!f.length) return;
        const first = f[0], end = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); end.focus(); }
        else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // the card sits under the highlighted place, or above it when that is low on the screen
  const vw = window.innerWidth, vh = window.innerHeight;
  const width = Math.min(360, vw - 24);
  let style: React.CSSProperties = { width, left: (vw - width) / 2, top: Math.max(12, vh / 2 - 120) };
  if (rect) {
    const below = rect.bottom + 12;
    const above = rect.top - 12;
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - width / 2), vw - width - 12);
    style = rect.top > vh * 0.55 ? { width, left, bottom: vh - above } : { width, left, top: Math.min(below, vh - 220) };
  }
  const pad = 6;
  return (
    <div className="fixed inset-0 z-[100]" data-testid="tour">
      {rect
        ? <div aria-hidden className="pointer-events-none fixed rounded-xl ring-2 ring-teal transition-all duration-200" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: "0 0 0 9999px rgba(10, 20, 35, 0.55)" }} data-testid="tour-spotlight" />
        : <div aria-hidden className="fixed inset-0 bg-[rgba(10,20,35,0.55)]" />}
      <div ref={cardRef} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body" className="fixed rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl" style={style}>
        <div className="mb-2 flex items-start justify-between gap-3">
          <h2 id="tour-title" className="text-base font-bold">{title}</h2>
          <button type="button" onClick={onClose} className="-m-1 rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label={L("إغلاق الجولة", "Close the tour")}><X className="size-4" /></button>
        </div>
        <p id="tour-body" className="text-sm leading-relaxed text-muted-foreground">{body}</p>
        {viaMore && <p className="mt-2 text-xs font-medium text-teal" data-testid="tour-via-more">{L("تجده في قائمة «المزيد» أسفل الشاشة.", "You'll find it under “More” at the bottom.")}</p>}
        <div className="mt-4 flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground" data-testid="tour-progress">{L(`${i + 1} من ${steps.length}`, `${i + 1} of ${steps.length}`)}</span>
          <div className="flex gap-2">
            {i === 0
              ? <Button variant="ghost" size="sm" onClick={onClose} data-testid="tour-skip">{L("تخطَّ الجولة", "Skip the tour")}</Button>
              : <Button variant="outline" size="sm" onClick={() => setI(i - 1)}>{L("السابق", "Back")}</Button>}
            <Button ref={nextRef} size="sm" onClick={() => (last ? onClose() : setI(i + 1))} data-testid="tour-next">{last ? L("ابدأ", "Get started") : L("التالي", "Next")}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Start the tour of the account in use again (from the account menu). */
export function startTour() {
  window.dispatchEvent(new Event(TOUR_EVENT));
}
