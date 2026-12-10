import { extractCandidate, type Candidate } from './ingestion.ts';

export type Amount = number | [number, number];
export type Period = { periodEnd: string; months: number | null };
export type Move = 'up' | 'down' | 'flat' | 'narrower' | 'wider' | 'changed';
export type Assertion = {
  entity: string; metric: string; scope?: string; basis: string; unit: string;
  period?: Period; release?: string; priorRelease?: string; value?: Amount;
  previous?: Amount; move?: Move; rate?: Extract<Candidate, { kind: 'rate' }>;
  attribution?: 'ministry-of-finance'; revision?: 'amendment' | 'withdrawal'; standard?: 'ind-as'; implicitBasis?: boolean;
  decimalPlaces?: number; marginOperands?: [number, number];
};

export const normalize = (text: string) => text.normalize('NFC').toLowerCase().replace(/[’‘]/g, "'")
  .replace(/[‐‑–—−]/g, '-').replace(/\s+/gu, ' ').trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const companyAliases: Record<string, string[]> = {
  infosys: ['infosys limited and subsidiaries', 'infosys limited', 'infosys ltd.', 'infosys ltd', 'infosys', 'infy'],
  rbi: ['reserve bank of india', "india's central bank", 'monetary policy committee', 'rbi', 'mpc'],
  ecb: ['european central bank', 'ecb'],
};
export function issuerKey(entity: string) {
  const name = normalize(entity);
  return Object.keys(companyAliases).find(key => companyAliases[key].includes(name)) ?? name;
}
function issuer(text: string, entities: readonly string[]) {
  const names = [...new Set([...entities.map(normalize), ...Object.values(companyAliases).flat()].filter(Boolean))].sort((a, b) => b.length - a.length);
  const found = new RegExp(`\\b(${names.map(escape).join('|')})(?:'s|')?(?=\\W|$)`, 'u').exec(text);
  if (!found) return;
  return { entity: issuerKey(found[1]), rest: text.slice(0, found.index) + '@issuer' + text.slice(found.index + found[0].length) };
}

const monthNames = 'january february march april may june july august september october november december'.split(' ');
const monthPattern = monthNames.map(m => m === 'september' ? 'sep(?:t(?:ember)?)?' : `${m.slice(0, 3)}(?:${m.slice(3)})?`).join('|');
const mon = `(?:${monthPattern})\\.?`;
const monthNum = (s: string) => monthNames.findIndex(m => m.startsWith(s.slice(0, 3))) + 1;
const pad = (n: number) => String(n).padStart(2, '0');
const endOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
export function validDay(s: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const n = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === s;
}
const lengths = '(quarter|three months|3 months|half[- ]year|six months|6 months|nine months|9 months|full[- ]year|year|twelve months|12 months)';
function duration(s: string) {
  if (/quarter|three|^3/.test(s)) return 3;
  if (/half|six|^6/.test(s)) return 6;
  return /nine|^9/.test(s) ? 9 : 12;
}
function reportingPeriod(text: string, entity: string) {
  const terms = new RegExp(`\\b${lengths} (?:ended|ending|to|through) (?:([\\d]{4}-[\\d]{2}-[\\d]{2})|(${mon}) (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})|(\\d{1,2})(?:st|nd|rd|th)? (${mon}) (\\d{4}))\\b`);
  let m = terms.exec(text);
  if (m) {
    const day = m[2] || `${m[5] || m[8]}-${pad(monthNum(m[3] || m[7]))}-${pad(Number(m[4] || m[6]))}`;
    if (!validDay(day)) return;
    return { token: m[0], period: { periodEnd: day, months: duration(m[1]) } };
  }
  m = new RegExp(`\\b(${mon}) (\\d{4}) (quarter|half[- ]year|year)\\b`).exec(text);
  if (m) return { token: m[0], period: { periodEnd: endOfMonth(+m[2], monthNum(m[1])), months: duration(m[3]) } };
  // The typed registry doesn't supply fiscal calendars for arbitrary issuers.
  if (entity === 'rbi') {
    m = new RegExp(`\\b(?:on|as of) (?:(\\d{4}-\\d{2}-\\d{2})|(${mon}) (\\d{1,2}),? (\\d{4})|(\\d{1,2}) (${mon}) (\\d{4}))\\b`).exec(text);
    if (!m) return;
    const periodEnd = m[1] || `${m[4] || m[7]}-${pad(monthNum(m[2] || m[6]))}-${pad(Number(m[3] || m[5]))}`;
    if (validDay(periodEnd)) return { token: m[0], period: { months: null, periodEnd } };
    return;
  }
  if (entity !== 'infosys') return;
  const fy = "(?:fy\\s*[-']?\\s*|fiscal year\\s+)(20\\d{2}|\\d{2})(?:-(\\d{2}|20\\d{2}))?";
  m = new RegExp(`\\b(?:(q[1-4]|h[12])\\s*[- ]?\\s*)?${fy}(?:\\s+(q[1-4]|h[12]))?\\b`).exec(text);
  if (!m || (m[1] && m[4])) return;
  let year = +m[2] + (m[2].length === 2 ? 2000 : 0);
  if (m[3]) {
    year++;
    if (String(year).slice(-m[3].length) !== m[3]) return;
  }
  const part = m[1] || m[4];
  const month = part ? (part.startsWith('h') ? [9, 3] : [6, 9, 12, 3])[+part[1] - 1] : 3;
  return { token: m[0], period: { periodEnd: endOfMonth(year - Number(month !== 3), month), months: !part ? 12 : part[0] === 'h' ? 6 : 3 } };
}

