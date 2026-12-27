// WF-N7: in-process timing of transaction.list on an ISOLATED volume DB (labbio_perf), per account and input; RSS peak.
// usage: DATABASE_URL=…/labbio_perf node --expose-gc --import tsx scripts/perf-tx-list.ts '[[email,account],…]' '[{tab…},…]'
// Read only. Refuses any database whose name does not start with labbio_perf.
import { getDb } from "../server/db";
import * as s from "../drizzle/schema";
import { eq } from "drizzle-orm";
import { loadActor } from "../server/services/core";
import { transactionList } from "../server/services/transactionStage";
const who: Array<[string, string]> = JSON.parse(process.argv[2] ?? "[]");
const inputs = JSON.parse(process.argv[3] ?? '[{"tab":"all"}]');
const mb = (n: number) => Math.round(n / 1048576);
async function main() {
  if (!/\/labbio_(perf|rehearsal_perf)[^/]*$/.test(process.env.DATABASE_URL ?? "")) throw new Error("perf-tx-list runs only on an isolated labbio_perf* database");
  const d = (await getDb())!;
  for (const [email, account] of who) {
    const u = (await d.select().from(s.users).where(eq(s.users.email, email)))[0];
    const a = await loadActor(u as never, account);
    for (const inp of inputs) {
      (global as any).gc?.();
      const h0 = process.memoryUsage();
      let peak = h0.rss; const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
      const t = performance.now();
      const r = await transactionList(a, { account, tab: "active", page: 1, pageSize: 20, ...inp } as never);
      const ms = Math.round(performance.now() - t); clearInterval(iv);
      console.log(JSON.stringify({ email: email.split("@")[0], account: account.slice(0, 12), inp, ms, total: r.total, tabs: r.tabs, items: r.items.length, first: r.items[0]?.requestNo, rssPeakMB: mb(peak), rssBaseMB: mb(h0.rss) }));
    }
  }
  process.exit(0);
}
void main();
