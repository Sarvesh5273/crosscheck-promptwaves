import { createHash } from "node:crypto";
import { researchClock } from "./clock.ts";
import { councilProviderPlan, runCouncil, planCouncilRevision, type CouncilResult, type CouncilProvider, type CouncilAttempt } from "./council.ts";
import { refreshLiveCompanyFeed, type CompanyFeed } from "./company-feed.ts";
import { refreshMarket, type MarketRefresh } from "./market-refresh.ts";
import { liveObservations } from "./live-observations.ts";
import { buildPacket } from "./research-packet.ts";
import { isResearch, researchView, type ResearchRun } from "./research.ts";
import { InvalidReceiptError, openPayload, openReceipt, signPayload } from "./receipt.ts";
import { withHostedBudget } from "./spend-guard.ts";

const protocol = "crosscheck.analysis.v1";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Packet = ReturnType<typeof buildPacket>;
export type AnalysisReport = Packet & {
  id: string; runId: string; deskHash: string; capturedAt: string; completedAt: string;
  deskOpenedAt: string; forecastId: string | null; providerKey: string; inputHash: string;
  quotaWaitMs: number;
  stageWaits?: { stage: CouncilAttempt["stage"]; ms: number }[];
  market: MarketRefresh; feed: CompanyFeed; council: CouncilResult;
  observationAudit?: { id: string; status: string; reason: string }[];
};
export type AnalysisInput = {
  operation: "run" | "refresh" | "restore"; deskToken: string; reportToken?: string;
};
export type AnalysisResponse = { token: string; report: AnalysisReport; reused: boolean; callsThisRequest: number };
type CurrentRun = ResearchRun & { runId: string; openedAt: string };
export class AnalysisCapacityError extends Error {}
export type AnalysisProgress = { type: "progress"; at: string; message: string };
export type ProgressListener = (event: AnalysisProgress) => void;
// This map coalesces duplicate work only while it is executing. No result or
// authorization depends on sharing a process across requests.
const pending = new Map<string, Promise<InferenceWork>>();

type Stage = CouncilAttempt["stage"];
type InferenceWork = { council: CouncilResult; quotaWaitMs: number; stageWaits: { stage: Stage; ms: number }[] };
type QuotaSample = {
  completedAt: string;
  council: { provider: { kind: string } | null;
    attempts: (Pick<CouncilAttempt, "requestedModel" | "rateLimits" | "usage"> & { stage?: CouncilAttempt["stage"] })[] };
};
/** Budget a revision from this session's authenticated, measured Groq headers.
 * Parallel analysts drawing from the same 20B quota must not both spend the
 * same remaining tokens. Other processes can still consume the account quota. */
export function nextCouncilWaitMs(prior: QuotaSample, now: number) {
  if (prior.council.provider?.kind !== "groq") return 0;
  const age = Math.max(0, now - Date.parse(prior.completedAt));
  if (!Number.isFinite(age) || age >= 60_000) return 0;
  const models = new Set(prior.council.attempts.map(a => a.requestedModel));
  let wait = 0;
  for (const model of models) {
    const attempts = prior.council.attempts.filter(a => a.requestedModel === model);
    const headers = attempts.filter(a => a.rateLimits["x-ratelimit-limit-tokens"] && a.rateLimits["x-ratelimit-remaining-tokens"]).at(-1)?.rateLimits;
    if (!headers) continue;
    const limit = Number(headers["x-ratelimit-limit-tokens"]);
    const left = Number(headers["x-ratelimit-remaining-tokens"]);
    if (!(limit > 0) || !Number.isFinite(left) || left < 0 || left > limit) continue;
    const sizes = attempts.flatMap(a => a.usage?.totalTokens ? [a.usage.totalTokens] : []);
    if (!sizes.length) continue;
    // One observed call of headroom accommodates a validation repair. This is
    // a scheduling estimate, not billed usage; never request more than one minute.
    const headroom = Math.max(...sizes);
    const target = Math.min(limit, sizes.reduce((a, b) => a + b, 0) + headroom);
    wait = Math.max(wait, ((target - left) / limit) * 60_000 - age);
  }
  return Math.ceil(Math.min(60_000, wait));
}

/** Signed provider telemetry is an estimate, not a global quota guarantee.
 * Debit only an actually dispatched role, not every prior attempt/repair.
 * An analyst on the other model need not wait for the judge's token bucket. */
