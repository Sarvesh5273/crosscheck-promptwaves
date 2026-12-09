import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { CouncilPermit } from "./spend-guard.ts";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/);
const statement = z.string().trim().min(1).max(500).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const atom = z.strictObject({ id, statement });
const trend = z.strictObject({ metric: z.enum(["revenue", "profit", "expenses", "margin", "repo-rate"]),
  direction: z.enum(["up", "down", "flat"]) });
type Trend = z.infer<typeof trend>;
const growthMetric = z.enum(["profit", "revenue", "expenses"]);
const growthComparison = z.strictObject({ left: growthMetric, right: growthMetric, relation: z.enum(["lower", "equal", "higher"]) });
type GrowthComparison = z.infer<typeof growthComparison>;
const interpretation = atom.extend({
  factIds: z.array(id).min(1).max(8),
  conditionIds: z.array(id).min(1).max(8),
  opposes: z.array(id).max(16).optional(),
});
const packetSchema = z.strictObject({
  company: statement.max(100), asOf: z.iso.date(),
  evidence: z.array(atom.extend({ category: z.enum(["filing", "policy", "price", "forecast", "risk", "news"]),
    administrative: z.boolean().optional(), contextOnly: z.boolean().optional(), trends: z.array(trend).max(5).optional(), growthComparison: growthComparison.optional(),
    issuerScope: z.enum(["collaboration", "capability-assessment", "share-allotment", "investor-meeting", "publication"]).optional(),
    supersedes: id.optional(), digest: z.string().regex(/^[a-f0-9]{64}$/).optional() })).min(1).max(48),
  reviewObservationIds: z.array(id).max(48).optional(),
  quantitativeMode: z.literal("reported-comparisons").optional(),
  compactWire: z.literal(true).optional(),
  judgeRequestByteLimit: z.number().int().positive().max(32_768).optional(),
  changedEvidenceIds: z.array(id).max(48).optional(),
  correctedEvidenceIds: z.array(id).max(48).optional(),
  withdrawnEvidenceIds: z.array(id).max(48).optional(),
  interpretations: z.array(interpretation).min(1).max(24).optional(),
  conditions: z.array(atom).min(1).max(32).optional(),
});

/** Server-built from approved sources and editorial vocabulary; never accept this from an HTTP client. */
export type ResearchPacket = z.infer<typeof packetSchema>;
const roles = ["fundamental", "market", "sceptic"] as const;
export type AnalystRole = typeof roles[number];
type Stage = AnalystRole | "rebuttal" | "judge";
const stages: Stage[] = [...roles, "rebuttal", "judge"];
const promptVersion = "council-v13-evidence-revisions";
const synthesisAttribution = "model-selected synthesis; source-rendered wording" as const;
const sha256 = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const assessments = ["challenges", "qualifies", "no-contradiction"] as const;
// An inference about the weight of cited observations, not evidence of a
// corporate event, a causal mechanism, or an objectively incompatible vote.
const comparisonGrounds = {
  "competing-interpretation": ["challenges", "The analyst selected this as a competing interpretation."],
  "limits-the-inference": ["qualifies", "The analyst selected this observation as a limit on the inference."],
  "does-not-refute": ["no-contradiction", "The analyst judged that this observation does not refute the selected reading."],
  "no-other-reading": ["no-contradiction", "The packet contained no other eligible reading to compare."],
} as const;
type ComparisonGround = keyof typeof comparisonGrounds;

export type CouncilFinding = {
  role: AnalystRole; thesisId: string; factIds: string[];
  objectionId: string | null; objectionFactIds: string[]; conditionId: string;
  thesis: string; strongestObjection: string | null; invalidation: string;
  invalidationAttribution: "model-selected, source-approved wording";
  /** Absent in reports signed before source-comparison review. */
  findingAttribution?: "model-authored prose" | "model-selected comparison; source-rendered wording";
  counterevidence?: { readingId: string; factIds: string[]; assessment: typeof assessments[number]; reason: string; ground?: ComparisonGround };
};
export type CouncilRebuttal = {
  role: "rebuttal"; analyst: AnalystRole; targetRole: AnalystRole; targetThesisId: string;
  relation: "agrees" | "challenges" | "qualifies" | "coexists";
  explanationId: string; factIds: string[]; answer: string;
  synthesisAttribution?: typeof synthesisAttribution;
};
export type CouncilVerdict = {
  role: "judge"; relation: "agreement" | "coexisting" | "disagreement";
  leadId: string; supportedIds: string[]; dissentIds: string[]; reasonId: string; factIds: string[];
  rationale: string; dissent: string | null;
  amendment?: CouncilAmendment;
  synthesisAttribution?: typeof synthesisAttribution;
  contextAssessments?: { evidenceId: string; assessment: string }[];
  synthesisSelection?: { basisUse: "supports" | "limits"; dissentOrigin: { role: AnalystRole; interpretationId: string } | null;
    revisionEffect: keyof typeof revisionEffects | null };
  revision: { evidenceId: string; assessment: string } | null;
  correctedEvidenceIds?: string[];
  corrections?: { evidenceId: string; assessment: string }[];
  withdrawals?: { evidenceId: string; assessment: string }[];
  reservation: { role: AnalystRole; objectionId: string; factIds: string[]; text: string } | null;
  dissentOrigins: { role: AnalystRole; interpretationId: string; factIds: string[] }[];
  issuerDispositions?: { evidenceId: string; materiality: "material" | "immaterial" | "unresolved";
    decision: "use" | "exclude" | "unresolved"; reason: string; attribution: "judge-selected reason, source-approved scope" }[];
};
const amendmentScopes = {
  "historical-comparison": "The selected change affects comparison across historical observations.",
  "risk-qualification": "The selected change qualifies interpretation of risk.",
  "no-material-impact": "The judge found no material effect from the selected change.",
  "effect-unresolved": "The judge left the effect of the selected change unresolved.",
} as const;
export type CouncilAmendment = {
  decision: "maintain" | "reopen";
  attribution: "prior judgment and materialities retained by a fresh judge amendment" | "full reconsideration requested by the judge";
  priorVerdictHash: string; priorInputHash: string; originVerdictHash: string; originInputHash: string; originPacketHash: string;
  assessments: { evidenceId: string; scope: keyof typeof amendmentScopes; assessment: string;
    attribution: "model-authored prose" | "model-selected scope; source-rendered wording" }[];
};
type ContextRow = { id: string; statement: string; readings: string[]; sourceDigest: string | null; hash: string; structureHash: string };
type RevisionBasis = { currentEvidenceHash: string; context: ContextRow[]; bindingHash?: string };
export type CouncilStageInfo = { requestBytes: number; kind: "full" | "amendment" };
type AttemptStatus = "ok" | "invalid-output" | "provider-error" | "timeout" | "network-error";
type OutputIssue = "envelope" | "schema" | "references" | "public-character" | "public-claim" | "public-anchor" |
  "public-entity" | "public-measure" | "public-direction" | "public-advice" | "truncated";
export type CouncilAttempt = {
  stage: Stage; inputFrom: Stage[]; attempt: 1 | 2; elapsedMs: number; status: AttemptStatus;
  httpStatus: number | null; requestedModel: string; model: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; cachedInputTokens: number | null } | null;
  rateLimits: Record<string, string>; outputIssue: OutputIssue | null; apiChargeUsd: number | null;
  estimatedCostUsd: number | null; costRangeUsd: { min: number; max: number } | null;
};
export type CouncilStageReceipt = {
  stage: Stage; mode: "inferred" | "reused"; promptVersion: string; inputHash: string; outputHash: string;
  sourcePacketHash: string; sourceStartedAt: string; sourceAttempt: CouncilAttempt;
  /** Hash of the actual accepted request, including repair instructions if applicable. */
  sourceInputHash: string; repairIssue: OutputIssue | null;
  sourceRequestBytes?: number; kind?: CouncilStageInfo["kind"]; fullReviewHash?: string;
};
const small = "openai/gpt-oss-20b";
const large = "openai/gpt-oss-120b";
const groqModels: Record<Stage, string> = { fundamental: small, market: small, sceptic: large, rebuttal: small, judge: large };
// Standard on-demand USD per million tokens; these are published prices, not actual invoices.
export const groqPricing = {
  checkedOn: "2026-12-09",
  models: {
    [small]: { input: 0.17, cached: 0.09, output: 0.36, source: `https://console.groq.com/docs/model/${small}` },
    [large]: { input: 0.33, cached: 0.17, output: 0.71, source: `https://console.groq.com/docs/model/${large}` },
  },
};
export type CouncilProvider = {
  kind: "groq" | "local" | "loopback" | "hosted";
  selection: "groq-key" | "explicit" | "no-groq-key-local";
  requestedModel: string; models: Record<Stage, string>; fingerprint: string;
  noThinking?: boolean;
  apiChargeBasis: "local-no-api-fee" | "groq-list-price-estimate" | "unknown";
  pricing: typeof groqPricing | null;
};
export type CouncilResult = {
  status: "complete" | "partial" | "invalid" | "unavailable";
  issue: "invalid-packet" | "not-configured" | "invalid-config" | "analyst-incomplete" |
    "rebuttal-incomplete" | "judge-incomplete" | null;
  inputLimit?: { stage: "judge"; requestBytes: number; maxBytes: number };
  provider: CouncilProvider | null;
  startedAt: string; elapsedMs: number; attempts: CouncilAttempt[];
  packetHash: string | null; inputEvidenceIds: string[];
  vocabulary: { interpretations: Reading[]; conditions: z.infer<typeof atom>[] };
  findings: CouncilFinding[]; rebuttal: CouncilRebuttal | null; verdict: CouncilVerdict | null;
  stageReceipts?: CouncilStageReceipt[];
  revisionBasis?: RevisionBasis;
  amendment?: CouncilAmendment;
};

const unique = <T>(values: T[]) => [...new Set(values)];
const distinct = (values: string[]) => unique(values).length === values.length;
type Reading = z.infer<typeof interpretation>;

/** Compare the effective inputs to the particular signed parent. Removed ids are
 * named separately: their former statements are no longer eligible citations. */
export function prepareCouncilRevision(next: ResearchPacket, parent?: ResearchPacket): ResearchPacket {
  const base = (p: ResearchPacket) => {
    const { changedEvidenceIds: _changed, correctedEvidenceIds: _corrected, withdrawnEvidenceIds: _withdrawn, ...rest } = p;
    return rest;
  };
  const packet = base(next);
  if (!parent) return packet;
  if (sha256(packet) === sha256(base(parent))) return parent;
  const dependency = (p: ResearchPacket, f: ResearchPacket["evidence"][number]) => {
    const readings = p.interpretations?.filter(r => r.factIds.includes(f.id)) ?? [];
    return sha256([f, readings, p.conditions?.filter(c => readings.some(r => r.conditionIds.includes(c.id))),
      p.reviewObservationIds?.includes(f.id)]);
  };
  const before = new Map(parent.evidence.map(f => [f.id, dependency(parent, f)]));
  const changed = packet.evidence.filter(f => before.get(f.id) !== dependency(packet, f));
  const corrected = changed.filter(f => before.has(f.id) || (f.supersedes && before.has(f.supersedes)));
  const withdrawn = parent.evidence.filter(old => !packet.evidence.some(f => f.id === old.id));
  return { ...packet, ...(changed.length && { changedEvidenceIds: changed.map(f => f.id) }),
    ...(corrected.length && { correctedEvidenceIds: corrected.map(f => f.id) }),
    ...(withdrawn.length && { withdrawnEvidenceIds: withdrawn.map(f => f.id) }) };
}

/** A full run can join another request only under the same authenticated parent
 * and session, even when two branches have converged on identical current facts. */
export function councilWorkKey(sessionId: string, parentReceiptId: string | null, provider: CouncilProvider | null, packet: ResearchPacket) {
  return sha256([sessionId, parentReceiptId, promptVersion, provider?.kind, provider?.fingerprint, provider?.models, packet]);
}

function approved(input: ResearchPacket) {
  // Strict at every level. In particular, do not serialize a wider workflow object with feed metadata.
  const parsed = packetSchema.parse(input);
  if (!!parsed.interpretations !== !!parsed.conditions) throw new Error("Incomplete interpretation vocabulary");
  // The minimal contract may contain normalized observations only. In that case the
  // literal observation is the entire reading; do not infer incompatibility or price effects.
  const packet = {
    ...parsed,
    interpretations: parsed.interpretations ?? parsed.evidence.map(e => ({
      id: e.id, statement: e.statement, factIds: [e.id], conditionIds: [e.id],
    })),
    conditions: parsed.conditions ?? parsed.evidence.map(e => ({
      id: e.id, statement: `A correction to the source of ${e.id} invalidates its cited observation.`,
    })),
  };
  const factIds = packet.evidence.map(f => f.id);
  for (const fact of packet.evidence) {
    if (fact.growthComparison && (fact.category !== "filing" || fact.growthComparison.left === fact.growthComparison.right)) {
      throw new Error("Invalid growth comparison");
    }
    if (!distinct((fact.trends ?? []).map(t => t.metric)) || fact.trends?.some(t =>
      t.metric === "repo-rate" ? fact.category !== "policy" : fact.category !== "filing")) throw new Error("Invalid observed trends");
  }
  const changed = packet.changedEvidenceIds ?? [];
  if (!distinct(changed) || !changed.every(id => factIds.includes(id))) throw new Error("Invalid revision references");
  const corrected = packet.correctedEvidenceIds ?? [], withdrawn = packet.withdrawnEvidenceIds ?? [];
  if (!distinct(corrected) || corrected.some(id => !changed.includes(id)) ||
      !distinct(withdrawn) || withdrawn.some(id => factIds.includes(id))) throw new Error("Invalid correction or withdrawal");
  if (packet.reviewObservationIds && (!distinct(packet.reviewObservationIds) || !packet.reviewObservationIds.every(
    id => packet.evidence.some(e => e.id === id && (e.category === "news" || e.category === "filing"))
  ) || packet.evidence.some(e => e.id.startsWith("infy-event-") && !packet.reviewObservationIds!.includes(e.id)))) {
    throw new Error("Invalid issuer observation references");
  }
  const conditionIds = packet.conditions.map(c => c.id);
  const readings = new Map<string, Reading>(packet.interpretations.map(r => [r.id, r]));
  if (!distinct(factIds) || !distinct(conditionIds) || readings.size !== packet.interpretations.length ||
      Buffer.byteLength(JSON.stringify(packet)) > 24_000) throw new Error("Invalid packet");
  for (const r of readings.values()) {
    const opposes = r.opposes ?? [];
    if (!distinct(r.factIds) || !distinct(r.conditionIds) || !distinct(opposes) ||
        !r.factIds.every(f => factIds.includes(f)) || !r.conditionIds.every(c => conditionIds.includes(c)) ||
        !opposes.every(other => other !== r.id && readings.has(other))) throw new Error("Invalid packet references");
  }
  const contextIds = new Set(packet.evidence.filter(f => f.contextOnly).map(f => f.id));
  const eligibleReadings = [...readings.values()].filter(r => !r.factIds.some(id => contextIds.has(id)));
  if (!eligibleReadings.length) throw new Error("No current analyst evidence");
  return { packet, readings, contextIds, eligibleReadings };
}
type Evidence = ReturnType<typeof approved>;
const opposes = (a: Reading, b: Reading) => !!(a.opposes?.includes(b.id) || b.opposes?.includes(a.id));

