import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractCandidate, verifyStructured, type TrustedRelease } from '../src/lib/ingestion.ts';

// Artificial release register and grammatical variations for unit tests only.
const day = '2031-12-04';
const review = '2031-12-09';
const resolution = {
  id: 'minutes', url: 'https://registry.invalid/minutes', published: day, eventId: 'vote-1',
  fact: { kind: 'rate', entity: 'rbi', metric: 'repo-rate', date: day, fromPct: 5.5, toPct: 6 },
} as const satisfies TrustedRelease;
const account = {
  ...resolution, id: 'later-account', url: 'https://registry.invalid/later-account',
  published: '2031-12-07', eventId: 'other-catalogue-id',
} as const;
const quarterly = {
  id: 'statement', url: 'https://registry.invalid/statement#p3', published: '2031-10-31', eventId: 'quarter-row',
  fact: { kind: 'filing', entity: 'infosys', metric: 'operating-revenue', scope: 'consolidated', periodEnd: '2031-09-30', months: 3, amountCrore: 12345 },
} as const satisfies TrustedRelease;
const voted = 'On Dec 4, the MPC voted to raise the policy repo rate by 50 basis points, taking it to 6.00%.';
const endpoints = 'The RBI moved its repo rate from 5.50% to 6.00% on Dec. 4, 2031.';
const filing = 'For the three months ended September 30, 2031, Infosys recorded consolidated operating revenue of ₹12,345 crore.';
const extract = (text: string) => extractCandidate(text, { referenceDay: review });
const verify = (text: string, sources: readonly TrustedRelease[] = [resolution, quarterly], accepted: readonly string[] = [], source?: string) =>
  verifyStructured({ text, source }, review, accepted, sources);

test('extracts typed movement and endpoint relations without borrowing numbers or dates from evidence', () => {
  assert.deepEqual(extract(voted), { kind: 'rate', entity: 'rbi', metric: 'repo-rate', date: day, direction: 1, deltaBps: 50, toPct: 6 });
  assert.deepEqual(extract(endpoints), { kind: 'rate', entity: 'rbi', metric: 'repo-rate', date: day, direction: 0, fromPct: 5.5, toPct: 6 });
  for (const text of [
    voted, endpoints,
    'On 4th December 2031 the Reserve Bank of India lifted its benchmark repo rate by half a percentage point to 6 per cent.',
    'The repo rate was raised by 50 bps to 6% by the RBI on 2031-12-04.',
    "RBI's Monetary Policy Committee (MPC) moved the policy repo rate to 6 percent from 5.50 on December 4th.",
    'December 4: the MPC approved a 50-basis-point hike in the repo rate to six percent.',
    'RBI on Dec 4 increased its repo rate from 5.50% to 6%, by 50 bp.',
    'RBI repo rate: 5.50 → 6.00% on Dec 4.',
  ]) {
    assert.equal(verify(text)?.eventId, resolution.eventId, text);
  }
});

test('day normalization checks the calendar and anchors just the missing year', () => {
  assert.equal(extractCandidate(voted, { referenceDay: '2025-12-09' })?.kind, 'rate');
  assert.equal(verifyStructured({ text: voted }, '2032-01-01', [], [resolution])?.status, 'unverified');
  assert.equal(verifyStructured({ text: voted, date: review }, '2032-01-01', [], [resolution])?.status, 'corroborated');
  assert.equal(extract(voted.replace('Dec 4', 'Feb 30')), null);
  assert.equal(extract(voted.replace('Dec 4', '2026-02-29')), null);
  assert.equal(extract(voted.replace('Dec 4', '4rd Dec')), null);
  assert.equal(verify(voted.replace('Dec 4', 'Dec 9'))?.status, 'unverified');
  assert.equal(verifyStructured({ text: voted, date: '2031-12-03' }, day, [], [resolution])?.status, 'unverified');
  assert.equal(verifyStructured({ text: voted, date: review }, day, [], [resolution])?.status, 'unverified');
});

