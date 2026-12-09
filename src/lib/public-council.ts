import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PublicFact } from "./public-registry.ts";
import type { ResearchPacket } from "./council.ts";

type Atom = ResearchPacket["evidence"][number];
type Reading = NonNullable<ResearchPacket["interpretations"]>[number];
const metricOrder = ["revenue-growth", "profit-growth", "net-margin", "operating-revenue", "net-profit", "total-expenses",
  "revenue-guidance", "margin-guidance", "large-deals", "ai-share", "repo-rate", "euro-share"];
const rank = (metric: string) => metricOrder.includes(metric) ? metricOrder.indexOf(metric) : metricOrder.length;
const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
const direction = (n: number) => n > 0 ? "up" as const : n < 0 ? "down" as const : "flat" as const;
const isPercentUnit = (unit: string) => /^(?:%|percent|per cent)$/i.test(unit);
const isYearOverYearBasis = (basis: string) => /^(?:INR|yoy|inr-yoy|reported-inr|year-(?:over|on)-year)$/i.test(basis);
const levelMeasures = {
  "operating-revenue": "revenue", "net-profit": "profit", "total-expenses": "expenses", "net-margin": "margin",
} as const;
const conditions = {
  source_correction: "If an official correction changes a cited input, period or accounting basis, recompute this observation.",
  comparable_quarter: "If a later filing for the same measure, scope, basis and period length changes the pattern, reconsider whether it persists. The original reported period would still stand.",
  formal_guidance: "If a later formal issuer release supersedes this band for the same fiscal year and measure, reassess the outlook from that publication date.",
  deal_conversion: "If a later filing identifies how much contracted work converted to recognized revenue, reassess the conversion inference. Total contract value alone does not measure recorded revenue.",
  policy_endpoint: "If a later official policy decision changes the rate or extends the comparison, reassess the policy context using that dated endpoint.",
  call_attribution: "If an apparent update rests only on an analyst's question, withhold the inference unless an attributed management answer or filing supports it. A question is not a measured outcome.",
  comparable_share: "If a later disclosure uses the same definition and denominator but reports a different revenue share, reassess how representative this mix remains.",
} as const;
function checksFor(f: PublicFact): (keyof typeof conditions)[] {
  if (f.metric.endsWith("-guidance")) return ["formal_guidance", "call_attribution", "source_correction"];
  if (f.metric === "large-deals") return ["deal_conversion", "source_correction"];
  if (f.kind === "policy") return ["policy_endpoint", "source_correction"];
  if (f.metric.endsWith("-share")) return ["comparable_share", "source_correction"];
  return [f.kind === "news" ? "call_attribution" : "comparable_quarter", "source_correction"];
}
const date = z.iso.date(), timestamp = z.iso.datetime({ offset: true });
const isFinancial = (f: PublicFact) => f.kind === "filing" || f.kind === "calculation";
function instant(value: string) {
  if (date.safeParse(value).success) return Date.parse(`${value}T23:59:59.999Z`);
  return timestamp.safeParse(value).success ? Date.parse(value) : NaN;
}

function eligibleFacts(dated: readonly PublicFact[], cutoff: number) {
  const seen = new Map<string, PublicFact>();
  for (const f of dated) {
    const old = seen.get(f.id);
    if (old && !isDeepStrictEqual(old, f)) throw new Error("Conflicting versions of a public fact ID.");
    seen.set(f.id, f);
  }
  const eligible: PublicFact[] = [];
  for (const f of seen.values()) {
    const p = f.permissions;
    if (f.withdraws || f.kind === "question" || !p ||
        [p.storage, p.processing, p.model, p.display, p.serialize, p.export].some(allowed => allowed !== true)) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(f.id) || !/^[a-f0-9]{64}$/.test(f.digest) ||
        !f.statement.trim() || f.statement.length > 500 || /[\p{Cc}\p{Cf}]/u.test(f.statement)) continue;
    if (f.value !== null && !(Array.isArray(f.value) ? f.value.length === 2 && f.value.every(Number.isFinite) : Number.isFinite(f.value))) continue;
    if (isFinancial(f) && (Object.hasOwn(levelMeasures, f.metric) || ["revenue-growth", "profit-growth"].includes(f.metric)) &&
        (!date.safeParse(f.periodEnd).success || f.periodEnd > new Date(cutoff).toISOString().slice(0, 10))) continue;
    eligible.push(f);
  }
  return eligible;
}

