import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeObservedStress, observedStressFor } from "../src/lib/observed-stress.ts";
import { buildPortfolio, portfolioDigest, type PortfolioMarket } from "../src/lib/portfolio.ts";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const date = (i: number) => new Date(Date.UTC(2010, 0, 1 + i)).toISOString().slice(0, 10);
// Actual engine on controlled prices: a positive warm-up leaves nonzero weights;
// the final two vectors have different loss dates for the two bank equities.
function fixture(tied = false, allCash = false) {
  const sessions = Array.from({ length: 123 }, (_, i) => date(i));
  const market: PortfolioMarket = {
    exchange: "NSE", currency: "INR", sourceUrl: "https://example.invalid/test",
    retrievedAt: `${date(123)}T12:00:00Z`, sessions,
    companies: [
      ["HDFCBANK", "INE040A01034", "Financial Services"], ["ICICIBANK", "INE090A01021", "Financial Services"],
      ["INFY", "INE009A01021", "Information Technology"], ["ITC", "INE154A01025", "Fast Moving Consumer Goods"],
    ].map(([symbol, isin, sector], k) => {
      const tail = tied ? [80, 64] : [[80, 96], [110, 88], [100, 100], [100, 100]][k];
      const closes = sessions.map((_, i) => allCash ? 500 - i : i <= 120 ? 94 + Math.floor(i / 20) : tail[i - 121]);
      return { symbol, isin, sector, name: `Fixture ${symbol}`, basis: "raw-close-verified-no-splits-or-bonuses",
        verifiedFrom: sessions[0], verifiedThrough: sessions.at(-1)!,
        prices: sessions.map((day, i) => ({ date: day, open: closes[Math.max(0, i - 1)], close: closes[i] })) };
    }),
  };
  const review = { sourceRevision: "fixture", sourceUrl: market.sourceUrl, terms: market.sourceUrl, basis: market.companies[0].basis,
    verifiedFrom: date(0), verifiedThrough: date(122), sessionCount: sessions.length, calendarSha256: hash(sessions.join("\n") + "\n"),
    companyPricesSha256: Object.fromEntries(market.companies.map(c => [c.symbol,
      hash(c.prices.map(p => `${p.date},${p.open.toFixed(2)},${p.close.toFixed(2)}\n`).join(""))])),
    actionReview: { reviewedActionsSha256: hash("fixture"), inWindowOrdinaryDividends: {}, inWindowOtherActions: 0 } };
  return { market, book: buildPortfolio(market, date(123), date(122), undefined, review).book };
}

test("invested book applies a single dated vector including offsets, not the sum of independent minima", () => {
  const { book, market } = fixture();
  assert.ok(book.positions.every(p => p.value > 0));
  const { positions, simultaneous } = computeObservedStress(market, book);
  assert.deepEqual(positions.slice(0, 2).map(p => [p.toDate, p.returnFraction, p.changePer1000Rupees]), [
    [date(121), -0.20, -200], [date(122), -0.20, -200],
  ]);
  assert.deepEqual(positions.slice(0, 2).map(p => p.lossRupees), book.positions.slice(0, 2).map(p => Math.round(p.value * 20) / 100));
  const [a, b] = book.positions.map(p => p.value);
  const first = -0.20 * a + 0.10 * b, second = 0.20 * a - 0.20 * b;
  const i = first < second ? 121 : 122;
  assert.deepEqual([simultaneous.status, simultaneous.fromDate, simultaneous.toDate, simultaneous.tieCount],
    ["observed", date(i - 1), date(i), 1]);
  assert.deepEqual(simultaneous.vector!.map(p => p.returnFraction), i === 121 ? [-0.2, 0.1, 0, 0] : [0.2, -0.2, 0, 0]);
  assert.equal(simultaneous.changeRupees, Math.round(100 * Math.min(first, second)) / 100);
  assert.ok(simultaneous.lossRupees < positions.reduce((n, p) => n + p.lossRupees, 0));
  assert.equal(Math.round(simultaneous.navAfterShock * 100), Math.round(book.nav * 100) + Math.round(simultaneous.changeRupees * 100));
});

