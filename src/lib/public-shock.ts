import type { PublicFact } from './public-registry.ts';
import { portableFact as permitted } from './public-rights.ts';
import { canonicalPublicReference } from './public-acquisition.ts';
import { extractCandidate } from './ingestion.ts';
import { publicClaimDocument } from './public-claim-document.ts';
import { issuerKey, normalize, parseAssertions, validDay, type Amount, type Assertion, type Move } from './public-claim-parser.ts';

export type ShockClaim = {
  text: string;
  status: 'supported' | 'contradicted' | 'unverified' | 'duplicate' | 'stale' | 'conflicting' | 'unsafe' | 'hypothetical' | 'verification-unavailable';
  reason: string;
  factIds: string[];
  citationIds?: string[];
};
type Submission = { text: string; sourceUrl?: string; format?: 'text' | 'html'; hypothetical?: boolean; cutoff: string; acceptedIds: string[] };
type Verdict = Omit<ShockClaim, 'text'>;
const verdict = (status: ShockClaim['status'], reason: string, rows: PublicFact[] = []): Verdict =>
  ({ status, reason, factIds: [...new Set(rows.map(f => f.id))].sort() });
const noMatch = () => verdict('unverified', 'No eligible observation matches all the asserted dimensions at this cutoff.');
const key = (s: string) => normalize(s).replace(/[\s_]+/g, '-');
const isGuidance = (metric: string) => metric === 'revenue-guidance' || metric === 'margin-guidance';

