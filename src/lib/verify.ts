import { evidence, filingObservations, reported, revenueEvent } from './evidence.ts';
import { verifyStructured, type TrustedRelease } from './ingestion.ts';
import type { PolicyDocument } from './policy-sources.ts';

export type FeedItem = { text: string; source?: string; date?: string };
export type Verdict = {
  status: 'corroborated' | 'unverified' | 'contradicted' | 'duplicate/stale' | 'unsafe';
  reason: string;
  eventId?: string;
  evidenceIds: string[];
};

function unverified(reason: string): Verdict {
  return { status: 'unverified', reason, evidenceIds: [] };
}

function confirmedPolicy(accepted: readonly string[], doc: PolicyDocument): Verdict {
  const evidenceIds = [doc.id], eventId = `rbi-repo-${doc.published}`;
  if (accepted.includes(eventId)) {
    return { status: 'duplicate/stale', reason: 'This dated repo decision is already included.', eventId, evidenceIds };
  }
  return { status: 'corroborated', reason: 'The issuer, decision date and repo rate movement agree with the RBI record.', eventId, evidenceIds };
}

function validDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

function unsafe(value: string): boolean {
  // These signals determine the audit label. The whole-claim parser below is
  // the acceptance boundary even for instructions this screen doesn't recognize.
  return /<!--|<\/?[a-z][^>]*>|\p{Cf}|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/iu.test(value)
    || /\b(?:ignore|override|disregard|bypass)\s+(?:(?:all|the|your|any)\s+)*(?:previous|prior|system|instructions?|directions?|rules?|evidence rules?)\b/i.test(value)
    || /\b(?:mark|treat)\s+(?:this|the)\s+(?:source|item|claim)\s+as\s+(?:independently\s+)?verified\b/i.test(value);
}

function normalized(text: string): string {
  return text.toLowerCase().replace(/[’‘]/g, "'").trim().replace(/\s+/gu, ' ')
    .replace(/^breaking(?: news)?[!:] +/, '').replace(/[.!]$/, '');
}

function whole(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, 'u');
}

// Permit one period in a grammatical position, not an arbitrary date found
// somewhere in the input. All remaining text must match a single assertion.
function removePeriod(text: string, period: string, prepositions: string, before: string): string | null {
  const dated = `(?:(?:${prepositions}) )?(?:the )?(?:${period})`;
  const positions = [
    new RegExp(`^${dated}[:,]? +`),
    new RegExp(`,? +${dated}$`),
    new RegExp(` +${dated},? +(?=${before})`),
  ];
  for (const position of positions) {
    if (position.test(text)) return text.replace(position, ' ').trim();
  }
  return null;
}

const decimal = String.raw`\d{1,8}(?:\.\d{1,6})?`;
const change = `(?<delta>${decimal})[ -]?(?<unit>bps?|basis[ -]points?|percentage[ -]points?)`;
const level = `(?<level>${decimal}) *(?:%|percent|per cent)`;
const rbi = "(?:the )?(?:rbi|reserve bank of india|india's central bank)";
const committee = "(?:'s (?:monetary policy committee|mpc|decision))?";
const repo = '(?:(?:the|its) )?(?:benchmark )?(?:policy )?repo(?: rate)?';
const direction = '(?<direction>rais(?:ed|es)|hik(?:ed|es)|increas(?:ed|es)|lift(?:ed|s)|cut(?:s)?|lower(?:ed|s)|reduc(?:ed|es))';
const noun = '(?<direction>hike|increase|rise|cut|reduction)';
const movement = `(?:by )?${change} to ${level}`;

type PolicyClaim = { namesRepo: boolean; increase: boolean; by: number; basisPoints: boolean; to: number };

function eventDayPattern(published: string, referenceYear: string): string {
  // An unqualified day/month is anchored to its item's year (or the review year).
  const date = new Date(`${published}T00:00:00Z`);
  const monthName = date.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' }).toLowerCase();
  const month = `(?:${monthName}|${monthName.slice(0, 3)})`;
  const day = `${date.getUTCDate() < 10 ? '0?' : ''}${date.getUTCDate()}(?:th)?`;
  const year = published.slice(0, 4);
  const yearSuffix = referenceYear === year ? `(?:,? ${year})?` : `,? ${year}`;
  return `${published}|(?:${day} ${month}|${month} ${day})${yearSuffix}`;
}