function prioritize(active: PublicFact[]) {
  // Latest publication first; compare the current quarter before other periods
  // in the same release. Break every remaining tie with a stable source ID.
  const chronological = active.sort((a, b) => instant(b.publishedAt) - instant(a.publishedAt) ||
    compare(b.periodEnd, a.periodEnd) || (a.months ?? 99) - (b.months ?? 99) ||
    rank(a.metric) - rank(b.metric) || compare(a.id, b.id));
  // Don't let a long run of earlier periods for the same measure crowd the
  // current profit, margin, guidance or policy reading out of a capped packet.
  const represented = new Set<string>();
  const leaders: PublicFact[] = [], others: PublicFact[] = [];
  for (const fact of chronological) {
    const series = JSON.stringify([fact.entity, fact.kind, fact.metric, fact.scope, fact.basis]);
    if (represented.has(series)) others.push(fact);
    else {
      represented.add(series);
      leaders.push(fact);
    }
  }
  return [...leaders, ...others];
}

type OutlookPair = { current: PublicFact; prior: PublicFact; comparison: string; historical: string };
function outlookPair(current: PublicFact, eligible: PublicFact[], retired: Set<string | undefined>,
  withdrawn: Set<string | undefined>): OutlookPair | undefined {
  const { metric, periodEnd } = current;
  const guidance = metric === "revenue-guidance" || metric === "margin-guidance";
  if (!(guidance || metric === "large-deals" || metric === "ai-share") || !date.safeParse(periodEnd).success ||
      (current.kind !== "filing" && current.kind !== "news")) return;
  const sameSeries = eligible.filter(p => p.id !== current.id && (p.kind === "filing" || p.kind === "news") &&
    p.entity === current.entity && p.metric === metric && p.scope === current.scope && p.basis === current.basis &&
    p.unit === current.unit && p.months === current.months && instant(p.publishedAt) < instant(current.publishedAt) && !withdrawn.has(p.id));
  let prior: PublicFact | undefined;
  let comparison: string;
  const display = (value: number | [number, number]) => `${Array.isArray(value) ? value.join("–") : value}${current.unit === "%" ? "%" : ` ${current.unit}`}`;
  if (guidance) {
    if (current.months !== 12 || current.unit !== "%" || !current.supersedes) return;
    prior = sameSeries.find(p => p.id === current.supersedes && p.periodEnd === periodEnd && p.eventKey === current.eventKey);
    if (!prior) return;
    const a = prior.value, b = current.value;
    if (!Array.isArray(a) || !Array.isArray(b) || a[0] > a[1] || b[0] > b[1]) return;
    const movement = b[0] < a[0] && b[1] < a[1] ? "lowered both endpoints" :
      b[0] > a[0] && b[1] > a[1] ? "raised both endpoints" :
      b[0] === a[0] && b[1] === a[1] ? "retained both endpoints" : "revised the range";
    comparison = `${current.entity} ${movement} of its ${current.basis} ${metric === "revenue-guidance" ? "revenue growth guidance" : "guidance"} for FY ending ${periodEnd}: ${display(a)} (${prior.publishedAt.slice(0, 10)}, superseded) to ${display(b)} (${current.publishedAt.slice(0, 10)}, current).`;
  } else {
    if (current.months !== 3 || periodEnd > current.publishedAt.slice(0, 10)) return;
    const end = new Date(`${periodEnd}T00:00:00Z`);
    const monthEnd = (offset: number) => new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + offset + 1, 0)).toISOString().slice(0, 10);
    if (periodEnd !== monthEnd(0)) return;
    const candidates = sameSeries.filter(p => p.periodEnd === monthEnd(-3) && p.periodEnd <= p.publishedAt.slice(0, 10) && !retired.has(p.id));
    if (candidates.length !== 1) return;
    prior = candidates[0];
    const a = prior.value, b = current.value;
    if (typeof a !== "number" || typeof b !== "number") return;
    const movement = b > a ? "rose" : b < a ? "fell" : "was unchanged";
    comparison = `${current.label} ${movement}: ${display(a)} for the quarter ended ${prior.periodEnd}, ${display(b)} for the quarter ended ${periodEnd}.`;
  }
  const historical = `Historical comparison only (${prior.publishedAt.slice(0, 10)}${guidance ? ", superseded guidance" : ", prior quarter"}): ${prior.entity}, ${prior.label}, ${prior.basis}, period ending ${prior.periodEnd}: ${display(prior.value!)}.`;
  return { current, prior, comparison, historical };
}

function comparable(facts: PublicFact[], f: PublicFact, metric: string, end: string) {
  const matches = facts.filter(other => isFinancial(other) && other.metric === metric && other.periodEnd === end &&
    other.months === f.months && other.entity === f.entity && other.scope === f.scope && other.basis === f.basis &&
    other.unit === f.unit && typeof other.value === "number" && Number.isFinite(other.value));
  if (matches.some(other => other.value !== matches[0].value)) throw new Error(`Conflicting public operands for ${metric} at ${end}.`);
  return matches[0] as (PublicFact & { value: number }) | undefined;
}

