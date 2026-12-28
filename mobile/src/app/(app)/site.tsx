import { useLocalSearchParams } from "expo-router";
import { SitePage } from "@/native/SitePage";

export default function Site() {
  const to = String(useLocalSearchParams<{ to: string }>().to ?? "/app");
  return <SitePage to={to.startsWith("/") ? to : "/app"} />;
}
