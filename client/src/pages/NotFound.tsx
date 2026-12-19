import { Button } from "@/components/ui/button";
import { AlertCircle, Home } from "lucide-react";
import { useEffect } from "react";
import { useLocation } from "wouter";
import { useI18n } from "@/i18n";

const NOT_FOUND_PATH = "/404";

export default function NotFound() {
  const [, setLocation] = useLocation();
  const { L } = useI18n();
  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots"; robots.content = "noindex"; document.head.appendChild(robots);
    if (window.location.pathname.replace(/\/$/, "") !== NOT_FOUND_PATH) window.history.replaceState({}, "", NOT_FOUND_PATH);
    return () => robots.remove();
  }, []);
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background px-4">
      <div className="surface w-full max-w-lg p-8 text-center">
        <div className="mb-6 flex justify-center"><div className="grid size-16 place-items-center rounded-full bg-destructive/10"><AlertCircle className="size-10 text-destructive" /></div></div>
        <h1 className="mb-2 text-4xl font-bold text-foreground">404</h1>
        <h2 className="mb-4 text-xl font-semibold text-foreground">{L("الصفحة غير موجودة", "Page not found")}</h2>
        <p className="mb-8 leading-relaxed text-muted-foreground">{L("الرابط الذي فتحته غير متاح أو تم نقله.", "The link you opened is unavailable or has moved.")}</p>
        <Button onClick={() => setLocation("/")}><Home className="me-2 size-4" />{L("العودة للرئيسية", "Go home")}</Button>
      </div>
    </div>
  );
}