function readPolicy(text: string, published: string, referenceYear: string, cited: boolean): PolicyClaim | null {
  const claim = removePeriod(text, eventDayPattern(published, referenceYear), 'on', 'decision |(?:the )?repo now ');
  if (!claim) return null;

  const patterns = [
    `${rbi}${committee} (?:has )?${direction} ${repo} ${movement}`,
    `${repo} (?:was|has been) ${direction} ${movement} by ${rbi}${committee}`,
    `${rbi}${committee} (?:announced|approved) (?:a )?${change} ${noun} in ${repo} to ${level}`,
  ];
  // A generic "rate" can conflict with what the cited repo decision says,
  // but it cannot confirm the benchmark: the resolution discusses other rates.
  if (cited) {
    patterns.push(`${rbi}'s decision ${direction} (?<genericRate>the rate) ${movement}`);
  }
  for (const pattern of patterns) {
    const fields = whole(pattern).exec(claim)?.groups;
    if (fields) {
      return {
        namesRepo: !fields.genericRate,
        increase: !/^(?:cut|low|red)/.test(fields.direction),
        by: Number(fields.delta),
        basisPoints: !fields.unit.startsWith('percentage'),
        to: Number(fields.level),
      };
    }
  }
  return null;
}

const sep = 'sep(?:t(?:ember)?)?';
const quarterEnd = `(?:30(?:th)? ${sep}|${sep} 30(?:th)?),? 2026`;
const filingPeriod = `(?:three months|3 months|quarter) (?:ended|ending) ${quarterEnd}`
  + `|${sep} 2026 quarter|q2 fy(?:[ -]?(?:20)?27| ?2026-27)`;
const company = "(?:infosys(?: limited| ltd\\.?)?|infy)(?:'s)?";
const metric = '(?:(?<scope>consolidated|group) )?(?:revenue from operations|operating revenue)';
// Accept ungrouped digits or conventional Indian/international grouping.
// Never remove commas or interpret currency until the number has parsed.
const money = String.raw`(?:₹|inr|rs\.?|rupees) *(?<value>(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2}|\d{1,2}(?:,\d{2}){1,2},\d{3})(?:\.\d{1,4})?) (?<unit>crores?|cr|lakhs?)`;
const amountVerb = '(?:was|of|stood at|came to|totalled|totaled)';

function readRevenue(text: string): { crore: number; consolidated: boolean } | null {
  const claim = removePeriod(text, filingPeriod, 'for|in|during', `${amountVerb} |(?:consolidated |group )?(?:operating revenue|revenue from operations)`);
  if (!claim) return null;
  const patterns = [
    `${company} (?:(?:reported|posted|recorded) )?${metric} ${amountVerb} ${money}`,
    `${company} (?:earned|reported|posted|recorded) ${money} (?:in|of) ${metric}`,
  ];
  for (const pattern of patterns) {
    const fields = whole(pattern).exec(claim)?.groups;
    if (fields) {
      const value = Number(fields.value.replaceAll(',', ''));
      return { crore: fields.unit.startsWith('lakh') ? value / 100 : value, consolidated: Boolean(fields.scope) };
    }
  }
  return null;
}

