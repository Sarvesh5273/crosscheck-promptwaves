import type { FeedItem, Verdict } from './verify.ts';

type RateMetric = 'repo-rate' | 'bank-rate' | 'reverse-repo-rate';
type FilingMetric = 'operating-revenue' | 'net-profit' | 'total-expenses';
type Scope = 'consolidated' | 'standalone';
type Period = { periodEnd: string; months: 3 | 6 | 12 };

export type RateFact = {
  kind: 'rate'; entity: string; metric: RateMetric;
  date: string; fromPct: number; toPct: number;
};
export type FilingFact = Period & {
  kind: 'filing'; entity: string; metric: FilingMetric; scope: Scope; amountCrore: number;
};

/** A document/observation pair supplied by the server's independent source registry.
 * A release may contain multiple rows. eventId identifies the observation, id the document.
 * Dates and measurements come from that document, never the feed or its metadata. */
export type TrustedRelease = {
  id: string; url: string; published: string; eventId: string;
  fact: RateFact | FilingFact;
  relatedCells?: { amountCrore: number; label: string }[];
};

type Direction = -1 | 0 | 1; // 0 = neutral movement verb; compare the two explicit endpoints.
type RateCandidate = Omit<RateFact, 'fromPct'> & { direction: Direction; fromPct?: number; deltaBps?: number };
type FilingCandidate = Omit<FilingFact, 'scope'> & { scope?: Scope };
export type Candidate = RateCandidate | FilingCandidate;
export type ExtractionContext = { referenceDay: string; entities?: readonly string[] };

const dayIsValid = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(`${value}T`);
};

// Keep every non-whitespace token. A malformed quantity, unknown clause, negation,
// question, or attribution cannot disappear through punctuation/stop-word stripping.
function lex(text: string): string[] {
  return text.toLowerCase().replaceAll('’', "'").replace(/[‑‐]/gu, '-')
    .match(/\d+(?:,\d+)*(?:\.\d+)?|'s\b|[\p{L}]+|->|[^\s]/gu) ?? [];
}

class Cursor {
  words: readonly string[];
  pos: number;
  constructor(words: readonly string[], pos = 0) { this.words = words; this.pos = pos; }
  get word() { return this.words[this.pos]; }
  get done() { return this.pos === this.words.length; }
  take(...phrases: string[]): boolean {
    for (const phrase of phrases) {
      const parts = phrase.split(' ');
      if (parts.every((part, offset) => this.words[this.pos + offset] === part)) {
        this.pos += parts.length;
        return true;
      }
    }
    return false;
  }
  // Only move the date adjunct across complete roles, never through a name,
  // unit, number, or predicate. Its original position is retained by the lexer.
  time() { this.take('@time'); }
}

const monthNames = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

function month(c: Cursor): number | undefined {
  const i = monthNames.findIndex(name => c.word === name || c.word === name.slice(0, 3) || (name === 'september' && c.word === 'sept'));
  if (i < 0) return;
  const abbreviated = c.word !== monthNames[i];
  c.pos++;
  if (abbreviated) c.take('.');
  return i + 1;
}

function dayOfMonth(c: Cursor): number | undefined {
  if (!/^\d{1,2}$/.test(c.word)) return;
  const day = Number(c.word);
  c.pos++;
  const suffix = day >= 11 && day <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] ?? 'th');
  c.take(suffix);
  return day;
}

const pad = (n: number) => String(n).padStart(2, '0');

function calendarDay(c: Cursor, referenceDay: string): string | undefined {
  if (/^\d{4}$/.test(c.word) && c.words[c.pos + 1] === '-' && c.words[c.pos + 3] === '-') {
    const day = c.words.slice(c.pos, c.pos + 5).join('');
    if (!dayIsValid(day)) return;
    c.pos += 5;
    return day;
  }
  let m = month(c);
  const d = dayOfMonth(c);
  if (d === undefined) return;
  m ??= month(c);
  if (!m) return;
  if (c.word === ',' && /^\d{4}$/.test(c.words[c.pos + 1])) c.pos++;
  const year = /^\d{4}$/.test(c.word) ? c.words[c.pos++] : referenceDay.slice(0, 4);
  const result = `${year}-${pad(m)}-${pad(d)}`;
  return dayIsValid(result) ? result : undefined;
}

