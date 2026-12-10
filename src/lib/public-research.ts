import { createHash, randomBytes, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openPayload, signPayload, InvalidReceiptError } from "./signed-payload.ts";
import { factsAt, type PublicFact } from "./public-registry.ts";
import { verifyPublicSubmission, reviewOfficialDocument, type ShockClaim } from "./public-shock.ts";
import { acquirePublicReference, canonicalPublicReference } from "./public-acquisition.ts";
import { acquireBisReference, isBisReference } from "./public-bis.ts";
import { redisRestCredentials } from "./redis-config.ts";
import { portableFact, portableLibrary } from "./public-rights.ts";
import { buildPublicCouncilPacket } from "./public-council.ts";
import { councilProviderPlan, councilWorkKey, prepareCouncilRevision, planCouncilRevision, runCouncil,
  type CouncilResult, type ResearchPacket } from "./council.ts";
import { withHostedBudget, HostedBudgetError } from "./spend-guard.ts";
import { initializePublicSession, runPublicOperation } from "./public-session-store.ts";
import { getPublicForecast } from "./filing-forecast.ts";
import { getPublicFxForecast } from "./public-fx.ts";
import { journalPublicStudy } from "./public-issuance.ts";

export type DeskMode = "current" | "july" | "october";
export type PublicAction =
  | { op: "shock"; token: string; text: string; sourceUrl?: string; format?: "text" | "html"; hypothetical?: boolean }
  | { op: "advance" | "council" | "restore"; token: string };
type Change = { label: string; before: string; after: string; reason: string; factIds?: string[] };
type SourceCheck = { at: string; status: string; message: string };
type Entry = {
  at: string; claims: ShockClaim[]; before: string; after: string; changes: Change[];
  assessment: string; sourceCheck?: SourceCheck; receiptId: string; parentReceiptId: string; addedIds: string[]; retiredIds: string[];
};
type Council = {
  status: "not-run" | "unavailable" | "previous" | CouncilResult["status"];
  message: string; result?: CouncilResult; evidenceKey?: string; packet?: ResearchPacket;
  previousVerdict?: { evidenceKey: string; rationale: string; factIds: string[] };
};
type State = {
  sessionId: string; owner: string; expires: number; mode: DeskMode; cutoff: string; openedAt: string;
  revision: number; receiptId: string; facts: PublicFact[]; acceptedIds: string[];
  history: Entry[]; council: Council; forecasts: Awaited<ReturnType<typeof captureForecasts>>;
  unverifiedMentions: Record<string, number>;
};

const domain = "public.research.v1";
// Close each replay at the end of the named Indian calendar month.
const replayCutoff = { july: "2026-07-31T18:29:59.999Z", october: "2026-10-31T18:29:59.999Z" };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sourceFacts = (cutoff: string) => portableLibrary(factsAt(cutoff));
const dedupe = (ids: string[]) => [...new Set(ids)];
const byDate = (a: PublicFact, b: PublicFact) => b.periodEnd.localeCompare(a.periodEnd) ||
  b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id);

