import { createContext, use, useMemo, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import { prefs } from "@/native/storage";

/** The site's calm palette (client/src/index.css), light and dark. */
const light = {
  bg: "#f6f7f9", text: "#1f2933", card: "#ffffff", muted: "#eef1f4", mutedText: "#5f6b7a", border: "#e6e9ee", input: "#d9dee5",
  heading: "#0c243e", mint: ["#d8f5ee", "#00716b"],
  primary: "#2b7a73", onPrimary: "#ffffff", link: "#2b7a73", accent: "#e1efec", accentText: "#1f5f59", danger: "#b42318",
  buyer: "#3e8f86", company: "#4a6fa5", provider: "#b8693f", supplier: "#7d6bb3",
  neutral: ["#f1f3f5", "#4f5b69"], info: ["#eef2f8", "#2f528a"], run: ["#edf4f3", "#1f5f59"], done: ["#eef4ef", "#2f6f3e"], warn: ["#f4f1ea", "#7a5a12"], bad: ["#f6eeec", "#9a3b2e"],
};
export type Colors = typeof light;
const dark: Colors = {
  ...light,
  bg: "#15181d", text: "#d9dee5", card: "#1c2027", muted: "#20252d", mutedText: "#9aa5b4", border: "#2a303a", input: "#343b46",
  heading: "#eef2f7", mint: ["#163a38", "#7fe0d2"],
  link: "#5fb3a9", accent: "#1f3533", accentText: "#a7dcd5", danger: "#f0a59b",
  neutral: ["#232830", "#b9c2ce"], info: ["#1f2633", "#a9c1ea"], run: ["#1d2d2c", "#9fd8d0"], done: ["#1f2a22", "#a9d6b2"], warn: ["#2a261d", "#e2c27a"], bad: ["#2d2120", "#f0a59b"],
};

export type Mode = "system" | "light" | "dark";
export const isMode = (v: unknown): v is Mode => v === "system" || v === "light" || v === "dark";
const Ctx = createContext<{ c: Colors; isDark: boolean; mode: Mode; setMode: (m: Mode) => void } | null>(null);

export function ThemeProvider({ initial, children }: { initial: Mode; children: ReactNode }) {
  const [mode, setModeState] = useState(initial);
  const system = useColorScheme();
  const isDark = mode === "system" ? system === "dark" : mode === "dark";
  const value = useMemo(() => ({ c: isDark ? dark : light, isDark, mode, setMode: (m: Mode) => { setModeState(m); void prefs.set("theme", m); } }), [isDark, mode]);
  return <Ctx value={value}>{children}</Ctx>;
}

export function useTheme() {
  const v = use(Ctx);
  if (!v) throw new Error("useTheme outside ThemeProvider");
  return v;
}