function monthEnd(year: number, m: number): string {
  const last = new Date(Date.UTC(year, m, 0));
  return last.toISOString().slice(0, 10);
}

function reportingPeriod(c: Cursor, referenceDay: string): Period | undefined {
  let months: Period['months'] | undefined;
  if (c.take('quarter', 'three months', '3 months')) months = 3;
  else if (c.take('half year', 'six months', '6 months')) months = 6;
  else if (c.take('year', 'twelve months', '12 months')) months = 12;
  if (months) {
    if (!c.take('ended', 'ending')) return;
    const periodEnd = calendarDay(c, referenceDay);
    return periodEnd ? { periodEnd, months } : undefined;
  }
  if (c.take('q')) {
    if (!/^[1-4]$/.test(c.word)) return;
    const quarter = Number(c.words[c.pos++]);
    if (!c.take('fy')) return;
    c.take('-');
    if (!/^(?:20)?\d{2}$/.test(c.word)) return;
    let fiscalEnd = Number(c.words[c.pos++]);
    if (c.take('-')) {
      if (fiscalEnd < 2000 || c.word !== String(fiscalEnd + 1).slice(2)) return;
      c.pos++;
      fiscalEnd++;
    }
    if (fiscalEnd < 100) fiscalEnd += 2000;
    const endMonth = [6, 9, 12, 3][quarter - 1];
    return { months: 3, periodEnd: monthEnd(quarter === 4 ? fiscalEnd : fiscalEnd - 1, endMonth) };
  }
  const m = month(c);
  if (!m || !/^\d{4}$/.test(c.word)) return;
  const year = Number(c.words[c.pos++]);
  return c.take('quarter') ? { periodEnd: monthEnd(year, m), months: 3 } : undefined;
}

// Collapse one typed date/period expression (including its introducer and
// delimiting comma) to an atom. A second date is a second dimension to verify.
function withTime<T>(words: readonly string[], read: (c: Cursor) => T | undefined, preps: string[]) {
  const roles: string[] = [];
  let time: T | undefined;
  for (let i = 0; i < words.length;) {
    const c = new Cursor(words, i);
    const observed = read(c);
    if (observed === undefined) { roles.push(words[i++]); continue; }
    if (time !== undefined) return;
    time = observed;
    if (roles.at(-1) === 'the') roles.pop();
    if (preps.includes(roles.at(-1) ?? '')) roles.pop();
    if (roles.at(-1) === ',') roles.pop();
    roles.push('@time');
    c.take(',', ':');
    i = c.pos;
  }
  return time === undefined ? undefined : { c: new Cursor(roles), time };
}

type Alias = readonly [phrase: string, entity: string];
const standardAliases: readonly Alias[] = [
  ['reserve bank of india', 'rbi'], ["india 's central bank", 'rbi'], ['rbi', 'rbi'],
  ['monetary policy committee', 'rbi'], ['mpc', 'rbi'],
  ['infosys limited', 'infosys'], ['infosys ltd .', 'infosys'], ['infosys ltd', 'infosys'],
  ['infosys', 'infosys'], ['infy', 'infosys'],
];

function entityAliases(entities: readonly string[] = []): Alias[] {
  const aliases = new Map(standardAliases);
  for (const entity of entities) {
    const phrase = lex(entity).join(' ');
    if (phrase && !aliases.has(phrase)) aliases.set(phrase, entity);
  }
  return [...aliases].sort(([a], [b]) => b.length - a.length);
}

