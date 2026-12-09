// Checkpoint harness for the existing verifier and council. Only SEC filing facts
// enter this packet. No exchange prices, private snapshots or recorded replies.
import assert from "node:assert/strict";
import { publicFiling, publicFilingComparison } from "../src/lib/public-filings.ts";
import { verifyStructured, type TrustedRelease } from "../src/lib/ingestion.ts";
import { councilProviderPlan, runCouncil, type ResearchPacket } from "../src/lib/council.ts";
import { withHostedBudget } from "../src/lib/spend-guard.ts";

const quarter = publicFilingComparison("quarter");
const halfYear = publicFilingComparison("halfYear");
const common = { entity: "infosys", scope: "consolidated", periodEnd: "2026-09-30" } as const;
const source = { id: "sec-results", url: publicFiling.exhibit, published: publicFiling.filed };
const sources: TrustedRelease[] = [
  { ...source, eventId: "quarter-revenue", fact: { ...common, kind: "filing", metric: "operating-revenue", months: 3, amountCrore: quarter.current.revenue } },
  { ...source, eventId: "half-year-revenue", fact: { ...common, kind: "filing", metric: "operating-revenue", months: 6, amountCrore: halfYear.current.revenue } },
  { ...source, eventId: "quarter-profit", fact: { ...common, kind: "filing", metric: "net-profit", months: 3, amountCrore: quarter.current.profit } },
];
const claim = (amount: number) => `For the quarter ended September 30, 2026, Infosys reported consolidated operating revenue of INR ${amount} crore.`;
const check = (text: string) => verifyStructured({ text, source: publicFiling.exhibit }, publicFiling.filed, [], sources);
const supported = check(claim(quarter.current.revenue)), wrongPeriod = check(claim(halfYear.current.revenue));
assert.equal(supported?.status, "corroborated");
assert.equal(wrongPeriod?.status, "contradicted");
console.log(`SEC accession ${publicFiling.accession}: quarterly amount ${supported.status}; six-month amount presented as a quarter ${wrongPeriod.status}.`);
console.log(`Calculated from the returned filing cells: revenue growth ${quarter.growth.revenue.toFixed(2)}%, profit growth ${quarter.growth.profit.toFixed(2)}%, margin change ${quarter.margin.differencePoints.toFixed(2)} pp.`);

if (process.argv.includes("--council")) {
  const movement = (n: number) => n > 0 ? "up" as const : n < 0 ? "down" as const : "flat" as const;
  const gap = quarter.growth.profit - quarter.growth.revenue;
  const packet: ResearchPacket = {
    asOf: publicFiling.filed, company: publicFiling.issuer, quantitativeMode: "reported-comparisons",
    reviewObservationIds: ["revenue", "profit_growth", "profit_margin"],
    evidence: [
      { id: "revenue", category: "filing", trends: [{metric:"revenue",direction:movement(quarter.growth.revenue)}],
        statement: `Consolidated quarterly operating revenue was INR ${quarter.current.revenue} crore versus ${quarter.prior.revenue} crore a year earlier.` },
      { id: "profit_growth", category: "filing", trends: [{metric:"profit",direction:movement(quarter.growth.profit)},{metric:"revenue",direction:movement(quarter.growth.revenue)}],
        growthComparison: {left:"profit",right:"revenue",relation:gap < 0 ? "lower" : gap > 0 ? "higher" : "equal"},
        statement: `Quarterly group profit was INR ${quarter.current.profit} crore versus ${quarter.prior.profit} crore; profit growth was ${quarter.growth.profit.toFixed(2)}% versus revenue growth of ${quarter.growth.revenue.toFixed(2)}%.` },
      { id: "profit_margin", category: "filing", trends: [{metric:"margin",direction:movement(quarter.margin.differencePoints)}],
        statement: `After-tax group profit divided by operating revenue was ${quarter.margin.current.toFixed(2)}% versus ${quarter.margin.prior.toFixed(2)}% in the comparison quarter.` },
    ],
  };
  const plan = await councilProviderPlan();
  if (!plan) {
    console.error("Council not run: configure a supported inference provider. No model result or usage was generated.");
    process.exitCode = 2;
  } else {
    const result = await withHostedBudget(plan, permit => runCouncil(packet, undefined, undefined, permit));
    console.log(JSON.stringify({ source: publicFiling.exhibit, status: result.status, issue: result.issue,
      findings: result.findings, rebuttal: result.rebuttal, verdict: result.verdict,
      attempts: result.attempts.map(a => ({ stage: a.stage, model: a.model, status: a.status, elapsedMs: a.elapsedMs, usage: a.usage })),
    }, null, 2));
    if (result.status !== "complete") process.exitCode = 1;
  }
}
