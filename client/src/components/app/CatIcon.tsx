import { Hammer, Paintbrush, Zap, Umbrella, Wrench, DraftingCompass, Code, Megaphone, Camera, Briefcase, Scale, Truck, Car, PartyPopper, Package, Factory, HeartPulse, House, ShieldCheck, Building2, Sun, MoreHorizontal, Boxes, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const MAP: Record<string, LucideIcon> = { Hammer, Paintbrush, Zap, Umbrella, Wrench, DraftingCompass, Code, Megaphone, Camera, Briefcase, Scale, Truck, Car, PartyPopper, Package, Factory, HeartPulse, House, ShieldCheck, Building2, Sun, MoreHorizontal };

/** Icon by catalog `icon` name (seeded data), with a safe fallback. */
export function CatIcon({ name, className }: { name?: string | null; className?: string }) {
  const I = (name && MAP[name]) || Boxes;
  return <I className={cn("size-5", className)} aria-hidden />;
}