function entity(c: Cursor, aliases: readonly Alias[]): string | undefined {
  const start = c.pos;
  c.take('the');
  for (const [phrase, key] of aliases) {
    if (!c.take(phrase)) continue;
    if (key === 'rbi') {
      c.take('( mpc )');
      c.take("'s");
      if (c.take('monetary policy committee', 'mpc')) c.take('( mpc )');
    }
    c.take("'s");
    return key;
  }
  c.pos = start;
}

function rateMetric(c: Cursor): RateMetric | undefined {
  const start = c.pos;
  c.take('the', 'its');
  c.take('benchmark');
  if (c.take('reverse repo rate', 'reverse repo')) return 'reverse-repo-rate';
  if (c.take('bank rate')) return 'bank-rate';
  if (c.take('policy repo rate', 'policy repo', 'repo rate', 'repo')) return 'repo-rate';
  c.pos = start;
}

// Numbers are parsed separately from their roles. In particular "%", pp, bps,
// lakh and crore are not interchangeable even when the printed digits match.
function magnitude(c: Cursor): number | undefined {
  if (c.take('half a', 'half')) return 0.5;
  if (c.take('six')) return 6;
  const raw = c.word;
  if (!/^(?:\d{1,11}|\d{1,3}(?:,\d{3}){1,2}|\d{1,2}(?:,\d{2}){1,3},\d{3})(?:\.\d{1,6})?$/.test(raw)) return;
  const digits = raw.replaceAll(',', '');
  if (!Number.isSafeInteger(Number(digits.replace('.', '')))) return;
  c.pos++;
  return Number(digits);
}

function delta(c: Cursor): number | undefined {
  const start = c.pos;
  const n = magnitude(c);
  if (n === undefined) return;
  c.take('-');
  if (c.take('basis points', 'basis point', 'basis - point', 'basis - points', 'bps', 'bp')) return n;
  if (c.take('percentage points', 'percentage point', 'percentage - point', 'percentage - points', 'pp')) return n * 100;
  c.pos = start;
}

type Level = { pct: number; explicitUnit: boolean };
function level(c: Cursor): Level | undefined {
  const pct = magnitude(c);
  return pct === undefined ? undefined : { pct, explicitUnit: c.take('%', 'percent', 'per cent') };
}

function money(c: Cursor): number | undefined {
  if (!c.take('inr', '₹', 'rs .', 'rs', 'rupees')) return;
  const amount = magnitude(c);
  if (amount === undefined) return;
  if (c.take('crore', 'crores', 'cr')) return amount;
  if (c.take('lakh', 'lakhs')) return Number(`${amount}e-2`);
}

function nounDirection(c: Cursor): Direction | undefined {
  if (c.take('increase', 'hike', 'rise')) return 1;
  if (c.take('cut', 'decrease', 'reduction')) return -1;
}

function verbDirection(c: Cursor): Direction | undefined {
  c.take('has been', 'had been', 'was', 'has', 'had', 'is');
  if (c.take('voted to', 'decided to', 'agreed to', 'opted to')) {
    if (c.take('raise', 'hike', 'lift', 'increase')) return 1;
    if (c.take('reduce', 'lower', 'cut', 'decrease')) return -1;
    if (c.take('move', 'change')) return 0;
    return;
  }
  if (c.take('raised', 'raises', 'increased', 'increases', 'hiked', 'hikes', 'lifted', 'lifts', 'rose', 'climbed', 'up')) return 1;
  if (c.take('cut', 'cuts', 'lowered', 'lowers', 'reduced', 'reduces', 'decreased', 'fell', 'down')) return -1;
  if (c.take('moved', 'moves', 'changed', 'went', 'took', 'brought')) return 0;
}

type Measures = { from?: Level; to?: Level; deltaBps?: number; direction?: Direction };
function arrow(c: Cursor, m: Measures): boolean {
  const start = c.pos;
  const from = level(c);
  if (from && c.take('→', '->')) {
    const to = level(c);
    if (to && !m.from && !m.to) {
      m.from = from;
      m.to = to;
      return true;
    }
  }
  c.pos = start;
  return false;
}

