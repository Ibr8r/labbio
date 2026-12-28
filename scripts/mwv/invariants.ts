/**
 * MWV: the database invariants (server/testkit/invariants.ts) over a whole database. SELECT only.
 *   DATABASE_URL=… pnpm exec tsx scripts/mwv/invariants.ts [--json]      exit 1 when a rule is broken
 */
import { checkInvariants, RULE_COUNT } from "../../server/testkit/invariants";
const out = await checkInvariants();
if (process.argv.includes("--json")) console.log(JSON.stringify({ rules: RULE_COUNT, broken: out }, null, 1));
else {
  console.log(`invariants: ${RULE_COUNT} rules, ${out.length} broken`);
  for (const b of out) console.log(`  [${b.group}] ${b.name}: ${b.ids.join(", ")}`);
}
process.exit(out.length ? 1 : 0);