export class PublicDeskError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function publicSigningKey(): Buffer {
  const value = process.env.CROSSCHECK_PUBLIC_RECEIPT_KEY;
  if (value && Buffer.byteLength(value) >= 32 && value !== process.env.CROSSCHECK_RECEIPT_KEY) return Buffer.from(value);
  if (value !== undefined || process.env.NODE_ENV === "production" || process.env.VERCEL || process.env.K_SERVICE) {
    throw new PublicDeskError(503, "Public session signing is not configured. The filing reader remains available.");
  }
  // The development issuer keeps its own key, including across a dev-server restart.
  const dir = join(process.cwd(), ".local", "public-research");
  const file = join(dir, "receipt.key");
  function read() {
    const bytes = readFileSync(/* turbopackIgnore: true */ file);
    if (bytes.length !== 32) throw new PublicDeskError(503, "Invalid public development signing key.");
    return bytes;
  }
  try { return read(); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `key-${randomUUID()}.tmp`);
  writeFileSync(tmp, randomBytes(32), { mode: 0o600, flag: "wx" });
  try { linkSync(tmp, file); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  finally { unlinkSync(tmp); }
  return read();
}

function baseline(facts: PublicFact[]): string[] {
  // The opening desk reads the latest operating quarter and guidance. The library also
  // contains notes, other periods and separately attributed speakers for judge-led review.
  const operating = facts.filter(f => f.metric === "operating-revenue" && f.months === 3).sort(byDate)[0];
  const core = new Set(["operating-revenue", "net-profit", "net-margin", "revenue-growth", "profit-growth"]);
  const financial = facts.filter(f => f.months === 3 && f.periodEnd === operating?.periodEnd && core.has(f.metric));
  const previousYear = operating && `${Number(operating.periodEnd.slice(0, 4)) - 1}${operating.periodEnd.slice(4)}`;
  const comparators = facts.filter(f => f.months === 3 && f.periodEnd === previousYear &&
    ["operating-revenue", "net-profit", "net-margin"].includes(f.metric));
  const guidance = ["revenue-guidance", "margin-guidance"].flatMap(metric =>
    facts.filter(f => f.metric === metric).sort(byDate).slice(0, 1));
  const business = ["large-deals", "ai-share"].flatMap(metric =>
    facts.filter(f => f.metric === metric && f.periodEnd === operating?.periodEnd).sort(byDate).slice(0, 1));
  return dedupe([...financial, ...comparators, ...guidance, ...business].map(f => f.id));
}

function admitted(state: State) {
  const ids = new Set(state.acceptedIds);
  const facts = state.facts.filter(f => ids.has(f.id));
  const retired = new Set(facts.flatMap(f => [f.withdraws, f.supersedes].filter((id): id is string => !!id)));
  return facts.filter(f => !retired.has(f.id) && !f.withdraws);
}

async function captureForecasts(cutoff: string, mode: DeskMode, key: Buffer) {
  const [company, currency] = await Promise.all([
    journalPublicStudy(getPublicForecast(cutoff), "company", mode, cutoff, key),
    journalPublicStudy(getPublicFxForecast(cutoff), "currency", mode, cutoff, key),
  ]);
  return { company, currency };
}

function conclusions(state: State) {
  const active = admitted(state).sort(byDate);
  const operating = active.find(f => f.metric === "operating-revenue" && f.months === 3);
  const revenue = active.find(f => f.metric === "revenue-growth" && f.basis.toUpperCase() === "INR" &&
    f.months === 3 && f.periodEnd === operating?.periodEnd);
  const profit = active.find(f => f.metric === "profit-growth" && f.months === 3 && f.periodEnd === revenue?.periodEnd);
  const guidance = active.find(f => f.metric === "revenue-guidance");
  const marginGuide = active.find(f => f.metric === "margin-guidance");
  let summary = operating?.statement ??
    "No comparable operating quarter has been admitted to this desk.";
  if (revenue && profit && typeof revenue.value === "number" && typeof profit.value === "number") {
    const verb = (value: number) => value === 0 ? "was unchanged" : `${value > 0 ? "grew" : "fell"} ${Math.abs(value).toFixed(2)}%`;
    summary = `Operating revenue ${verb(revenue.value)} and group profit ${verb(profit.value)} year on year for the quarter ended ${revenue.periodEnd}.`;
  }
  const qualificationIds = new Set<string>();
  function describeGuidance(fact: PublicFact | undefined) {
    if (!fact) return "";
    qualificationIds.add(fact.id);
    const prior = state.facts.filter(f => f.metric === fact.metric && f.periodEnd === fact.periodEnd &&
      f.entity === fact.entity && f.scope === fact.scope && f.basis === fact.basis && f.unit === fact.unit &&
      f.publishedAt < fact.publishedAt && Array.isArray(f.value)).sort(byDate)[0];
    if (!prior || !Array.isArray(fact.value) || !Array.isArray(prior.value)) return fact.statement;
    qualificationIds.add(prior.id);
    const [lo, hi] = fact.value, [oldLo, oldHi] = prior.value;
    const label = fact.metric === "margin-guidance" ? "Operating margin guidance" : "Constant-currency revenue growth guidance";
    const verb = lo <= oldLo && hi <= oldHi ? "fell" : lo >= oldLo && hi >= oldHi ? "rose" : "changed";
    if (lo === oldLo && hi === oldHi) return `${label} remained ${lo}–${hi}%.`;
    return `${label} ${verb} from ${oldLo}–${oldHi}% to ${lo}–${hi}%.`;
  }
  const qualification = [describeGuidance(guidance), describeGuidance(marginGuide)].filter(Boolean).join(" ") ||
    "The reported operating result alone does not establish future earnings or a share-price direction.";
  const policy = active.find(f => f.metric === "repo-rate");
  const risk = policy ? `${policy.statement} This dated policy observation does not measure the company's loss or change hypothetical holdings.` :
    "No actual portfolio exposure is inferred from filings. Risk Lab holdings and shocks are hypothetical.";
  const verdict = state.council.result?.verdict;
  const judgedThesis = state.council.status === "complete" && verdict ?
    verdict.rationale : state.council.status === "previous" ? "A previous judgment exists; this edition has not been judged." :
      "No complete judge interpretation for this edition.";
  return { summary, qualification, judgedThesis, judgedFactIds: state.council.status === "complete" && verdict ? verdict.factIds : [],
    summaryFactIds: revenue && profit ? [revenue.id, profit.id] : operating ? [operating.id] : [],
    qualificationFactIds: [...qualificationIds], risk, forecast: state.forecasts.company.summary };
}

function view(state: State, key: Buffer) {
  const { owner: _owner, expires: _expires, unverifiedMentions: _mentions, ...visible } = state;
  return { ...visible, activeIds: admitted(state).map(f => f.id), ...conclusions(state), token: signPayload(domain, state, key) };
}

export async function openPublicDesk(mode: DeskMode, browser: string, key: Buffer, now = new Date()) {
  const openedAt = now.toISOString(), cutoff = mode === "current" ? openedAt : replayCutoff[mode];
  if (cutoff > openedAt) throw new PublicDeskError(400, "This replay cutoff is not yet available.");
  const facts = sourceFacts(cutoff);
  const sessionId = randomUUID(), acceptedIds = baseline(facts);
  const receiptId = digest([domain, sessionId, openedAt, cutoff, acceptedIds, facts.map(f => [f.id, f.digest])]);
  // Admit the visitor before any issuance write. The signed envelope binds the
  // exact first-issued studies as well as the snapshot's public evidence.
  await initializePublicSession(sessionId, receiptId);
  const state: State = {
    sessionId, owner: digest(browser), expires: now.getTime() + 6 * 3600_000, revision: 0,
    openedAt, cutoff, mode, facts, acceptedIds, history: [], unverifiedMentions: {}, forecasts: await captureForecasts(cutoff, mode, key),
    receiptId, council: { status: "not-run", message: "No analyst inference has been run for this desk." },
  };
  return view(state, key);
}

function readState(token: string, browser: string, key: Buffer, now: Date) {
  let state: State;
  try { state = openPayload<State>(domain, token, key); }
  catch (err) {
    if (!(err instanceof InvalidReceiptError)) throw err;
    throw new PublicDeskError(409, "This is not an authentic public research receipt.");
  }
  if (state.owner !== digest(browser) || state.expires <= now.getTime()) {
    throw new PublicDeskError(409, "This public receipt belongs to another browser or has expired.");
  }
  const current = factsAt(now.toISOString());
  const authorized = new Set(portableLibrary(current).map(f => f.id));
  const revoked = new Set(current.filter(f => !authorized.has(f.id)).map(f => f.id));
  if (state.facts.some(f => revoked.has(f.id) || !portableFact(f))) {
    throw new PublicDeskError(409, "A source's public use changed. Open a new research session.");
  }
  return state;
}

function councilOutcome(result: CouncilResult) {
  if (result.verdict) return "The judge's cited conclusion is available.";
  if (result.inputLimit) return "The judge's evidence packet exceeded the supported request size. No final verdict was issued.";
  const latest = new Map(result.attempts.map(attempt => [attempt.stage, attempt]));
  const failures = [...latest.values()].filter(attempt => attempt.status !== "ok");
  const throttled = failures.filter(attempt => attempt.httpStatus === 429);
  const denied = failures.filter(attempt => attempt.httpStatus === 401 || attempt.httpStatus === 403);
  const invalid = failures.filter(attempt => attempt.httpStatus !== 429 && attempt.status === "invalid-output");
  const timedOut = failures.filter(attempt => attempt.status === "timeout");
  const unavailable = failures.filter(attempt => attempt.status === "network-error" ||
    attempt.status === "provider-error" && attempt.httpStatus !== 429 && attempt.httpStatus !== 401 && attempt.httpStatus !== 403);
  const stages = (rows: typeof failures) => rows.map(attempt => attempt.stage).join(", ");
  const httpCodes = [...new Set(unavailable.flatMap(attempt => attempt.httpStatus === null ? [] : [attempt.httpStatus]))];
  const retryAfter = Math.ceil(Math.max(0, ...throttled.map(attempt => Number(attempt.rateLimits["retry-after"]) || 0)));
  return [
    throttled.length ? `Groq returned HTTP 429 for ${stages(throttled)}. ${retryAfter > 0 ? `Groq asked to retry after ${retryAfter} seconds.` : "Try again when Groq capacity is available."}` : "",
    denied.length ? `Groq denied access for ${stages(denied)} (HTTP ${[...new Set(denied.map(attempt => attempt.httpStatus))].join(", ")}).` : "",
    invalid.length ? `The response for ${stages(invalid)} did not pass the evidence or output checks.` : "",
    timedOut.length ? `Groq did not respond in time for ${stages(timedOut)}.` : "",
    unavailable.length ? `Could not complete the Groq request for ${stages(unavailable)}${httpCodes.length ? ` (HTTP ${httpCodes.join(", ")})` : ""}.` : "",
    result.issue === "invalid-packet" ? "The desk evidence could not be prepared for review." : "",
    !result.attempts.length && result.status === "unavailable" ? "No eligible Groq configuration was available. No model call was made." : "",
    "No new final verdict was issued.",
  ].filter(Boolean).join(" ");
}

async function reviewCouncil(state: State): Promise<Council> {
  const old = state.council;
  const unavailable = (message: string): Council => ({ ...old, status: old.result ? "previous" : "unavailable", message });
  const inference = process.env.CROSSCHECK_PUBLIC_INFERENCE;
  if (inference !== "enabled" && inference !== "free") {
    return unavailable("Public Council is disabled. No model call was made.");
  }
  if (!process.env.GROQ_API_KEY?.trim()) {
    return unavailable("The public Groq key is not configured. No model call was made.");
  }
  if (inference === "enabled") {
    const redis = redisRestCredentials();
    if (!redis.token || !redis.address) return unavailable("The shared spend ledger is not configured. No model call was made.");
  }
  const plan = await councilProviderPlan();
  if (plan?.kind !== "groq") return unavailable("No eligible public Groq provider was found. No model call was made.");
  const modelsWithheld = new Set(factsAt(new Date().toISOString()).filter(f => !f.permissions.model).map(f => f.id));
  const facts = admitted(state).filter(f => portableFact(f) && f.permissions.model && !modelsWithheld.has(f.id));
  if (!facts.length) return unavailable("No accepted evidence is eligible for hosted analysis.");
  const referenceLibrary = state.facts.filter(f => portableFact(f) && f.permissions.model && !modelsWithheld.has(f.id));
  const next = buildPublicCouncilPacket(facts, state.cutoff, referenceLibrary);
  next.compactWire = true;
  const evidenceKey = councilWorkKey(state.sessionId, null, plan, next);
  const prior = old.result?.provider?.fingerprint === plan.fingerprint ? old.result : undefined;
  if (old.evidenceKey === evidenceKey && prior?.status === "complete") {
    return { ...old, status: "complete", message: "Previous verified judgment restored: unchanged evidence, zero new calls." };
  }
  const packet = prepareCouncilRevision(next, prior ? old.packet : undefined);
  try {
    const fresh = planCouncilRevision(packet, prior, plan.fingerprint);
    const result = await withHostedBudget(plan, permit => runCouncil(packet, prior, undefined, permit, undefined, plan.fingerprint),
      fresh, inference === "free" ? "free" : "metered");
    const roles = result.stageReceipts ?? [];
    const previousVerdict = old.result?.verdict && old.evidenceKey ?
      { evidenceKey: old.evidenceKey, rationale: old.result.verdict.rationale, factIds: old.result.verdict.factIds } : old.previousVerdict;
    return { status: result.status, result, packet, evidenceKey, ...(previousVerdict && { previousVerdict }), message: `${result.attempts.length} provider attempts; ` +
      `${roles.filter(r => r.mode === "inferred").length} validated fresh stages, ${roles.filter(r => r.mode === "reused").length} reused. ` +
      councilOutcome(result) };
  } catch (err) {
    if (err instanceof HostedBudgetError) return unavailable(`Hosted council authorization unavailable (${err.reason}). Prior evidence is preserved.`);
    throw err;
  }
}

function mergeRecords(previous: PublicFact[], additions: readonly PublicFact[], cutoff: string) {
  const catalog = new Map(previous.map(f => [f.id, f]));
  for (const fact of additions) {
    if (!portableFact(fact) || Date.parse(fact.publishedAt) > Date.parse(cutoff)) continue;
    const existing = catalog.get(fact.id);
    if (existing && digest(existing) !== digest(fact)) {
      throw new PublicDeskError(409, "A source observation changed without a new version. The prior desk is preserved.");
    }
    catalog.set(fact.id, fact);
  }
  if (catalog.size > 240) throw new PublicDeskError(413, "This evidence library is full. Open a fresh desk.");
  return [...catalog.values()];
}

function safeClaim(claim: ShockClaim, state: State): ShockClaim {
  // A quarantined payload is never embedded in a portable token. The council receives
  // approved publisher observations, not this visitor-visible audit trail.
  let reason = claim.reason;
  if (claim.status === "unverified") {
    // Wording repetition, not proof of coordination or identity of news sources.
    const key = digest(claim.text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?]+$/, ""));
    const mentions = state.unverifiedMentions;
    if (mentions[key] || Object.keys(mentions).length < 128) {
      mentions[key] = (mentions[key] ?? 0) + 1;
      if (mentions[key] > 1) reason += ` Same unverified wording seen ${mentions[key]} times in this desk; zero corroborating observations.`;
    }
  }
  return { ...claim, reason, text: claim.status === "unsafe" ? "Quarantined content" : claim.text.slice(0, 320) };
}
function assessment(operation: string, claims: ShockClaim[]) {
  if (operation === "advance") return "Historical cutoff advanced";
  if (operation === "council") return "Council request recorded";
  const states = new Set(claims.map(c => c.status));
  const verified = states.has("supported") || states.has("duplicate");
  if (verified && states.has("unsafe")) return "Verified source facts recovered; submitted contamination quarantined";
  if (verified && [...states].some(s => s !== "supported" && s !== "duplicate")) return "Partially supported";
  if (verified) return states.has("supported") ? "Supported by source evidence" : "Supported; already admitted";
  if (states.size === 1) return claims[0].status;
  return "No new verified fact; inspect the claim decisions";
}