function readMeasures(c: Cursor, m: Measures) {
  // Each preposition binds to exactly one measured quantity: "by 5%" cannot
  // be reinterpreted as 5 percentage points, nor a prior level as the result.
  while (!c.done) {
    c.time();
    if (c.done) break;
    const start = c.pos;
    c.take(',');
    if (c.take('from')) {
      if (m.from || !(m.from = level(c))) return false;
    } else if (c.take('to', 'at', 'now at', 'now', 'bringing it to', 'taking it to')) {
      if (m.to || !(m.to = level(c))) return false;
    } else if (!arrow(c, m)) {
      c.take('by');
      const change = delta(c);
      if (change === undefined) { c.pos = start; break; }
      if (m.deltaBps !== undefined) return false;
      m.deltaBps = change;
    }
  }
  return true;
}

function rate(words: readonly string[], context: ExtractionContext, aliases: readonly Alias[]): RateCandidate | undefined {
  const framed = withTime(words, c => calendarDay(c, context.referenceDay), ['on']);
  if (!framed) return;
  const { c, time: date } = framed;
  c.time();
  let issuer = entity(c, aliases);
  c.time();
  if (issuer) c.take('decision');
  const subjectMetric = rateMetric(c);
  c.time();
  const passive = c.word === 'was' || c.word === 'is' || c.word === 'has' && c.words[c.pos + 1] === 'been';
  const m: Measures = {};
  let metric = subjectMetric;
  if (issuer && metric && c.take(':')) {
    if (!arrow(c, m)) return;
    m.direction = 0;
  } else if (issuer && c.take('announced', 'approved', 'voted for')) {
    c.take('a', 'an');
    m.deltaBps = delta(c);
    m.direction = nounDirection(c);
    if (m.direction === undefined || !c.take('in', 'to', 'of')) return;
  } else {
    m.direction = verbDirection(c);
    if (m.direction === undefined) return;
  }
  c.time();
  metric ??= rateMetric(c);
  if (!metric) return;
  if (!readMeasures(c, m)) return;
  if (!issuer && passive && c.take('by')) issuer = entity(c, aliases);
  c.time();
  if (!issuer || !c.done || !m.to || (!m.from && m.deltaBps === undefined)) return;
  if (!m.to.explicitUnit && !m.from?.explicitUnit) return;
  if (m.direction === 0 && !m.from) return;
  return {
    kind: 'rate', entity: issuer, metric, date, direction: m.direction, toPct: m.to.pct,
    ...(m.from ? { fromPct: m.from.pct } : {}), ...(m.deltaBps !== undefined ? { deltaBps: m.deltaBps } : {}),
  };
}

function filingMetric(c: Cursor): Pick<FilingCandidate, 'scope' | 'metric'> | undefined {
  c.take('the', 'its');
  let scope: Scope | undefined;
  if (c.take('consolidated', 'group')) scope = 'consolidated';
  else if (c.take('standalone')) scope = 'standalone';
  let metric: FilingMetric;
  if (c.take('revenue from operations', 'operating revenue')) metric = 'operating-revenue';
  else if (c.take('profit for the period', 'net profit', 'profit after tax')) metric = 'net-profit';
  else if (c.take('total expenses')) metric = 'total-expenses';
  else return;
  return { scope, metric };
}