// A registry calculation may also be admitted on its own signed source
// record. When the contributing amounts are in this packet, cross-check the
// published percentage and use the unrounded operands for signs and ordering.
function checkedPercentage(f: PublicFact, facts: PublicFact[]) {
  if (typeof f.value !== "number") throw new Error("Missing public percentage.");
  const metric = f.metric === "net-margin" || f.metric === "profit-growth" ? "net-profit" : "operating-revenue";
  const monetary = { ...f, unit: "INR crore" };
  const current = comparable(facts, monetary, metric, f.periodEnd);
  const end = `${Number(f.periodEnd.slice(0, 4)) - 1}${f.periodEnd.slice(4)}`;
  const denominator = f.metric === "net-margin" ? comparable(facts, monetary, "operating-revenue", f.periodEnd) :
    comparable(facts, monetary, metric, end);
  if (!current || !denominator) return { value: f.value, inputs: [f.id] };
  if (denominator.value <= 0) throw new Error("Public percentage has no positive comparison base.");
  const numerator = f.metric === "net-margin" ? current.value : current.value - denominator.value;
  const value = 100 * numerator / denominator.value;
  if (Math.abs(value - f.value) > 1e-8 && Number(value.toFixed(2)) !== f.value) {
    throw new Error(`Public calculation ${f.id} does not match its reported operands.`);
  }
  return { value, inputs: [f.id, current.id, denominator.id] };
}

function project(f: PublicFact, facts: PublicFact[]) {
  const category = isFinancial(f) ? "filing" : f.kind === "policy" ? "policy" : "news";
  const atom: Atom = { id: f.id, category, statement: f.statement, digest: f.digest,
    ...(f.supersedes && { supersedes: f.supersedes }) };
  const deps: string[] = [f.id];
  let reading = f.statement;
  const period = `${f.months} months ended ${f.periodEnd}`;
  if (isFinancial(f) && f.months && date.safeParse(f.periodEnd).success && typeof f.value === "number" && Number.isFinite(f.value)) {
    const subject = f.metric === "revenue-growth" ? "revenue" : f.metric === "profit-growth" ? "profit" : undefined;
    if (subject && isPercentUnit(f.unit) && isYearOverYearBasis(f.basis)) {
      // A signed historical growth rate describes the sign of the change in
      // level. It does not show that the growth rate itself accelerated.
      const rate = checkedPercentage(f, facts);
      deps.push(...rate.inputs);
      atom.trends = [{ metric: subject, direction: direction(rate.value) }];
      const movement = rate.value === 0 ? "was unchanged" : `${rate.value > 0 ? "rose" : "fell"} by ${Math.abs(rate.value).toFixed(2)}%`;
      atom.statement = `${f.entity}, ${f.scope}, ${f.basis}: ${subject} ${movement} year over year for the ${period}.`;
      reading = atom.statement;
      const revenue = subject === "profit" && comparable(facts, f, "revenue-growth", f.periodEnd);
      if (revenue) {
        const other = checkedPercentage(revenue, facts);
        const relation = rate.value > other.value ? "higher" : rate.value < other.value ? "lower" : "equal";
        atom.growthComparison = { left: "profit", right: "revenue", relation };
        reading += ` Profit growth was ${relation === "equal" ? "equal to" : `${relation} than`} comparable revenue growth (${other.value.toFixed(2)}%).`;
        deps.push(...other.inputs);
      }
    } else if (Object.hasOwn(levelMeasures, f.metric)) {
      const measure = levelMeasures[f.metric as keyof typeof levelMeasures];
      const isMargin = measure === "margin" && isPercentUnit(f.unit);
      const current = isMargin ? checkedPercentage(f, facts) : { value: f.value, inputs: [f.id] };
      deps.push(...current.inputs);
      if (isMargin) {
        atom.statement = `${f.entity}, ${f.scope}, ${f.basis}: net margin for the ${period} was ${current.value.toFixed(2)}% (group profit divided by operating revenue).`;
        reading = atom.statement;
      }
      const yearAgo = `${Number(f.periodEnd.slice(0, 4)) - 1}${f.periodEnd.slice(4)}`;
      const prior = comparable(facts, f, f.metric, yearAgo);
      if (prior && (measure !== "margin" || isMargin)) {
        const before = measure === "margin" ? checkedPercentage(prior, facts) : { value: prior.value, inputs: [prior.id] };
        const delta = current.value - before.value;
        atom.trends = [{ metric: measure, direction: direction(delta) }];
        const places = measure === "margin" ? 2 : undefined;
        const display = (n: number) => places === undefined ? String(n) : n.toFixed(places);
        atom.statement = `${f.entity}, ${f.scope}, ${f.basis}: ${f.label} for the ${period} was ${display(current.value)} ${f.unit} versus ${display(before.value)} ${f.unit} a year earlier.`;
        reading = `${atom.statement} Change: ${display(delta)} ${measure === "margin" ? "percentage points" : f.unit}.`;
        deps.push(...before.inputs);
      }
    }
  }
  const interpretation: Reading = { id: f.id, statement: reading, factIds: [...new Set(deps)], conditionIds: checksFor(f) };
  return { atom, interpretation };
}