async function applyShock(state: State, action: Extract<PublicAction, {op:"shock"}>, checkedAt: string,
  recordCheck: (c: SourceCheck) => void): Promise<ShockClaim[]> {
  let acquisition: Awaited<ReturnType<typeof acquirePublicReference>> | undefined;
  const input = action.text.trim();
  const onlyReference = !action.hypothetical && (!input || /^https:\/\/\S+$/.test(input)) && action.format !== "html";
  const requested = action.sourceUrl?.trim() || (onlyReference ? input : undefined);
  let source = requested ? canonicalPublicReference(requested) ?? requested : undefined;
  if (onlyReference && input && action.sourceUrl && (canonicalPublicReference(input) ?? input) !== source) {
    return [{ text: "Two different document references", status: "unverified", reason: "Identify one source document to review.", factIds: [] }];
  }
  recordCheck(action.hypothetical ? { at: checkedAt, status: "scenario", message: "Scenario branch: no external source was requested." } :
    { at: checkedAt, status: "reviewed-source-records", message: "Checked against the public source records already available at the desk cutoff. No new publisher request." });
  let eligibleThrough = state.mode === "current" ? checkedAt : state.cutoff;
  let library = state.facts;
  if (source && !action.hypothetical && !state.facts.some(f => (canonicalPublicReference(f.url) ?? f.url) === source)) {
    if (isBisReference(source)) {
      acquisition = await acquireBisReference(source, state.mode === "current" ? "now" : eligibleThrough);
      if (state.mode === "current") eligibleThrough = new Date().toISOString();
    } else {
      acquisition = await acquirePublicReference(source, eligibleThrough);
    }
    recordCheck({ at: new Date().toISOString(), status: `source-${acquisition.status}`, message: acquisition.message });
    if (acquisition.status === "verified" && acquisition.facts.length) source = acquisition.facts[0].url;
    try { library = mergeRecords(state.facts, acquisition.facts, eligibleThrough); }
    catch (err) {
      if (!(err instanceof PublicDeskError)) throw err;
      return [{ text: "Submitted source reference", status: err.status === 409 ? "conflicting" : "verification-unavailable",
        reason: err.message, factIds: [] }];
    }
  }
  if (acquisition && acquisition.status !== "verified") {
    return [{ text: "Submitted source reference", status: acquisition.status === "unsupported" ? "unverified" : "verification-unavailable",
      reason: acquisition.message, factIds: [] }];
  }
  const verdicts = onlyReference && source ? reviewOfficialDocument(source, eligibleThrough, [...state.acceptedIds], library) :
    verifyPublicSubmission({ text: input, sourceUrl: source, format: action.format, hypothetical: action.hypothetical,
      cutoff: eligibleThrough, acceptedIds: [...state.acceptedIds] }, library);
  if (verdicts.length > 32) return [{ text: "Document exceeds the claim limit", status: "unverified",
    reason: "Submit at most 32 claims together. None were admitted.", factIds: [] }];
  const claims = verdicts.map(claim => safeClaim(claim, state));
  const allowed = new Set(library.map(f => f.id));
  for (const claim of claims) {
    if (!claim.factIds.every(id => allowed.has(id))) throw new Error("Verifier returned an ineligible reference");
  }
  // An unresolved conflict is not a new measurement. Only newly supported claims
  // can admit evidence, including a qualified fact recovered from the original.
  const supported = claims.filter(c => c.status === "supported").flatMap(c => c.factIds);
  if (!action.hypothetical) {
    state.acceptedIds = dedupe([...state.acceptedIds, ...supported]);
    state.facts = library;
    if (library.some(f => f.publishedAt > state.cutoff)) state.cutoff = eligibleThrough;
  }
  return claims;
}