function filing(words: readonly string[], context: ExtractionContext, aliases: readonly Alias[]): FilingCandidate | undefined {
  const framed = withTime(words, c => reportingPeriod(c, context.referenceDay), ['for', 'in', 'during']);
  if (!framed) return;
  const { c, time: period } = framed;
  c.time();
  const issuer = entity(c, aliases);
  if (!issuer) return;
  // FY27 shorthand requires the issuer's fiscal calendar. The September Q2 /
  // March year-end convention is known for Infosys, not for arbitrary issuers.
  if (issuer !== 'infosys' && words.includes('fy')) return;
  c.time();
  const reporting = c.take('reported', 'recorded', 'posted', 'earned');
  c.time();
  let measurement: ReturnType<typeof filingMetric>;
  let amountCrore: number | undefined;
  if (reporting && ['inr', '₹', 'rs', 'rupees'].includes(c.word)) {
    amountCrore = money(c);
    if (!c.take('in', 'of')) return;
    measurement = filingMetric(c);
  } else {
    measurement = filingMetric(c);
    c.time();
    if (!c.take('was', 'of', 'at', 'stood at', 'came to', 'totalled', 'totaled', 'reached', ':')) return;
    amountCrore = money(c);
  }
  c.time();
  if (!c.done || !measurement || amountCrore === undefined) return;
  return { kind: 'filing', entity: issuer, ...period, ...measurement, amountCrore };
}

/** A candidate is an untrusted, fully consumed assertion, never an admitted event. */
export function extractCandidate(text: string, context: ExtractionContext): Candidate | null {
  if (text.length > 8000 || !dayIsValid(context.referenceDay) || /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) return null;
  const words = lex(text);
  if (['.', '!'].includes(words.at(-1) ?? '')) words.pop();
  const heading = new Cursor(words);
  if (heading.take('breaking news !', 'breaking !', 'breaking news :', 'breaking :')) words.splice(0, heading.pos);
  const aliases = entityAliases(context.entities);
  return rate(words, context, aliases) ?? filing(words, context, aliases) ?? null;
}

function identity(fact: TrustedRelease['fact']): string {
  const period = fact.kind === 'rate' ? [fact.date] : [fact.scope, fact.periodEnd, fact.months];
  return JSON.stringify([fact.kind, fact.entity, fact.metric, ...period]);
}

function sameSubject(c: Candidate, f: TrustedRelease['fact']): boolean {
  if (c.entity !== f.entity || c.metric !== f.metric) return false;
  if (c.kind === 'rate') return f.kind === 'rate' && c.date === f.date;
  return f.kind === 'filing' && c.periodEnd === f.periodEnd && c.months === f.months && (!c.scope || c.scope === f.scope);
}

function matchesSource(source: string, release: TrustedRelease) {
  return source === release.id || source === release.url || source === release.url.split('#')[0];
}

function unverified(reason: string): Verdict {
  return { status: 'unverified', reason, evidenceIds: [] };
}

// Quantities have at most six decimal places in their printed unit. Compare
// exact scaled integers; round only machine noise from a unit conversion.
function millionths(value: number): number | undefined {
  const scaled = value * 1e6;
  const integer = Math.round(scaled);
  if (!Number.isSafeInteger(integer)) return;
  if (Math.abs(scaled - integer) <= Math.min(0.25, 4 * Number.EPSILON * Math.max(1, Math.abs(scaled)))) return integer;
}

function agrees(c: Candidate, fact: TrustedRelease['fact']): boolean {
  if (c.kind === 'filing') return fact.kind === 'filing' && c.amountCrore === fact.amountCrore;
  if (fact.kind !== 'rate') return false;
  const from = millionths(fact.fromPct);
  const to = millionths(fact.toPct);
  if (from === undefined || to === undefined || from === to) return false;
  const move = to - from;
  return millionths(c.toPct) === to
    && (c.fromPct === undefined || millionths(c.fromPct) === from)
    && (!c.direction || c.direction === Math.sign(move))
    && (c.deltaBps === undefined || millionths(c.deltaBps) === Math.abs(move) * 100);
}

function amounts(fact: TrustedRelease['fact']) {
  return fact.kind === 'rate' ? [millionths(fact.fromPct), millionths(fact.toPct)] : [fact.amountCrore];
}

