/** The site's pages as the app opens them. Pure: tested in site.test.ts. */
import type { Account, AccountKind } from "./accounts";

export const BASE: Record<AccountKind, string> = { buyer: "/app", company: "/company", provider: "/provider", supplier: "/supplier" };

/** The page where this account starts a new request; accounts that sell have none. */
export const newRequestPath = (a: Pick<Account, "kind" | "orgId">) => (a.kind === "buyer" ? "/request?for=me" : a.kind === "company" ? `/request?org=${a.orgId}` : null);

export type Section = { path: string; label: string; icon: string };
const SECTIONS: Record<AccountKind, [string, string, string][]> = {
  buyer: [["", "nav.dashboard", "grid-outline"], ["/transactions", "nav.transactions", "git-network-outline"], ["/projects", "nav.projectsMine", "cube-outline"], ["/contracts", "nav.contracts", "document-text-outline"], ["/invoices", "nav.finance", "wallet-outline"], ["/warranties", "nav.warranties", "shield-checkmark-outline"], ["/neighbourhood", "nav.neighbourhood", "people-outline"], ["/sites", "nav.sites", "home-outline"]],
  company: [["", "nav.dashboard", "grid-outline"], ["/transactions", "nav.transactions", "git-network-outline"], ["/projects", "nav.projects", "cube-outline"], ["/contracts", "nav.contractsLpo", "document-text-outline"], ["/invoices", "nav.finance", "wallet-outline"], ["/warranties", "nav.warrantiesCo", "shield-checkmark-outline"], ["/approvals", "nav.teamHub", "people-outline"]],
  provider: [["", "nav.dashboard", "grid-outline"], ["/quotes", "nav.quotes", "pricetag-outline"], ["/transactions", "nav.transactions", "git-network-outline"], ["/projects", "nav.projects", "cube-outline"], ["/packages", "nav.packages", "pricetags-outline"], ["/sourcing", "nav.sourcing", "swap-horizontal-outline"], ["/contracts", "nav.contracts", "document-text-outline"], ["/invoices", "nav.finance", "wallet-outline"], ["/warranties", "nav.warrantiesGiven", "shield-checkmark-outline"], ["/neighbourhood", "nav.neighbourhood", "people-outline"]],
  supplier: [["", "nav.dashboard", "grid-outline"], ["/quotes", "nav.quotes", "pricetag-outline"], ["/catalog", "nav.store", "storefront-outline"], ["/orders", "nav.ordersHub", "car-outline"], ["/transactions", "nav.transactions", "git-network-outline"], ["/projects", "nav.supplyProjects", "cube-outline"], ["/contracts", "nav.contracts", "document-text-outline"], ["/invoices", "nav.finance", "wallet-outline"], ["/warranties", "nav.warrantiesGiven", "shield-checkmark-outline"]],
};
const SETTINGS: Record<AccountKind, string> = { buyer: "/account/phone", company: "/company/settings", provider: "/provider/profile", supplier: "/supplier/company" };

export function sectionsOf(kind: AccountKind): Section[] {
  return [
    ...SECTIONS[kind].map(([p, label, icon]) => ({ path: BASE[kind] + p, label, icon })),
    { path: SETTINGS[kind], label: "nav.settingsAll", icon: "options-outline" },
    { path: `${BASE[kind]}/support`, label: "nav.helpHub", icon: "help-circle-outline" },
  ];
}

/** Screens the app has of its own; every other address opens as a page of the site. */
export function nativeRoute(path: string): string | null {
  const m = /^\/(?:app|company|provider|supplier)\/messages\/([0-9A-Z]{26})(?:$|[?#])/.exec(path);
  return m ? `/messages/${m[1]}` : null;
}

export type Verdict = "page" | "file" | "outside" | "block";
/** What to do with an address a page of the site wants to go to. Only our own site is ever shown inside the app. */
export function verdict(url: string, origin: string): Verdict {
  if (url === "about:blank") return "page";
  const same = url === origin || ["/", "?", "#"].some((c) => url.startsWith(origin + c));
  if (same) return /^\/api\/(files|pdf)\//.test(url.slice(origin.length)) ? "file" : "page";
  return /^(https:|tel:|mailto:|whatsapp:|geo:)/i.test(url) ? "outside" : "block";
}

/** The id in /api/files/<id>; null for the longer, already signed addresses. */
export const siteFileId = (url: string) => /\/api\/files\/([0-9A-Z]{26})(?:$|[?#])/.exec(url)?.[1] ?? null;

export const isSignInPage = (url: string, origin: string) => /^\/login\/?(?:$|[?#])/.test(url.slice(origin.length)) && url.startsWith(origin);

/**
 * Runs before the page's own code: the app's language, look and account, and no second title bar.
 * Files the page builds itself (exports) are handed to the app, because a page inside an app cannot save them.
 */
export function bootScript(o: { locale: "ar" | "en"; dark: boolean; userId: number; account: Pick<Account, "kind" | "orgId"> }): string {
  const store: Record<string, string> = { "labbio-locale": o.locale, "labbio-theme": o.dark ? "dark" : "light", [`labbio-tour:${o.userId}:${o.account.kind}`]: "1" };
  if (o.account.orgId) store[`labbio-active-org:${o.userId}:${o.account.kind}`] = o.account.orgId;
  // "<" is escaped so a value can never close a script element
  return `(function(){try{
var s=${JSON.stringify(store).replace(/</g, "\\u003c")};for(var k in s)localStorage.setItem(k,s[k]);localStorage.removeItem("labbio-extra-lang");
var mark=function(){if(document.documentElement)document.documentElement.setAttribute("data-in-app","1")};mark();document.addEventListener("DOMContentLoaded",mark);
var click=HTMLAnchorElement.prototype.click;
var save=function(a){fetch(a.href).then(function(r){return r.blob()}).then(function(b){var f=new FileReader();f.onload=function(){window.ReactNativeWebView.postMessage(JSON.stringify({type:"save",name:a.download||"file",mime:b.type,data:String(f.result).split(",")[1]||""}))};f.readAsDataURL(b)})};
HTMLAnchorElement.prototype.click=function(){if(this.href.indexOf("blob:")===0)save(this);else click.call(this)};
document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href^='blob:']");if(a){e.preventDefault();save(a)}},true);
}catch(e){}})();true;`;
}

export type SavedFile = { name: string; mime: string; data: string };
export function readSave(raw: string): SavedFile | null {
  try {
    const m = JSON.parse(raw) as Record<string, unknown>;
    return m.type === "save" && typeof m.name === "string" && typeof m.mime === "string" && typeof m.data === "string" && m.data ? { name: m.name, mime: m.mime || "application/octet-stream", data: m.data } : null;
  } catch {
    return null;
  }
}

export const safeName = (name: string) => name.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").slice(-100) || "file";
