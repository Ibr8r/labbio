import { useEffect, useRef, useState } from "react";
import { Mic, Pause, Play, RotateCcw, Square, Trash2, Wand2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/app/ui";
import { authHeaders } from "@/lib/upload";

const MAX_SECONDS = 180;

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) if (MediaRecorder.isTypeSupported?.(m)) return m;
  return "";
}

export const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * A voice note: record, stop, listen, delete, record again. The audio stays on this device; it is sent for
 * transcription only when a transcription service is configured, the person is signed in and presses "convert".
 */
export function VoiceRecorder({
  value,
  onChange,
  onTranscript,
  canTranscribe,
  signedIn,
}: {
  value: { blob: Blob; seconds: number } | null;
  onChange: (v: { blob: Blob; seconds: number } | null) => void;
  onTranscript: (text: string) => void;
  canTranscribe: boolean;
  signedIn: boolean;
}) {
  const { L, locale } = useI18n();
  const [state, setState] = useState<"idle" | "recording" | "error">("idle");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!value) { setUrl(null); return; }
    const u = URL.createObjectURL(value.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);

  useEffect(() => () => { if (timer.current) window.clearInterval(timer.current); rec.current?.stream.getTracks().forEach((t) => t.stop()); }, []);

  const supported = typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

  async function start() {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickMime();
      const r = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) window.clearInterval(timer.current);
        const secs = Math.max(1, Math.round((Date.now() - started.current) / 1000));
        const blob = new Blob(chunks.current, { type: r.mimeType || mime || "audio/webm" });
        setState("idle");
        if (blob.size) onChange({ blob, seconds: secs });
      };
      rec.current = r;
      started.current = Date.now();
      setSeconds(0);
      r.start(250);
      setState("recording");
      timer.current = window.setInterval(() => {
        const s = Math.round((Date.now() - started.current) / 1000);
        setSeconds(s);
        if (s >= MAX_SECONDS) r.state === "recording" && r.stop();
      }, 250);
    } catch (e) {
      const name = (e as DOMException)?.name;
      setState("error");
      setError(name === "NotAllowedError" || name === "SecurityError"
        ? L("لم يُسمح باستخدام الميكروفون. فعّله من إعدادات المتصفح، أو اكتب طلبك.", "Microphone access was not allowed. Enable it in your browser settings, or type your request.")
        : name === "NotFoundError" ? L("لا يوجد ميكروفون متاح على هذا الجهاز.", "No microphone was found on this device.")
        : L("تعذّر بدء التسجيل. اكتب طلبك بدلاً من ذلك.", "Recording could not start. Type your request instead."));
    }
  }

  function stop() {
    if (rec.current?.state === "recording") rec.current.stop();
  }

  function togglePlay() {
    const a = audio.current;
    if (!a) return;
    if (a.paused) void a.play(); else a.pause();
  }

  async function transcribe() {
    if (!value) return;
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("audio", value.blob, "voice");
      fd.append("consent", "yes");
      fd.append("locale", locale);
      const res = await fetch("/api/intake/transcribe", { method: "POST", body: fd, credentials: "include", headers: authHeaders() });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok || !body.text) throw new Error(body.error || "failed");
      onTranscript(body.text);
    } catch {
      setError(L("تعذّر تحويل التسجيل إلى نص. يمكنك الاستماع إليه وكتابة طلبك.", "The recording could not be converted. You can listen to it and type your request."));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) return null;

  if (state === "recording") {
    return (
      <div className="flex items-center gap-2" role="status" aria-live="polite">
        <span className="relative flex size-3" aria-hidden><span className="absolute inline-flex size-full animate-ping rounded-full bg-red-400 opacity-75" /><span className="relative inline-flex size-3 rounded-full bg-red-500" /></span>
        <span className="text-sm tabular-nums text-foreground" dir="ltr">{fmtClock(seconds)}</span>
        <span className="sr-only">{L("جارٍ التسجيل", "Recording")}</span>
        <Button type="button" size="sm" variant="outline" onClick={stop} className="h-9"><Square className="size-3.5 fill-current" aria-hidden />{L("إيقاف", "Stop")}</Button>
      </div>
    );
  }

  if (value && url) {
    return (
      <div className="w-full space-y-2">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/50 px-2.5 py-1.5">
          <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} className="hidden" />
          <Button type="button" size="icon" variant="ghost" className="size-9" onClick={togglePlay} aria-label={playing ? L("إيقاف مؤقت", "Pause") : L("استماع للتسجيل", "Play the recording")}>{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}</Button>
          <span className="text-xs text-muted-foreground">{L("تسجيل صوتي", "Voice note")} · <span dir="ltr" className="tabular-nums">{fmtClock(value.seconds)}</span></span>
          <span className="ms-auto flex items-center gap-1">
            <Button type="button" size="icon" variant="ghost" className="size-9" onClick={() => { onChange(null); void start(); }} aria-label={L("إعادة التسجيل", "Record again")}><RotateCcw className="size-4" aria-hidden /></Button>
            <Button type="button" size="icon" variant="ghost" className="size-9 text-destructive" onClick={() => onChange(null)} aria-label={L("حذف التسجيل", "Delete the recording")}><Trash2 className="size-4" aria-hidden /></Button>
          </span>
        </div>
        {canTranscribe && signedIn && (
          <Button type="button" size="sm" variant="outline" onClick={() => void transcribe()} disabled={busy} className="h-9">{busy ? <Spinner /> : <Wand2 className="size-4" aria-hidden />}{L("تحويل إلى نص", "Convert to text")}</Button>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {canTranscribe
            ? signedIn
              ? L("عند الضغط على «تحويل إلى نص» يُرسل التسجيل إلى خدمة التحويل ولا نحتفظ به. يمكنك تعديل النص بعدها.", "Pressing «Convert to text» sends the recording to the transcription service; we do not keep it. You can edit the text afterwards.")
              : L("التسجيل محفوظ على جهازك. سجّل دخولك لاحقاً لتحويله إلى نص.", "The recording stays on your device. Sign in later to convert it to text.")
            : L("التسجيل محفوظ على جهازك فقط. التحويل التلقائي إلى نص غير مفعّل حالياً، فاكتب طلبك بعد الاستماع إليه.", "The recording stays on this device only. Automatic conversion to text is not enabled yet, so type your request after listening.")}
        </p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    );
  }

  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => void start()} className="h-10 gap-1.5 px-3 text-muted-foreground hover:text-foreground" aria-label={L("سجّل طلبك بصوتك", "Record your request")}>
        <Mic className="size-[18px]" aria-hidden /><span className="hidden sm:inline">{L("تسجيل صوتي", "Voice")}</span>
      </Button>
      {state === "error" && <p role="alert" className="basis-full text-xs text-destructive">{error}</p>}
    </>
  );
}
