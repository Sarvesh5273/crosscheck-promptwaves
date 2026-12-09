import { createHash, randomUUID } from "node:crypto";
import { initialRun, view, type Run } from "./desk.ts";
import { policyEvidence, reported, type Evidence } from "./evidence.ts";
import { forecastVersion, forecastVersions, type ForecastCard } from "./forecast-book.ts";
import { legacyPolicyDocuments, openingPolicy, policyDocuments, lookupPolicySource, type PolicyDocument } from "./policy-sources.ts";
import { researchClock } from "./clock.ts";
import { sensitivityFor, type SensitivityReport } from "./sensitivity.ts";
import { verify, type FeedItem } from "./verify.ts";
import { stressLoss } from "./risk.ts";
import { extractCandidate } from "./ingestion.ts";
import type { TrustedRelease } from "./ingestion.ts";
import { infosysFinancials, type InfosysFinancials } from "./financials.ts";
import { portfolioFor, portfolioPolicy, type PortfolioBook } from "./portfolio.ts";
import { observedStressFor, type ObservedStress } from "./observed-stress.ts";

// Paths are relative to the private operator's working directory; none ship with
// the app. Current research requires an unambiguous reviewed opening policy receipt,
// data/financials/infosys-fy27-q2-v1.json, data/portfolios/<as-of-date>.json
// and its referenced data/portfolios/<book-id>.json. Optional receipts:
//   data/policy-releases/<release-id>.json (local imports: .local/policy-releases/)
//   data/forecast-versions/<sha256>.json (also .local/forecast-versions/)
//   data/sensitivity/<as-of-date>.json + .local/sensitivity/reviewed-digests.json
//   data/portfolio-risk/<book-id>.json
// Importing this module must not open a desk or read any of those files.
function openingFor(documents: readonly PolicyDocument[]) {
  const policy = openingPolicy(documents);
  return { policy, desk: view(initialRun("current", policy), policy) };
}
type SourcePin = { id: string; digest: string; eventId: string };
type ReviewedInputs = { portfolio: PortfolioBook | null; financials: InfosysFinancials; observedStress?: ObservedStress | null };
type ResearchInputs = { documents: PolicyDocument[]; versions: ForecastCard[]; sensitivity: SensitivityReport | null; reviewed?: ReviewedInputs };
export type ResearchRun = Run & {
  edition: "research-v2"; forecastId: string | null; admitted: SourcePin[];
} & (
  | { runId: string; openedAt: string; reviewDate: string; inputs: ResearchInputs }
  | { runId?: undefined; openedAt?: undefined; reviewDate?: undefined; inputs?: ResearchInputs }
);

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const eventOf = (doc: PolicyDocument) => `rbi-repo-${doc.published}`;

const financialMetrics = { profit: "net-profit", expenses: "total-expenses" } as const;
function statementRecords(f: InfosysFinancials): (Evidence & { digest: string; observation: TrustedRelease })[] {
  return (Object.keys(financialMetrics) as (keyof typeof financialMetrics)[]).map(key => {
    const row = f.rows[key];
    const cells = row.cells;
    const id = `infy-${key}`, eventId = `${id}-${cells.quarter.end}`;
    const passage = `${row.label}\n${f.receipt.columns.quarter.header} ${cells.quarter.end.slice(0,4)}: ${cells.quarter.printed}; ${cells.priorQuarter.end.slice(0,4)}: ${cells.priorQuarter.printed}\n${f.receipt.columns.halfYear.header} ${cells.halfYear.end.slice(0,4)}: ${cells.halfYear.printed}; ${cells.priorHalfYear.end.slice(0,4)}: ${cells.priorHalfYear.printed}`
      + (key === "profit" ? `\n${f.rows.owners.section} ${f.rows.owners.label}, ${cells.quarter.end} quarter: ${f.rows.owners.cells.quarter.printed}.` : "");
    const growth = key === "profit" ? f.metrics.quarter.profitGrowth : f.metrics.quarter.expenseGrowth;
    const observation: TrustedRelease = {
      id, eventId, url: f.receipt.url, published: f.receipt.published,
      fact: { kind: "filing", entity: "infosys", metric: financialMetrics[key], scope: "consolidated",
        periodEnd: cells.quarter.end, months: 3, amountCrore: cells.quarter.value },
      relatedCells: [{ amountCrore: cells.halfYear.value, label: `the six-month column for ${row.label}` },
        ...(key === "profit" ? [{ amountCrore: f.rows.owners.cells.quarter.value, label: "quarterly profit attributable to owners rather than total group profit" }] : [])],
    };
    return {
      id, eventId, url: observation.url, published: observation.published, observation, issuer: f.receipt.issuer, title: `Consolidated statement · ${row.label}`,
      retrieved: f.receipt.source.retrievedAt, locator: `PDF p. ${f.receipt.source.pdfPage}, printed p. ${f.receipt.printedPage}, row “${row.label}”`,
      passage, digest: hash(passage), sourceSha256: f.receipt.source.sha256, period: cells.quarter.end, unit: f.receipt.unit,
      calculation: `${growth.label}: ${growth.formula}${growth.value === null ? " (unavailable)" : ` = ${growth.value.toFixed(2)}%`}.`,
      sourceNote: `Same consolidated Ind AS filing as the revenue row; ${f.receipt.scope}.`,
    };
  });
}