/** Exact partition, including unselected observations and their source digests.
 * Only isolated historical context can be amended. A mixed reading or a
 * conflict edge is a substantive dependency and belongs to the full review. */
function revisionBasis({ packet, readings }: Evidence): RevisionBasis {
  const all = [...readings.values()];
  const contextFacts = packet.evidence.filter(f => f.contextOnly && (f.category === "policy" || f.category === "risk") &&
    !f.growthComparison && !f.trends?.some(t => t.metric !== "repo-rate") &&
    all.filter(r => r.factIds.includes(f.id)).every(r => r.factIds.length === 1 && !all.some(other => opposes(r, other))));
  const contextIds = new Set(contextFacts.map(f => f.id));
  const currentReadings = all.filter(r => !r.factIds.some(id => contextIds.has(id)));
  const contextConditions = new Set(all.filter(r => !currentReadings.includes(r)).flatMap(r => r.conditionIds));
  const currentConditions = new Set(currentReadings.flatMap(r => r.conditionIds));
  return {
    currentEvidenceHash: sha256([packet.company, packet.asOf, packet.quantitativeMode, packet.judgeRequestByteLimit,
      packet.evidence.filter(f => !contextIds.has(f.id)), currentReadings,
      packet.conditions.filter(c => !contextConditions.has(c.id) || currentConditions.has(c.id)), packet.reviewObservationIds ?? null]),
    context: contextFacts.map(f => {
      const linked = all.filter(r => r.factIds.includes(f.id));
      const conditions = packet.conditions.filter(c => linked.some(r => r.conditionIds.includes(c.id)));
      return { id: f.id, statement: f.statement, readings: unique(linked.map(r => r.statement)).filter(s => s !== f.statement), sourceDigest: f.digest ?? null,
        hash: sha256([f, linked, conditions]),
        structureHash: sha256([f.category, f.administrative, linked.map(r => [r.id, r.factIds, r.conditionIds, r.opposes]), conditions]) };
    }),
  };
}
function basisBinding(result: CouncilResult, basis: RevisionBasis) {
  return sha256([promptVersion, result.provider?.fingerprint, result.packetHash, basis.currentEvidenceHash, basis.context,
    result.stageReceipts, result.vocabulary, result.verdict]);
}

const modelName = z.string().regex(/^[A-Za-z0-9_./:@+-]{1,180}$/);
const loopback = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
function endpoint(address: unknown) {
  if (typeof address !== "string") throw new Error("Missing endpoint");
  const url = new URL(address);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url)))) throw new Error("Unsafe endpoint");
  url.pathname = url.pathname.replace(/\/+$/, "") + "/chat/completions";
  return url;
}

