import {
  Apple, Baby, Boxes, BrickWall, Briefcase, Building2, Calculator, Camera, Car, Code, Construction, DraftingCompass, Dumbbell, Factory, FireExtinguisher,
  Fuel, GraduationCap, Hammer, HardHat, HeartPulse, House, Megaphone, Monitor, MoreHorizontal, Package, Paintbrush, Palette, PartyPopper, PawPrint, Plane,
  Printer, Recycle, Refrigerator, Sailboat, Scale, Shapes, ShieldCheck, Shirt, Smartphone, Sofa, Sparkles, SprayCan, Sprout, Store, Sun, Tags, Tent, Truck,
  Umbrella, UtensilsCrossed, Wrench, Zap, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

const MAP: Record<string, LucideIcon> = {
  Apple, Baby, BrickWall, Briefcase, Building2, Calculator, Camera, Car, Code, Construction, DraftingCompass, Dumbbell, Factory, FireExtinguisher, Fuel,
  GraduationCap, Hammer, HardHat, HeartPulse, House, Megaphone, Monitor, MoreHorizontal, Package, Paintbrush, Palette, PartyPopper, PawPrint, Plane, Printer,
  Recycle, Refrigerator, Sailboat, Scale, Shapes, ShieldCheck, Shirt, Smartphone, Sofa, Sparkles, SprayCan, Sprout, Store, Sun, Tags, Tent, Truck, Umbrella,
  UtensilsCrossed, Wrench, Zap,
};

/** Icon names staff can give a section or a group (the admin editor lists these). */
export const CATEGORY_ICON_NAMES = Object.keys(MAP).sort();

/** Icon by catalog `icon` name (seeded data), with a safe fallback. */
export function CatIcon({ name, className }: { name?: string | null; className?: string }) {
  const I = (name && MAP[name]) || Boxes;
  return <I className={cn("size-5", className)} aria-hidden />;
}