test("equal relative moves at different absolute prices choose the earliest exact tie when invested", () => {
  const { book, market } = fixture(true);
  const r = computeObservedStress(market, book);
  assert.equal(r.simultaneous.status, "observed");
  assert.deepEqual([r.simultaneous.fromDate, r.simultaneous.toDate, r.simultaneous.tieCount], [date(120), date(121), 2]);
  assert.ok(r.positions.every(p => p.tieCount === 2 && p.toDate === date(121) && p.lossPer1000Rupees === 200));
});

test("verify all observation prefixes including opens, source identities, common calendar, cutoff and marked NAV", () => {
  const { book, market } = fixture();
  const before = computeObservedStress(market, book);
  const extended = structuredClone(market);
  for (const c of extended.companies) c.prices.push({ date: date(123), open: 50, close: 1 });
  extended.sessions!.push(date(123));
  assert.deepEqual(computeObservedStress(extended, book), before); // cutoff excludes the next date
  for (const change of [
    (m: PortfolioMarket) => { m.companies[0].prices[40].open += 0.01; },
    (m: PortfolioMarket) => { m.companies[0].prices.splice(61, 1); },
    (m: PortfolioMarket) => { for (const c of m.companies) c.prices.splice(61, 1); },
    (m: PortfolioMarket) => { m.sessions!.splice(61, 1); },
    (m: PortfolioMarket) => { m.companies[0].isin = m.companies[1].isin; },
    (m: PortfolioMarket) => { m.sourceUrl += "/other"; },
    (m: PortfolioMarket) => { m.companies[1].verifiedThrough = date(121); },
    (m: PortfolioMarket) => { m.retrievedAt = `${date(120)}T12:00:00Z`; },
  ]) {
    const wrong = structuredClone(market);
    change(wrong);
    assert.throws(() => computeObservedStress(wrong, book));
  }
  const wrongValue = structuredClone(book);
  wrongValue.positions[1].value += 1;
  assert.throws(() => computeObservedStress(market, wrongValue), /portfolio book/);
  wrongValue.id = wrongValue.digest = portfolioDigest(wrongValue);
  assert.throws(() => computeObservedStress(market, wrongValue), /Marked position/);
});

test("artificial all-cash book compares every pair, has no crash date, and restores without prices", t => {
  const { book, market } = fixture(false, true);
  const r = computeObservedStress(market, book);
  assert.equal(r.bookId, book.id); assert.equal(r.asOf, book.asOf); assert.equal(r.observationDate, book.observationDate);
  assert.equal(r.pairs, market.sessions!.length - 1);
  assert.ok(r.positions.every(p => p.lossPer1000Rupees > 0 && p.lossRupees === 0));
  assert.deepEqual(r.simultaneous, { status: "all-cash", fromDate: null, toDate: null, tieCount: r.pairs, vector: null,
    changeRupees: 0, lossRupees: 0, roundingAdjustmentRupees: 0, navAfterShock: 100_000 });
  assert.doesNotMatch(JSON.stringify(r), /"(prices|open|close|closes)":/);
  const dir = mkdtempSync(join(tmpdir(), "observed-risk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(observedStressFor(null), null); assert.equal(observedStressFor(book, dir), null);
  const path = join(dir, `${book.id}.json`);
  writeFileSync(path, JSON.stringify(r));
  assert.deepEqual(observedStressFor(book, dir), r);
  writeFileSync(path, JSON.stringify({ ...r, pairs: 2 }));
  assert.throws(() => observedStressFor(book, dir), /verification/);
  const { id: _id, digest: _digest, ...payload } = r;
  payload.asOf = date(150);
  const id = hash(JSON.stringify(payload));
  writeFileSync(path, JSON.stringify({ ...payload, id, digest: id }));
  assert.throws(() => observedStressFor(book, dir), /verification/);
});