/** Project only admitted, dated observations. Passage, URL, source document,
 * receipt metadata and the visitor's submission are not prompt fields. */
export function buildPublicCouncilPacket(facts: readonly PublicFact[], cutoff: string, referenceLibrary?: readonly PublicFact[]): ResearchPacket {
  const limit = instant(cutoff);
  if (!Number.isFinite(limit)) throw new Error("Invalid public council cutoff.");
  const admitted = new Set(facts.filter(f => instant(f.publishedAt) <= limit).map(f => f.id));
  const dated = [...facts, ...(referenceLibrary ?? [])].filter(f => instant(f.publishedAt) <= limit);
  const retired = new Set(dated.flatMap(f => [f.supersedes, f.withdraws]));
  const withdrawn = new Set(dated.map(f => f.withdraws));
  const eligible = eligibleFacts(dated, limit);
  const active = prioritize(eligible.filter(f => admitted.has(f.id) && !retired.has(f.id)));
  const issuerItems = new Set(active.filter(f => f.kind === "news" || f.metric === "revenue-guidance" || f.metric === "margin-guidance" ||
    (f.kind === "filing" && f.value === null)).map(f => f.id));
  const projected = active.map(f => project(f, active));
  const atoms = new Map(projected.map(r => [r.atom.id, r.atom]));
  if (referenceLibrary) {
    const pairs = active.flatMap(f => outlookPair(f, eligible, retired, withdrawn) ?? []);
    for (const pair of pairs) {
      const { prior, current, comparison, historical } = pair;
      if (!atoms.has(prior.id)) {
        // This is a citation, never a selectable position, issuer disposition
        // or current band. `contextOnly` would hide the joined analyst reading.
        atoms.set(prior.id, { id: prior.id, category: prior.kind === "filing" ? "filing" : "news", statement: historical, digest: prior.digest });
      }
      const reading = projected.find(p => p.atom.id === current.id)!.interpretation;
      reading.statement = comparison;
      reading.factIds.push(prior.id);
      if (current.metric === "revenue-guidance") {
        // Expose the reported operating comparisons alongside management's
        // outlook without asserting a causal link, vote or prediction.
        for (const other of pairs.filter(p => ["large-deals", "ai-share"].includes(p.current.metric) &&
          p.current.entity === current.entity && p.current.scope === current.scope && p.current.sourceId === current.sourceId)) {
          if (reading.factIds.length + 2 > 8 || reading.statement.length + other.comparison.length + 1 > 500) continue;
          reading.statement += ` ${other.comparison}`;
          reading.factIds.push(other.current.id, other.prior.id);
          reading.conditionIds = [...new Set([...reading.conditionIds, ...checksFor(other.current)])];
        }
      }
    }
  }
  const readings: Reading[] = [];
  const used = new Set<string>();
  const packet = (): ResearchPacket => {
    const evidence = [...atoms.values()].filter(atom => used.has(atom.id));
    const selectedConditions = new Set(readings.flatMap(r => r.conditionIds));
    return { company: "Infosys Limited", asOf: new Date(limit).toISOString().slice(0, 10), quantitativeMode: "reported-comparisons",
      judgeRequestByteLimit: 32_768,
      evidence, reviewObservationIds: evidence.filter(e => issuerItems.has(e.id)).map(e => e.id),
      interpretations: [...readings], conditions: Object.entries(conditions).filter(([id]) => selectedConditions.has(id)).map(([id, statement]) => ({ id, statement })) };
  };
  for (const { interpretation } of projected) {
    if (readings.length === 24) break;
    const extra = interpretation.factIds.filter(id => !used.has(id));
    if (used.size + extra.length > 48) continue;
    readings.push(interpretation);
    extra.forEach(id => used.add(id));
    const draft = packet();
    const ids = draft.evidence.map(f => f.id);
    // An otherwise valid opening must remain reviewable when its entire parent
    // set is withdrawn. IDs are at most 96 ASCII characters, 48 per array.
    const bytes = Buffer.byteLength(JSON.stringify({ ...draft, changedEvidenceIds: ids, correctedEvidenceIds: ids,
      withdrawnEvidenceIds: [] })) + 48 * 99;
    if (bytes > 24_000) {
      readings.pop();
      extra.forEach(id => used.delete(id));
    }
  }
  return packet();
}