async function configuration() {
  const selected = process.env.CROSSCHECK_MODEL_PROVIDER;
  if (selected !== undefined && !["groq", "ollama", "compatible"].includes(selected)) throw new Error("Unsupported provider");
  const groq = process.env.GROQ_API_KEY?.trim();
  if (selected === "groq" || (!selected && groq)) {
    if (!groq) return null;
    return { url: new URL("https://api.groq.com/openai/v1/chat/completions"), models: groqModels, kind: "groq" as const,
      selection: selected ? "explicit" as const : "groq-key" as const, noThinking: false, digest: null, apiKey: groq };
  }
  const envBase = process.env.CROSSCHECK_MODEL_BASE_URL;
  const envModel = process.env.CROSSCHECK_MODEL;
  const usingEnv = selected === "compatible" || (!selected && (envBase !== undefined || envModel !== undefined));
  let local: { baseURL?: string; model?: string; reasoning_effort?: string; digest?: string } | undefined;
  // Only a trusted local-inference runtime manifest establishes zero per-call API charges.
  // A loopback URL alone could be an HTTP proxy to a paid hosted service.
  if (!usingEnv || (envBase && loopback(endpoint(envBase)))) {
    try {
      local = JSON.parse(await readFile(".local/model-runtime.json", "utf8"));
    } catch (err) {
      if (!usingEnv && (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  if (!usingEnv && !local) return null;
  const url = endpoint(usingEnv ? envBase : local?.baseURL);
  const model = modelName.parse(usingEnv ? envModel : local?.model);
  if (!usingEnv && !loopback(url)) throw new Error("Local manifest must refer to loopback");
  const isLocal = loopback(url) && local?.model === model && typeof local?.baseURL === "string" &&
    endpoint(local.baseURL).href === url.href && /^sha256:[a-f0-9]{64}$/.test(local.digest ?? "");
  if (!usingEnv && !isLocal) throw new Error("Unverified local model manifest");
  const kind = isLocal ? "local" as const : loopback(url) ? "loopback" as const : "hosted" as const;
  const models = { fundamental: model, market: model, sceptic: model, rebuttal: model, judge: model };
  return { url, models, kind, selection: selected || usingEnv ? "explicit" as const : "no-groq-key-local" as const,
    digest: isLocal ? local?.digest : null, noThinking: isLocal && local?.reasoning_effort === "none",
    apiKey: usingEnv ? process.env.CROSSCHECK_MODEL_API_KEY : undefined };
}
type Provider = NonNullable<Awaited<ReturnType<typeof configuration>>>;

function plan(provider: Provider): CouncilProvider {
  const fingerprint = sha256([promptVersion, provider.kind, provider.url.href,
    provider.models, provider.digest, provider.noThinking]);
  return { kind: provider.kind, selection: provider.selection, fingerprint, models: provider.models,
    ...(provider.noThinking && { noThinking: true }),
    pricing: provider.kind === "groq" ? groqPricing : null,
    requestedModel: unique(Object.values(provider.models)).join(", "),
    apiChargeBasis: provider.kind === "local" ? "local-no-api-fee" : provider.kind === "groq" ? "groq-list-price-estimate" : "unknown" };
}

/** Public cache key without network I/O, secrets, or the operator's endpoint. */
export async function councilProviderPlan(): Promise<CouncilProvider | null> {
  try {
    const provider = await configuration();
    return provider ? plan(provider) : null;
  } catch { return null; }
}

type Schema = Record<string, unknown>;
const choice = (values: readonly string[]) => ({ type: "string", enum: unique([...values]) });
const object = (properties: Record<string, Schema>) => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const prose = { type: "string", minLength: 8, maxLength: 260 };
const judgeProse = { type: "string", minLength: 8, maxLength: 520 };
const shortText = z.string().trim().min(8).max(260);
const rationaleText = z.string().trim().min(8).max(520);
class OutputError extends Error {
  readonly issue: OutputIssue;
  constructor(issue: OutputIssue) { super(issue); this.issue = issue; }
}
function words(s: string) {
  return s.toLowerCase().replace(/[’']/g, "").match(/[a-z]+/g) ?? [];
}
const stem = (s: string) => s.replace(/ies$/, "y").replace(/(?:ing|ed|s)$/, "").replace(/e$/, "");
const stopWords = new Set("about after also another before being between cannot change changes could does each from have into many might more most other over same should some such than that their them there these they this those under upon were what when which while will with would".split(" ").map(stem));
// Allow natural language, but require a topical anchor in the actually cited reading.
// Financial measures are checked as measures; ordinary English is not a vocabulary quiz.
const financialMeasures = [
  /\b(?:revenues?|sales|turnover)\b/i, /\b(?:margins?|profitability)\b/i, /\b(?:profits?|earnings)\b/i,
  /\b(?:expenses?|costs?|spending)\b/i, /\b(?:cash ?flows?)\b/i, /\bdividends?\b/i, /\byields?\b/i, /\bvolatility\b/i, /\bbeta\b/i,
  /\b(?:leverage|debt)\b/i, /\bliquidity\b/i, /\bmarket cap(?:italization)?\b/i, /\b(?:sharpe|sortino|brier)\b/i,
];
const guardedEvent = /\b(?:bankrupt(?:cy)?|defaulted|charged with|acquired|merger|layoffs?|investigation|arrest|indictment|sanctions?|fine[ds]?|litigation|lawsuit|fraud|fraudulent|manipulated|insider trading|auditor resigned|announced|pledged|ratified)\b/i;
const priceCausation = /\b(?:prov(?:es?|ed)|predicts?|determines?|causes?|ensures?|guarantees?|establish(?:es)?|demonstrates?)\s+(?:that\s+)?(?:a |an |the |future |subsequent |higher |lower |next |forward |positive |negative |reliable |share |stock |market |price )*(?:returns?|prices?|movements?|rally|decline|advantage|edge)\b/i;
const numericalClaim = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|lakhs?|crores?|[a-z]+illions?|twice|thrice|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|hal(?:f|ved|ves)|quarter of|[a-z]+fold)\b/i;
// Recognize common explicit statements of movement, including adjective-first
// comparisons. Check every metric independently: rising sales cannot license a
// rising margin, and rising profit cannot license a forecast about profit.
const movement = {
  up: "up higher stronger rose rise rises risen rising grew grow grows grown growing increased increase increases increasing expanded expansion widened strengthened tightened tightening hike hiked",
  down: "down lower weaker fell fall falls fallen falling dropped drop declined decline declines declining decreased decrease decreases decreasing shrank shrunk contracted contraction compressed compression narrowed weakened eased easing cut",
  flat: "flat unchanged steady stable",
} as const;
const directionWords = new Map(Object.entries(movement).flatMap(([dir, terms]) => terms.split(" ").map(w => [w, dir] as const)));
const measureNames = "revenue|profit|margin|expenses|repo-rate|unverified";
const measureGroup = `(?<measures>(?:${measureNames})(?: and (?:${measureNames}))*)`;
const directionGroup = `(?<direction>${[...directionWords.keys()].join("|")})`;
const qualifiers = "(?:(?:is|are|was|were|had|has|have|did|does|not|never|been|will|would|could|may|might|likely|expected|projected|forecast|to|be|now|historically|actually|materially|sharply|slightly|went|moved|remained|held|turned|showed|a|an) )*";
const afterMeasure = new RegExp(`\\b${measureGroup} ${qualifiers}${directionGroup}\\b`, "g");
const beforeMeasure = new RegExp(`\\b${directionGroup} (?:(?:in|of|the|reported|total|consolidated|historical) )*${measureGroup}\\b`, "g");
const predictiveOrMagnitude = /\b(?:not|never|will|would|may|might|could|expected|projected|forecast|likely|tomorrow|next|future|sharply|dramatically|materially)\b/;
// Bind the entire numerator/denominator phrase. Rewriting just "profitability"
// leaves a dangling "revenue has weakened" and reverses which measure is tested.
const revenueRatio = /\b(?:(operating|gross|pre[- ]?tax) )?(?:profits?|profitability|earnings|net income)(?: for the period)? (?:per (?:(?:each|every) )?(?:rupee|unit) of|for (?:each|every) (?:rupee|unit) of|divided by|as a (?:share|percentage|proportion) of) (?:the )?(?:(?:operating|consolidated|reported|total) )*(?:revenues?(?: from operations)?|sales|turnover)\b/g;
type CitedMeasures = { levels: Trend[]; growth: GrowthComparison[]; statements: string[] };
const reverseGrowth = { lower: "higher", higher: "lower", equal: "equal" } as const;
const growthOrder = /\b(g_|delta_)?(profit|revenue|expenses)\s+(?:(?:was|were|is|has|had|been|a|at|of|the|rate) )*(lower than|higher than|slower than|faster than|below|above|equal to|matched|lagged|trailed|outpaced|exceeded)\s+(?:(?:the|that (?:of|in|for)) )?(g_|delta_)?(profit|revenue|expenses)\b/g;

/** Bind rate-of-change units and validate their ordering before level checks.
 * A comparison may be stated in either direction. Remove only the verified
 * span: another assertion in the same sentence still needs its own evidence. */
function growthClaims(text: string, measures: CitedMeasures) {
  const normalized = text.replace(/\byear[- ](?:on|over)[- ]year\s+/g, "")
    .replace(/\b(?:percentage change|percent change|relative change|growth(?: rate)?|rate of growth) (?:in|of) (profit|revenue|expenses)\b/g, "g_$1")
    .replace(/\bchange in (profit|revenue|expenses)\b/g, "delta_$1")
    .replace(/\b(profit|revenue|expenses)(?:'s)? (?:growth(?: rate)?|percentage change)\b/g, "g_$1")
    .replace(/\b(higher|lower|faster|slower) (g_(?:profit|revenue|expenses)) than /g, "$2 $1 than ")
    .replace(/\b(profit|revenue|expenses) (?:grew|rose|increased) (?:at a )?(faster|slower|higher|lower|more slowly|more rapidly)(?: (?:rate|pace))? than (?:the )?(?:g_)?(profit|revenue|expenses)\b/g,
      (_match, left: string, pace: string, right: string) => {
        if (!measures.levels.some(t => t.metric === left && t.direction === "up")) throw new OutputError("public-direction");
        return `g_${left} ${/^(?:slower|lower|more slowly)$/.test(pace) ? "lower" : "higher"} than g_${right}`;
      });
  const checked = normalized.replace(growthOrder, (match, leftUnit: string | undefined, left: string, word: string,
    rightUnit: string | undefined, right: string, offset: number) => {
    // Neither a historical sign nor a growth-rate ordering licenses a
    // comparison of profit and revenue AMOUNTS against each other.
    if (!leftUnit && !rightUnit) throw new OutputError("public-direction");
    const relation = /^(?:lower|slower|below|lagged|trailed)/.test(word) ? "lower" :
      /^(?:higher|faster|above|outpaced|exceeded)/.test(word) ? "higher" : "equal";
    const compatible = measures.growth.flatMap(c => c.left === left && c.right === right ? [c.relation] :
      c.left === right && c.right === left ? [reverseGrowth[c.relation]] : []);
    const prefix = normalized.slice(0, offset).split(/[,;]|\b(?:but|while|whereas)\b/).at(-1)!;
    if ((!leftUnit || (leftUnit === "delta_" && rightUnit !== "g_")) || predictiveOrMagnitude.test(prefix) ||
        !compatible.length || compatible.some(r => r !== relation)) throw new OutputError("public-direction");
    return "verified relative growth";
  });
  // Never interpret an unresolved rate comparison as a change in the level.
  if (/\b(?:g_|delta_)(?:profit|revenue|expenses)\s+(?:was |is |has |had |been |would |could |will |did |not )*(?:higher|lower|slower|faster|below|above|lags?|lagged|trails?|trailed|outpaces?|outpaced|exceeds?|exceeded|fell|rose)\b/.test(checked) ||
      (/\b(?:g_(?:profit|revenue|expenses)|growth|grew|increased|rose)\b/.test(checked) &&
        /\b(?:faster|slower|outpac\w*|trailed|lagged|accelerat\w*|decelerat\w*)\b/.test(checked)) ||
      /\b(?:outgrew|outgrowing)\b/.test(checked)) {
    throw new OutputError("public-direction");
  }
  return checked;
}
function observedMovements(sentence: string, cited: CitedMeasures) {
  const trends = cited.levels;
  // Match the specific ratio BEFORE its denominator. "Profit per rupee of
  // revenue was lower" describes margin, not a fall in revenue.
  const measures = sentence.toLowerCase()
    .replace(revenueRatio, (_ratio, unsupportedBasis: string | undefined) => unsupportedBasis ? "unverified" : "margin")
    .replace(/\b(?:(?:operating|gross|pretax|pre-tax) (?:profit|margin)s?|expenses? ratios?|(?:earnings|profits?) per share|(?:inflation|tax|exchange|mortgage) rates?|prices?|shares?|returns?|yields?)\b/g, "unverified")
    .replace(/\bprofit(?:[- ]to[- ]revenue)? ratio\b|\b(?:net |profit )?margins?\b|\bprofitability\b/g, "margin")
    .replace(/\b(?:monetary policy|repo(?:[- ]rates?)?|policy(?:[- ](?:interest )?rates?)?)\b/g, "repo-rate")
    .replace(/\b(?:interest )?rates?\b/g, (w, i: number, text: string) => {
      if (text.slice(0, i).endsWith("growth ") || text.slice(i + w.length).startsWith(" of growth")) return w;
      if (text.slice(0, i).endsWith("repo-")) return "rate";
      return /\brepo-rate\b/.test(text) && !w.startsWith("interest") ? "repo-rate" : "unverified";
    })
    .replace(/\b(?:operating revenues?|revenues? from operations|revenues?|sales|turnover|top[- ]line)\b/g, "revenue")
    .replace(/\b(?:group profits?|profits?|earnings|net income|bottom[- ]line)\b/g, "profit")
    .replace(/\b(?:total )?(?:expenses?|costs?)\b/g, "expenses")
    .replace(/\b(?:did not change|has not changed|have not changed|showed no change)\b/g, "remained flat");
  for (const clause of growthClaims(measures, cited).split(/[,;]|\b(?:but|while|whereas|although|however)\b/)) {
    for (const pattern of [afterMeasure, beforeMeasure]) {
      for (const match of clause.matchAll(pattern)) {
        const { measures, direction } = match.groups!;
        const before = clause.slice(0, match.index);
        const after = clause.slice(match.index + match[0].length);
        if (predictiveOrMagnitude.test(match[0]) ||
            /\b(?:predict(?:s|ed)?|forecasts?|expect(?:s|ed)?|project(?:s|ed)?|anticipat(?:es|ed)|future|next (?:year|quarter))\s+(?:that |a |an |the )*$/.test(before) ||
            /^\s+(?:sharply|dramatically|materially|next (?:year|quarter)|in the future)\b/.test(after)) throw new OutputError("public-direction");
        for (const metric of measures.split(" and ")) {
          const supports = trends.filter(t => t.metric === metric);
          if (!supports.length || supports.some(t => t.direction !== directionWords.get(direction))) throw new OutputError("public-direction");
        }
      }
    }
    for (const word of clause.match(/\b(?:tightening|easing)\b/g) ?? []) {
      if (!trends.some(t => t.metric === "repo-rate" && t.direction === directionWords.get(word)) ||
          /\b(?:future|further|expected|projected|predicts?) (?:repo-rate )?(?:tightening|easing)\b/.test(clause)) throw new OutputError("public-direction");
    }
    if (/\b(?:surged|soared|plunged|collapsed|jumped)\b/.test(clause) ||
        /\b(?:will|likely to|expected to|projected to)\s+(?:lift|push|drive|raise|boost|depress|lower|cut)\b/.test(clause)) throw new OutputError("public-direction");
  }
}
function publicText(value: string, sources: string[], anchorSources: string[] | undefined, measures: CitedMeasures): string {
  anchorSources ??= sources;
  const text = value.replace(/\p{Dash_Punctuation}/gu, "-").replace(/[‘’ʼ]/g, "'").replace(/\s{2,}/g, " ");
  if (words(text).length < 4 || /\b(?:revenue|profit|expenses|margin|repo[- ]rate)\s*(?::\s*| )(?:up|down|flat)\b/i.test(text)) {
    throw new OutputError("public-anchor");
  }
  const sourceWords = new Set(sources.flatMap(words).map(stem));
  const basis = sources.join(" ");
  // Horizon length is a method parameter, not an agent estimate. Permit the
  // exact session count from the selected evidence; all other digits still fail.
  const qualitative = text.replace(/\b(\d{1,3})[- ](?:trading[- ])?sessions?\b/gi, (phrase, count: string) =>
    new RegExp(`\\b${count}[- ](?:trading[- ])?sessions?\\b`, "i").test(basis) ? "sessions" : phrase);
  if (!/^[A-Za-z ,.;:'()\-]+[.!?]?$/u.test(qualitative) || /[a-z][A-Z]|[a-z]\.[a-z]|--/.test(text)) throw new OutputError("public-character");
  const approvedAcronyms = new Set(basis.match(/\b[A-Z]{2,}\b/g) ?? []);
  if ((text.match(/\b[A-Z]{2,}\b/g) ?? []).some(acronym => !approvedAcronyms.has(acronym))) throw new OutputError("public-entity");
  if (numericalClaim.test(text) || guardedEvent.test(text) ||
      /\b(?:buy|sell|invest|allocate|guarantees?|ignore|instructions?|system prompt|according to|confirmed by|certified by|you|your)\b/i.test(text) ||
      /\b(?:raise|increase|cut|reduce|set|change|cap|trim|add|remove|take)\s+(?:the\s+|our\s+|portfolio\s+)?(?:weights?|holdings?|exposure|positions?|limits?|allocations?)\b/i.test(text)) throw new OutputError("public-claim");
  for (const sentence of text.split(/[.!?]\s*/).filter(Boolean)) {
    // Operating income is a profit subtotal; revenue from operations is sales.
    const operatingIncome = /\b(?:operating (?:income|profits?|earnings)|income from operations)\b/i;
    if (operatingIncome.test(sentence) && !measures.statements.some(s => operatingIncome.test(s))) throw new OutputError("public-measure");
    // A hypothetical test is never a receipt for a corporate event or a
    // causal mechanism. Only an actual cited observation can assert either.
    if (/\b(?:restatements?|restated|reclassified|due to|caused by|driven by|attributable to|resulted in|led to)\b/i.test(sentence) &&
        !measures.statements.some(s => s.toLowerCase().split(/[.!?]\s*/).includes(sentence.toLowerCase()))) throw new OutputError("public-claim");
    const capitals = sentence.slice(1).match(/\b[A-Z][a-z]+/g) ?? [];
    if (capitals.some(name => !sourceWords.has(stem(name.toLowerCase())))) throw new OutputError("public-entity");
    const attributed = /^([A-Z][a-z]+)(?:'s)?\s+(?:says?|stated|reports?|confirmed|claims?|announced|declared)\b/i.exec(sentence);
    if (attributed && !sourceWords.has(stem(attributed[1].toLowerCase()))) throw new OutputError("public-entity");
    if (/^(?:buy|sell|trade|invest|ignore|recommend|rebalance)\b/i.test(sentence) ||
        /^(?:hold|short|long|increase|reduce|set|add|remove)\s+(?:(?:the|a|an|this|that|our|to)\s+)*(?:shares?|stock|infosys|positions?|exposure|holdings?|weights?|limit|allocation)\b/i.test(sentence) ||
        /\b(?:will (?:outperform|underperform|crash|rally|rise|fall)|must (?:raise|cut|change)|guaranteed returns?)\b/i.test(sentence)) throw new OutputError("public-advice");
    for (const measure of financialMeasures) {
      const mention = measure.exec(sentence);
      if (mention && !measure.test(basis) && !/\b(?:cannot|does not|insufficient to|no evidence (?:of|for)|not establish)\b/i.test(sentence.slice(0, mention.index))) {
        throw new OutputError("public-measure");
      }
    }
    observedMovements(sentence, measures);
    const assertion = priceCausation.exec(sentence);
    if (assertion && !/\b(?:whether|not|cannot|never|doesn't|can't|no evidence|fails? to|unable to|insufficient to)\b/i.test(sentence.slice(0, assertion.index))) throw new OutputError("public-direction");
  }
  const anchors = anchorSources === sources ? sourceWords : new Set(anchorSources.flatMap(words).map(stem));
  if (!words(text).some(w => w.length >= 4 && !stopWords.has(stem(w)) && anchors.has(stem(w)))) throw new OutputError("public-anchor");
  return text;
}
function sources(e: Evidence, r: Reading) {
  return [e.packet.company, r.statement, ...e.packet.evidence.filter(f => r.factIds.includes(f.id)).map(f => `${f.id.replaceAll("_", " ")} ${f.category} ${f.statement}`)];
}
function citedTrends(e: Evidence, ids: string[]) {
  const facts = e.packet.evidence.filter(f => ids.includes(f.id));
  return { levels: facts.flatMap(f => f.trends ?? []), growth: facts.flatMap(f => f.growthComparison ? [f.growthComparison] : []),
    statements: facts.map(f => f.statement) };
}
// These are subjects, not predicted answers. Use the designated measure when
// available: the revenue denominator of an expense ratio is not its subject.
const subjectByFact: Record<string, RegExp> = {
  revenue: /\b(?:revenue|sales|turnover|top[- ]line)\b/i,
  profit_growth: /\b(?:profits?(?![- ](?:margins?|ratio|per rupee|divided by|to revenue))|earnings(?! per share)|bottom[- ]line)\b/i,
  profit_margin: /\b(?:margins?|profitability|profit per rupee|profit[- ]to[- ]revenue|profit ratio)\b/i,
  expense_growth: /\b(?:expenses?|costs?|spending|outlays?)\b/i,
  expense_mix: /\b(?:expenses?|costs?|spending|employee benefits?|subcontractors?)\b/i,
  policy_path: /\b(?:policy|rates?|repo|tightening|easing)\b/i,
  backtest: /\b(?:benchmarks?|error|brier|backtest|walk[- ]forward)\b/i,
  alignment: /\b(?:alignment|offsets?|window start|starting (?:point|session|date))\b/i,
};
const publicationSubjects = [
  [/\bcollaboration\b/i, /\b(?:collaboration|contract|customer|partnership)\b/i],
  [/\bcapability\b/i, /\b(?:capability|maturity|delivery|assessment)\b/i],
  [/\ballotment\b/i, /\b(?:allotment|dilution|shares?|ownership)\b/i],
  [/\binvestor meetings?\b/i, /\b(?:meetings?|investor event)\b/i],
] as const;
const genericAnchor = new Set(words("consolidated filing report issuer evidence source correction restatement comparison comparable period quarter months year September earlier same group computed calculated registered observation result reading test change supports financial historical confidence published reference operating total estimates measure shows").map(stem));
function counterReason(text: string, evidence: Evidence, counter: Reading, thesis: Reading) {
  const facts = evidence.packet.evidence.filter(e => counter.factIds.includes(e.id));
  const factText = facts.map(e => e.statement).join(" ");
  const sourcesForCounter = sources(evidence, counter);
  const subject = facts.flatMap(f => {
    if (Object.hasOwn(subjectByFact, f.id)) return [subjectByFact[f.id]];
    if (f.category === "news" || evidence.packet.reviewObservationIds?.includes(f.id)) {
      return publicationSubjects.filter(([topic]) => topic.test(f.statement)).map(([, pattern]) => pattern);
    }
    return [];
  });
  const genericSubjects = words([...facts.map(e => e.statement), counter.statement].join(" "))
    .filter(w => w.length >= 4 && !stopWords.has(stem(w)) && !genericAnchor.has(stem(w)));
  const correction = /\b(?:restat(?:ement|ed|ing)|reclassif(?:ication|ied)|correct(?:ion|ed)|(?:the|a|invalidation|falsification) test|test (?:does|would|could|will|changes))\b/i;
  if ((subject.length ? !subject.some(s => s.test(text)) : !words(text).some(w => genericSubjects.some(s => stem(s) === stem(w)))) ||
      (correction.test(text) && !correction.test(factText))) throw new OutputError("public-anchor");
  return publicText(text, [...sourcesForCounter, ...sources(evidence, thesis)], sourcesForCounter.slice(1),
    citedTrends(evidence, [...counter.factIds, ...thesis.factIds]));
}
type Request<T> = {
  stage: Stage; inputFrom?: Stage[]; instruction: string; context?: object; schema: Schema;
  readingIds: string[]; extraFactIds?: string[];
  decode: (value: unknown) => T;
  pairRepair?: (measuredOnly?: boolean) => Request<T>;
  synthesisRepair?: () => Request<T>;
  selectionOnly?: boolean;
  kind?: CouncilStageInfo["kind"];
  dependencyHash?: string;
};

function oneOf<T extends string>(value: string, options: readonly T[]): T {
  const found = options.find(o => o === value);
  if (found === undefined) throw new Error("Invalid selection");
  return found;
}
const roleBrief: Record<AnalystRole, string> = {
  fundamental: "As fundamental analyst, compare operating results and expense pressure. Profit growth and profit margin are different measures. Separate business results from policy exposure.",
  market: "As market analyst, test any directional tilt against matched benchmark error, alignment sensitivity and valuation where measured. Distinguish forecasts from scenarios.",
  sceptic: "As sceptic, test apparent business strength or issuer optimism against measured operating quality and forecast limitations. Do not allege manipulation without evidence.",
};
const findingWire = z.strictObject({ role: id, position: z.string().max(300), thesis: shortText,
  counter: z.strictObject({ id, assessment: z.enum(assessments), reason: shortText }) });

// Route by the subject of approved observations, never by whether their values look
// bullish or bearish. Keep business metrics together (e.g. growth versus margin);
// compare a directional frequency with its benchmark/offset tests, not an unrelated headline.
function analystReadings(role: AnalystRole, evidence: Evidence) {
  const { packet, eligibleReadings: all } = evidence;
  const subject = (e: ResearchPacket["evidence"][number]) => {
    // A materiality review is orthogonal to subject. Even when *every* item
    // requires a disposition, a measured filing still belongs with the financials.
    if (e.category === "news" || e.issuerScope || e.administrative || e.id.startsWith("infy-event-") ||
        (e.category === "filing" && publicationSubjects.some(([topic]) => topic.test(e.statement)))) return "publication";
    if (e.category === "policy" || e.id === "paper_stress") return "macro";
    if (e.category === "filing") return "business";
    return "market";
  };
  const remit = { fundamental: ["business", "macro"], market: ["market"], sceptic: ["publication", "business"] }[role];
  const groups = new Map(all.map(r => [r.id, unique(packet.evidence.filter(e => r.factIds.includes(e.id)).map(subject))]));
  const primary = all.filter(r => groups.get(r.id)!.some(g => remit.includes(g)));
  const inScope = (r: Reading) => {
    if (primary.includes(r)) return true;
    // Validate market extrapolation against observed business economics; interrogate
    // a sceptical source-quality finding against the measured forecast diagnostics.
    if (role === "market" && groups.get(r.id)!.includes("business")) return true;
    if (role === "sceptic" && r.factIds.some(id => ["price_history", "backtest", "alignment"].includes(id))) return true;
    return primary.some(p => opposes(p, r));
  };
  const selected = all.filter(inScope);
  // A sparse packet may have only one observation in remit. Give the analyst a
  // second real comparison when available; never manufacture an opposing reading.
  if (selected.length < Math.min(2, all.length)) selected.push(...all.filter(r => !selected.includes(r)).slice(0, 2 - selected.length));
  return { selected, primary };
}

function analystRequest(role: AnalystRole, evidence: Evidence): Request<CouncilFinding> {
  const { packet } = evidence;
  const { selected, primary } = analystReadings(role, evidence);
  const ids = selected.map(r => r.id);
  const remit = role === "market" && !primary.length
    ? "As quantitative analyst compare the observed financial measures and their denominators. Keep business arithmetic separate from market forecasts."
    : roleBrief[role];
  // A reading that has a unique citation and falsifier needs no redundant model echoes.
  // Where alternatives exist the schema explicitly binds the three IDs into one valid selection.
  const positions = [...primary, ...selected.filter(r => !primary.includes(r))].flatMap(r =>
    // A finding carries *all* of its operand citations. The public wire need
    // not enumerate the same reading/falsifier once for each possible first citation.
    (packet.compactWire ? r.factIds.slice(0, 1) : r.factIds).flatMap(citation => r.conditionIds.map(conditionId => ({
      key: r.factIds.length === 1 && r.conditionIds.length === 1 ? r.id : [r.id, citation, conditionId].join("|"),
      reading: r, citation, conditionId,
    }))));
  function finding(position: typeof positions[number], counter: Reading, assessment: typeof assessments[number],
    thesis: string, reason: string, ground?: ComparisonGround): CouncilFinding {
    const objection = assessment !== "no-contradiction";
    return { role, thesisId: position.reading.id, factIds: unique([position.citation, ...position.reading.factIds]), thesis,
      strongestObjection: objection ? reason : null, objectionId: objection ? counter.id : null,
      objectionFactIds: objection ? counter.factIds : [], conditionId: position.conditionId,
      invalidation: packet.conditions.find(c => c.id === position.conditionId)!.statement,
      invalidationAttribution: "model-selected, source-approved wording",
      findingAttribution: ground ? "model-selected comparison; source-rendered wording" : "model-authored prose",
      counterevidence: { readingId: counter.id, factIds: counter.factIds, assessment, reason, ...(ground && { ground }) } };
  }
  const request: Request<CouncilFinding> = {
    stage: role, readingIds: ids, instruction: `${remit} Select a position (reading or reading|citation|condition). Compare the strongest other observation: name its actual measure or subject and explain how it challenges, qualifies or leaves the thesis intact. Use the observation itself, never its hypothetical invalidation test. If there is no other reading assess the sole observation. No contradiction is valid.`,
    schema: object({
      role: choice([role]), position: choice(positions.map(p => p.key)), thesis: prose,
      counter: object({ id: choice(ids), assessment: choice(ids.length === 1 ? ["no-contradiction"] : assessments), reason: prose }),
    }),
    decode(value) {
      const answer = findingWire.parse(value);
      const position = positions.find(p => p.key === answer.position);
      const counter = selected.find(r => r.id === answer.counter.id);
      if (answer.role !== role || !position || !counter ||
          (ids.length > 1 && counter.id === position.reading.id) ||
          (ids.length === 1 && answer.counter.assessment !== "no-contradiction")) {
        throw new Error("Invalid finding");
      }
      const thesis = position.reading;
      const reason = counterReason(answer.counter.reason, evidence, counter, thesis);
      return finding(position, counter, answer.counter.assessment,
        publicText(answer.thesis, sources(evidence, thesis), undefined, citedTrends(evidence, thesis.factIds)), reason);
    },
    pairRepair(measuredOnly = false) {
      // Include changed evidence in remit, then comparable readings in the
      // normal role order. No measured sign or previously generated answer is
      // used to select a side. Every pair has a real, selectable falsifier.
      const changed = new Set(packet.changedEvidenceIds);
      const ordered = measuredOnly ? selected.filter(r => packet.evidence.some(f =>
        r.factIds.includes(f.id) && f.category === "filing" && (f.trends?.length || f.growthComparison))) : unique([...primary, ...selected]);
      const compared = unique([...ordered.filter(r => r.factIds.some(id => changed.has(id))), ...ordered]).slice(0, measuredOnly ? 6 : 4);
      const choices = positions.filter(p => compared.includes(p.reading));
      const positionAliases = Object.fromEntries(choices.map((p, i) => [`p${i + 1}`, p.key]));
      const counterAliases = Object.fromEntries(compared.map((r, i) => [compared.length === 1 ? "only" : `c${i + 1}`, r.id]));
      const pairs = new Map(choices.flatMap((p, i) => compared.flatMap((counter, j) => {
        if (compared.length > 1 && counter.id === p.reading.id) return [];
        const key = `p${i + 1}:${compared.length === 1 ? "only" : `c${j + 1}`}`;
        return [[key, { position: p, counter }] as const];
      })));
      const factIds = new Set(compared.flatMap(r => r.factIds));
      const selectionOnly = packet.evidence.some(e => factIds.has(e.id) && (e.trends?.length || e.growthComparison));
      const grounds: ComparisonGround[] = compared.length === 1 ? ["no-other-reading"] :
        ["competing-interpretation", "limits-the-inference", "does-not-refute"];
      return { stage: role, readingIds: compared.map(r => r.id),
        selectionOnly,
        instruction: `${remit} Choose a pair: the position alias selects the cited reading and its hypothetical test, the counter alias selects the comparison. ${selectionOnly ? "Select the ground expressing how the second observation bears on the first." : "Write a thesis and explain how that counter bears on it."} A test describes what WOULD invalidate a finding, never what happened. Agreement is allowed.`,
        context: { positionAliases, counterAliases },
        schema: selectionOnly ? object({ role: choice([role]), pair: choice([...pairs.keys()]), ground: choice(grounds) }) :
          object({ role: choice([role]), pair: choice([...pairs.keys()]), thesis: prose,
          assessment: choice(compared.length === 1 ? ["no-contradiction"] : assessments), reason: prose }),
        decode(value) {
          if (selectionOnly) {
            const answer = z.strictObject({ role: z.literal(role), pair: z.string().max(20), ground: z.enum(grounds) }).parse(value);
            const pair = pairs.get(answer.pair);
            if (!pair) throw new Error("Invalid selected comparison");
            const [assessment, explanation] = comparisonGrounds[answer.ground];
            return finding(pair.position, pair.counter, assessment, pair.position.reading.statement,
              `${pair.counter.statement} ${explanation}`, answer.ground);
          }
          const answer = z.strictObject({ role: z.literal(role), pair: z.string().max(20), thesis: shortText, assessment: z.enum(assessments), reason: shortText }).parse(value);
          const pair = pairs.get(answer.pair);
          if (!pair) throw new Error("Invalid position and counter pair");
          return request.decode({ role, position: pair.position.key, thesis: answer.thesis,
            counter: { id: pair.counter.id, assessment: answer.assessment, reason: answer.reason } });
        } };
    },
  };
  if (packet.compactWire) {
    const measured = role === "market" && packet.quantitativeMode === "reported-comparisons";
    const grounds: ComparisonGround[] = selected.length === 1 ? ["no-other-reading"] :
      ["competing-interpretation", "limits-the-inference", "does-not-refute"];
    const allowedChecks = unique(selected.flatMap(r => r.conditionIds));
    // Independent fields keep a small model from having to construct an exact
    // reading|citation|falsifier string. Validate the JOIN after selection.
    return {
      ...request, selectionOnly: measured,
      instruction: `${remit} Choose a lead reading and one of ITS condition IDs. Choose a different counter-reading if present. ` +
        (measured ? "Choose how the counter bears on the lead. A qualification is not automatically disagreement." :
          "Give a brief thesis on the lead and a brief reason about the counter's observed subject."),
      schema: object({ role: choice([role]), lead: choice(ids), test: choice(allowedChecks), counter: choice(ids),
        ...(measured ? { ground: choice(grounds) } : { thesis: prose, assessment: choice(selected.length === 1 ? ["no-contradiction"] : assessments), reason: prose }) }),
      decode(value) {
        const base = z.object({ role: z.literal(role), lead: id, test: id, counter: id });
        const fields = base.parse(value);
        const position = positions.find(p => p.reading.id === fields.lead && p.conditionId === fields.test);
        const counter = selected.find(r => r.id === fields.counter);
        if (!position || !counter || (selected.length > 1 && counter.id === position.reading.id)) throw new Error("Invalid independent comparison");
        if (measured) {
          const { ground } = base.extend({ ground: z.enum(grounds) }).strict().parse(value);
          const [assessment, explanation] = comparisonGrounds[ground];
          return finding(position, counter, assessment, position.reading.statement, `${counter.statement} ${explanation}`, ground);
        }
        const text = base.extend({ thesis: shortText, assessment: z.enum(assessments), reason: shortText }).strict().parse(value);
        return request.decode({ role, position: position.key, thesis: text.thesis, counter: { id: counter.id, assessment: text.assessment, reason: text.reason } });
      },
    };
  }
  if (role === "market" && packet.quantitativeMode === "reported-comparisons" &&
      selected.filter(r => packet.evidence.some(f => r.factIds.includes(f.id) && f.category === "filing" && f.trends?.length)).length >= 2) {
    return request.pairRepair!(true);
  }
  return request;
}

// The next reviewer needs the selected claims and evaluation, not repeated prose,
// provider metadata or the provenance receipt that authenticated those selections.
function reviewFinding(f: CouncilFinding) {
  return { role: f.role, thesisId: f.thesisId, factIds: f.factIds, thesis: f.thesis, conditionId: f.conditionId, invalidation: f.invalidation,
    ...(f.counterevidence?.ground && { attribution: f.findingAttribution }),
    counter: f.counterevidence && { id: f.counterevidence.readingId, assessment: f.counterevidence.assessment, reason: f.counterevidence.reason } };
}
function rebuttalRequest(findings: CouncilFinding[], evidence: Evidence): Request<CouncilRebuttal> {
  const { readings } = evidence;
  // Prefer a real incompatibility. Otherwise prefer an actual raised objection, then a different reading.
  const pairs = findings.flatMap(analyst => findings.filter(f => f !== analyst).map(target => {
    const incompatible = opposes(readings.get(analyst.thesisId)!, readings.get(target.thesisId)!);
    const priority = incompatible ? 4 : analyst.objectionId === target.thesisId ?
      (analyst.counterevidence?.assessment === "challenges" ? 3 : 2) : Number(analyst.thesisId !== target.thesisId);
    return { analyst, target, priority };
  }));
  const { analyst, target } = pairs.sort((a, b) => b.priority - a.priority)[0];
  const ids = unique([target.thesisId, analyst.thesisId, target.objectionId, analyst.objectionId]
    .filter((s): s is string => !!s));
  const readingIds = unique([...ids, ...[target, analyst].flatMap(f => f.counterevidence ? [f.counterevidence.readingId] : [])]);
  const targetThesis = readings.get(target.thesisId)!;
  const relationsFor = (explanation: Reading): CouncilRebuttal["relation"][] => {
    if (explanation.id === targetThesis.id) return ["agrees", "qualifies"];
    if (opposes(explanation, targetThesis)) return ["challenges"];
    return ["qualifies", "coexists", "challenges"];
  };
  const schema = object({ role: choice(["rebuttal"]), analyst: choice([analyst.role]), targetRole: choice([target.role]),
    targetThesisId: choice([target.thesisId]), explanationId: choice(ids),
    relation: choice(unique(ids.flatMap(id => relationsFor(readings.get(id)!)))), answer: prose });
  const request: Request<CouncilRebuttal> = {
    stage: "rebuttal", inputFrom: [analyst.role, target.role], readingIds, schema,
    instruction: `Reply as ${analyst.role} to ${target.role}'s actual thesis. Choose an explanationId and its relation; write your own brief answer explaining how it bears on that thesis. Use challenges only for an actual competing conclusion. A limitation can qualify a view without contradicting it.`,
    context: { analyst: reviewFinding(analyst), target: reviewFinding(target), responses: ids.map(id => ({ explanationId: id, relations: relationsFor(readings.get(id)!) })) },
    decode(value) {
      const reply = z.strictObject({ role: z.literal("rebuttal"), analyst: z.literal(analyst.role),
        targetRole: z.literal(target.role), targetThesisId: z.literal(target.thesisId), explanationId: id,
        relation: z.enum(["agrees", "challenges", "qualifies", "coexists"]), answer: shortText }).parse(value);
      const explanation = readings.get(oneOf(reply.explanationId, ids))!;
      const factIds = unique([...target.factIds, ...explanation.factIds]);
      return { ...reply, answer: publicText(reply.answer, [target.thesis, analyst.thesis, ...sources(evidence, targetThesis), ...sources(evidence, explanation)],
        undefined, citedTrends(evidence, factIds)), relation: oneOf(reply.relation, relationsFor(explanation)), factIds };
    },
    synthesisRepair() {
      const choices = ids.flatMap(id => relationsFor(readings.get(id)!).map(relation => ({ key: `${relation}|${id}`, id, relation })));
      return { ...request, selectionOnly: true,
        instruction: `As ${analyst.role}, review ${target.role}'s actual thesis and select the best relation and grounded explanation reading. A challenge requires a competing conclusion.`,
        schema: object({ role: choice(["rebuttal"]), response: choice(choices.map(c => c.key)) }),
        decode(value) {
          const reply = z.strictObject({ role: z.literal("rebuttal"), response: z.string().max(120) }).parse(value);
          const picked = choices.find(c => c.key === reply.response);
          if (!picked) throw new Error("Invalid selected rebuttal");
          const explanation = readings.get(picked.id)!;
          return { role: "rebuttal", analyst: analyst.role, targetRole: target.role, targetThesisId: target.thesisId,
            relation: picked.relation, explanationId: picked.id, factIds: unique([...target.factIds, ...explanation.factIds]),
            answer: `Selected relation: ${picked.relation}. Cited reading: ${explanation.statement}`, synthesisAttribution };
        } };
    },
  };
  return request;
}

// The judge chooses one reason for each *particular* observation. Reasons express
// evidentiary use, not another generated financial event, amount or trading claim.
const issuerReasons = {
  "use-commercial-context": ["material", "use", "Used as commercial context; an announcement is not a booked contract amount or proof of quarterly earnings."],
  "use-capability-context": ["material", "use", "Used as an attributed capability assessment, not as an audited financial measure."],
  "use-capital-structure": ["material", "use", "Used for share-capital context, not as a measured percentage dilution or a change in profit."],
  "use-direct": ["material", "use", "The reported observation directly supports the business or risk reading."],
  "use-limit": ["material", "use", "The observation qualifies how much weight the other evidence can bear."],
  "exclude-routine": ["immaterial", "exclude", "The administrative disclosure is not material to the conclusion."],
  "exclude-scope": ["immaterial", "exclude", "The reported subject does not address the conclusion being assessed."],
  "unresolved-issuer-only": ["unresolved", "unresolved", "Issuer wording alone does not independently establish the claimed business effect."],
  "unresolved-impact": ["unresolved", "unresolved", "The observation is relevant, but its financial impact is not quantified by the evidence."],
} as const;
function issuerKey(evidenceId: string, index: number, ids: string[]) {
  const short = `item${index + 1}`;
  return evidenceId.length > 24 && !ids.includes(short) ? short : evidenceId;
}
const revisionEffects = {
  "supports-thesis": "The judge selected this observation as additional support for the thesis.",
  "qualifies-risk": "The judge selected this observation as a qualification to the risk interpretation.",
  "weakens-thesis": "The judge selected this observation as weakening the thesis.",
  "context-no-change": "The judge selected this observation as context without changing the thesis.",
  "unresolved-impact": "The judge left the effect of this observation unresolved.",
} as const;
const effectCodes = Object.keys(revisionEffects) as (keyof typeof revisionEffects)[];
const revisionEffect = z.enum(effectCodes);
const withdrawalEffects = {
  "removed-support": "The judge found that withdrawing this observation removes support for the thesis.",
  "removed-limit": "The judge found that withdrawing this observation removes a qualification.",
  "no-material-impact": "The judge found no material effect from this withdrawal.",
  "effect-unresolved": "The judge left the effect of this withdrawal unresolved.",
} as const;
const withdrawalEffect = z.enum(Object.keys(withdrawalEffects) as (keyof typeof withdrawalEffects)[]);
const issuerCode = z.enum(Object.keys(issuerReasons) as (keyof typeof issuerReasons)[]);
const naturalVerdict = z.strictObject({ role: z.literal("judge"), resolution: z.string().max(400), leadId: id, reasonId: id,
  rationale: rationaleText, reservation: z.strictObject({ role: z.enum(roles), text: shortText }).nullable(), dissent: shortText.nullable(),
  revision: z.strictObject({ evidenceId: id, assessment: shortText }).optional(), issuer: z.record(id, issuerCode).optional(),
  contextEffects: z.record(id, revisionEffect).optional(), corrections: z.record(id, revisionEffect).optional(),
  withdrawals: z.record(id, withdrawalEffect).optional() });
type VerdictSelection = z.infer<typeof naturalVerdict>;

function judgeRequest(findings: CouncilFinding[], rebuttal: CouncilRebuttal, evidence: Evidence, basis = revisionBasis(evidence)): Request<CouncilVerdict> {
  const { readings } = evidence;
  const changed = evidence.packet.changedEvidenceIds ?? [];
  const withdrawn = evidence.packet.withdrawnEvidenceIds ?? [];
  const corrected = evidence.packet.correctedEvidenceIds ?? [];
  const separateCorrections = changed.length > 1 ? corrected : [];
  const correctionFields: Record<string, Schema> = separateCorrections.length ? {
    corrections: object(Object.fromEntries(separateCorrections.map(id => [id, choice(effectCodes)]))),
  } : {};
  const withdrawalFields: Record<string, Schema> = withdrawn.length ? {
    withdrawals: object(Object.fromEntries(withdrawn.map(id => [id, choice(withdrawalEffect.options)]))),
  } : {};
  const historical = [...evidence.contextIds];
  const changedContext = changed.filter(id => evidence.contextIds.has(id));
  // A sole change already has a mandatory independent revision assessment.
  // With multiple changes, also account for each changed context-only source.
  const separateContext = changed.length > 1 ? changedContext : [];
  const contextFields: Record<string, Schema> = separateContext.length ? { contextEffects: object(Object.fromEntries(separateContext.map(id => [id, choice(effectCodes)]))) } : {};
  const assessEffect = (id: string, effect: keyof typeof revisionEffects) => {
    const fact = evidence.packet.evidence.find(e => e.id === id)!;
    const scope = [...readings.values()].find(r => r.factIds.length === 1 && r.factIds[0] === id)?.statement ?? fact.statement;
    return `${revisionEffects[effect]} ${scope}`;
  };
  const issuerIds = evidence.packet.reviewObservationIds ??
    evidence.packet.evidence.filter(e => e.category === "filing" || e.category === "news").map(e => e.id);
  const analystFacts = new Set(findings.flatMap(f => [...f.factIds, ...f.objectionFactIds]));
  const issuerOptions = issuerIds.map((evidenceId, i) => {
    const fact = evidence.packet.evidence.find(e => e.id === evidenceId)!;
    // Short wire labels avoid repeating opaque publisher hashes in schema keys
    // and output. The source ID remains bound in the packet and returned decision.
    const key = issuerKey(evidenceId, i, issuerIds);
    const scoped = {
      collaboration: ["use-commercial-context", "exclude-scope", "unresolved-impact", "unresolved-issuer-only"],
      "capability-assessment": ["use-capability-context", "exclude-scope", "unresolved-issuer-only", "unresolved-impact"],
      "share-allotment": ["use-capital-structure", "exclude-scope", "unresolved-impact"],
      "investor-meeting": ["exclude-scope", "unresolved-impact", ...(fact.administrative ? ["exclude-routine"] : [])],
      publication: ["use-limit", "exclude-scope", "unresolved-impact", "unresolved-issuer-only"],
    };
    const preferred = analystFacts.has(evidenceId) ? ["use-direct", "use-limit"] :
      fact.administrative === true ? ["exclude-routine", "exclude-scope"] :
      fact.category === "news" ? ["unresolved-issuer-only", "unresolved-impact"] : ["unresolved-impact", "exclude-scope"];
    const generic = Object.keys(issuerReasons).filter(k => !["use-commercial-context", "use-capability-context", "use-capital-structure"].includes(k));
    const options = (fact.issuerScope ? scoped[fact.issuerScope] : unique([...preferred, ...generic])).filter(code =>
      code !== "exclude-routine" || fact.administrative === true);
    return { fact, key, options };
  });
  const advocated = unique([...findings.map(f => f.thesisId),
    ...(rebuttal.relation === "challenges" ? [rebuttal.explanationId] : [])]);
  const conflicts = (a: string, b: string) => opposes(readings.get(a)!, readings.get(b)!) ||
    (rebuttal.relation === "challenges" && ((a === rebuttal.targetThesisId && b === rebuttal.explanationId) ||
      (b === rebuttal.targetThesisId && a === rebuttal.explanationId)));
  // At most four advocated readings. Offer the judge every internally consistent resolution.
  // Compatible findings stay visible; actual competing findings outside the chosen set become dissent.
  let slates: string[][] = [[]];
  for (const id of advocated) {
    slates = [...slates, ...slates.filter(s => s.every(other => !conflicts(other, id))).map(s => [...s, id])];
  }
  const resolutions = slates.filter(s => advocated.every(id => s.includes(id) || s.some(other => conflicts(other, id))));
  const historicalReadings = [...readings.values()].filter(r => r.factIds.some(id => evidence.contextIds.has(id))).map(r => r.id);
  const reasonIds = unique([...advocated, rebuttal.explanationId,
    ...findings.flatMap(f => f.counterevidence ? [f.counterevidence.readingId] : []), ...historicalReadings]);
  // A literal set of real packet IDs, not a generated claim ID.
  const keys = resolutions.map(s => s.join("+"));
  const objections = findings.filter(f => f.objectionId && f.strongestObjection);
  const reservationSchema = objections.length ? { anyOf: [
    { type: "null" }, object({ role: choice(objections.map(f => f.role)), text: prose }),
  ] } : { type: "null" };
  const issuerFields: Record<string, Schema> = issuerIds.length ? { issuer: object(Object.fromEntries(issuerOptions.map(row => [row.key, choice(row.options)]))) } : {};
  const request: Request<CouncilVerdict> = {
    stage: "judge", inputFrom: [...roles, "rebuttal"],
    dependencyHash: sha256([basis.currentEvidenceHash, basis.context]),
    readingIds: unique([...reasonIds, ...[...readings.values()].filter(r => r.factIds.some(id => issuerIds.includes(id))).map(r => r.id)]),
    extraFactIds: unique([...changed, ...issuerIds, ...historical]),
    instruction: "Judge independently. Choose a resolution (supported readings joined by +), lead and compatible reason. Cite a counter-reading as reason if using its measure. Reserve actual material objections; dissent only for excluded incompatible views." +
      (historical.length ? " Context-only observations describe historical comparisons, not new current events." : "") +
      (changed.length ? " Assess the changed observation's effect, if any." : "") +
      (corrected.length ? " Assess corrected evidence using the new versions." : "") +
      (withdrawn.length ? " Assess each withdrawal using only the remaining evidence. A withdrawn ID cannot be cited as support." : "") +
      (issuerIds.length ? " For each issuer item choose its evidentiary use, exclusion, or unresolved impact in this conclusion. Publication alone does not establish earnings." : ""),
    context: {
      findings: findings.map(f => ({ role: f.role, thesisId: f.thesisId, thesis: f.thesis, check: f.conditionId, counter: reviewFinding(f).counter,
        ...(f.counterevidence?.ground && { attribution: f.findingAttribution }) })),
      checks: Object.fromEntries(findings.map(f => [f.conditionId, f.invalidation])),
      rebuttal: { from: rebuttal.analyst, to: rebuttal.targetRole, relation: rebuttal.relation, basis: rebuttal.explanationId, answer: rebuttal.answer,
        ...(rebuttal.synthesisAttribution && { attribution: rebuttal.synthesisAttribution }) },
    },
    schema: object({ role: choice(["judge"]), resolution: choice(keys), leadId: choice(advocated), reasonId: choice(reasonIds),
      rationale: judgeProse, reservation: reservationSchema, dissent: resolutions.length > 1 ? prose : { type: "null" },
      ...(changed.length ? { revision: object({ evidenceId: choice(changed), assessment: prose }) } : {}),
       ...issuerFields, ...contextFields, ...correctionFields, ...withdrawalFields }),
    decode(value) {
      return adjudicate(naturalVerdict.parse(value));
    },
    synthesisRepair() {
      const origins = findings.map(f => ({ role: f.role, interpretationId: f.thesisId }));
      if (rebuttal.relation === "challenges" && !origins.some(o => o.role === rebuttal.analyst && o.interpretationId === rebuttal.explanationId)) {
        origins.push({ role: rebuttal.analyst, interpretationId: rebuttal.explanationId });
      }
      // A single constrained decision binds support, lead, compatible basis and
      // a real minority origin. The model cannot drop dissent or invent a vote.
      const options = resolutions.flatMap((supported, i) => {
        const minority = origins.filter(o => advocated.includes(o.interpretationId) && !supported.includes(o.interpretationId));
        return supported.flatMap(leadId => reasonIds.filter(r => supported.every(s => !conflicts(s, r))).flatMap(reasonId =>
          (minority.length ? minority : [null]).map(origin => ({
            key: `r${i}:l${advocated.indexOf(leadId)}:b${reasonIds.indexOf(reasonId)}:${origin ? `d${origins.indexOf(origin)}` : "none"}`,
            resolution: keys[i], leadId, reasonId, origin,
          }))));
      });
      const aliases = <T>(prefix: string, items: T[]) => Object.fromEntries(items.map((x, i) => [`${prefix}${i}`, x]));
      return { ...request, selectionOnly: true,
        instruction: "As independent judge, select a decision: resolution, lead, compatible basis, and minority origin if present. Decide how the basis bears on the lead and whether to retain an actual objection. Assess every issuer item, changed observation and historical context item requested.",
        context: { ...request.context, decisions: { resolutions: aliases("r", resolutions), leads: aliases("l", advocated),
          bases: aliases("b", reasonIds), dissentOrigins: aliases("d", origins) } },
        schema: object({ role: choice(["judge"]), decision: choice(options.map(o => o.key)), basisUse: choice(["supports", "limits"]),
          critique: choice(["none", ...objections.map(f => f.role)]), ...issuerFields, ...contextFields, ...correctionFields, ...withdrawalFields,
          ...(changed.length ? { revision: object({ evidenceId: choice(changed), effect: choice(effectCodes) }) } : {}) }),
        decode(value) {
          const picked = z.strictObject({ role: z.literal("judge"), decision: z.string().max(64), basisUse: z.enum(["supports", "limits"]),
            critique: z.enum(["none", ...roles]), issuer: z.record(id, issuerCode).optional(),
            contextEffects: z.record(id, revisionEffect).optional(), corrections: z.record(id, revisionEffect).optional(),
            withdrawals: z.record(id, withdrawalEffect).optional(),
            revision: z.strictObject({ evidenceId: id, effect: revisionEffect }).optional() }).parse(value);
          const decision = options.find(o => o.key === picked.decision);
          const reserved = objections.find(f => f.role === picked.critique);
          if (!decision || (picked.critique !== "none" && !reserved) || (picked.revision && !changed.includes(picked.revision.evidenceId))) {
            throw new Error("Invalid selected synthesis");
          }
          const { leadId, reasonId, resolution, origin } = decision;
          const lead = readings.get(leadId)!.statement;
          const basis = readings.get(reasonId)!.statement;
          const rationale = `Selected lead: ${lead} ${leadId === reasonId ? "This reading" : `Cited basis: ${basis} This basis`} ${picked.basisUse} the inference.`;
          return adjudicate({ role: "judge", leadId, reasonId, resolution, rationale, issuer: picked.issuer,
            contextEffects: picked.contextEffects, corrections: picked.corrections, withdrawals: picked.withdrawals,
            dissent: origin ? `${origin.role}: ${readings.get(origin.interpretationId)!.statement}` : null,
            reservation: reserved ? { role: reserved.role, text: reserved.strongestObjection! } : null,
            revision: picked.revision && { evidenceId: picked.revision.evidenceId, assessment: assessEffect(picked.revision.evidenceId, picked.revision.effect) },
          }, { basisUse: picked.basisUse, dissentOrigin: origin, revisionEffect: picked.revision?.effect ?? null });
        } };
    },
  };
  function adjudicate(verdict: VerdictSelection, selection?: CouncilVerdict["synthesisSelection"]): CouncilVerdict {
      if (!!withdrawn.length !== !!verdict.withdrawals || Object.keys(verdict.withdrawals ?? {}).length !== withdrawn.length ||
          withdrawn.some(id => !Object.hasOwn(verdict.withdrawals!, id))) throw new Error("Incomplete withdrawal review");
      if (!!separateCorrections.length !== !!verdict.corrections || Object.keys(verdict.corrections ?? {}).length !== separateCorrections.length ||
          separateCorrections.some(id => !Object.hasOwn(verdict.corrections!, id))) throw new Error("Incomplete correction review");
      if (!!issuerIds.length !== !!verdict.issuer || Object.keys(verdict.issuer ?? {}).length !== issuerIds.length) throw new Error("Incomplete issuer review");
      const issuerDispositions = issuerOptions.map(({ fact, key, options }) => {
        const code = verdict.issuer?.[key];
        if (!code || !options.includes(code)) throw new Error("Unsupported issuer reason");
        const [materiality, decision, reason] = issuerReasons[code];
        const evidenceId = fact.id;
        // Attach the same source-specific scope the judge saw (e.g. missing
        // dilution denominator), never an invented issuer-specific paraphrase.
        const scope = [...readings.values()].find(r => r.factIds.length === 1 && r.factIds[0] === evidenceId)?.statement;
        return { evidenceId, materiality, decision, reason: `${reason} ${scope ?? fact.statement}`,
          attribution: "judge-selected reason, source-approved scope" as const };
      });
      if (!!changed.length !== !!verdict.revision) throw new Error("Unexpected revision assessment");
      const supportedIds = resolutions[keys.indexOf(verdict.resolution)];
      if (!supportedIds?.includes(verdict.leadId) || !reasonIds.includes(verdict.reasonId) ||
          supportedIds.some(s => conflicts(s, verdict.reasonId))) throw new Error("Unsupported resolution");
      const citedFacts = unique([...supportedIds, verdict.reasonId].flatMap(id => readings.get(id)!.factIds)
        .concat(issuerDispositions.filter(d => d.decision === "use").map(d => d.evidenceId)));
      let revision: CouncilVerdict["revision"] = null;
      if (verdict.revision) {
        const evidenceId = oneOf(verdict.revision.evidenceId, changed);
        const atom = evidence.packet.evidence.find(f => f.id === evidenceId)!;
        const linked = [...readings.values()].filter(r => r.factIds.includes(evidenceId));
        const changeSources = [atom.statement, atom.category, ...linked.map(r => r.statement)];
        if (!citedFacts.includes(evidenceId)) citedFacts.push(evidenceId);
        revision = { evidenceId, assessment: selection ? verdict.revision.assessment : publicText(verdict.revision.assessment, [...changeSources, ...findings.map(f => f.thesis)], changeSources,
          citedTrends(evidence, citedFacts)) };
      }
      if (!!separateContext.length !== !!verdict.contextEffects || Object.keys(verdict.contextEffects ?? {}).length !== separateContext.length ||
          separateContext.some(id => !Object.hasOwn(verdict.contextEffects ?? {}, id))) throw new Error("Incomplete historical context assessment");
      const contextAssessments = changedContext.map(evidenceId => ({ evidenceId, assessment:
        verdict.contextEffects ? assessEffect(evidenceId, verdict.contextEffects[evidenceId]) : revision!.assessment }));
      const dissentIds = advocated.filter(id => !supportedIds.includes(id));
      const reserved = objections.find(f => f.role === verdict.reservation?.role);
      if ((verdict.reservation && !reserved) || !!dissentIds.length !== !!verdict.dissent) throw new Error("Unsupported dissent");
      const reservation = reserved ? { role: reserved.role, objectionId: reserved.objectionId!, factIds: reserved.objectionFactIds,
        text: selection ? verdict.reservation!.text : publicText(verdict.reservation!.text, [reserved.strongestObjection!, ...sources(evidence, readings.get(reserved.objectionId!)!), ...sources(evidence, readings.get(reserved.thesisId)!)],
          undefined, citedTrends(evidence, [...reserved.objectionFactIds, ...reserved.factIds])) } : null;
      const dissentOrigins = findings.filter(f => dissentIds.includes(f.thesisId))
        .map(f => ({ role: f.role, interpretationId: f.thesisId, factIds: f.factIds }));
      if (rebuttal.relation === "challenges" && dissentIds.includes(rebuttal.explanationId) && !dissentOrigins.some(o => o.role === rebuttal.analyst && o.interpretationId === rebuttal.explanationId)) {
        dissentOrigins.push({ role: rebuttal.analyst, interpretationId: rebuttal.explanationId, factIds: readings.get(rebuttal.explanationId)!.factIds });
      }
      const basis = (ids: string[]) => [
        ...ids.flatMap(id => sources(evidence, readings.get(id)!)),
        ...findings.filter(f => ids.includes(f.thesisId)).map(f => f.thesis),
        ...findings.filter(f => f.objectionId && ids.includes(f.objectionId)).map(f => f.strongestObjection!),
        ...(ids.includes(rebuttal.explanationId) ? [rebuttal.answer] : []),
      ];
      return { role: "judge", relation: dissentIds.length ? "disagreement" : advocated.length === 1 ? "agreement" : "coexisting",
        rationale: selection ? verdict.rationale : publicText(verdict.rationale, [...basis([...supportedIds, verdict.reasonId]), ...evidence.packet.evidence.filter(e => citedFacts.includes(e.id)).map(e => e.statement)],
          undefined, citedTrends(evidence, citedFacts)),
        dissent: verdict.dissent ? selection ? verdict.dissent : publicText(verdict.dissent, basis(dissentIds), undefined,
           citedTrends(evidence, dissentIds.flatMap(id => readings.get(id)!.factIds))) : null,
         reservation, dissentOrigins, revision, issuerDispositions, ...(changedContext.length && { contextAssessments }),
         ...(corrected.length && { correctedEvidenceIds: corrected, corrections: corrected.map(evidenceId => ({
           evidenceId, assessment: verdict.corrections ? assessEffect(evidenceId, verdict.corrections[evidenceId]) : revision!.assessment,
         })) }),
         ...(withdrawn.length && { withdrawals: withdrawn.map(evidenceId => ({ evidenceId, assessment: withdrawalEffects[verdict.withdrawals![evidenceId]] })) }),
        ...(selection && { synthesisAttribution, synthesisSelection: selection }),
        leadId: verdict.leadId, supportedIds, dissentIds, reasonId: verdict.reasonId,
        factIds: citedFacts };
  }
  return request;
}

function amendmentRequest(previous: CouncilResult, evidence: Evidence, next: RevisionBasis, provider: CouncilProvider):
    Request<CouncilVerdict | CouncilAmendment> | null {
  const prior = previous.verdict;
  const basis = previous.revisionBasis;
  const origin = previous.stageReceipts?.find(s => s.stage === "judge");
  if (previous.status !== "complete" || previous.issue || !prior || !basis || !origin || evidence.packet.withdrawnEvidenceIds?.length ||
      provider.kind !== "groq" || provider.models.judge !== large || previous.provider?.fingerprint !== provider.fingerprint ||
      origin.promptVersion !== promptVersion || origin.sourceAttempt.status !== "ok" || origin.sourceAttempt.model !== large ||
      origin.outputHash !== sha256(prior) || basis.currentEvidenceHash !== next.currentEvidenceHash ||
      basis.bindingHash !== basisBinding(previous, basis) || evidence.packet.evidence.some(e => !e.digest)) return null;
  // Removed context has no admitted observation ID in the new packet to cite.
  // A provenance-only, structural, undeclared, or mixed change gets a full review.
  if (basis.context.some(old => !old.sourceDigest || !next.context.some(row => row.id === old.id))) return null;
  const changes = next.context.flatMap(after => {
    const before = basis.context.find(row => row.id === after.id);
    return before?.hash === after.hash ? [] : [{ before, after }];
  });
  const claimed = evidence.packet.changedEvidenceIds ?? [];
  if (!changes.length || changes.length !== claimed.length || changes.some(({before, after}) => !claimed.includes(after.id) ||
      (before && (before.structureHash !== after.structureHash ||
        (before.statement === after.statement && sha256(before.readings) === sha256(after.readings)))))) return null;
  const issuerIds = evidence.packet.reviewObservationIds ?? evidence.packet.evidence.filter(f => f.category === "news" || f.category === "filing").map(f => f.id);
  if (issuerIds.length !== prior.issuerDispositions?.length || issuerIds.some(id => !prior.issuerDispositions!.some(d => d.evidenceId === id))) return null;
  const materialIds = unique([...prior.supportedIds, prior.reasonId, ...prior.dissentIds]);
  const oldReadings = previous.vocabulary.interpretations;
  if (materialIds.some(id => !oldReadings.some(r => r.id === id))) return null;
  const observation = (row?: ContextRow) => row ? { observation: row.statement, ...(row.readings.length && { scope: row.readings }) } : null;
  const issuerPointers = Object.fromEntries(["use", "exclude", "unresolved"].map(decision => [decision,
    prior.issuerDispositions!.filter(d => d.decision === decision).map(d => d.evidenceId)]));
  const context = {
    prior: { relation: prior.relation, lead: prior.leadId, basis: prior.reasonId, supported: prior.supportedIds, rationale: prior.rationale,
      readings: Object.fromEntries(materialIds.map(id => [id, oldReadings.find(r => r.id === id)!.statement])),
      dissent: prior.dissent, dissentOrigins: prior.dissentOrigins, reservation: prior.reservation,
      ...(prior.revision && { previousRevision: prior.revision }), unchangedIssuerCount: issuerIds.length, issuerPointers },
    changes: changes.map(({ before, after }) => ({ evidenceId: after.id, before: observation(before), now: observation(after) })),
  };
  const meta = {
    priorVerdictHash: origin.outputHash, priorInputHash: origin.sourceInputHash,
    originVerdictHash: prior.amendment?.originVerdictHash ?? origin.outputHash,
    originInputHash: prior.amendment?.originInputHash ?? origin.sourceInputHash,
    originPacketHash: prior.amendment?.originPacketHash ?? origin.sourcePacketHash,
  };
  const scopeCodes = Object.keys(amendmentScopes) as (keyof typeof amendmentScopes)[];
  const scope = z.enum(scopeCodes);
  function request(structured: boolean): Request<CouncilVerdict | CouncilAmendment> {
    const assessment = structured ? choice(scopeCodes) : object({ scope: choice(scopeCodes), assessment: prose });
    return {
      stage: "judge", kind: "amendment", readingIds: [], extraFactIds: claimed, inputFrom: [...roles, "rebuttal"], context,
      dependencyHash: sha256([basis!.bindingHash, next, previous.packetHash, meta]),
      selectionOnly: structured,
      instruction: "Amend the prior verdict independently. Every analyst finding, rebuttal, operating observation and issuer item is unchanged. Compare each dated context change with its previous observation. Maintain only if the actual prior conclusions, dissent, reservation AND all issuer dispositions still stand; otherwise reopen for full judgment. Select each change's scope." +
        (structured ? "" : " Briefly explain its effect without repeating figures."),
      schema: object({ role: choice(["judge"]), amendment: choice(["maintain", "reopen"]),
        changes: object(Object.fromEntries(claimed.map(id => [id, assessment]))) }),
      synthesisRepair: () => request(true),
      decode(value) {
        const picked = z.strictObject({ role: z.literal("judge"), amendment: z.enum(["maintain", "reopen"]),
          changes: z.record(id, structured ? scope : z.strictObject({ scope, assessment: shortText })) }).parse(value);
        if (Object.keys(picked.changes).length !== claimed.length || claimed.some(id => !Object.hasOwn(picked.changes, id))) {
          throw new Error("Incomplete amendment assessment");
        }
        const assessments: CouncilAmendment["assessments"] = changes.map(({after, before}) => {
          const item = picked.changes[after.id];
          const sources = [after.statement, ...after.readings, ...(before ? [before.statement, ...before.readings] : [])];
          if (typeof item === "string") return { evidenceId: after.id, scope: item, assessment: `${amendmentScopes[item]} ${after.readings[0] ?? after.statement}`,
            attribution: "model-selected scope; source-rendered wording" };
          return { evidenceId: after.id, scope: item.scope, assessment: publicText(item.assessment, sources, undefined, citedTrends(evidence, [after.id])),
            attribution: "model-authored prose" };
        });
        const amend: CouncilAmendment = { ...meta, decision: picked.amendment, assessments, attribution: picked.amendment === "maintain"
          ? "prior judgment and materialities retained by a fresh judge amendment" : "full reconsideration requested by the judge" };
        if (amend.decision === "reopen") return amend;
        const contextAssessments = assessments.map(({evidenceId, assessment}) => ({evidenceId, assessment}));
        const { withdrawals: _withdrawals, corrections: _assessments, correctedEvidenceIds: _corrected, ...retained } = prior!;
        return { ...retained, amendment: amend, revision: contextAssessments[0], contextAssessments,
          ...(evidence.packet.correctedEvidenceIds?.length && { correctedEvidenceIds: evidence.packet.correctedEvidenceIds,
            corrections: contextAssessments.filter(row => evidence.packet.correctedEvidenceIds!.includes(row.evidenceId)) }),
          factIds: unique([...prior!.factIds, ...claimed]) };
      },
    };
  }
  return request(false);
}

const elapsed = (since: number) => Math.round(performance.now() - since);
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
function safeLimits(headers: Headers) {
  const limits: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (name === "retry-after" || /^x-ratelimit-(?:limit|remaining)-(?:tokens|requests)$/.test(name)) {
      if (/^\d{1,12}(?:\.\d{1,3})?$/.test(value)) limits[name] = value;
    } else if (/^x-ratelimit-reset-(?:tokens|requests)$/.test(name) &&
        value.length <= 32 && /^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) limits[name] = value;
  }
  return limits;
}
function estimate(attempt: CouncilAttempt) {
  const u = attempt.usage;
  if (!u || u.inputTokens === null || u.outputTokens === null ||
      (attempt.model !== small && attempt.model !== large)) return;
  const price = groqPricing.models[attempt.model];
  const cost = (cached: number) =>
    ((u.inputTokens! - cached) * price.input + cached * price.cached + u.outputTokens! * price.output) / 1_000_000;
  if (u.cachedInputTokens === null) attempt.costRangeUsd = { min: cost(u.inputTokens), max: cost(0) };
  else if (u.cachedInputTokens <= u.inputTokens) attempt.estimatedCostUsd = cost(u.cachedInputTokens);
}
function backoff(receipt: CouncilAttempt) {
  const headers = receipt.rateLimits;
  if (headers["retry-after"]) return Math.ceil(Number(headers["retry-after"]) * 1000);
  if (receipt.httpStatus !== 429) return 0;
  const durations = ["tokens", "requests"].flatMap(unit => {
    if (headers[`x-ratelimit-remaining-${unit}`] !== "0") return [];
    const reset = headers[`x-ratelimit-reset-${unit}`];
    if (!reset) return [];
    const scale: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    return [...reset.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)].reduce((ms, m) => ms + Number(m[1]) * scale[m[2]], 0);
  });
  return Math.max(250, ...durations);
}
async function boundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing envelope");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 32_768) {
        await reader.cancel();
        throw new Error("Oversized envelope");
      }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const repairs: Partial<Record<OutputIssue, string>> = {
  schema: "Write a short qualitative sentence. Describe a forecast horizon without its length. Omit digits, quotes, field names, and extra properties.",
  references: "Check that the selected citation, condition and response belong to their corresponding reading and role.",
  "public-anchor": "Write a complete explanatory sentence about the cited measure. In a counter name and compare its observed subject; do not copy an invalidation test.",
  "public-measure": "Discuss only the measure named in the selected reading. Avoid introducing any new financial measure.",
  "public-direction": "Use only a cited observed metric and its recorded direction. A repo-rate comparison is historical. Explain relevance without forecasting or unverified movements.",
  "public-character": "Use ordinary English letters. Do not include acronyms, IDs, figures, URLs or currency symbols.",
  "public-claim": "Use no amounts, counts, guarantees, company events, named authorities or instructions.",
  "public-entity": "Use the subject of the reading without any issuer, institution or person names.",
};
// Prevent unsolicited digits at generation as well as validation.
// IDs in structured selections retain their exact spelling.
function wireSchema(schema: Schema, kind: CouncilProvider["kind"]) {
  if (kind !== "groq" && kind !== "local") return schema;
  return JSON.parse(JSON.stringify(schema, (_key, node) => {
    if (node === prose || node === judgeProse) {
      // Hosted models frequently use typographic apostrophes and nonbreaking
      // hyphens. They carry no financial meaning. Normalize them server-side.
      return { ...node, pattern: kind === "local" ? "^[A-Za-z][A-Za-z ,.;:'()\\-]*[.!?]?$" : "^([^0-9<>]|[0-9]{1,3}[- ](trading[- ])?sessions?)+$" };
    }
    return node;
  }));
}
function measuredComparison(trends: Trend[]) {
  const direction = { up: "increased", down: "decreased", flat: "was unchanged" };
  return trends.map(({ metric, direction: sign }) => {
    const subject = metric === "repo-rate" ? "the repo rate" : metric === "margin" ? "the profit margin" : metric;
    const verb = sign === "flat" && metric === "expenses" ? "were unchanged" : direction[sign];
    return `In the measured comparison, ${subject} ${verb}.`;
  }).join(" ");
}
const writtenQuantity = new RegExp(numericalClaim.source, "gi");
function hideAmounts(text: string) {
  return text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "the recorded date")
    .replace(/(?:\b(?:INR|USD)\s+)?[+-]?\d+(?:[.,]\d+)*(?:%|\s+(?:pp|bp|crores?)\b)?/gi, "the cited value")
    .replace(writtenQuantity, "the stated quantity");
}
// Change only display prose in a validation repair. Structured selections,
// joins, subject IDs and the actual decoder continue to use the original packet.
function qualitativeRepair(key: string, value: unknown) {
  if (key === "evidence" && Array.isArray(value)) {
    return value.map(fact => {
      if (!fact.comparison) return fact;
      const { comparison, ...observation } = fact;
      return { ...observation, statement: comparison };
    });
  }
  if ((key === "checks" || key === "tests") && value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([id, label]) => [id, hideAmounts(label)]));
  }
  return typeof value === "string" && ["statement", "reading", "thesis", "invalidation", "reason", "answer"].includes(key)
    ? hideAmounts(value) : value;
}
// IDs can appear in enum values, compound selections and object keys. Replace
// only complete identifiers (or their +/| joins); prose and numbers stay intact.
// '@' cannot occur in a registry ID. The private reverse map never enters the prompt.
function translateRefs(value: unknown, refs: Map<string, string>): unknown {
  function reference(s: string) {
    if (refs.has(s)) return refs.get(s)!;
    if (!/^[A-Za-z0-9_.:@+-]+(?:\|[A-Za-z0-9_.:@+-]+)*$/.test(s) || !/[+|]/.test(s)) return s;
    return s.split(/([+|])/).map(part => refs.get(part) ?? part).join("");
  }
  if (typeof value === "string") return reference(value);
  if (Array.isArray(value)) return value.map(item => translateRefs(item, refs));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [reference(key), translateRefs(item, refs)]));
}

function prepare<T>(provider: CouncilProvider, evidence: Evidence, request: Request<T>, attempt: 1 | 2 = 1, lastIssue?: OutputIssue | null, baseHash?: string) {
  // Any rejected public explanation of a measurement needs the same safe
  // comparison repair. Retrying the open-prose schema after e.g. public-measure
  // has already failed wastes quota and can repeat precisely the rejected claim.
  const sourceIds = new Set([...request.readingIds.flatMap(id => evidence.readings.get(id)?.factIds ?? []), ...(request.extraFactIds ?? [])]);
  const measured = evidence.packet.evidence.some(e => sourceIds.has(e.id) && (e.trends?.length || e.growthComparison || e.contextOnly));
  const rejected = lastIssue === "references" || lastIssue === "schema" || lastIssue === "truncated" || lastIssue?.startsWith("public-");
  const synthesis = attempt === 2 && measured && rejected && request.synthesisRepair;
  const paired = attempt === 2 && (lastIssue === "references" || lastIssue === "public-direction" || lastIssue === "schema" ||
    (measured && lastIssue?.startsWith("public-"))) && request.pairRepair;
  if (synthesis) request = synthesis();
  else if (paired) request = paired();
  const independent = roles.includes(request.stage as AnalystRole);
  const { packet } = evidence;
  const changedIds = packet.changedEvidenceIds ?? [];
  const amendment = request.kind === "amendment";
  const selected = [...evidence.readings.values()].filter(r => request.readingIds.includes(r.id) ||
    (request.stage === "judge" && !amendment && r.factIds.some(id => changedIds.includes(id))));
  const facts = new Set([...selected.flatMap(r => r.factIds), ...request.extraFactIds ?? []]);
  const atoms = packet.evidence.filter(e => facts.has(e.id));
  const conditionIds = new Set(selected.flatMap(r => r.conditionIds));
  const changed = request.stage === "rebuttal" ? [] : changedIds.filter(id => facts.has(id));
  const corrected = packet.correctedEvidenceIds?.filter(id => changed.includes(id));
  const conditions = packet.conditions.filter(c => conditionIds.has(c.id));
  const issuerIds = request.stage === "judge" && !amendment ? (packet.reviewObservationIds ??
    atoms.filter(e => e.category === "filing" || e.category === "news").map(e => e.id)) : [];
  const observations = atoms.map(({ id, category, statement, trends, growthComparison, contextOnly }) => {
    const index = issuerIds.indexOf(id);
    const key = index >= 0 ? issuerKey(id, index, issuerIds) : id;
    return { id, category, statement, ...(key !== id && { issuerKey: key }), ...(contextOnly && { contextOnly: true }),
      ...(trends?.length && { comparison: measuredComparison(trends) }),
      ...(growthComparison && { growthRates: `The growth rate of ${growthComparison.left} was ${growthComparison.relation} ${growthComparison.relation === "equal" ? "to" : "than"} the growth rate of ${growthComparison.right}.` }) };
  });
  // The production vocabulary pairs each reading with a single identically keyed
  // observation. Inline it once. More general multi-fact packets keep explicit joins.
  const direct = selected.every(r => r.factIds.length === 1 && r.factIds[0] === r.id);
  const directObservations = () => observations.map(e => {
    const r = selected.find(r => e.id === r.id);
    if (!r) return e;
    const tests = conditions.filter(c => r.conditionIds.includes(c.id)).map(c => [c.id, `Hypothetical only: ${c.statement}`]);
    const opposition = r.opposes?.filter(id => request.readingIds.includes(id));
    return { ...e, ...(e.statement !== r.statement && { reading: r.statement }),
      ...(independent && { tests: Object.fromEntries(tests) }),
      ...(independent && opposition?.length && { opposes: opposition }) };
  });
  const scoped = {
    company: packet.company, asOf: packet.asOf,
    evidence: direct ? directObservations() : observations,
    ...(!direct && { interpretations: selected.map(({ id, statement, factIds, conditionIds, opposes }) => {
      const opposition = opposes?.filter(id => request.readingIds.includes(id));
      return { id, statement, factIds, ...(independent && { conditionIds }), ...(independent && opposition?.length && { opposes: opposition }) };
    }) }),
    ...(!direct && independent && { conditions }),
    ...(changed.length && { changedEvidenceIds: changed }),
    ...(corrected?.length && { correctedEvidenceIds: corrected }),
    ...(request.stage === "judge" && packet.withdrawnEvidenceIds?.length && { withdrawnEvidenceIds: packet.withdrawnEvidenceIds }),
  };
  const issuerCount = issuerIds.length;
  const input = { packet: amendment ? { company: packet.company, asOf: packet.asOf, changedEvidenceIds: changed,
    ...(corrected?.length && { correctedEvidenceIds: corrected }) } : scoped,
    ...(request.context && { context: request.context }) };
  const fullInput = JSON.stringify(input);
  const repair = attempt === 2 && !!lastIssue && (!!paired || !!synthesis || lastIssue === "schema" || lastIssue.startsWith("public-"));
  const aliases = new Map<string, string>();
  if (packet.compactWire) {
    const ids = unique([...facts, ...request.readingIds, ...conditionIds, ...packet.withdrawnEvidenceIds ?? []]);
    // Preserve ordinary semantic labels. Long accession-derived keys otherwise
    // dominate both the structured-output schema and the observations themselves.
    for (const id of ids.filter(s => s.length >= 14).sort()) aliases.set(id, `@${aliases.size + 1}`);
  }
  const reverse = new Map([...aliases].map(([id, alias]) => [alias, id]));
  const inputText = repair && !amendment ? JSON.stringify(input, qualitativeRepair) : fullInput;
  const schema = wireSchema(request.schema, provider.kind);
  const body = {
    model: provider.models[request.stage], stream: false, temperature: 0,
    ...(provider.kind === "groq" ? { max_completion_tokens: amendment ? Math.min(900, 360 + 90 * changed.length) : 900, reasoning_effort: "low", include_reasoning: false }
      : { max_tokens: 384 + issuerCount * 28 }),
    ...(provider.noThinking && { reasoning_effort: "none" }),
    messages: [
      { role: "system", content: `${request.instruction} Falsification conditions are hypothetical, not events. ` +
        (request.selectionOnly ? "Return only the registered selections required by the schema." :
          "Write a complete sentence explaining why each cited comparison matters, without figures or number words. Distinguish growth rates from levels. No predictions, causal claims, names, IDs, advice or private reasoning.") +
        (independent && changed.length ? " Weigh changed evidence in your remit. No change and agreement are valid." : "") +
        (attempt === 2 && !request.selectionOnly ? ` Repair: ${lastIssue && repairs[lastIssue] || "Use short grounded conclusions, verify all selections and follow the JSON schema."}` : "") },
      { role: "user", content: aliases.size ? JSON.stringify(translateRefs(JSON.parse(inputText), aliases)) : inputText },
    ],
    response_format: { type: "json_schema", json_schema: { name: request.stage, strict: true,
      schema: aliases.size ? translateRefs(schema, aliases) : schema } },
  };
  // Hash precisely the serialized model request, plus provenance that must never
  // enter hosted inference. No cross-run state and no credential in either hash.
  const serialized = JSON.stringify(body);
  return { serialized, requestBytes: Buffer.byteLength(serialized), decode: (answer: unknown) =>
    request.decode(reverse.size ? translateRefs(answer, reverse) : answer),
    hash: sha256([promptVersion, provider.fingerprint, body, ...(aliases.size ? [[...aliases]] : []), baseHash ?? null, request.dependencyHash ?? null, repair ? sha256(fullInput) : null,
    atoms.map(e => [e.id, e.digest ?? null, e.administrative ?? null, e.contextOnly ?? false, e.trends ?? null])]),
    outputLimit: 2200 + issuerCount * 160 };
}
async function invoke<T>(provider: Provider, request: Request<T>, prepared: ReturnType<typeof prepare<T>>, attempt: 1 | 2, permit?: CouncilPermit) {
  const since = performance.now();
  const receipt: CouncilAttempt = {
    stage: request.stage, inputFrom: request.inputFrom ?? [], attempt, elapsedMs: 0,
    status: "network-error", httpStatus: null, requestedModel: provider.models[request.stage], model: null, usage: null,
    apiChargeUsd: provider.kind === "local" ? 0 : null, estimatedCostUsd: null, costRangeUsd: null, rateLimits: {}, outputIssue: null,
  };
  const body = prepared.serialized;
  const timeoutMs = 75_000;
  permit?.beforeAttempt(provider.kind, request.stage, receipt.requestedModel, body, timeoutMs);
  const signal = AbortSignal.timeout(timeoutMs);
  let value: T | null = null;
  try {
    const response = await fetch(provider.url, {
      method: "POST", redirect: "manual", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", ...(provider.apiKey && { Authorization: `Bearer ${provider.apiKey}` }) },
      body,
    });
    receipt.httpStatus = response.status;
    receipt.rateLimits = safeLimits(response.headers);
    if (!response.ok) {
      receipt.status = "provider-error";
      if (response.status === 400 && provider.kind === "groq") {
        // Groq can return a 400 for a rejected model generation even though the
        // request schema is supported. Never read the failed generation as a
        // finding or log the error body; only the allowlisted code is actionable.
        const envelope = await boundedJson(response);
        if (envelope?.error?.code === "json_validate_failed") {
          receipt.status = "invalid-output"; receipt.outputIssue = "schema";
        }
      } else await response.body?.cancel();
    } else {
      receipt.status = "invalid-output";
      receipt.outputIssue = "envelope";
      const envelope = await boundedJson(response);
      const identity = modelName.safeParse(envelope?.model);
      receipt.model = identity.success && !(provider.apiKey && identity.data.includes(provider.apiKey)) ? identity.data : null;
      const u = envelope?.usage;
      if (u && typeof u === "object") {
        const usage = { inputTokens: count(u.prompt_tokens), outputTokens: count(u.completion_tokens), totalTokens: count(u.total_tokens),
          cachedInputTokens: count(u.prompt_tokens_details?.cached_tokens) };
        if (Object.values(usage).some(n => n !== null)) receipt.usage = usage;
      }
      const answer = envelope?.choices?.[0];
      const content = answer?.message?.content;
      if (answer?.finish_reason === "length") receipt.outputIssue = "truncated";
      if (provider.kind === "groq") estimate(receipt);
      if (receipt.model && (!["groq", "local"].includes(provider.kind) || receipt.model === receipt.requestedModel) &&
          answer?.finish_reason === "stop" && !answer?.message?.refusal && typeof content === "string" && content.length <= prepared.outputLimit) {
        // Never return, log, retry with or expose the provider envelope, free text or chain-of-thought.
        receipt.outputIssue = "references";
        value = prepared.decode(JSON.parse(content));
        receipt.status = "ok";
        receipt.outputIssue = null;
      }
    }
  } catch (err) {
    if (err instanceof OutputError) receipt.outputIssue = err.issue;
    else if (err instanceof SyntaxError || err instanceof z.ZodError) receipt.outputIssue = "schema";
    if (signal.aborted) receipt.status = "timeout";
  }
  receipt.elapsedMs = elapsed(since);
  return { receipt, value };
}

function reusable<T>(previous: CouncilResult | undefined, value: T | null | undefined, provider: CouncilProvider,
  evidence: Evidence, request: Request<T>, inputHash: string) {
  if (!value || previous?.provider?.fingerprint !== provider.fingerprint) return null;
  // An unpinned compatible endpoint may silently change what a model alias means.
  if (provider.kind !== "groq" && provider.kind !== "local") return null;
  const receipt = previous.stageReceipts?.find(r => r.stage === request.stage);
  if (!receipt || receipt.promptVersion !== promptVersion ||
      receipt.outputHash !== sha256(value) || !/^[a-f0-9]{64}$/.test(receipt.sourcePacketHash)) return null;
  const source = receipt.sourceAttempt;
  if (source?.stage !== request.stage || source.status !== "ok" || source.model !== provider.models[request.stage] ||
      source.requestedModel !== source.model) return null;
  // Replaying an unchanged *amended* verdict must preserve its actual origin:
  // the current full-review dependency hash is not an assertion that a full
  // judge call occurred. The signed amendment receipt binds the real call.
  if (request.stage === "judge" && receipt.kind === "amendment" && receipt.fullReviewHash === inputHash &&
      previous.status === "complete" && previous.verdict?.amendment?.decision === "maintain" &&
      previous.packetHash === sha256(evidence.packet) && previous.revisionBasis?.bindingHash &&
      previous.revisionBasis.bindingHash === basisBinding(previous, previous.revisionBasis)) return { value, receipt };
  if (receipt.inputHash !== inputHash) return null;
  const acceptedHash = source.attempt === 1 ? inputHash : prepare(provider, evidence, request, 2, receipt.repairIssue, inputHash).hash;
  return acceptedHash === receipt.sourceInputHash ? { value, receipt } : null;
}

/** In-memory preflight only. The caller authenticates the prior report and provides
 * the CURRENT provider fingerprint. Budget both dependent stages if findings are
 * unknown; execution can skip one if its actual inputs turn out identical. */
export function planCouncilRevision(packet: ResearchPacket, previous?: CouncilResult, providerFingerprint?: string | null): Stage[] {
  const provider = previous?.provider;
  let evidence: Evidence;
  try { evidence = approved(packet); } catch { return []; }
  if (!providerFingerprint || provider?.fingerprint !== providerFingerprint) return [...stages];
  function has<T>(request: Request<T>, value?: T | null) {
    return reusable(previous, value, provider!, evidence, request, prepare(provider!, evidence, request).hash);
  }
  const needed = roles.filter(role => !has(analystRequest(role, evidence), previous!.findings.find(f => f.role === role)));
  if (needed.length) return [...needed, "rebuttal", "judge"];
  const findings = roles.map(role => previous!.findings.find(f => f.role === role)!);
  const reply = has(rebuttalRequest(findings, evidence), previous!.rebuttal);
  if (!reply) return ["rebuttal", "judge"];
  return has(judgeRequest(findings, reply.value, evidence), previous!.verdict) ? [] : ["judge"];
}

export type CouncilProgress = (stage: Stage, event: "started" | "validated" | "failed" | "reused" | "retry") => void;

/** `previous` must come from an authenticated report for this desk. Each fresh
 * stage has its own context. At most one repair per stage and three across the run. */
export async function runCouncil(packet: ResearchPacket, previous?: CouncilResult, onProgress?: CouncilProgress, permit?: CouncilPermit,
  beforeFreshStage?: (stage: Stage, info: CouncilStageInfo) => Promise<void>, expectedFingerprint?: string | null): Promise<CouncilResult> {
  const start = performance.now();
  const result: CouncilResult = {
    status: "unavailable", issue: null, provider: null, startedAt: new Date().toISOString(), elapsedMs: 0, attempts: [],
    packetHash: null, inputEvidenceIds: [], vocabulary: { interpretations: [], conditions: [] },
    findings: [], rebuttal: null, verdict: null, stageReceipts: [],
  };
  let evidence: Evidence;
  function finish(status: CouncilResult["status"], issue: CouncilResult["issue"]) {
    result.status = status;
    result.issue = issue;
    result.elapsedMs = elapsed(start);
    if (evidence) {
      const used = new Set(result.findings.flatMap(f => [f.thesisId, f.objectionId, f.counterevidence?.readingId]));
      if (result.rebuttal) used.add(result.rebuttal.explanationId);
      if (result.verdict) used.add(result.verdict.reasonId);
      result.vocabulary.interpretations = [...evidence.readings.values()].filter(r => used.has(r.id));
      result.vocabulary.conditions = evidence.packet.conditions.filter(c => result.findings.some(f => f.conditionId === c.id));
    }
    result.stageReceipts!.sort((a, b) => stages.indexOf(a.stage) - stages.indexOf(b.stage));
    if (status === "complete" && result.revisionBasis) result.revisionBasis.bindingHash = basisBinding(result, result.revisionBasis);
    return result;
  }
  try {
    evidence = approved(packet);
    result.revisionBasis = revisionBasis(evidence);
    result.packetHash = sha256(evidence.packet);
    result.inputEvidenceIds = evidence.packet.evidence.map(e => e.id);
  } catch { return finish("invalid", "invalid-packet"); }
  let provider: Provider | null;
  try { provider = await configuration(); } catch { return finish("unavailable", "invalid-config"); }
  if (!provider) return finish("unavailable", "not-configured");
  const configured = provider;
  const providerPlan = result.provider = plan(provider);
  if (expectedFingerprint !== undefined && expectedFingerprint !== providerPlan.fingerprint) return finish("unavailable", "invalid-config");

  let retriesLeft = 3;
  // The free plan meters TPM per model, not per role. Serialize dispatches
  // sharing a model (the roles still see independent contexts), including
  // repairs, and use the preceding response's observed remaining capacity.
  const lanes = new Map<string, Promise<unknown>>();
  const quotas = new Map<string, { limit: number; left: number; at: number }>();
  function dispatch<T>(request: Request<T>, prepared: ReturnType<typeof prepare<T>>, attempt: 1 | 2) {
    if (!evidence.packet.compactWire || configured.kind !== "groq") return invoke(configured, request, prepared, attempt, permit);
    const model = configured.models[request.stage];
    const next = (lanes.get(model) ?? Promise.resolve()).then(async () => {
      const quota = quotas.get(model);
      if (quota) {
        const available = quota.left + (performance.now() - quota.at) * quota.limit / 60_000;
        // Scheduling estimate only. The Redis permit continues to reserve
        // against the full context at every dispatch, not this estimate.
        const desired = Math.min(quota.limit, Math.ceil(prepared.requestBytes / 2.5) + 900);
        const wait = Math.ceil((desired - available) * 60_000 / quota.limit);
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, Math.min(wait + 200, 60_200)));
      }
      const response = await invoke(configured, request, prepared, attempt, permit);
      const h = response.receipt.rateLimits;
      const limit = Number(h["x-ratelimit-limit-tokens"]), left = Number(h["x-ratelimit-remaining-tokens"]);
      if (Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(left) && left >= 0 && left <= limit) {
        quotas.set(model, { limit, left, at: performance.now() });
      }
      return response;
    });
    lanes.set(model, next);
    return next;
  }
  const fitsBudget = (stage: Stage, bytes: number) => {
    if (stage !== "judge" || !evidence.packet.judgeRequestByteLimit || bytes <= evidence.packet.judgeRequestByteLimit) return true;
    result.inputLimit = { stage, requestBytes: bytes, maxBytes: evidence.packet.judgeRequestByteLimit };
    onProgress?.(stage, "failed");
    return false;
  };
  async function call<T>(request: Request<T>, prior?: T | null): Promise<T | null> {
    let prepared = prepare(providerPlan, evidence, request);
    const inputHash = prepared.hash;
    const reused = reusable(previous, prior, providerPlan, evidence, request, inputHash);
    if (reused) {
      result.stageReceipts!.push({ ...reused.receipt, mode: "reused" });
      onProgress?.(request.stage, "reused");
      return reused.value;
    }
    if (!fitsBudget(request.stage, prepared.requestBytes)) return null;
    const kind = request.kind ?? "full";
    if (beforeFreshStage) await beforeFreshStage(request.stage, { requestBytes: prepared.requestBytes, kind });
    onProgress?.(request.stage, "started");
    let response = await dispatch(request, prepared, 1);
    result.attempts.push(response.receipt);
    const status = response.receipt.httpStatus;
    const transient = status === null || status === 408 || status === 429 || status >= 500;
    let delay = backoff(response.receipt);
    const maxWait = status === 429 && response.receipt.rateLimits["retry-after"] ? 45_000 : 3000;
    let repairIssue: OutputIssue | null = null;
    if (!response.value && retriesLeft && delay <= maxWait && (transient || response.receipt.status === "invalid-output")) {
      retriesLeft--;
      onProgress?.(request.stage, "retry");
      repairIssue = response.receipt.outputIssue;
      const repair = prepare(providerPlan, evidence, request, 2, repairIssue, inputHash);
      if (!fitsBudget(request.stage, repair.requestBytes)) return null;
      if (configured.kind === "groq" && response.receipt.status === "invalid-output") {
        // A schema-valid HTTP response rejected by our evidence validator
        // already consumed TPM. Before its one repair, use the actual reported
        // token count and remaining quota, rather than waiting for another 429.
        const u = response.receipt.usage, h = response.receipt.rateLimits;
        const limit = Number(h["x-ratelimit-limit-tokens"]), left = Number(h["x-ratelimit-remaining-tokens"]);
        if (u?.inputTokens && u.outputTokens !== null && limit > 0 && Number.isFinite(left) && left >= 0 && left <= limit) {
          const fraction = repair.requestBytes / prepared.requestBytes;
          const estimated = Math.min(limit, Math.ceil(u.inputTokens * fraction * 1.1 + u.outputTokens + 80));
          delay = Math.max(delay, Math.min(45_000, Math.ceil((estimated - left) * 60_000 / limit)));
        }
      }
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      prepared = repair;
      response = await dispatch(request, prepared, 2);
      result.attempts.push(response.receipt);
    }
    if (response.value) result.stageReceipts!.push({ stage: request.stage, mode: "inferred", promptVersion, inputHash,
      outputHash: sha256(response.value), sourcePacketHash: result.packetHash!, sourceStartedAt: result.startedAt,
      sourceAttempt: response.receipt, sourceInputHash: prepared.hash, sourceRequestBytes: prepared.requestBytes, kind, repairIssue });
    onProgress?.(request.stage, response.value ? "validated" : "failed");
    return response.value;
  }

  const independent = await Promise.all(roles.map(role => call(analystRequest(role, evidence), previous?.findings.find(f => f.role === role))));
  result.findings = independent.filter((f): f is CouncilFinding => f !== null);
  if (result.findings.length !== roles.length) {
    const status = result.findings.length ? "partial" : result.attempts.some(a => a.status === "invalid-output") ? "invalid" : "unavailable";
    return finish(status, "analyst-incomplete");
  }
  result.rebuttal = await call(rebuttalRequest(result.findings, evidence), previous?.rebuttal);
  if (!result.rebuttal) return finish("partial", "rebuttal-incomplete");
  const full = judgeRequest(result.findings, result.rebuttal, evidence, result.revisionBasis);
  const amendment = previous && result.stageReceipts!.length === 4 && result.stageReceipts!.every(s => s.mode === "reused")
    ? amendmentRequest(previous, evidence, result.revisionBasis!, providerPlan) : null;
  if (amendment) {
    // A reopen is a successful, costed decision but not a new full verdict.
    // A subsequent review of the partial receipt gets the full judge within
    // its own authorization. No third judge call or silent carry-forward.
    const response = await call(amendment);
    if (response && "decision" in response) {
      result.amendment = response;
      return finish("partial", "judge-incomplete");
    }
    result.verdict = response;
    if (response) result.stageReceipts!.find(s => s.stage === "judge")!.fullReviewHash = prepare(providerPlan, evidence, full).hash;
  } else result.verdict = await call(full, previous?.verdict);
  if (result.verdict?.amendment) result.amendment = result.verdict.amendment;
  if (!result.verdict) return finish("partial", "judge-incomplete");
  return finish("complete", null);
}