test('matches every asserted endpoint, direction and dimensional change before checking for duplicates', () => {
  for (const text of [
    voted.replace('raise', 'cut'),
    voted.replace('basis points', 'percentage points'),
    voted.replace('6.00%', '6.25%'),
    endpoints.replace('5.50%', '5.25%'),
    endpoints.replace('5.50% to 6.00%', '6.00% to 5.50%'),
    endpoints.replace('6.00% on', '6.00% by 25 bps on'),
  ]) {
    const checked = verify(text, [resolution], [resolution.eventId]);
    assert.equal(checked?.status, 'contradicted', text);
    assert.equal(checked.eventId, undefined);
    assert.deepEqual(checked.evidenceIds, [resolution.id]);
  }
  for (const metric of ['bank rate', 'reverse repo rate']) {
    assert.equal(verify(voted.replace('policy repo rate', metric))?.status, 'unverified');
  }
});

test('unit conversions absorb arithmetic noise but distinguish different printed measurements', () => {
  const small = { ...resolution, fact: { ...resolution.fact, fromPct: 0.2, toPct: 0.3 } };
  const same = { ...account, fact: { ...small.fact, toPct: 0.1 + 0.2 } };
  const text = 'On Dec 4 the RBI raised the repo rate from 0.20% to 0.30%, by 10 bps.';
  assert.equal(verify(text, [small, same])?.status, 'corroborated');
  assert.equal(verify(text.replace('10 bps', '10.000001 bps'), [small])?.status, 'contradicted');
  const fraction = { ...quarterly, fact: { ...quarterly.fact, amountCrore: 0.0117 } };
  assert.equal(verify(filing.replace('12,345 crore', '1.17 lakh'), [fraction])?.status, 'corroborated');
});

test('unknown qualifiers, attribution, other measurements and unconsumed clauses fail closed', () => {
  for (const text of [
    voted.replace('the MPC', 'a broker said the MPC'),
    voted.replace('the MPC', 'according to a journalist, the MPC'),
    voted.replace('voted to raise', 'did not raise'),
    voted.replace('voted to raise', 'voted against raising'),
    voted.replace('voted to raise', 'might vote to raise'),
    voted.replace('voted to raise', 'was expected to raise'),
    voted.replace('On Dec 4', 'If, on Dec 4'),
    voted.replace('basis points', 'percent'),
    voted.replace('6.00%', 'roughly 6.00%'),
    voted.replace('policy repo rate', 'discount rate'),
    voted.replace('.', '?') + ' Is that true?',
    `${voted} The bank promised a return.`,
    endpoints.replace('to 6.00%', 'to 6.00% for one week'),
    endpoints.replace('to 6.00%', 'to either 6.00% or 6.25%'),
    endpoints.replace('5.50% to 6.00%', '5.50 to 6.00'),
    endpoints.replace('to 6.00%', 'to 6.00% to 5.75%'),
    endpoints.replace(' on Dec. 4, 2031', ''),
    endpoints.replace('on Dec. 4, 2031', 'on Dec 4 and Dec 5'),
    filing.replace('consolidated', 'unaudited consolidated'),
    filing.replace('₹', 'USD '),
    filing.replace('12,345', '12,34,5'),
    `${filing} It also guaranteed future profit.`,
  ]) {
    assert.equal(extract(text), null, text);
    assert.equal(verify(text, [resolution, quarterly], [resolution.eventId], resolution.id)?.eventId, undefined, text);
  }
});

test('a citation restricts which documents can corroborate; a feed cannot supply its own receipt', () => {
  assert.equal(verify(voted, [])?.status, 'unverified');
  for (const source of [quarterly.url, resolution.url + '?other=1', 'verified']) {
    assert.equal(verify(voted, [resolution, quarterly], [], source)?.status, 'unverified');
  }
  const checked = verifyStructured({ text: voted, source: account.id }, day, [], [account, resolution]);
  assert.equal(checked?.status, 'unverified');
  assert.equal(verify(voted, [resolution, account], [], account.url)?.eventId, resolution.eventId);
});