function decision(opening: ReturnType<typeof openingFor>, asOf: string, facts: readonly string[], pins: readonly SourcePin[], library: PolicyDocument[], card: ForecastCard | null, reviewed?: ReviewedInputs) {
  const base = opening.desk.current;
  if (reviewed && reviewed.financials.receipt.published > asOf) {
    throw new Error("Private financial statement unavailable at this cutoff: the operator capture was published later.");
  }
  const admitted = pins.filter(pin => facts.includes(pin.eventId)).map(pin => {
    const doc = library.find(d => d.id === pin.id && d.digest === pin.digest && eventOf(d) === pin.eventId);
    if (!doc) throw new Error("Pinned RBI receipt is unavailable or changed");
    return doc;
  }).sort((a, b) => a.published.localeCompare(b.published));
  const latest = admitted.at(-1);
  const reference = opening.policy;
  const supersedes = latest && latest.published > reference.published;
  const rate = supersedes ? latest.afterPct : reference.afterPct;
  const rateDate = supersedes ? latest.published : reference.published;
  const observations = [
    { date: reference.published, level: reference.afterPct },
    ...admitted.map(d => ({ date: d.published, level: d.afterPct })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const earliest = observations[0];
  const endpointChangeBps = observations.length > 1 ? Math.round(100 * (rate - earliest.level)) : null;
  // These are scenario assumptions, not estimated sensitivities or realized returns.
  const bankDeclinePct = supersedes && latest.changeBps <= 0 ? 4 : base.bankDeclinePct;
  const history = admitted.map(d =>
    `${d.published}: ${d.changeBps > 0 ? "+" : ""}${d.changeBps} bp to ${d.afterPct.toFixed(2)}%.`
  ).join(" ");
  const forecast = card
    ? { target: card.target, probability: card.probability, reason: card.reason }
    : base.forecast;
  const q = reviewed?.financials.metrics.quarter;
  const financialThesis = q && q.profitGrowth.value !== null && q.netMargin.current.value !== null && q.netMargin.prior.value !== null
    ? ` Consolidated profit changed ${q.profitGrowth.value.toFixed(2)}% year over year; net margin was ${q.netMargin.current.value.toFixed(2)}% versus ${q.netMargin.prior.value.toFixed(2)}%.` : "";
  const thesis = `Infosys reported ₹${reported.quarter.toLocaleString("en-IN")} crore of consolidated operating revenue for the September 2026 quarter.${financialThesis} Latest accepted RBI repo rate: ${rate.toFixed(2)}% (${rateDate}).`
    + (history ? ` Additional verified policy history: ${history}` : "")
    + (endpointChangeBps === null ? "" : ` The rate changed by ${endpointChangeBps > 0 ? "+" : ""}${endpointChangeBps} bp between the verified endpoints (${earliest.date} to ${rateDate}).`)
    + " Policy evidence informs the stress test; the price forecast uses only settled price windows.";
  const extraDocs = reviewed ? statementRecords(reviewed.financials) : [];
  const sources = [...base.sources, ...extraDocs.map(d => ({ id: d.id, digest: d.digest, locator: d.locator, url: d.url })), ...admitted.map(d => {
    const e = policyEvidence(d);
    return { id: e.id, digest: e.digest, locator: e.locator, url: e.url };
  })];
  const { hash: _priorHash, ...baseFields } = base;
  const allocation: Partial<ReturnType<typeof reviewedAllocation>> = reviewed ? reviewedAllocation(reviewed, bankDeclinePct) : {};
  const result = {
    ...baseFields, asOf, method: "infosys-research-v2", thesis, sources, evidenceIds: sources.map(s => s.id),
    factIds: [...facts], forecast, forecastId: card?.id ?? null, bankDeclinePct,
    policyContext: { rate, rateDate, firstDate: earliest.date, endpointChangeBps },
    stressLossRupees: stressLoss(base.weights, base.capital, "Bank", bankDeclinePct),
    ...allocation,
  };
  return { ...result, hash: hash(JSON.stringify(result)) };
}

function reviewedAllocation(reviewed: ReviewedInputs, bankDeclinePct: number) {
  const book = reviewed.portfolio;
  const scenario = book?.stress.find(s => s.id === `bank-${bankDeclinePct}`);
  if (!book || !(book.nav > 0) || !scenario || !Number.isFinite(scenario.lossRupees)) {
    throw new Error("Private portfolio stress unavailable: supply the eligible date index and its reviewed book in data/portfolios/.");
  }
  return {
    method: "infosys-four-name-paper-v1", portfolioId: book.id,
    ...(reviewed.observedStress && { observedStressId: reviewed.observedStress.id }),
    financialVersion: reviewed.financials.receipt.version, financialDigest: hash(JSON.stringify(reviewed.financials)),
    weights: [...book.positions.map(p => ({ name: p.symbol, sector: p.sector, weight: p.weight })),
      { name: "Cash", sector: "Cash", weight: book.cash / book.nav }],
    capital: portfolioPolicy.capital, markedNav: book.nav, stressLossRupees: scenario.lossRupees,
  };
}

export function initialResearchRun(instant = new Date()) {
  const clock = researchClock(instant);
  const documents = policyDocuments(clock.reviewDate, "checkpoint");
  const opening = openingFor(documents);
  if (opening.desk.evidence.some(d => d.published > clock.reviewDate)) {
    throw new Error("The server clock predates the publications in the current opening decision.");
  }
  const versions = forecastVersions(clock.reviewDate);
  const card = versions[0] ?? null;
  const portfolio = portfolioFor(clock.reviewDate);
  const inputs = {
    versions, sensitivity: sensitivityFor(card),
    documents,
    reviewed: { financials: infosysFinancials(), portfolio, observedStress: observedStressFor(portfolio) },
  };
  const facts = opening.desk.current.factIds;
  const baselineHash = decision(opening, clock.reviewDate, facts, [], [], card, inputs.reviewed).hash;
  const run: ResearchRun & { runId: string } = {
    edition: "research-v2", mode: "current", runId: randomUUID(), ...clock, inputs, forecastId: card?.id ?? null, baselineHash,
    decisionHash: baselineHash, facts: [...facts], previousFacts: [...facts], admitted: [], attempts: 0, history: [],
  };
  return run;
}

/** Older v2 receipts only stored references. Migrate using their original archive and cutoff. */
export function pinResearchInputs(run: ResearchRun): ResearchRun & { inputs: ResearchInputs } {
  if (run.inputs) return { ...run, inputs: run.inputs };
  const { desk: opening } = openingFor([]);
  const versions = forecastVersions(opening.reviewDate);
  if (run.forecastId && !versions.some(c => c.id === run.forecastId)) versions.push(forecastVersion(run.forecastId));
  const referenced = new Set([...run.admitted.map(pin => pin.id), ...run.history.flatMap(verdict => verdict.evidenceIds)]);
  return { ...run, inputs: { documents: legacyPolicyDocuments(opening.reviewDate, referenced), versions, sensitivity: null } };
}

export function researchView(original: ResearchRun) {
  const run = pinResearchInputs(original);
  const { documents: library, versions } = run.inputs;
  const opening = openingFor(library);
  const reviewDate = run.reviewDate ?? opening.desk.reviewDate;
  const card = versions.find(c => c.id === run.forecastId) ?? null;
  if (run.forecastId && !card) throw new Error("Pinned forecast unavailable.");
  const { reviewed } = run.inputs;
  const baseline = decision(opening, reviewDate, opening.desk.current.factIds, [], [], card, reviewed);
  const current = decision(opening, reviewDate, run.facts, run.admitted, library, card, reviewed);
  if (baseline.hash !== run.baselineHash || current.hash !== run.decisionHash) throw new Error("Pinned decision changed");
  const previous = decision(opening, reviewDate, run.previousFacts, run.admitted, library, card, reviewed);
  const referenced = new Set([...current.evidenceIds, ...run.history.flatMap(item => item.evidenceIds)]);
  return {
    ...opening.desk, runId: run.runId ?? null, openedAt: run.openedAt ?? null, reviewDate,
    baseline, current, previous, history: run.history, attempts: run.attempts,
    evidence: [...opening.desk.evidence, ...(reviewed ? statementRecords(reviewed.financials) : []),
      ...library.filter(d => d.id !== opening.policy.id && referenced.has(d.id)).map(policyEvidence)],
    edition: run.edition, card, versions, sensitivity: run.inputs.sensitivity, dataMode: "dated-price-and-primary-source-receipts",
    portfolioEdition: Boolean(reviewed), portfolio: reviewed?.portfolio ?? null, financials: reviewed?.financials ?? null,
    observedStress: reviewed?.observedStress ?? null,
    // A source directory for the judge, distinct from the decision's accepted facts.
    availableSources: library.map(d => ({ id: d.id, url: d.url, title: d.title, date: d.published })),
  };
}

export async function researchRerun(original: ResearchRun, item: FeedItem): Promise<ResearchRun> {
  const run = pinResearchInputs(original);
  const prior = researchView(run);
  const { reviewDate } = prior;
  let library = run.inputs.documents;
  const filingRecords = run.inputs.reviewed ? statementRecords(run.inputs.reviewed.financials).map(d => d.observation) : [];
  let verdict = verify(item, reviewDate, run.facts, library, filingRecords);
  if (verdict.status === "unverified" && item.source && (!item.date || item.date <= reviewDate)
      && ![...prior.evidence, ...library].some(d => d.id === item.source || d.url === item.source)) {
    const cutoff = item.date || reviewDate;
    const candidate = extractCandidate(item.text, { referenceDay: cutoff });
    if (candidate?.kind === "rate" && candidate.date > cutoff) {
      verdict = { status: "unverified", reason: "The claimed policy date is after the review cutoff.", evidenceIds: [] };
    } else if (candidate?.kind === "rate") {
      const result = await lookupPolicySource(item.source, cutoff);
      if (result.status === "found") {
        library = [...library, result.document];
        verdict = verify(item, reviewDate, run.facts, library, filingRecords);
      } else if (result.status !== "unsupported-reference") {
        verdict = { status: "unverified", reason: result.reason, evidenceIds: [] };
      }
    }
  }
  let { facts, admitted, decisionHash } = run;
  if (verdict.status === "corroborated" && verdict.eventId && !facts.includes(verdict.eventId)) {
    const doc = library.find(d => verdict.evidenceIds.includes(d.id) && eventOf(d) === verdict.eventId);
    if (!doc) throw new Error("Confirmed event lacks its independently acquired source");
    admitted = [...admitted, { id: doc.id, digest: doc.digest, eventId: verdict.eventId }];
    facts = [...facts, verdict.eventId];
    decisionHash = decision(openingFor(library), reviewDate, facts, admitted, library, prior.card, run.inputs.reviewed).hash;
  }
  return {
    ...run, inputs: { ...run.inputs, documents: library }, facts, admitted, decisionHash, previousFacts: run.facts,
    history: [...run.history, verdict].slice(-prior.historyLimit), attempts: run.attempts + 1,
  };
}

export function isResearch(run: Run): run is ResearchRun {
  return "edition" in run && run.edition === "research-v2";
}