function conflict(release: TrustedRelease, claim: Candidate): string {
  const fact = release.fact;
  if (fact.kind === 'rate') {
    const pct = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
    return `The dated ${fact.metric.replaceAll('-', ' ')} decision records a move from ${pct.format(fact.fromPct)}% to ${pct.format(fact.toPct)}%.`;
  }
  const amount = fact.amountCrore.toLocaleString('en-IN', { maximumFractionDigits: 8 });
  const matches = claim.kind === 'filing' ? release.relatedCells?.filter(c => c.amountCrore === claim.amountCrore) : [];
  const detail = matches?.length === 1 ? ` The supplied amount matches ${matches[0].label}.` : '';
  return `The ${fact.scope} ${fact.months}-month filing column reports ₹${amount} crore.${detail}`;
}

/**
 * sources is populated only by the server's authorized document reader. A cited
 * source restricts evidence; it cannot establish the date, value or event ID.
 * null delegates unparsed text (including literal source excerpts) to another
 * whole-claim handler. No candidate or mismatch mutates the store or accepted.
 */
export function verifyStructured(item: FeedItem, asOf: string, accepted: readonly string[], sources: readonly TrustedRelease[]): Verdict | null {
  const source = item.source?.trim();
  const cutoff = item.date?.trim() || asOf;
  if (!dayIsValid(asOf) || !dayIsValid(cutoff) || cutoff > asOf) return unverified('The review and submission need valid dates on or before the review day.');
  const visible = sources.filter(release => {
    const date = release.fact.kind === 'rate' ? release.fact.date : release.fact.periodEnd;
    return dayIsValid(release.published) && dayIsValid(date) && date <= release.published && release.published <= cutoff;
  });
  const claim = extractCandidate(item.text, { referenceDay: cutoff, entities: [...new Set(visible.map(r => r.fact.entity))] });
  if (!claim) return null;
  const subject = visible.filter(r => sameSubject(claim, r.fact));
  const cited = source ? subject.filter(r => matchesSource(source, r)) : subject;
  if (!cited.length) return unverified('No independent release supports this entity, metric and period at the supplied reference and date.');
  if (claim.kind === 'filing' && !claim.scope && !source) return unverified('The filing needs a reporting scope or a specific statement identifying it.');
  const key = identity(cited[0].fact);
  if (cited.some(r => identity(r.fact) !== key)) return unverified('The reference does not identify a unique reporting scope.');

  // Check conflicts across independent receipts even when one document is cited.
  // Group by economic identity, not document titles, publication dates or numbers.
  const group = subject.filter(r => identity(r.fact) === key);
  const values = amounts(group[0].fact);
  if (!values.every(Number.isFinite) || group.some(r => amounts(r.fact).some((v, i) => v !== values[i]))) {
    return unverified('The independent records disagree or lack a usable measurement for this observation.');
  }
  const ids = new Set(group.map(r => r.eventId));
  if (visible.some(r => ids.has(r.eventId) && identity(r.fact) !== key)) {
    return unverified('The independent registry assigns one event identifier to different observations.');
  }
  const evidenceIds = [...new Set(cited.map(r => r.id))].sort();
  if (!agrees(claim, cited[0].fact)) return { status: 'contradicted', reason: conflict(cited[0], claim), evidenceIds };
  const previous = accepted.find(id => ids.has(id));
  // Prefer the first published registry ID even if a later account supplied its
  // own ID. Subsequent receipts with a different document ID still count once.
  const eventId = previous ?? [...group].sort((a, b) => a.published.localeCompare(b.published) || a.eventId.localeCompare(b.eventId))[0].eventId;
  if (previous && claim.kind === 'rate') {
    return { status: 'duplicate/stale', reason: 'The same dated policy decision is already included.', evidenceIds, eventId };
  }
  return { status: 'corroborated', reason: previous ? 'The filing confirms the observation already included.' : 'The dated measurement and its dimensions agree with the independent release.', eventId, evidenceIds };
}