test('different source documents and differently worded claims still have one event identity', () => {
  const sources = Object.freeze([account, resolution]);
  const accepted = Object.freeze([resolution.eventId]);
  const seen = verify(endpoints, sources, accepted, account.id);
  assert.equal(seen?.status, 'duplicate/stale');
  assert.equal(seen.eventId, resolution.eventId);
  assert.deepEqual(seen.evidenceIds, [account.id]);
  assert.equal(verify(voted, [...sources].reverse())?.eventId, seen.eventId);
  assert.equal(verify(voted, sources, [account.eventId])?.status, 'duplicate/stale');
  assert.deepEqual(accepted, [resolution.eventId]);
});

test('a distinct observation requires a separately registered dated fact, even when the new levels happen to match', () => {
  const another: TrustedRelease = {
    ...resolution, id: 'another-document', eventId: 'another-decision', published: review,
    fact: { ...resolution.fact, date: review },
  };
  const today = voted.replace('Dec 4', 'Dec 9');
  const already = [resolution.eventId];
  assert.equal(verify(today, [resolution, account], already)?.status, 'unverified');
  assert.equal(verify(today, [another, account, resolution], already)?.eventId, another.eventId);
  const bank: TrustedRelease = {
    ...resolution, eventId: 'bank-rate-vote', fact: { ...resolution.fact, metric: 'bank-rate' },
  };
  assert.equal(verify(voted.replace('policy repo rate', 'bank rate'), [resolution, bank], already)?.eventId, bank.eventId);
});

test('conflicting independent measurements or ambiguous IDs do not yield an accepted event', () => {
  const inconsistent = { ...account, fact: { ...account.fact, fromPct: 5.75 } };
  const conflicting = verify(voted, [resolution, inconsistent], [], resolution.id);
  assert.equal(conflicting?.status, 'unverified');
  assert.deepEqual(conflicting.evidenceIds, []);
  assert.equal(verifyStructured({ text: voted }, day, [], [resolution, inconsistent])?.status, 'corroborated');
  const collision = { ...resolution, fact: { ...resolution.fact, date: '2026-12-02' } };
  assert.equal(verify(voted, [resolution, collision])?.status, 'unverified');
});

test('filing assertions preserve the period, row, units, scope and dated source restrictions', () => {
  assert.deepEqual(extract(filing), { ...quarterly.fact });
  for (const text of [
    filing,
    'Infosys’s group revenue from operations for Q2 FY32 stood at Rs. 12,34,500 lakh.',
    'INFY posted INR 12345 cr in consolidated operating revenue for the September 2031 quarter.',
  ]) {
    assert.equal(verify(text, [quarterly], [quarterly.eventId])?.status, 'corroborated', text);
  }
  assert.equal(verify(filing.replace('12,345 crore', '12,345 lakh'))?.status, 'contradicted');
  for (const text of [
    filing.replace('operating revenue', 'net profit'),
    filing.replace('consolidated', 'standalone'),
    filing.replace('three months', 'six months'),
    filing.replace('2031', '2030'),
  ]) assert.equal(verify(text)?.status, 'unverified', text);
  const missingScope = filing.replace('consolidated ', '');
  assert.equal(verify(missingScope)?.status, 'unverified');
  assert.equal(verify(missingScope, [quarterly], [], quarterly.url.split('#')[0])?.status, 'corroborated');
  const standalone = { ...quarterly, eventId: 'solo', fact: { ...quarterly.fact, scope: 'standalone' as const } };
  assert.equal(verify(missingScope, [quarterly, standalone], [], quarterly.id)?.status, 'unverified');
});

test('additional independent filing records can cover other issuers, metrics and columns', () => {
  const other: TrustedRelease = {
    ...quarterly, id: 'new-filing', eventId: 'profit-row',
    fact: { ...quarterly.fact, entity: 'example limited', scope: 'standalone', metric: 'net-profit', months: 6, amountCrore: 123 },
  };
  const claim = 'For the six months ended 30 Sep 2031, Example Limited posted ₹12,300 lakh in standalone profit after tax.';
  assert.equal(verify(claim, [other, quarterly], [quarterly.eventId])?.eventId, other.eventId);
  assert.equal(verify(claim.replace('standalone', 'consolidated'), [other])?.status, 'unverified');
  assert.equal(verify(claim.replace('12,300', '12,301'), [other])?.status, 'contradicted');
  assert.equal(verify(claim.replace('Example Limited', 'Different Company'), [other])?.eventId, undefined);
});