export function stageAdmission(previous?: Pick<AnalysisReport, "council" | "completedAt">) {
  const buckets = new Map<string, { limit: number; remaining: number; at: number }>();
  const expected = new Map<Stage, { model: string; tokens: number; input: number | null; output: number | null; bytes?: number }>();
  if (previous?.council.provider?.kind === "groq") {
    const at = Date.parse(previous.completedAt);
    for (const a of previous.council.attempts) {
      const limit = Number(a.rateLimits["x-ratelimit-limit-tokens"]);
      const remaining = Number(a.rateLimits["x-ratelimit-remaining-tokens"]);
      if (Number.isFinite(at) && Number.isSafeInteger(limit) && limit > 0 &&
          Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= limit) {
        buckets.set(a.requestedModel, { at, limit, remaining });
      }
    }
    // A failed semantic validation can still consume tokens. In a partial
    // resume the unvalidated roles may be precisely those we need to budget.
    for (const a of previous.council.attempts) {
      if (a.usage?.totalTokens) {
        expected.set(a.stage, { model: a.requestedModel, tokens: a.usage.totalTokens, input: a.usage.inputTokens, output: a.usage.outputTokens });
      }
    }
    for (const receipt of previous.council.stageReceipts ?? []) {
      const a = receipt.sourceAttempt, u = a.usage;
      if (u?.totalTokens) expected.set(a.stage, { model: a.requestedModel, tokens: u.totalTokens,
        input: u.inputTokens, output: u.outputTokens, bytes: receipt.sourceRequestBytes });
    }
  }
  return (stage: Stage, now: number, shape?: {requestBytes: number}) => {
    const known = expected.get(stage);
    const bucket = known && buckets.get(known.model);
    if (!known || !bucket) return 0;
    const elapsed = Math.max(0, now - bucket.at);
    const available = Math.min(bucket.limit, bucket.remaining + elapsed * bucket.limit / 60_000);
    // A short amendment does not resend the original full hearing. Scale measured
    // prompt use to the actual outgoing wire size, retaining prior completion use.
    const estimate = shape && known.bytes && known.input !== null && known.output !== null
      ? known.input * shape.requestBytes / known.bytes + known.output : known.tokens;
    bucket.remaining = available - Math.min(bucket.limit, Math.ceil(estimate * 1.05));
    bucket.at = now;
    return Math.ceil(Math.min(60_000, Math.max(0, -bucket.remaining) * 60_000 / bucket.limit));
  };
}

async function infer(runId: string, inputHash: string, packet: Packet["packet"], prior: AnalysisReport | undefined,
  plan: CouncilProvider | null, needed: Stage[], progress: (message: string) => void) {
  const workKey = `${runId}:${inputHash}`;
  const existing = pending.get(workKey);
  if (existing) {
    progress("Joining the in-flight review of this signed evidence.");
    return { ...await existing, shared: true };
  }
  if (pending.size >= 2) throw new AnalysisCapacityError("Two reviews are already running on this worker.");
  const work = (async () => {
    const reserve = stageAdmission(prior);
    const intervals: { stage: Stage; start: number; end: number }[] = [];
    async function admit(stage: Stage, shape?: {requestBytes: number}) {
      const wait = reserve(stage, Date.now(), shape);
      if (!wait) return;
      progress(`${stage}: waiting ${Math.ceil(wait / 1000)} s for its model’s measured quota.`);
      const start = performance.now();
      await new Promise(resolve => setTimeout(resolve, wait));
      intervals.push({ stage, start, end: performance.now() });
    }
    const council = await withHostedBudget(plan, permit =>
      runCouncil(packet, prior?.council, (stage, event) => progress(`${stage}: ${event}`), permit, admit), needed);
    let last = 0, waiting = 0;
    for (const { start, end } of intervals.sort((a,b) => a.start - b.start)) {
      waiting += Math.max(0, end - Math.max(start, last)); last = Math.max(last, end);
    }
    return { council, quotaWaitMs: Math.round(waiting), stageWaits: intervals.map(i => ({ stage: i.stage, ms: Math.round(i.end-i.start) })) };
  })().finally(() => pending.delete(workKey));
  pending.set(workKey, work);
  return { ...await work, shared: false };
}

export function currentDesk(token: string, key: Buffer): CurrentRun {
  const run = openReceipt(token, key);
  if (!isResearch(run) || !run.runId || !run.openedAt) {
    throw new InvalidReceiptError("Start a new current desk for an autonomous review.");
  }
  return run as CurrentRun;
}

function restore(token: string, runId: string, key: Buffer) {
  const report = openPayload<AnalysisReport>(protocol, token, key);
  // Only this service signs this type. Require the matching server-created run
  // and schema, even if the caller supplies a valid receipt from another tab.
  if (!report || report.runId !== runId || !report.council || !report.id || !report.inputHash) {
    throw new InvalidReceiptError("The saved review does not belong to this desk.");
  }
  return report;
}

async function capture(prior?: AnalysisReport) {
  const startedAt = researchClock().openedAt;
  const [market, feed] = await Promise.all([
    refreshMarket(startedAt, prior?.market), refreshLiveCompanyFeed(prior?.feed),
  ]);
  return { market, feed, capturedAt: researchClock().openedAt };
}