function instant(s: string) {
  if (!validDay(s.slice(0, 10))) return NaN;
  if (s.length === 10) return Date.parse(s) + 86_399_999;
  return /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(s) ? Date.parse(s) : NaN;
}
function sameUrl(a: string, b: string) {
  // Document-level references can omit a registered locator fragment; other
  // paths, ports and query arguments are not interchangeable.
  if (a === b || (!a.includes('#') && a === b.split('#')[0])) return true;
  const canonical = canonicalPublicReference(a);
  return canonical !== null && canonical === canonicalPublicReference(b);
}
function unit(f: PublicFact) {
  const u = key(f.unit);
  if (['%', 'pct', 'percent', 'per-cent', 'percentage', '%-range', 'percent-range'].includes(u)) return '%';
  if (['inr-crore', 'inr-crores', '₹-crore', 'rs-crore'].includes(u)) return 'inr-crore';
  if (['usd-billion', 'us$-billion', 'usd-bn'].includes(u)) return 'usd-billion';
  return u;
}
function basis(f: PublicFact) {
  const b = key(f.basis);
  switch (f.metric) {
    case 'operating-revenue': case 'net-profit': case 'total-expenses':
      return ['reported', 'inr', 'reported-inr', 'ind-as', 'inr-reported'].includes(b) ? 'reported' : b;
    case 'revenue-growth': case 'profit-growth':
      return ['inr', 'yoy', 'inr-yoy', 'reported-inr', 'year-over-year', 'year-on-year'].includes(b) ? 'yoy' : b;
    case 'net-margin':
      return ['inr', 'net-margin', 'group-profit/revenue', 'profit/revenue'].includes(b) ? 'net-margin' : b;
    case 'repo-rate':
      return ['level', 'policy', 'policy-rate', 'policy-repo-rate', 'repo', 'repo-rate'].includes(b) ? 'level' : b;
    case 'large-deals':
      return ['usd', 'tcv', 'total-contract-value'].includes(b) ? 'tcv' : b;
    default: return b === 'cc' ? 'constant-currency' : b;
  }
}
function sameValue(a: Amount | undefined | null, b: Amount | undefined | null): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && sameValue(a[0], b[0]) && sameValue(a[1], b[1]);
  return typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)
    && Math.abs(a - b) <= 4 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
}
function matchesPrintedCalculation(a: Assertion, row: PublicFact) {
  if (row.kind !== 'calculation' || unit(row) !== '%' || typeof row.value !== 'number' || typeof a.value !== 'number') return false;
  // A printed percentage is evidence about display precision only. Its
  // numeric value must also reproduce the rounding of the typed calculation.
  const printed = [...row.statement.matchAll(/(?<![\d.,])(-?\d+)(?:\.(\d+))?\s*(?:%|percent\b|per cent\b)/gi)];
  if (printed.length !== 1 || !printed[0][2]) return false;
  const [, integer, fraction] = printed[0];
  const places = fraction.length;
  return places <= 6 && a.decimalPlaces === places && Number(`${integer}.${fraction}`) === a.value
    && Number(row.value.toFixed(places)) === a.value;
}
function usable(f: PublicFact) {
  return Array.isArray(f.value) ? f.value.length === 2 && f.value.every(Number.isFinite) : Number.isFinite(f.value);
}
const scope = (f: PublicFact) => key(f.scope) === 'group' ? 'consolidated' : key(f.scope);
function dimensionKey(f: PublicFact) {
  return JSON.stringify([issuerKey(f.entity), f.metric, f.periodEnd, f.months, scope(f), basis(f), unit(f)]);
}
function agreesMove(move: Move, prior: [number, number], current: [number, number]) {
  const lo = current[0] - prior[0], hi = current[1] - prior[1];
  switch (move) {
    case 'up': return lo >= 0 && hi >= 0 && lo + hi > 0;
    case 'down': return lo <= 0 && hi <= 0 && lo + hi < 0;
    case 'flat': return lo === 0 && hi === 0;
    case 'narrower': return lo >= 0 && hi <= 0 && lo > hi;
    case 'wider': return lo <= 0 && hi >= 0 && hi > lo;
    case 'changed': return lo !== 0 || hi !== 0;
  }
}
const distinct = (rows: PublicFact[]) => rows.some(r => !sameValue(r.value, rows[0].value));
const sourceConflict = (rows: PublicFact[]) => verdict('conflicting', 'Eligible source rows disagree about the same measurement; no value was selected.', rows);
function revisions(rows: PublicFact[]) {
  const byId = new Map(rows.map(f => [f.id, f]));
  const retired = new Set<string>();
  for (const row of rows) {
    const target = byId.get(row.supersedes || row.withdraws || '');
    if (target && target.id !== row.id && dimensionKey(target) === dimensionKey(row)
      && instant(target.publishedAt) <= instant(row.publishedAt)) retired.add(target.id);
  }
  return retired;
}
function currentRows(rows: PublicFact[]) {
  const mostRecent = Math.max(...rows.map(f => instant(f.publishedAt)));
  return rows.filter(f => instant(f.publishedAt) === mostRecent);
}
function checkRate(a: Assertion, row: PublicFact, catalog: PublicFact[], withheld: Set<string>): boolean | null {
  if (!a.rate) return sameValue(a.value, row.value);
  let endpoints: [number, number] | undefined;
  if (Array.isArray(row.value)) endpoints = row.value;
  else {
    // A scalar level alone cannot confirm a cut, prior rate or basis-point
    // change. Read those roles from an independently supplied source statement.
    const series = catalog.filter(f => f.kind === 'policy' && f.metric === 'repo-change' && f.basis === 'change' && f.unit === 'bps'
      && f.entity === row.entity && f.scope === row.scope && f.periodEnd === row.periodEnd && f.months === row.months &&
      !withheld.has(f.id));
    const retired = revisions(series);
    const changes = series.filter(f => f.sourceId === row.sourceId && f.url === row.url && f.publishedAt === row.publishedAt && !f.withdraws && !retired.has(f.id));
    if (changes.length && distinct(changes)) return null;
    if (changes.length && typeof row.value === 'number' && typeof changes[0].value === 'number')
      endpoints = [row.value - changes[0].value / 100, row.value];
    else {
      const r = extractCandidate(row.statement, { referenceDay: row.periodEnd });
      if (r?.kind !== 'rate' || r.metric !== a.metric || issuerKey(r.entity) !== a.entity ||
          r.date !== row.periodEnd || !sameValue(r.toPct, row.value)) return null;
      const from = r.fromPct ?? (r.direction && r.deltaBps !== undefined ? r.toPct - r.direction * r.deltaBps / 100 : undefined);
      if (from !== undefined) endpoints = [from, r.toPct];
    }
  }
  if (!endpoints) return null;
  const [from, to] = endpoints, move = to - from;
  return sameValue(to, a.rate.toPct) && (!a.rate.direction || Math.sign(move) === a.rate.direction)
    && (a.rate.fromPct === undefined || sameValue(a.rate.fromPct, from))
    && (a.rate.deltaBps === undefined || sameValue(a.rate.deltaBps / 100, Math.abs(move)));
}