function framing(text: string, entity: string, day: string) {
  const period = reportingPeriod(text, entity);
  let rest = text;
  if (period) rest = rest.replace(new RegExp(`\\b(?:(?:in|for|during) (?:(?:the|its) )?|the )?${escape(period.token)}(?:[:,](?= )|(?=\\W|$))`), ' @period ');
  const year = day.slice(0, 4);
  const transition = new RegExp(`\\b(?:from|between) (${mon})(?: (\\d{4}))? (?:to|and) (${mon})(?: (\\d{4}))?\\b`).exec(rest);
  let release: string | undefined, priorRelease: string | undefined;
  if (transition) {
    priorRelease = `${transition[2] || transition[4] || year}-${pad(monthNum(transition[1]))}`;
    release = `${transition[4] || transition[2] || year}-${pad(monthNum(transition[3]))}`;
    rest = rest.replace(transition[0], ' @release ');
  } else {
    const update = new RegExp(`\\b(?:in|as of|during) (?:its |the )?(${mon})(?: (\\d{4}))?(?: (?:update|release|announcement))?\\b`).exec(rest);
    if (update) {
      release = `${update[2] || year}-${pad(monthNum(update[1]))}`;
      rest = rest.replace(update[0], ' @release ');
    }
  }
  // Only consume adjuncts between complete roles. Never pull a date out of
  // a quantity ("3 for FY27 %"), basis, metric name or range.
  rest = rest.replace(/\s+/g, ' ').replace(/ +([,:])/g, '$1').trim();
  let before: string;
  do {
    before = rest;
    rest = rest.replace(/^@(?:period|release)[:,]? /, '').replace(/,? @(?:period|release)$/, '')
      .replace(/(@issuer(?:'s)?|its|the|both|reported|posted|recorded|withdrew|restated|corrected|retracted|amended) @(?:period|release)[:,]? /g, '$1 ')
      .replace(adjunctAfterMove, '$1 ')
      .replace(/ @(period|release)(?= (?:was|were|stood|came|totalled|totaled|amounted|reached|of|to|at|from)\b)/g, '');
  } while (rest !== before);
  return { rest, period: period?.period, release, priorRelease };
}

const numeric = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d{1,12})(?:\.\d{1,6})?`;
const percent = '(?:%|percent|per cent)';
function quantity(input: string): { unit: string; value: Amount; decimalPlaces?: number } | undefined {
  const s = input.trim();
  let m = new RegExp(`^(?:between )?(${numeric})\\s*(${percent})?\\s*(?:-| to | and )\\s*(${numeric})\\s*(${percent})$`).exec(s);
  const num = (v: string) => Number(v.replaceAll(',', ''));
  if (m) {
    if (s.includes(' and ') !== s.startsWith('between ') || num(m[1]) > num(m[3])) return;
    return { unit: '%', value: [num(m[1]), num(m[3])] };
  }
  m = new RegExp(`^([+-]?${numeric})\\s*${percent}$`).exec(s);
  if (m) return { unit: '%', value: num(m[1]), decimalPlaces: m[1].split('.')[1]?.length ?? 0 };
  m = new RegExp(`^(₹|inr|rs\\.?|rupees|usd|us\\$|\\$)\\s*(${numeric})\\s*(crores?|cr|lakhs?|billion|bn|million|mn)$`).exec(s);
  if (!m) return;
  const usd = /^(?:usd|us\$|\$)$/.test(m[1]);
  const value = num(m[2]);
  if (usd && /^(billion|bn|million|mn)$/.test(m[3])) return { unit: 'usd-billion', value: /^(million|mn)$/.test(m[3]) ? value / 1000 : value };
  if (!usd && /^(crore|cr|lakh)/.test(m[3])) return { unit: 'inr-crore', value: m[3].startsWith('lakh') ? value / 100 : value };
}

const movements: [Move, string][] = [
  ['up', 'raised|lifted|increased|hiked|boosted|upped|upgraded|revised upward(?:s)?'],
  ['down', 'lowered|cut|trimmed|reduced|downgraded|revised downward(?:s)?'],
  ['flat', 'maintained|kept|held|retained|reaffirmed|reiterated|left unchanged|unchanged'],
  ['narrower', 'narrowed|tightened'], ['wider', 'widened|broadened'], ['changed', 'changed|revised|updated'],
];
const adjunctAfterMove = new RegExp(`\\b(${movements.map(([, verbs]) => verbs).join('|')}) @(?:period|release)[:,]? `, 'g');
function movement(text: string) {
  for (const [move, pattern] of movements) {
    const m = new RegExp(`^(?:has |had )?(?:also )?(${pattern})\\b\\s*`).exec(text);
    if (m) return { move, rest: text.slice(m[0].length) };
  }
}
function guidancePart(text: string, shared?: Move): Omit<Assertion, 'entity'> | undefined {
  const action = movement(text);
  let rest = (action?.rest ?? text).replace(/^(?:both )?(?:its |the )?/, '');
  const scope = /^(consolidated|group|standalone)\s+/.exec(rest)?.[1];
  if (scope) rest = rest.slice(scope.length + 1);
  const noun = '(?:guidance(?: range)?|outlook|forecast|target(?: range)?|band)';
  const subject = new RegExp(`^(?:${noun} for (?:its |the )?)?(?:(constant[- ]currency|cc|reported[- ]currency|inr|usd) )?(revenue(?: growth)?|(?:operating |net )?margins?)(?: ${noun})?\\b`).exec(rest);
  if (!subject) return;
  rest = rest.slice(subject[0].length).trim();
  const revenue = subject[2].startsWith('revenue');
  if (!revenue && subject[1]) return;
  const basis = revenue ? (subject[1]?.replace(' ', '-') || 'constant-currency') : subject[2].startsWith('net') ? 'net-margin' : 'operating-margin';
  const basisSuffix = /(?:^in (constant[- ]currency|reported[- ]currency|inr|usd)\b\s*| in (constant[- ]currency|reported[- ]currency|inr|usd)$)/.exec(rest);
  if (basisSuffix) {
    if (!revenue || subject[1]) return;
    rest = rest.replace(basisSuffix[0], '').trim();
  }
  const passive = /^(?:was |were |has been |had been )/.exec(rest);
  const post = movement(passive ? rest.slice(passive[0].length) : rest);
  if (post && action) return;
  let move = action?.move ?? post?.move ?? shared;
  if (post) rest = post.rest;
  if (rest === 'unchanged' || rest.startsWith('unchanged at ')) {
    if (move && move !== 'flat') return;
    move = 'flat';
    rest = rest.slice('unchanged'.length).trim();
  }
  let value: Amount | undefined, previous: Amount | undefined;
  if (rest) {
    const q = (s: string) => { const v = quantity(s); return v?.unit === '%' && Array.isArray(v.value) ? v.value : undefined; };
    // Try the complete pair before interpreting "to" inside a range.
    const pair = /^(?:from (.+) to (.+)|to (.+) from (.+))$/.exec(rest);
    if (pair) {
      previous = q(pair[1] || pair[4]);
      value = q(pair[2] || pair[3]);
      if (!previous || !value) return;
    } else {
      const target = /^(?:to|at|of|was|is|stood at|remained at|was set at|range of|:) (.+)$/.exec(rest);
      if (!(value = q(target ? target[1] : rest))) return;
      if (rest.startsWith('remained at')) move = 'flat';
    }
  }
  if (!move && !value) return;
  return { metric: revenue ? 'revenue-guidance' : 'margin-guidance', scope: scope === 'group' ? 'consolidated' : scope,
    basis: (basisSuffix?.[1] || basisSuffix?.[2] || basis).replace(' ', '-').replace(/^cc$/, 'constant-currency'),
    implicitBasis: revenue ? !subject[1] && !basisSuffix : /^margins?$/.test(subject[2]), unit: '%', value, previous, move };
}

const metrics: [string, string, string][] = [
  ['revenue-growth', 'revenue growth|growth in (?:operating )?revenue', 'yoy'],
  ['profit-growth', '(?:net )?profit growth|growth in net profit', 'yoy'],
  ['net-margin', 'net (?:profit )?margin', 'net-margin'],
  ['operating-revenue', 'revenue from operations|operating revenue|revenue', 'reported'],
  ['net-profit', 'net profit|profit after tax|profit for the period', 'reported'],
  ['total-expenses', 'total expenses', 'reported'],
  ['large-deals', 'large[- ]deal(?:s)? (?:total contract value|tcv|wins|bookings)|total contract value of large deals|large deals', 'tcv'],
  ['ai-share', "ai(?: services?)?(?:'s)? share of (?:total )?revenue|ai revenue share", 'revenue-share'],
  ['euro-share', 'euro share of (?:total )?revenue|euro(?:[- ]denominated)? revenue share', 'revenue-share'],
  ['repo-rate', '(?:policy |benchmark )?repo rate', 'level'],
];
function measurement(text: string) {
  for (const [metric, pattern, defaultBasis] of metrics) {
    const subject = new RegExp(`^(?:the |its )?(?:(consolidated|group|standalone) )?(?:(year[- ]on[- ]year|year[- ]over[- ]year|yoy|sequential|constant[- ]currency|reported[- ]currency) )?(?:${pattern})\\b`).exec(text);
    if (!subject) continue;
    const rest = text.slice(subject[0].length).trim();
    const predicate = /^(?:(?:was|were|is|of|at|stood at|amounted to|came in at|came to|totalled|totaled|reached|worth|:)\s+)?(.+)$/.exec(rest);
    const q = predicate && quantity(predicate[1]);
    if (!q || Array.isArray(q.value)) return;
    const isGrowth = metric.endsWith('-growth');
    const explicitBasis = subject[2]?.replaceAll(' ', '-').replace(/year-(?:over|on)-year/, 'yoy');
    if (explicitBasis && !isGrowth) return;
    return { metric, ...q, scope: subject[1] === 'group' ? 'consolidated' : subject[1], basis: explicitBasis || defaultBasis,
      implicitBasis: isGrowth && (!explicitBasis || explicitBasis === 'yoy') };
  }
}

const growthForms = (() => {
  const scope = '(?:(?<scope>consolidated|group|standalone) )?';
  const currencyPrefix = '(?:(?<currency>inr|usd|constant[- ]currency) )?';
  const metric = '(?<metric>operating revenue|revenue|net profit|profit after tax|profit)';
  const comparison = '(?<comparison>year[- ]on[- ]year|year[- ]over[- ]year|yoy|sequentially)';
  const currencySuffix = '(?: in (?<suffix>inr|usd|constant[- ]currency))?';
  const amount = `(?<percent>[+-]?${numeric}\\s*${percent})`;
  const verb = '(?<verb>grew|rose|increased|climbed|fell|dropped|declined|decreased)';
  return [
    `${scope}${currencyPrefix}${metric} ${verb}(?: by)? ${amount} ${comparison}${currencySuffix}`,
    `${amount} (?:in )?${scope}${currencyPrefix}${metric} growth ${comparison}${currencySuffix}`,
    `${scope}${currencyPrefix}${metric} growth ${comparison}${currencySuffix} (?:was|of|stood at) ${amount}`,
    `${scope}${currencyPrefix}${metric} growth (?:was|of|stood at) ${amount} ${comparison}${currencySuffix}`,
  ].map(form => new RegExp(`^${form}$`));
})();

function growth(text: string) {
  const g = growthForms.find(form => form.test(text))?.exec(text)?.groups;
  if (!g || (g.currency && g.suffix) || (g.verb && /^[+-]/.test(g.percent))) return;
  const q = quantity(g.percent);
  if (!q || typeof q.value !== 'number') return;
  const currency = (g.currency || g.suffix)?.replace(' ', '-');
  return { metric: g.metric.includes('profit') ? 'profit-growth' : 'revenue-growth',
    scope: g.scope === 'group' ? 'consolidated' : g.scope, basis: g.comparison === 'sequentially' ? `${currency || 'inr'}-sequential` :
      !currency || currency === 'inr' ? 'yoy' : currency,
    implicitBasis: !currency, ...q, value: /fell|dropped|declined|decreased/.test(g.verb || '') ? -q.value : q.value };
}

function observedPart(body: string) {
  const action = /^(amended|corrected|restated|withdrew|retracted) (?:its )?/.exec(body);
  const revision = action && (/withdrew|retracted/.test(action[1]) ? 'withdrawal' as const : 'amendment' as const);
  let observable = action ? body.slice(action[0].length) : body.replace(/^(?:reported|recorded|posted|booked|registered) /, '');
  const earned = /^(?:won|secured|signed) (.+?) (?:in|worth of) (large[- ]deal wins|large deals)$/.exec(observable);
  if (earned) observable = `${earned[2]} worth ${earned[1]}`;
  const tcv = /^(.+?) in (large[- ]deal wins|large deals)(?: \((?:total contract value|tcv)\))?$/.exec(observable);
  if (tcv) observable = `${tcv[2]} worth ${tcv[1]}`;
  const moneyFirst = /^(?:earned )?(.+?) (?:in|of) (.+)$/.exec(observable);
  if (moneyFirst && quantity(moneyFirst[1])?.unit === 'inr-crore') observable = `${moneyFirst[2]} was ${moneyFirst[1]}`;
  const share = /^(?:earned|generated|derived) (.+?) of (?:its |total |its total )?revenue (?:from|in) (ai(?: services)?|euros)$/.exec(observable);
  if (share) observable = `${share[2] === 'euros' ? 'euro' : 'ai'} revenue share was ${share[1]}`;
  const pair = revision === 'amendment' && /^(.*?) from (.+) to (.+)$/.exec(observable);
  const observation = pair ? measurement(`${pair[1]} was ${pair[3]}`) : growth(observable) ?? measurement(observable);
  if (!observation) return;
  const previous = pair ? quantity(pair[2]) : undefined;
  if (pair && previous?.unit !== observation.unit) return;
  return { ...observation, revision: revision || undefined, previous: previous?.value };
}

export function parseAssertions(raw: string, day: string, entities: readonly string[]): Assertion[] {
  if (raw.length > 8000 || /[@?]/.test(raw)) return [];
  const attribution = /^(?:India['’]s |The Indian )Ministry of Finance reported that /i.exec(raw);
  const structured = extractCandidate(attribution ? raw.slice(attribution[0].length) : raw, { referenceDay: day, entities });
  if (attribution && structured?.kind !== 'rate') return [];
  if (structured?.kind === 'filing') return [{ entity: issuerKey(structured.entity), metric: structured.metric, scope: structured.scope,
    period: { months: structured.months, periodEnd: structured.periodEnd }, basis: 'reported', unit: 'inr-crore', value: structured.amountCrore }];
  if (structured?.kind === 'rate') return [{ entity: issuerKey(structured.entity), metric: structured.metric, rate: structured, attribution: attribution ? 'ministry-of-finance' : undefined,
    basis: 'level', unit: '%', period: { months: null, periodEnd: structured.date }, value: structured.toPct }];
  let clean = normalize(raw).replace(/[.!]$/, '').trim();
  const formula = new RegExp(` \\((${numeric})\\s*/\\s*(${numeric})\\s*[×*]\\s*100\\)$`).exec(clean);
  if (formula) clean = clean.slice(0, formula.index);
  const standard = / (?:\(ind[- ]as\)|under ind[- ]as)$/.test(clean) ? 'ind-as' as const : undefined;
  if (standard) clean = clean.replace(/ (?:\(ind[- ]as\)|under ind[- ]as)$/, '');
  const named = issuer(clean, entities);
  if (!named) return [];
  const { rest, period, release, priorRelease } = framing(named.rest, named.entity, day);
  const context = { entity: named.entity, period, release, priorRelease, standard };
  const revenueShare = /^(euro[- ]denominated|ai(?: services?)?) revenue (?:accounted for|represented|made up) (.+?) of @issuer (?:total |overall )?revenue$/.exec(rest);
  if (revenueShare && !formula) {
    const amount = quantity(revenueShare[2]);
    if (amount?.unit === '%' && typeof amount.value === 'number') return [{ ...context, ...amount, basis: 'revenue-share',
      metric: revenueShare[1].startsWith('euro') ? 'euro-share' : 'ai-share' }];
    return [];
  }
  const active = /^(?:the )?@issuer[:,]? (.+)$/.exec(rest);
  if (!active) return [];
  const body = active[1];
  if (formula) {
    const margin = observedPart(body);
    if (margin?.metric !== 'net-margin' || margin.revision) return [];
    return [{ ...context, ...margin, marginOperands: [Number(formula[1].replaceAll(',', '')), Number(formula[2].replaceAll(',', ''))] }];
  }
  if (/\b(?:guidance|outlook|forecast|target)\b/.test(body)) {
    // Coordinated passive subjects share the final predicate ("revenue
    // guidance and margin guidance were both raised").
    const passive = /^(.*?) and (.*?) (?:were|have been|had been) (?:both )?(.+)$/.exec(body);
    if (passive) {
      const verb = movement(passive[3]);
      if (verb && !verb.rest) {
        const first = guidancePart(passive[1], verb.move), second = guidancePart(passive[2], verb.move);
        if (first && second && first.metric !== second.metric && first.move === verb.move && second.move === verb.move)
          return [{ ...context, ...first }, { ...context, ...second }];
      }
    }
    for (const conjunction of body.matchAll(/,? (?:and|but|while|and also|as well as) /g)) {
      const left = guidancePart(body.slice(0, conjunction.index));
      const right = left && guidancePart(body.slice(conjunction.index + conjunction[0].length), left.move);
      if (left && right && left.metric !== right.metric) return [{ ...context, ...left }, { ...context, ...right }];
    }
    const single = guidancePart(body);
    return single ? [{ ...context, ...single }] : [];
  }
  // One issuer/period can govern several measurements. An unknown modifier
  // on any conjunct prevents this shared-frame interpretation.
  const parts = body.split(/,? (?:and|but|while) /);
  const observations = parts.map(observedPart);
  return observations.every(o => o !== undefined) ? observations.map(o => ({ ...context, ...o })) : [];
}
