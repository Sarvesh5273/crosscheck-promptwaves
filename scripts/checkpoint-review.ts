import assert from "node:assert/strict";
import { factsAt } from "../src/lib/public-registry.ts";
import { verifyPublicSubmission } from "../src/lib/public-shock.ts";
import { buildPublicCouncilPacket } from "../src/lib/public-council.ts";
import { councilProviderPlan, runCouncil } from "../src/lib/council.ts";
import { withHostedBudget } from "../src/lib/spend-guard.ts";

const cutoff = "2026-10-31T23:59:59.999Z";
const facts = factsAt(cutoff);
const documentUrl = (url: string) => url.split("#")[0];
const revenue = facts.filter(f => f.kind === "filing" && f.metric === "operating-revenue" && f.periodEnd === "2026-09-30" &&
  f.url.startsWith("https://www.sec.gov/Archives/"));
const quarter = revenue.find(q => q.months === 3 && revenue.some(h => h.months === 6 && documentUrl(h.url) === documentUrl(q.url)));
const half = quarter && revenue.find(f => f.months === 6 && documentUrl(f.url) === documentUrl(quarter.url) && f.unit === quarter.unit &&
  f.scope === quarter.scope && f.basis === quarter.basis && f.entity === quarter.entity);
assert.ok(quarter && typeof quarter.value === "number" && half && typeof half.value === "number", "Missing comparable public filing periods.");
const check = (amount: number) => verifyPublicSubmission({
  text: `For the quarter ended September 30, 2026, Infosys reported consolidated operating revenue of INR ${amount} crore.`,
  cutoff, sourceUrl: documentUrl(quarter.url), acceptedIds: [],
}, facts);
const supported = check(quarter.value), wrongPeriod = check(half.value);
assert.equal(supported.length, 1);
assert.equal(supported[0].status, "supported");
assert.ok(supported[0].factIds.includes(quarter.id));
assert.equal(wrongPeriod.length, 1);
assert.equal(wrongPeriod[0].status, "contradicted");
console.log(`${quarter.url}\nQuarterly revenue (${quarter.value} ${quarter.unit}): ${supported[0].status}; ` +
  `six-month amount (${half.value} ${half.unit}) presented as quarterly: ${wrongPeriod[0].status}.`);

// Both entry points project the same registry contract. Restrict this hearing
// to the chosen filing and its calculations, independent of provider selection.
const packet = buildPublicCouncilPacket(facts.filter(f => documentUrl(f.url) === documentUrl(quarter.url)), cutoff);
console.log(`Public filing packet: ${packet.evidence.length} observations as of ${packet.asOf}.`);
if (process.argv.includes("--council")) {
  const plan = await councilProviderPlan();
  if (!plan) {
    console.error("Council not run: configure a supported inference provider. No model result or usage was generated.");
    process.exitCode = 2;
  } else {
    const result = await withHostedBudget(plan, permit => runCouncil(packet, undefined, undefined, permit, undefined, plan.fingerprint));
    console.log(JSON.stringify({ source: quarter.url, status: result.status, issue: result.issue,
      findings: result.findings, rebuttal: result.rebuttal, verdict: result.verdict,
      stageReceipts: result.stageReceipts,
      attempts: result.attempts.map(a => ({ stage: a.stage, model: a.model, status: a.status, elapsedMs: a.elapsedMs, usage: a.usage })),
    }, null, 2));
    if (result.status !== "complete") process.exitCode = 1;
  }
}
