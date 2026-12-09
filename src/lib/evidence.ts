import { publicFiling, publicFilingComparison } from "./public-filings.ts";
import { filingObservations, publicFacts } from "./public-registry.ts";
import type { PolicyDocument } from "./policy-sources.ts";
export { filingObservations };

type FilingRow = {
  heading: string; label: string; noteHeader: string; note: string;
  years: readonly ["2026", "2025"];
  columns: { header: string; cells: { "2026": string; "2025": string } }[];
};

export type Evidence = {
  id: string; eventId: string; issuer: string; title: string; url: string;
  published: string; retrieved: string | null; locator: string; passage: string;
  period: string; unit: string; calculation: string | null; sourceNote: string;
  sourceSha256?: string; table?: FilingRow;
};

const quarter = publicFilingComparison("quarter");
const halfYear = publicFilingComparison("halfYear");
export const reported = {
  quarter: quarter.current.revenue, priorQuarter: quarter.prior.revenue,
  halfYear: halfYear.current.revenue,
};
export const revenueEvent = filingObservations[0].eventId;
const metricKeys = { "operating-revenue": "revenue", "net-profit": "profit", "total-expenses": "expenses" } as const;
export const evidence: Evidence[] = filingObservations.map(release => {
  if (release.fact.kind !== "filing") throw new Error("Expected a registered filing row");
  const { id, eventId } = release, key = metricKeys[release.fact.metric];
  const source = publicFacts.find(f => f.id === id)!;
  const { label } = source;
  const comparison = release.fact.months === 6 ? halfYear : quarter;
  const table: FilingRow = {
    heading: "Consolidated audited results · September comparisons", label, noteHeader: "Unit", note: "INR crore",
    years: ["2026", "2025"], columns: [quarter, halfYear].map(period => ({
      header: `${period.label} ended September 30`,
      cells: { "2026": period.current[key].toLocaleString("en-IN"), "2025": period.prior[key].toLocaleString("en-IN") },
    })),
  };
  return {
    id, eventId, issuer: publicFiling.issuer, title: `Form 6-K, Exhibit 99.3 · ${label}`,
    url: publicFiling.exhibit, published: publicFiling.filed, retrieved: null,
    locator: source.locator, passage: source.passage, sourceSha256: source.digest,
    period: "Quarter and half-year ended September 30, 2026 and 2025.", unit: "INR crore",
    calculation: `${comparison.label} year-over-year change: (${comparison.current[key]} − ${comparison.prior[key]}) / ${comparison.prior[key]} × 100 = ${comparison.growth[key].toFixed(2)}% (rounded).`,
    sourceNote: `Selected cells from the SEC-hosted exhibit, reviewed ${publicFiling.verified}. The intervening June quarter is excluded.`, table,
  };
});

// The resolution text and both measured rates come only from a validated operator receipt.
export function policyEvidence(doc: PolicyDocument): Evidence & { digest: string } {
  return {
    id: doc.id, eventId: `rbi-repo-${doc.published}`, issuer: "Reserve Bank of India", title: doc.title,
    published: doc.published, url: doc.url, retrieved: doc.retrieved, locator: doc.locator,
    passage: doc.passage, period: doc.published, unit: "Change in basis points; repo rate in percent.",
    calculation: `Prior rate = ${doc.afterPct}% − (${doc.changeBps} / 100) = ${doc.beforePct}%.`,
    sourceNote: "RBI resolution obtained by the operator. The prior rate is inferred from the signed change and final rate.",
    digest: doc.digest, sourceSha256: doc.sourceSha256,
  };
}
