import { createHash } from "node:crypto";
import type { ResearchPacket } from "./council.ts";
import { researchView } from "./research.ts";
import { reported } from "./evidence.ts";
import type { SensitivityReport } from "./sensitivity.ts";
import { earningsBridge, financialObservations } from "./financials.ts";

export type ApprovedObservation = ResearchPacket["evidence"][number] & {
  sources: { label: string; url: string; locator: string }[];
  limitation: string;
  reading?: string;
  invalidatedBy: string;
  alternativeCheck?: string;
  sourceDigest?: string;
  issuerPublication?: boolean;
  published?: string;
  administrative?: boolean;
  contextOnly?: boolean;
  trends?: { metric: "revenue" | "profit" | "expenses" | "margin" | "repo-rate"; direction: "up" | "down" | "flat" }[];
};
type Desk = ReturnType<typeof researchView>;
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
const direction = (n: number) => n > 0 ? "up" as const : n < 0 ? "down" as const : "flat" as const;

/** Boundary between acquisition and inference. Neither a feed item's text nor
 * HTML, source-supplied directions, user dates, or an entire desk object is serialized. */
export function buildPacket(desk: Desk, captureDate: string, live: ApprovedObservation[], sensitivity: SensitivityReport | null,
  processing: "local" | "hosted" = "local") {
  const { current, card } = desk;
  const accepted = desk.evidence.filter(d => current.evidenceIds.includes(d.id));
  const citation = (e: typeof accepted[number]) => ({ label: e.issuer, url: e.url, locator: e.locator });
  const references: ApprovedObservation[] = [];
  const filing = accepted.find(d => d.id === "infy-q2");
  if (filing) {
    const growth = (reported.quarter / reported.priorQuarter - 1) * 100;
    references.push({
      id: "revenue", category: "filing",
      statement: `Consolidated September-quarter operating revenue was INR ${reported.quarter} crore versus ${reported.priorQuarter} crore a year earlier (${growth.toFixed(2)}% change).`,
      reading: `The comparable filing shows ${growth === 0 ? "unchanged" : growth > 0 ? "higher" : "lower"} historical revenue; operating revenue alone does not establish profitability or future returns.`,
      limitation: "A reported revenue change does not measure margin, cash flow or subsequent share returns.",
      invalidatedBy: "A restated comparable consolidated filing changes the revenue comparison.",
      alternativeCheck: "A later comparable filing reverses the growth trend, weakening the inference that operating momentum persists.",
      sources: [citation(filing)], sourceDigest: filing.digest,
      trends: [{ metric: "revenue", direction: direction(growth) }],
    });
  }
  if (desk.financials) {
    const { quarter } = desk.financials.metrics;
    for (const fact of financialObservations(desk.reviewDate, desk.financials)) {
      if (fact.id === "profit_growth" && quarter.profitGrowth.value !== null && quarter.revenueGrowth.value !== null) {
        fact.trends = [{ metric: "profit", direction: direction(quarter.profitGrowth.value) },
          { metric: "revenue", direction: direction(quarter.revenueGrowth.value) }];
        const difference = quarter.profitGrowth.value - quarter.revenueGrowth.value;
        fact.growthComparison = { left: "profit", right: "revenue", relation: difference === 0 ? "equal" : difference > 0 ? "higher" : "lower" };
      } else if (fact.id === "profit_margin" && quarter.netMargin.change.value !== null) {
        fact.trends = [{ metric: "margin", direction: direction(quarter.netMargin.change.value) }];
      } else if (fact.id === "expense_growth" && quarter.expenseGrowth.value !== null) {
        fact.trends = [{ metric: "expenses", direction: direction(quarter.expenseGrowth.value) }];
      }
      references.push(fact);
    }
    const bridge = earningsBridge(desk.financials);
    const { receipt } = desk.financials;
    references.push({
      id: "profit_bridge", category: "filing", sourceDigest: receipt.source.sha256,
      statement: `September-quarter year-over-year group profit change, INR crore: change in revenue + other income change − expense change − net tax change: ${bridge.formula}.`,
      reading: "Other income and tax also enter after-tax profit. Net margin does not isolate operating efficiency.",
      limitation: "This is an accounting reconciliation, not evidence of why customers, employees or tax authorities acted.",
      invalidatedBy: "A correction to a comparable income, expense or signed tax cell changes the reconciled profit difference.",
      sources: [{ label: "Infosys consolidated Ind AS · profit change reconciliation", url: receipt.url,
        locator: `Three months ended ${receipt.columns.quarter.end} / ${receipt.columns.priorQuarter.end} (₹ crore): ${bridge.terms.map(t =>
          `${t.label}: ${t.current.printed} / ${t.prior.printed}`).join("; ")}. Signed current + deferred tax. ${bridge.formula}.` }],
    });
  }
  const policy = current.policyContext;
  const policyDocs = accepted.filter(d => d.eventId.startsWith("rbi-repo-"));
  const latestPolicyDocs = policyDocs.filter(d => d.published === policy?.rateDate);
  let path = "No verified policy rate at this cutoff.";
  if (policy?.rate != null && latestPolicyDocs.length) {
    const rate = policy.rate.toFixed(2);
    path = policy.endpointChangeBps === null
      ? `Only one distinct policy decision is accepted (${policy.rateDate}, ${rate}%). The change between policy observations cannot be estimated.`
      : `The repo rate changed by ${policy.endpointChangeBps > 0 ? "+" : ""}${policy.endpointChangeBps} bp between verified endpoints ${policy.firstDate} and ${policy.rateDate}, ending at ${rate}%.`;
    references.push({
      id: "policy_level", category: "policy",
      statement: `Latest accepted policy repo rate: ${rate}% on ${policy.rateDate}. Multiple documents for one vote are one economic event.`,
      reading: "The current verified policy decision informs risk assumptions, but it does not identify a company's earnings sensitivity.",
      limitation: "One policy level cannot establish a future equity return.",
      invalidatedBy: "A newer verified decision or an official correction changes the applicable rate.",
      sources: latestPolicyDocs.map(citation),
      sourceDigest: createHash("sha256").update(JSON.stringify(latestPolicyDocs.map(d => d.digest))).digest("hex"),
    }, {
      id: "policy_path", category: "policy", statement: path, contextOnly: true,
      reading: policy.endpointChangeBps === null ? "The verified rate level informs stress assumptions, but the rate path across decisions is not yet established."
        : `The measured ${policy.endpointChangeBps > 0 ? "tightening" : policy.endpointChangeBps < 0 ? "easing" : "flat path"} between verified endpoints adds macro risk context; the impact on Infosys is not measured.`,
      limitation: "Policy exposure is a scenario risk. These policy observations do not establish an Infosys price response.",
      invalidatedBy: "A corrected resolution or another verified endpoint changes the measured policy path.",
      sources: policyDocs.map(citation), sourceDigest: createHash("sha256").update(JSON.stringify(policyDocs.map(d => d.digest))).digest("hex"),
      ...(policy.endpointChangeBps !== null && { trends: [{ metric: "repo-rate", direction: direction(policy.endpointChangeBps) }] }),
    });
  }
  if (card?.status === "available") {
    const source = { label: `${card.exchange} ${card.symbol} · calculated forecast`, url: card.sourceUrl,
      locator: `${card.originDate}–${card.observationDate}, derived receipt ${card.id}` };
    references.push({
      id: "price_history", category: "forecast",
      statement: `At ${card.observationDate}, ${card.upWindows} of ${card.settledWindows} settled windows ended higher. The issued smoothed probability of a higher close after ${card.horizonSessions} sessions was ${pct(card.probability)}.`,
      reading: `The historical frequency has ${card.direction === "higher" ? "an upward lean" : card.direction === "not-higher" ? "a non-increase lean" : "no lean"}; whether it deserves weight depends on the matched benchmark.`,
      limitation: "This is a historical frequency, not evidence that a particular announcement predicts the next return.",
      invalidatedBy: "A correction to the split basis, closes or set of settled windows changes the estimate.",
      alternativeCheck: "Prospectively settled forecast windows no longer support the estimated direction; that weakens the extrapolation, not the historical count.",
      sources: [source],
    });
    if (card.backtest.modelBrier !== null && card.backtest.naiveBrier !== null) {
      references.push({
        id: "backtest", category: "forecast",
        statement: `The issued model's historical walk-forward Brier error is ${card.backtest.modelBrier.toFixed(6)} versus ${card.backtest.naiveBrier.toFixed(6)} for the constant benchmark on ${card.backtest.sampleSize} matched windows. Lower is better.`,
        limitation: "A descriptive score on this issuer and alignment does not establish a reliable forward advantage.",
        invalidatedBy: "New prospectively settled observations change the matched error comparison.",
        sources: [source],
      });
    }
    const range = sensitivity?.allOffsets.expandingProbability;
    if (sensitivity && range) {
      references.push({
        id: "alignment", category: "risk",
        statement: `Moving the first training session across all ${sensitivity.allOffsets.offsetCount} offsets produces estimates from ${pct(range.min)} to ${pct(range.max)}. Windows across offsets overlap.`,
        limitation: "The range measures alignment sensitivity, not a confidence interval or a menu of forecasts to choose from.",
        invalidatedBy: "A preregistered test on new price history shows stable estimates across all offsets, weakening the inference that alignment risk persists.",
        alternativeCheck: "A correction to the original price history changes the measured spread between offsets.",
        sources: [{ ...source, locator: `${sensitivity.method.version}; input ${sensitivity.forecastVersion}` }],
      });
    }
  }
  const book = desk.portfolio;
  if (book) references.push({
    id: "allocation_policy", category: "risk",
    statement: `The hypothetical long-only rule caps a company at ${pct(book.policy.nameCap)} and a sector at ${pct(book.policy.sectorCap)} of target NAV. A name needs ${book.policy.minWindows} settled windows and a positive long signal. These are design assumptions.`,
    reading: "A financial disclosure is not a settled price outcome. The allocation rule can retain cash even when business results improve.",
    limitation: "Policy targets constrain orders; they do not guarantee future returns or a maximum loss.",
    invalidatedBy: "A new approved risk policy changes the sizing or exposure constraints.",
    sources: [{ label: "Published strategy specification", url: "#portfolio-detail", locator: book.policy.version }],
  });
  const scenario = book
    ? `Applying an assumed ${current.bankDeclinePct}% bank decline to the two bank positions marked on ${book.observationDate} gives a hypothetical loss of INR ${current.stressLossRupees.toFixed(2)} on INR ${book.nav.toFixed(2)} simulated NAV.`
    : desk.portfolioEdition ? "No eligible portfolio mark at this cutoff; a portfolio stress loss is unavailable."
    : `Assumed bank decline ${current.bankDeclinePct}% gives a hypothetical INR ${current.stressLossRupees} loss on INR ${current.capital} of scenario capital. This is not a realized loss.`;
  references.push({
    id: "paper_stress", category: "risk", statement: scenario,
    limitation: "The paper stress result depends on assumed shocks and bank exposure; it does not bound real losses.",
    invalidatedBy: "Changing the assumed decline or the paper holdings changes the computed loss.",
    sources: [{ label: "Crosscheck paper stress calculation", url: book ? "#portfolio-detail" : "#compare-title",
      locator: book ? `Paper book ${book.id}, ${book.observationDate}, each bank's marked value × assumed decline.`
        : desk.portfolioEdition ? "No eligible price-based portfolio marks." : `Decision ${current.hash}; capital × bank weight × assumed decline` }],
  });
  const periodEnd = desk.financials?.rows.profit.cells.quarter.end;
  for (const observation of live) {
    references.push(observation.issuerPublication && periodEnd && observation.published && observation.published > periodEnd
      ? { ...observation, limitation: `${observation.limitation} This publication postdates the reported quarter; it cannot by itself establish the cause of that quarter’s result.` }
      : observation);
  }

  // No current licence has been verified for transferring exchange data or its
  // derived values to a hosted processor. Keep those private book/forecast
  // calculations on the desk. The hosted quant examines actual filing arithmetic.
  const privateMarket = (r: ApprovedObservation) => r.category === "price" || r.category === "forecast" ||
    r.id === "alignment" || r.id === "paper_stress";
  const usable = processing === "hosted" ? references.filter(r => !privateMarket(r)) : references;
  // The allowed readings point to their evidence. The model chooses emphasis, raises
  // objections, and authors its public interpretation; it does not supply any values.
  const packet: ResearchPacket = {
    company: "Infosys Limited (NSE:INFY)", asOf: captureDate,
    ...(processing === "hosted" && desk.financials && { quantitativeMode: "reported-comparisons" as const }),
    evidence: usable.map(({ id, category, statement, sourceDigest, sources, trends, administrative, growthComparison, contextOnly, issuerScope }) => ({
      id, category, statement, digest: sourceDigest ?? createHash("sha256").update(JSON.stringify(sources)).digest("hex"),
      ...(trends && { trends }), ...(administrative && { administrative }), ...(growthComparison && { growthComparison }),
      ...(contextOnly && { contextOnly }),
      ...(issuerScope && { issuerScope }),
    })),
    reviewObservationIds: usable.filter(r => r.issuerPublication).map(r => r.id),
    interpretations: usable.map(r => ({
      id: r.id, statement: r.id === "profit_margin" && r.reading ? `${r.reading} ${r.limitation}` : r.reading ?? r.limitation, factIds: [r.id],
      conditionIds: r.alternativeCheck ? [`check_${r.id}`, `retest_${r.id}`] : [`check_${r.id}`],
    })),
    conditions: usable.flatMap(r => [
      { id: `check_${r.id}`, statement: r.invalidatedBy },
      ...(r.alternativeCheck ? [{ id: `retest_${r.id}`, statement: r.alternativeCheck }] : []),
    ]),
  };
  return {
    packet, references, withheldIds: references.filter(r => !usable.includes(r)).map(r => r.id), risk: {
      policyPath: path, scenario,
      forecastLimit: references.find(r => r.id === "alignment")?.statement ?? "No matching alignment study for this forecast.",
    },
  };
}