function assess(a: Assertion, catalog: PublicFact[], accepted: Set<string>, withheld: Set<string>, source?: string, recordId?: string): Verdict {
  const guidance = isGuidance(a.metric);
  const matching = catalog.filter(f => f.metric === a.metric && issuerKey(f.entity) === a.entity && f.kind !== 'question'
    && (!a.attribution || (f.kind === 'policy' && /^https:\/\/(?:www\.)?pib\.gov\.in\//.test(f.url))));
  if (!matching.length && a.entity === 'rbi' && a.metric === 'repo-rate')
    return verdict('verification-unavailable', 'No dated official repo-rate record is available for independent verification.');
  let rows = matching.filter(f => unit(f) === a.unit
    && (!a.standard || /\bind[- ]as\b/i.test(`${f.basis} ${f.locator} ${f.passage}`))
    && (!a.period || (a.period.periodEnd === f.periodEnd && a.period.months === f.months))
    && (!a.scope || a.scope === scope(f))
    && (!guidance || a.scope || ['consolidated', 'company', 'company-wide', 'issuer', 'group-wide', 'management', 'global'].includes(scope(f))));
  if (!a.period && !(source || (guidance && a.release))) return noMatch();
  if (a.implicitBasis && new Set(rows.filter(f => !source || sameUrl(source, f.url)).map(basis)).size > 1)
    return verdict('unverified', 'More than one measurement basis is registered for this observation; specify the basis.');
  rows = rows.filter(f => basis(f) === a.basis);
  const eligible = rows.filter(f => !source || sameUrl(source, f.url));
  // Resolve an omitted scope from row identity, never from the submitted
  // number. An uncited issuer-level claim cannot implicitly select a segment.
  if (!a.scope && eligible.length && ['operating-revenue', 'net-profit', 'total-expenses', 'net-margin', 'revenue-growth', 'profit-growth'].includes(a.metric)) {
    const scopes = new Set(eligible.map(scope));
    if (scopes.size !== 1 || (!source && !scopes.has('consolidated')))
      return verdict('unverified', 'Specify the reporting scope (for example, consolidated or standalone), or cite a document identifying a unique scope.');
  }
  const dimensions = new Set(eligible.map(dimensionKey));
  if (dimensions.size !== 1) return noMatch();
  rows = rows.filter(f => dimensions.has(dimensionKey(f)));
  const retired = revisions(rows);
  const invalidLink = rows.some(f => (f.supersedes || f.withdraws) && !retired.has(f.supersedes || f.withdraws || ''));
  if (invalidLink) return verdict('conflicting', 'A correction or withdrawal does not identify an eligible earlier version of this row.', rows);
  for (const f of rows) if (withheld.has(f.id)) retired.add(f.id);
  const measurements = rows.filter(f => !f.withdraws && usable(f));
  if (a.revision === 'withdrawal') {
    const notices = rows.filter(f => f.withdraws && (!source || sameUrl(source, f.url)) && (!recordId || f.id === recordId) && !retired.has(f.id)
      && measurements.some(old => old.id === f.withdraws && sameValue(a.value, old.value)));
    if (!notices.length) return noMatch();
    return verdict(notices.some(n => accepted.has(n.id)) ? 'duplicate' : 'supported',
      'The dated withdrawal identifies this exact row and prior value.', notices);
  }
  let active = measurements.filter(f => !retired.has(f.id));
  const superseded = measurements.filter(f => retired.has(f.id));
  if (guidance && active.length) {
    // Re-publication time alone cannot break a disagreement about one
    // guidance event, or choose between competing corrections to one row.
    for (const row of active) {
      const event = active.filter(f => f.eventKey === row.eventKey || (!!row.supersedes && f.supersedes === row.supersedes));
      if (distinct(event)) return sourceConflict(event);
    }
    const day = currentRows(active)[0].publishedAt.slice(0, 10);
    const latest = active.filter(f => f.publishedAt.startsWith(day));
    superseded.push(...active.filter(f => !latest.includes(f)));
    active = latest;
  }
  const cites = (f: PublicFact) => (!source || sameUrl(source, f.url)) && (!recordId || recordId === f.id) && (!a.release || f.publishedAt.startsWith(a.release))
    && (!a.revision || !!f.supersedes);
  const stale = superseded.filter(f => cites(f) && sameValue(f.value, a.value));
  let cited = active.filter(cites);
  if (!cited.length) {
    if (stale.length) return verdict('stale', 'This figure belongs to a superseded or withdrawn observation.', stale);
    return rows.some(f => !usable(f) && !f.withdraws) && !measurements.length
      ? verdict('verification-unavailable', 'The identified official row has no usable measurement.') : noMatch();
  }
  if (distinct(active)) return sourceConflict(active);
  if (a.rate) {
    // A dated stock of observations can corroborate a level without knowing
    // anything about a vote. It neither vetoes nor proves the signed decision.
    const movementRecords = active.filter(f => checkRate(a, f, catalog, withheld) !== null);
    if (movementRecords.some(f => checkRate(a, f, catalog, withheld) === false) &&
        movementRecords.some(f => checkRate(a, f, catalog, withheld) === true)) return sourceConflict(movementRecords);
    cited = movementRecords.filter(cites);
    if (!cited.length) return verdict('unverified', 'The referenced rate level does not independently establish the asserted movement.', active.filter(cites));
    active = movementRecords;
  }
  // An identifier collision is unresolved even if a caller cites just one row.
  if (active.some(f => catalog.some(other => (other.id === f.id || other.eventKey === f.eventKey)
      && dimensionKey(other) !== dimensionKey(f)))) return sourceConflict(active);
  const row = cited[0];
  const level = a.metric === 'repo-rate' && !a.rate && Array.isArray(row.value) ? row.value[1] : row.value;
  let agrees: boolean | null = a.value === undefined || sameValue(a.value, level);
  const rounded = !agrees && matchesPrintedCalculation(a, row);
  if (rounded) agrees = true;
  const evidence = [...cited];
  if (a.marginOperands) {
    if (row.kind !== 'calculation' || key(row.basis) !== 'inr') return noMatch();
    const [profit, revenue] = a.marginOperands;
    const checks = [['net-profit', profit], ['operating-revenue', revenue]] as const;
    for (const [metric, value] of checks) {
      const operand = assess({ entity: a.entity, period: a.period, scope: scope(row), metric, basis: 'reported', unit: 'inr-crore', value },
        catalog, accepted, withheld, row.url);
      if (operand.status !== 'supported' && operand.status !== 'duplicate')
        return { ...operand, reason: `The stated ${metric} operand did not verify for the same filing column. ${operand.reason}` };
    }
    if (revenue === 0 || !sameValue(profit / revenue * 100, row.value)) return verdict('conflicting', 'The source margin does not reproduce its verified profit and revenue operands.', cited);
  }
  if (a.revision === 'amendment' && a.previous !== undefined) {
    const prior = measurements.find(f => f.id === row.supersedes);
    if (!prior) return noMatch();
    agrees = agrees && sameValue(a.previous, prior.value);
    if (!agrees) evidence.push(prior);
  }
  if (a.rate) {
    agrees = checkRate(a, row, catalog, withheld);
  }
  let comparison = rounded ? ` The calculated percentage agrees at the published precision (${a.decimalPlaces} decimal places).` : '';
  if (guidance && (a.move || a.previous || a.priorRelease)) {
    const earlier = rows.filter(f => instant(f.publishedAt) < instant(row.publishedAt));
    const retiredEarlier = revisions(earlier);
    const prior = currentRows(earlier.filter(f => !f.withdraws && usable(f) && !retiredEarlier.has(f.id) && !withheld.has(f.id)
      && (!a.priorRelease || f.publishedAt.startsWith(a.priorRelease))));
    if (!prior.length) return verdict('unverified', 'The comparison requires an earlier eligible range for the same metric and fiscal period.');
    if (distinct(prior)) return sourceConflict(prior);
    const before = prior[0].value;
    if (!Array.isArray(before) || !Array.isArray(row.value)) return noMatch();
    comparison = ` ${prior[0].publishedAt.slice(0, 10)} (${prior[0].id}): ${before.join('–')}%; ${row.publishedAt.slice(0, 10)}: ${row.value.join('–')}%.`;
    agrees = agrees && (!a.previous || sameValue(a.previous, before)) && (!a.move || agreesMove(a.move, before, row.value));
    evidence.push(...prior);
  }
  const citationIds = [...new Set(evidence.map(f => f.id))].sort();
  if (agrees === null) return verdict('unverified', 'The official level does not independently establish the asserted movement.');
  if (!agrees) {
    if (!a.move && !a.previous && stale.length) return verdict('stale', 'The value matches a retired version of this row.', stale);
    const value = Array.isArray(row.value) ? row.value.join('–') : String(row.value);
    return { ...verdict('contradicted', `The registered ${row.label} is ${value} ${row.unit}; the asserted value or movement disagrees.${comparison}`, cited), citationIds };
  }
  if (active.some(f => accepted.has(f.id)))
    return { ...verdict('duplicate', `This observation is already admitted for the same dimensions and version.${comparison}`, cited), citationIds };
  const newer = matching.some(f => accepted.has(f.id) && !f.withdraws && !withheld.has(f.id) && f.periodEnd > row.periodEnd &&
    f.months === row.months && scope(f) === scope(row) && basis(f) === basis(row) && unit(f) === unit(row));
  if (newer) return verdict('stale', 'The reported value is historical. A later period for the same measurement is already admitted.', cited);
  // Corroborating receipts and earlier comparison operands are clickable but
  // a single measurement admits only one current source row.
  return { ...verdict('supported', `The ${row.label} agrees with the dated source row.${comparison}`, [row]), citationIds };
}

function atomicText(a: Assertion) {
  const moves: Record<Move, string> = { up: 'raised', down: 'lowered', flat: 'unchanged', narrower: 'narrowed', wider: 'widened', changed: 'revised' };
  const printed = (v: Amount) => `${Array.isArray(v) ? v.join('–') : v} ${a.unit}`;
  const period = a.period ? ` (${a.period.months ? `${a.period.months} months ended ` : ''}${a.period.periodEnd})` : '';
  const time = a.release ? ` as of ${a.release}` : '';
  const prior = a.previous === undefined ? '' : ` from ${printed(a.previous)}`;
  const target = a.value === undefined ? '' : ` ${printed(a.value)}`;
  return `${a.entity}: ${a.scope ? `${a.scope} ` : ''}${a.metric.replaceAll('-', ' ')}${period}, ${a.basis}${time}: ${a.move ? moves[a.move] : 'reported'}${prior}${target}.`;
}

function library(facts: readonly PublicFact[], ts: number) {
  const catalog = facts.filter(f => permitted(f) && instant(f.publishedAt) <= ts && f.id && f.eventKey && f.sourceId && f.url && f.locator && f.digest && f.passage
    && f.entity && f.metric && f.scope && f.basis && f.unit && (f.months === null || (Number.isInteger(f.months) && f.months > 0))
    && validDay(f.periodEnd) && (isGuidance(f.metric) || f.periodEnd <= f.publishedAt.slice(0, 10)))
    .sort((a, b) => instant(a.publishedAt) - instant(b.publishedAt) || a.id.localeCompare(b.id));
  // A restricted correction is not itself public evidence, but cannot make
  // its predecessor current again. Only consult its retirement metadata.
  const withheld = new Set(facts.filter(f => !permitted(f) && instant(f.publishedAt) <= ts)
    .flatMap(f => [f.withdraws, f.supersedes].filter((id): id is string => !!id)));
  return { catalog, withheld };
}

function missingSource(source: string) {
  const official = canonicalPublicReference(source) || /^https:\/\/(?:www\.)?rbi\.org\.in\/scripts\/BS_PressReleaseDisplay\.aspx\?prid=[1-9]\d{0,7}$/i.test(source);
  return official ? verdict('verification-unavailable', 'The referenced official document is not available at this cutoff.') :
    verdict('unverified', 'The URL does not identify an approved source document.');
}

/** Review structured records from the independent registry/acquirer, never
 * a URL's contents or claims supplied by a visitor. The acquirer must pass
 * its selected exhibit URL for an EDGAR index; sibling exhibits stay distinct. */
export function reviewOfficialDocument(sourceUrl: string, cutoff: string, acceptedIds: string[], facts: readonly PublicFact[]): ShockClaim[] {
  const ts = instant(cutoff), source = sourceUrl.trim(), text = 'Submitted source document';
  if (!Number.isFinite(ts) || source.length > 2048 || !/^https:\/\/[^/@\s\\]+(?:\/[^\s\\]*)?$/i.test(source))
    return [{ text, ...verdict('unverified', 'A valid cutoff and a public HTTPS document reference are required.') }];
  const { catalog, withheld } = library(facts, ts);
  const document = catalog.filter(f => sameUrl(source, f.url));
  if (!document.length) return [{ text, ...missingSource(source) }];
  const accepted = new Set(acceptedIds);
  const results = new Map<string, ShockClaim>();
  for (const f of document) {
    let checked: Verdict, claimText: string;
    if (f.kind === 'question' || (f.kind === 'news' && f.basis === 'management-commentary' && f.speaker)) {
      const question = f.kind === 'question';
      claimText = `${question ? 'Attributed question' : 'Attributed management response'}: ${f.statement}`;
      const related = catalog.filter(other => other.kind === f.kind && other.eventKey === f.eventKey);
      if (withheld.has(f.id) || revisions(related).has(f.id)) checked = verdict('stale', 'The attributed question has been superseded or withdrawn.', [f]);
      else if (related.some(other => other.id === f.id && (other.statement !== f.statement || dimensionKey(other) !== dimensionKey(f))))
        checked = sourceConflict(related);
      else checked = verdict(related.some(other => accepted.has(other.id) && other.statement === f.statement) ? 'duplicate' : 'supported',
         question ? 'The transcript documents that this question was asked. It does not establish the premise or an answer as a reported outcome.' :
           'The transcript documents the attributed management response. It is not independent confirmation of the underlying expectation.', [f]);
    } else {
      const old = catalog.find(other => other.id === (f.withdraws || f.supersedes));
      const amount = f.withdraws ? old?.value : f.value;
      const a: Assertion = { entity: issuerKey(f.entity), metric: f.metric, basis: basis(f), scope: scope(f), unit: unit(f),
        period: { months: f.months, periodEnd: f.periodEnd }, value: amount ?? undefined, revision: f.withdraws ? 'withdrawal' : undefined,
        previous: f.supersedes && isGuidance(f.metric) && Array.isArray(old?.value) ? old.value : undefined };
      const period = `${f.months ? `${f.months} months ended ` : ''}${f.periodEnd}`;
      const printed = Array.isArray(f.value) ? f.value.join('–') : f.value ?? 'unavailable';
      claimText = f.withdraws ? `${f.entity} withdrew the ${f.label} observation for ${f.periodEnd}.` :
        `${f.entity}, ${f.scope}: ${f.label} for ${period} (${f.basis}): ${printed} ${f.unit}.`;
      checked = assess(a, catalog, accepted, withheld, source, f.id);
    }
    // Keep conflicting observations and different versions visible. Collapse
    // only equivalent receipts for the same qualified item in this document.
    const group = JSON.stringify([dimensionKey(f), f.kind === 'question' ? f.statement : f.value, f.supersedes, f.withdraws, checked.status]);
    const existing = results.get(group);
    if (existing) existing.citationIds = [...new Set([...(existing.citationIds ?? existing.factIds), ...(checked.citationIds ?? checked.factIds)])].sort();
    else results.set(group, { text: claimText, ...checked });
  }
  if (results.size > 32) return [{ text, ...verdict('unverified',
    `This document contains ${results.size} distinct review groups, exceeding the 32-group limit. No rows were admitted; submit individual claims with this source.`) }];
  return [...results.values()];
}

export function verifyPublicSubmission(input: Submission, facts: readonly PublicFact[]): ShockClaim[] {
  const ts = instant(input.cutoff);
  if (!Number.isFinite(ts) || input.text.length > 65_536 || (input.sourceUrl?.length ?? 0) > 2048)
    return [{ text: 'Submission', ...verdict('unverified', 'A valid cutoff and a bounded submission are required.') }];
  const doc = publicClaimDocument(input.text, input.format === 'html');
  const results: ShockClaim[] = doc.quarantined ? [{ text: 'Quarantined content',
    ...verdict('unsafe', 'Hidden, active, malformed or instruction-like content was excluded.') }] : [];
  const { catalog, withheld } = library(facts, ts);
  const accepted = new Set(input.acceptedIds);
  const entities = [...new Set(catalog.map(f => f.entity))];
  const source = input.sourceUrl?.trim();
  const available = !source || catalog.some(f => sameUrl(source, f.url));
  for (const text of doc.claims) {
    if (input.hypothetical || /^(?:what if\b|suppose\b|assume\b|imagine\b|hypothetically\b|scenario\s*:|if\b)/i.test(text)) {
      results.push({ text, ...verdict('hypothetical', 'Scenario assumption only; no observation was admitted.') });
      continue;
    }
    if (!available) {
      results.push({ text, ...(source ? missingSource(source) : noMatch()) });
      continue;
    }
    const day = input.cutoff.slice(0, 10);
    const whole = parseAssertions(text, day, entities);
    let claims = whole.map(assertion => ({ text, assertion }));
    if (!claims.length && text.length <= 8000 && (text.match(/ (?:and|but|while) /gi)?.length ?? 0) < 32) {
      // Split coordination only when BOTH sides independently parse as
      // complete assertions. Never detach a supported prefix from a caveat.
      for (const split of text.matchAll(/,? (?:and|but|while) /gi)) {
        const left = text.slice(0, split.index), right = text.slice(split.index + split[0].length);
        const first = parseAssertions(left, day, entities), second = parseAssertions(right, day, entities);
        if (!first.length || !second.length) continue;
        claims = [...first.map(assertion => ({ text: left, assertion })), ...second.map(assertion => ({ text: right, assertion }))];
        break;
      }
    }
    if (!claims.length) results.push({ text, ...verdict('unverified', 'No complete independently checkable assertion was extracted; qualifiers were not discarded.') });
    for (const claim of claims) {
      const checked = assess(claim.assertion, catalog, accepted, withheld, source);
      if (checked.status === 'supported') checked.factIds.forEach(id => accepted.add(id));
      results.push({ text: whole.length > 1 ? atomicText(claim.assertion) : claim.text, ...checked });
    }
  }
  return results.length ? results : [{ text: 'Submission', ...verdict('unverified', 'No visible claim was supplied.') }];
}