export async function analyze(input: AnalysisInput, key: Buffer, listener?: ProgressListener): Promise<AnalysisResponse> {
  const progress = (message: string) => listener?.({ type: "progress", at: new Date().toISOString(), message });
  const run = currentDesk(input.deskToken, key);
  const previous = input.reportToken ? restore(input.reportToken, run.runId, key) : undefined;
  if (input.operation === "restore") {
    if (!previous || !input.reportToken) throw new InvalidReceiptError("Missing saved analysis.");
    return { report: previous, token: input.reportToken, reused: true, callsThisRequest: 0 };
  }
  if (!run.inputs?.reviewed) {
    throw new InvalidReceiptError("This checkpoint predates the four-company book. Restore its signed analysis or open a fresh current desk.");
  }
  const desk = researchView(run);
  progress(!previous || input.operation === "refresh" ? "Requesting the quote and the two issuer indexes."
    : "Using the original signed market and issuer capture.");
  const live = !previous || input.operation === "refresh"
    ? await capture(previous)
    : { capturedAt: previous.capturedAt, market: previous.market, feed: previous.feed };
  const plan = await councilProviderPlan();
  progress(`Capture checked: quote ${live.market.status}; ${live.feed.items.length} distinct issuer publications.`);
  const atoms = liveObservations(live.market, live.feed, "all");
  const approved = buildPacket(desk, researchClock(new Date(live.capturedAt)).reviewDate, atoms, desk.sensitivity,
    plan?.kind === "local" ? "local" : "hosted");
  const providerKey = hash(plan);
  const inputHash = hash([protocol, providerKey, desk.current.hash, approved]);
  const sameInput = previous?.inputHash === inputHash;
  const reused = sameInput && previous.council.status === "complete";
  if (reused && input.operation === "run") {
    progress("All decision and provider dependencies match; returning the signed report.");
    return { report: previous, token: input.reportToken!, reused: true, callsThisRequest: 0 };
  }
  const changed = previous ? approved.packet.evidence.filter(fact => !previous.packet.evidence.some(
    old => old.id === fact.id && old.statement === fact.statement && old.digest === fact.digest
  )).map(fact => fact.id) : [];
  const packet = sameInput ? previous.packet :
    changed.length ? { ...approved.packet, changedEvidenceIds: changed } : approved.packet;
  const prior = previous?.providerKey === providerKey ? previous : undefined;
  const needed = planCouncilRevision(packet, prior?.council, plan?.fingerprint);
  const { council, shared, quotaWaitMs, stageWaits } = reused ? { council: previous.council, quotaWaitMs: previous.quotaWaitMs ?? 0,
    stageWaits: previous.stageWaits ?? [], shared: true }
    : await infer(run.runId, inputHash, packet, prior, plan, needed, progress);
  const observationAudit = live.feed.items.map(item => {
    const verdict = council.verdict?.issuerDispositions?.find(v => v.evidenceId === item.eventId);
    if (verdict) return { id: item.eventId, status: verdict.materiality, reason: verdict.reason };
    if (!packet.evidence.some(e => e.id === item.eventId)) return {
      id: item.eventId, status: "not submitted", reason: "This record did not pass the scope, canonical-origin, date or integrity checks for a model observation.",
    };
    return { id: item.eventId, status: "unassessed", reason: "The judge did not return a validated disposition for this observation." };
  });
  for (const reference of approved.references) {
    if (observationAudit.some(row => row.id === reference.id)) continue;
    const supporting = council.findings.filter(f => f.factIds.includes(reference.id)).map(f => f.role);
    const compared = council.findings.filter(f => f.counterevidence?.factIds.includes(reference.id)).map(f => f.role);
    const selected = council.verdict?.factIds.includes(reference.id);
    const used = [...(supporting.length ? [`supporting evidence: ${supporting.join(", ")}`] : []),
      ...(compared.length ? [`comparison: ${compared.join(", ")}`] : []),
      ...(selected ? ["selected by the final judge"] : [])];
    observationAudit.push(approved.withheldIds.includes(reference.id) ? {
      id: reference.id, status: "desk only", reason: "No licence has been verified for onward hosted processing of these market-data observations or their derivatives.",
    } : { id: reference.id, status: selected ? "cited" : used.length ? "considered" : "not selected",
      reason: used.length ? used.join("; ") : "Not selected by a validated finding or final decision. No additional model reason was recorded." });
  }
  const completedAt = new Date().toISOString();
  const content = {
    ...approved, packet: reused ? previous.packet : packet, ...live, council, observationAudit, stageWaits, quotaWaitMs, completedAt, runId: run.runId, deskOpenedAt: run.openedAt,
    forecastId: run.forecastId, deskHash: desk.current.hash, providerKey, inputHash,
  };
  const report: AnalysisReport = { ...content, id: hash(content) };
  return {
    report, token: signPayload(protocol, report, key), reused: shared,
    callsThisRequest: shared ? 0 : council.attempts.length,
  };
}