export async function revisePublicDesk(action: PublicAction, browser: string, key: Buffer, now = new Date()) {
  const state = readState(action.token, browser, key, now);
  if (action.op === "restore") return view(state, key);
  if (action.op === "advance" && (state.mode !== "july" || replayCutoff.october > now.toISOString())) {
    throw new PublicDeskError(400, "Only a July replay may advance to the October cutoff.");
  }
  const operation = action.op;
  const { token: _token, ...request } = action;
  const opKey = digest([domain, state.sessionId, state.receiptId, request]);
  return runPublicOperation(state.sessionId, state.receiptId, opKey, operation, async () => {
    const before = conclusions(state), parent = state.receiptId, previous = [...state.acceptedIds];
    const previouslyActive = admitted(state).map(f => f.id);
    let claims: ShockClaim[] = [];
    let sourceCheck: SourceCheck | undefined;
    if (action.op === "advance") {
      state.mode = "october";
      state.cutoff = replayCutoff.october;
      state.facts = mergeRecords(state.facts, sourceFacts(state.cutoff), state.cutoff);
      state.acceptedIds = dedupe([...previous, ...baseline(state.facts)]);
      state.forecasts = await captureForecasts(state.cutoff, state.mode, key);
    } else if (action.op === "shock") {
      claims = await applyShock(state, action, now.toISOString(), c => { sourceCheck = c; });
    } else {
      state.council = await reviewCouncil(state);
    }
    const newIds = state.acceptedIds.filter(id => !previous.includes(id));
    const activeNow = admitted(state).map(f => f.id);
    const retiredIds = previouslyActive.filter(id => !activeNow.includes(id));
    if (operation !== "council" && newIds.length && state.council.result) {
      state.council = { ...state.council, status: "previous", message: "Previous verified review. New evidence is admitted; rerun the council to reconsider it." };
    }
    const after = conclusions(state);
    const changes: Change[] = [
      { label: "Accepted evidence", before: `${previous.length} admitted`, after: `${state.acceptedIds.length} admitted`,
        factIds: dedupe([...newIds, ...retiredIds]),
        reason: (newIds.length ? `Newly admitted: ${newIds.join(", ")}.` : "No additional independently supported observation entered the desk.") +
          (retiredIds.length ? ` Superseded or withdrawn: ${retiredIds.join(", ")}; retained in the audit, not active evidence.` : "") },
      { label: "Business outlook", before: `${before.summary} ${before.qualification}`, after: `${after.summary} ${after.qualification}`,
        factIds: dedupe([...before.summaryFactIds, ...before.qualificationFactIds, ...after.summaryFactIds, ...after.qualificationFactIds]),
        reason: before.summary === after.summary && before.qualification === after.qualification ?
          "The comparable operating facts and admitted outlook are unchanged." : "The cited operating-period facts or approved guidance changed." },
      { label: "Forecast", before: before.forecast, after: after.forecast,
        reason: operation === "advance" ? "Re-evaluated using only data available by the new replay cutoff." : "Submitting a claim does not settle a new comparable quarter." },
      { label: "Judge’s interpretation", before: before.judgedThesis, after: after.judgedThesis,
        factIds: dedupe([...before.judgedFactIds, ...after.judgedFactIds]),
        reason: operation === "council" ? state.council.message : "The filing calculation and a validated model interpretation have different provenance." },
      { label: "Portfolio risk", before: before.risk, after: after.risk,
        factIds: admitted(state).filter(f => f.metric === "repo-rate").sort(byDate).slice(0, 1).map(f => f.id),
        reason: "Dated macro evidence can change context; no real positions are inferred and the hypothetical lab is separate." },
      { label: "Agent activity", before: operation === "council" ? "Council requested" : "No new model calls",
        after: operation === "council" ? state.council.message : "No new model calls",
        reason: operation === "council" ? "Only validated stages are reported as new findings." :
          newIds.length ? "Use Run council to review the changed evidence." : "No new facts required analyst reconsideration." },
    ];
    const at = new Date().toISOString();
    state.revision++;
    state.receiptId = digest([domain, parent, state.revision, at, opKey, state.acceptedIds, sourceCheck, claims, changes, state.council]);
    state.history = [...state.history, { at, claims, assessment: assessment(operation, claims), before: before.summary, after: after.summary, changes,
      ...(sourceCheck && { sourceCheck }), receiptId: state.receiptId, parentReceiptId: parent, addedIds: newIds, retiredIds }].slice(-12);
    return view(state, key);
  });
}
