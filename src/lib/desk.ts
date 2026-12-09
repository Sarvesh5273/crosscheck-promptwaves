import { createHash } from "node:crypto";
import { evidence, policyEvidence, reported } from "./evidence.ts";
import { openingPolicy, type PolicyDocument } from "./policy-sources.ts";
import { verify, type FeedItem, type Verdict } from "./verify.ts";
import { allocate, riskPolicy, scenarioRequests, stressLoss } from "./risk.ts";

export type Mode = "current" | "replay";
const cutoffs = {
  current: { baseline: "2026-12-09", review: "2026-12-09" },
  replay: { baseline: "2026-12-03", review: "2026-12-04" },
};
const method = "infosys-offline-checkpoint-v1";
export const disclosure = "Educational research and hypothetical paper holdings only. Losses are possible. No investment advice, real trades or promised returns.";
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const filingDocuments = evidence.map(doc => ({ ...doc, digest: digest(doc.passage) }));
const documentsFor = (policy: PolicyDocument) => [...filingDocuments, policyEvidence(policy)];

function makeDecision(mode: Mode, factIds: readonly string[], policy: PolicyDocument) {
  const hasPolicy = factIds.includes(policyEvidence(policy).eventId);
  const asOf = hasPolicy ? cutoffs[mode].review : cutoffs[mode].baseline;
  const acceptedDocs = documentsFor(policy).filter(doc => doc.published <= asOf && factIds.includes(doc.eventId));
  const weights = allocate(scenarioRequests);
  const filingFact = `Infosys reported ₹${reported.quarter.toLocaleString("en-IN")} crore in consolidated operating revenue for the September 2026 quarter.`;
  // Both shock magnitudes are assumptions. The RBI release establishes the event, not a bank return.
  const bankDeclinePct = hasPolicy && policy.changeBps > 0 ? 8 : 4;
  const decision = {
    method, asOf, factIds: [...factIds], evidenceIds: acceptedDocs.map(doc => doc.id),
    sources: acceptedDocs.map(doc => ({ id: doc.id, digest: doc.digest, locator: doc.locator, url: doc.url })),
    thesis: hasPolicy
      ? `${filingFact} The RBI ${policy.changeBps > 0 ? "raised" : "lowered"} the repo rate by ${Math.abs(policy.changeBps)} basis points to ${policy.afterPct.toFixed(2)}%. The bank shock is a scenario assumption; this does not predict Infosys’s return.`
      : `${filingFact} That figure alone cannot tell us where the share price is going. The paper portfolio uses the starting bank stress assumption.`,
    forecast: {
      target: "Infosys split-adjusted close higher after 20 trading sessions (ties count as no).",
      probability: null as number | null,
      reason: "Abstain: this snapshot contains no verified adjusted daily price history.",
    },
    capital: riskPolicy.capital, weights, bankDeclinePct,
    stressLossRupees: stressLoss(weights, riskPolicy.capital, "Bank", bankDeclinePct),
  };
  return { ...decision, hash: digest(JSON.stringify(decision)) };
}

function baselineFacts(mode: Mode, policy: PolicyDocument) {
  const known = documentsFor(policy).filter(doc => doc.published <= cutoffs[mode].baseline);
  return [...new Set(known.map(doc => doc.eventId))];
}

export type Run = {
  mode: Mode; baselineHash: string; decisionHash: string;
  facts: string[]; previousFacts: string[]; history: Verdict[]; attempts: number;
};

export function initialRun(mode: Mode, policy = openingPolicy()): Run {
  const facts = baselineFacts(mode, policy);
  const hash = makeDecision(mode, facts, policy).hash;
  return { mode, baselineHash: hash, decisionHash: hash, facts, previousFacts: facts, history: [], attempts: 0 };
}

export function view(run: Run, policy = openingPolicy()) {
  const baseline = makeDecision(run.mode, baselineFacts(run.mode, policy), policy);
  const current = makeDecision(run.mode, run.facts, policy);
  if (baseline.hash !== run.baselineHash || current.hash !== run.decisionHash) {
    throw new Error("Pinned inputs or method changed");
  }
  const reviewDate = cutoffs[run.mode].review;
  const visibleAt = run.attempts ? reviewDate : baseline.asOf;
  return {
    mode: run.mode, baseline, previous: makeDecision(run.mode, run.previousFacts, policy), current,
    reviewDate, history: run.history, attempts: run.attempts, historyLimit: 24,
    evidence: documentsFor(policy).filter(doc => doc.published <= visibleAt), disclosure,
    dataMode: "sec-filing-and-operator-policy-receipt", liveProvider: null,
  };
}

export function rerun(run: Run, item: FeedItem, policy = openingPolicy()): Run {
  const prior = view(run, policy);
  const verdict = verify(item, prior.reviewDate, run.facts, [policy]);
  let facts = run.facts;
  let decisionHash = run.decisionHash;
  if (verdict.status === "corroborated" && verdict.eventId && !facts.includes(verdict.eventId)) {
    facts = [...facts, verdict.eventId];
    decisionHash = makeDecision(run.mode, facts, policy).hash;
  }
  return {
    ...run, facts, decisionHash, previousFacts: run.facts,
    history: [...run.history, verdict].slice(-prior.historyLimit), attempts: run.attempts + 1,
  };
}