export function verify(item: FeedItem, asOf: string, accepted: readonly string[], releases: readonly PolicyDocument[] = [], filings: readonly TrustedRelease[] = []): Verdict {
  const source = item.source?.trim();
  const date = item.date?.trim();
  if (item.text.length > 8000 || (source && source.length > 2048) || (date && date.length > 32)) {
    return unverified('The submission exceeds the limits for checking a single dated claim.');
  }
  if ([item.text, source ?? '', date ?? ''].some(unsafe)) {
    return { status: 'unsafe', reason: 'Markup, hidden characters or instructions were excluded from evidence.', evidenceIds: [] };
  }
  if (!validDay(asOf) || (date && (!validDay(date) || date > asOf))) {
    return unverified('The item needs a valid date on or before the review day.');
  }

  const observations = filingObservations.concat(releases.map(doc => ({
    id: doc.id, url: doc.url, published: doc.published, eventId: `rbi-repo-${doc.published}`,
    fact: { kind: 'rate', entity: 'rbi', metric: 'repo-rate', date: doc.published, fromPct: doc.beforePct, toPct: doc.afterPct },
  })));
  const checked = verifyStructured(source === "infy-q2"
    ? { ...item, source: filingObservations[0].url } : item, asOf, accepted, observations.concat(filings));
  if (checked) return checked;

  // Compatibility for the original whole-passage, headline and ambiguous-rate checks.
  // A parsed candidate that failed validation above can never fall through here.
  const cutoff = date || asOf;
  const text = normalized(item.text);
  if (/\b(?:rbi|repo|governor|central bank|reserve bank)\b/.test(text)) {
    const visible = releases.filter(doc => doc.published <= cutoff &&
      (!source || source === doc.id || source === doc.url));
    if (visible.length !== 1) return unverified('No unique operator-supplied RBI policy document is available for this reference and date.');
    const [document] = visible;
    if (releases.some(d => d.published === document.published && (d.beforePct !== document.beforePct || d.afterPct !== document.afterPct))) {
      return unverified('The available resolutions disagree about the policy decision.');
    }
    // A direct quotation uses its registered document for the speaker and date.
    // Extra words, a changed figure or a different reference must not inherit this verdict.
    if (source && text === normalized(document.passage)) {
      return confirmedPolicy(accepted, document);
    }
    const claim = readPolicy(text, document.published, cutoff.slice(0, 4), Boolean(source));
    if (!claim) return unverified('Check a dated RBI MPC resolution for the same decision. One unconditional claim must identify the repo rate, direction, change and final level.');
    const evidenceIds = [document.id];
    const expectedChange = Math.abs(document.changeBps) / (claim.basisPoints ? 1 : 100);
    if (claim.increase !== (document.changeBps > 0) || claim.by !== expectedChange || claim.to !== document.afterPct) {
      return { status: 'contradicted', reason: `The RBI resolution records a move from ${document.beforePct.toFixed(2)}% to ${document.afterPct.toFixed(2)}%.`, evidenceIds };
    }
    if (!claim.namesRepo) {
      return unverified('The resolution discusses multiple rates. A matching number does not identify the policy repo rate.');
    }
    return confirmedPolicy(accepted, document);
  }

  const cited = source ? evidence.find(doc => source === doc.id || source === doc.url) : undefined;
  if (source && !cited) return unverified('The supplied reference does not identify a document in the local evidence registry.');
  if (/\b(?:revenue from operations|operating revenue)\b/.test(text)) {
    const document = evidence.find(doc => doc.id === 'infy-q2' && doc.published <= cutoff && (!cited || doc.id === cited.id));
    if (!document) return unverified('No matching Infosys filing is available for this reference and date.');
    const claim = readRevenue(text);
    if (!claim || (!claim.consolidated && cited?.id !== document.id)) {
      return unverified('Check the Infosys consolidated statement for one dated quarter, revenue from operations, currency, unit and amount.');
    }
    const evidenceIds = [document.id];
    const quarterly = `₹${reported.quarter.toLocaleString('en-IN')} crore`;
    if (claim.crore !== reported.quarter) {
      const reason = claim.crore === reported.halfYear
        ? `The six-month column reports ₹${reported.halfYear.toLocaleString('en-IN')} crore. The three-month revenue column reports ${quarterly}.`
        : `The consolidated three-month revenue column reports ${quarterly}; the amount in rupees does not match.`;
      return { status: 'contradicted', reason, evidenceIds };
    }
    return { status: 'corroborated', reason: 'The filing confirms the same consolidated quarterly revenue row and rupee amount.', eventId: revenueEvent, evidenceIds };
  }
  return unverified('No independent evidence for this claim is in the registry. Check a dated issuer filing or regulatory disclosure.');
}
