import { publicFiling, publicFilingComparison } from "./public-filings.ts";
import type { TrustedRelease } from "./ingestion.ts";
import type { PolicyDocument } from "./policy-sources.ts";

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
export const revenueEvent = "infy-revenue-2026q2";

const rows = [
  { key: "revenue", metric: "operating-revenue", label: "Revenue from operations", id: "infy-q2", eventId: revenueEvent },
  { key: "profit", metric: "net-profit", label: "Profit for the period", id: "infy-sec-profit", eventId: "infy-profit-2026-09-30" },
  { key: "expenses", metric: "total-expenses", label: "Total expenses", id: "infy-sec-expenses", eventId: "infy-expenses-2026-09-30" },
] as const;

export const filingObservations: TrustedRelease[] = rows.map(({ key, metric, label, id, eventId }) => ({
  id, eventId, url: publicFiling.exhibit, published: publicFiling.filed,
  fact: { kind: "filing", entity: "infosys", metric, scope: "consolidated",
    periodEnd: "2026-09-30", months: 3, amountCrore: quarter.current[key] },
  relatedCells: [
    { amountCrore: halfYear.current[key], label: `the six-month column for ${label.toLowerCase()}` },
    ...(key === "profit" ? [{ amountCrore: quarter.current.owners, label: "profit attributable to owners rather than total group profit" }] : []),
  ],
}));

export const evidence: Evidence[] = rows.map(({ key, label, id, eventId }) => {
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
    locator: `First consolidated audited results table, row “${label}”; numeric columns 1 and 3 (quarter), 4 and 5 (half-year).`,
    passage: table.columns.map(c => `${label}, ${c.header}: 2026: ${c.cells["2026"]}; 2025: ${c.cells["2025"]}`).join("\n"),
    period: "Quarter and half-year ended September 30, 2026 and 2025.", unit: "INR crore",
    calculation: `Quarterly year-over-year change: (${quarter.current[key]} − ${quarter.prior[key]}) / ${quarter.prior[key]} × 100 = ${quarter.growth[key].toFixed(2)}% (rounded).`,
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
