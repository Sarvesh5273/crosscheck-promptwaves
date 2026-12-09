import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildPortfolio, portfolioFor, portfolioPolicy, type PortfolioMarket } from "../src/lib/portfolio.ts";

// Artificial integer-paise bars and calendar for accounting invariants, never published.
const date = (i: number) => new Date(Date.UTC(2010, 0, 1 + i)).toISOString().slice(0, 10);
const through = date(350);
const paise = (n: number) => Math.round(n * 100);
function fixture(n = 330): PortfolioMarket {
  return {
    exchange: "NSE", currency: "INR", sourceUrl: "https://example.invalid/fixture",
    retrievedAt: `${through}T12:00:00Z`, sessions: Array.from({ length: n }, (_, i) => date(i)),
    companies: ["Financial Services", "Financial Services", "Information Technology", "Consumer", "Industrial", "Materials"].map((sector, k) => ({
      symbol: ["HDFCBANK", "ICICIBANK"][k] ?? `TEST${k}`, name: `Fixture ${k}`, sector,
      isin: ["INE040A01034", "INE090A01021"][k] ?? `INE00000000${k}`,
      basis: "raw-close-verified-no-splits-or-bonuses", verifiedFrom: date(0), verifiedThrough: date(n - 1),
      prices: Array.from({ length: n }, (_, i) => ({ date: date(i), open: 100 + i + k, close: 101 + i + k })),
    })),
  };
}

test("aligned estimates use only already settled windows, ties are not up; walk-forward score precedes update", () => {
  const m = fixture();
  const flat = m.companies[0];
  for (const row of flat.prices) row.open = row.close = 100;
  const { book } = buildPortfolio(m, through, date(140));
  assert.equal(book.backtest.trainingEnd, date(120));
  assert.equal(book.backtest.simulationStart, date(121));
  assert.equal(book.backtest.sessions, 20);
  const a = book.positions[0], b = book.positions[1];
  assert.deepEqual([a.signal.upWindows, a.signal.settledWindows, a.p, a.shares, a.nextTargetWeight], [0, 7, 1 / 9, 0, 0]);
  assert.deepEqual([b.signal.upWindows, b.p, b.signal.scored, b.signal.brier], [7, 8 / 9, 1, (1 - 7 / 8) ** 2]);
  assert.equal(b.targetProbability, 7 / 8); // the window ending today was not used for today's open
  assert.equal(b.targetSignalDate, date(139));
  assert.equal(b.nextSignalDate, date(140));
  assert.equal(b.signal.originDate, date(0));
  assert.equal(b.signal.lastSettlement, date(140));
  assert.equal(a.sourceId, book.sources[0].id);
  assert.match(a.explanation, /0\/7/);
  assert.throws(() => buildPortfolio(m, through, date(120)), /121 warm-up/);
});

test("intraday move cannot change same-open fills; unobserved future rows cannot rewrite the earlier book", () => {
  const m = fixture();
  const original = buildPortfolio(m, through, date(260));
  const later = structuredClone(m);
  later.companies[1].prices[266].close *= 5;
  assert.deepEqual(buildPortfolio(later, through, date(260)), original);
  const priorBar = structuredClone(m);
  priorBar.companies[1].prices[17].open += 1;
  assert.notEqual(buildPortfolio(priorBar, through, date(260)).book.id, original.book.id);
  m.companies[1].prices[260].close *= 5;
  const changed = buildPortfolio(m, through, date(260));
  assert.deepEqual(changed.ledger.at(-1)!.positions.map(p => [p.shares, p.openWeight, p.targetWeight]),
    original.ledger.at(-1)!.positions.map(p => [p.shares, p.openWeight, p.targetWeight]));
  assert.notEqual(changed.book.nav, original.book.nav);
  assert.ok(changed.book.positions[1].weight > portfolioPolicy.nameCap); // actual close drift, never clipped away
  assert.ok(changed.book.positions[1].nextTargetWeight <= portfolioPolicy.nameCap);
  assert.equal(changed.book.positions[1].drift, changed.book.positions[1].weight - changed.book.positions[1].targetWeight);
});

test("open fills use precommitted quantities and opening cash only; NAV, costs, gross and sector caps reconcile", () => {
  const m = fixture();
  // Both opening gaps and same-day reversals, deliberately producing turnover.
  for (const [k, c] of m.companies.entries()) {
    for (let t = 254; t < c.prices.length; t++) {
      if ((k + t) % 9 === 0) c.prices[t].open *= 2;
      if ((k + t) % 7 === 0) c.prices[t].close *= 2;
    }
  }
  const { ledger, book } = buildPortfolio(m, through);
  let priorCash = portfolioPolicy.capital * 100, totalFee = 0, totalTurnover = 0;
  for (const [i, mark] of ledger.entries()) {
    const t = i + 121;
    let openAssets = 0, closeAssets = 0, saleProceeds = 0, buySpend = 0, fees = 0, turnover = 0;
    for (const [j, p] of mark.positions.entries()) {
      const c = m.companies[j], bar = c.prices[t], prev = ledger[i - 1]?.positions[j].shares ?? 0;
      assert.ok(Number.isSafeInteger(p.shares) && p.shares >= 0 && p.shares <= p.precommittedMaxShares);
      const delta = p.shares - prev;
      const amount = Math.abs(delta) * paise(bar.open), charge = Math.ceil(amount / 1000);
      if (delta > 0) buySpend += amount + charge;
      if (delta < 0) saleProceeds += amount - charge;
      fees += charge; turnover += amount;
      openAssets += p.shares * paise(bar.open);
      closeAssets += p.shares * paise(bar.close);
      assert.ok(p.openWeight <= 0.2 + 1e-12);
      assert.ok(p.targetWeight <= 0.2 + 1e-12);
      assert.ok(p.nextTargetWeight <= 0.2 + 1e-12);
      assert.equal(paise(p.value), p.shares * paise(bar.close));
    }
    assert.equal(paise(mark.openingCash), priorCash);
    assert.ok(buySpend <= priorCash); assert.equal(paise(mark.buySpend), buySpend);
    assert.equal(paise(mark.saleProceeds), saleProceeds);
    priorCash = priorCash - buySpend + saleProceeds;
    totalFee += fees; totalTurnover += turnover;
    assert.equal(paise(mark.cash), priorCash); assert.equal(paise(mark.costs), fees);
    assert.equal(paise(mark.nav), priorCash + closeAssets);
    assert.equal(mark.grossWeight, closeAssets / paise(mark.nav));
    assert.ok(openAssets / (openAssets + priorCash) <= (mark.lockedAtOpen ? 0.30 : 0.90) + 1e-12);
    assert.ok(mark.positions[0].openWeight + mark.positions[1].openWeight <= 0.30 + 1e-12);
  }
  assert.equal(totalFee, paise(book.backtest.feesRupees)); assert.equal(totalTurnover, paise(book.backtest.turnoverRupees));
  assert.ok(book.positions.some(p => p.lastShareChange && p.lastShareChange.date > p.lastShareChange.signalDate));
});

test("8% close drawdown acts only at the following open; 4% hysteresis and no new risk while locked", () => {
  const m = fixture(270);
  for (const c of m.companies) {
    for (let t = 255; t < 270; t++) {
      c.prices[t].open = c.prices[t - 1].close;
      c.prices[t].close = t === 255 ? 300 : t === 256 ? 400 : 800;
    }
  }
  const { ledger } = buildPortfolio(m, through);
  const trip = ledger.findIndex(d => d.locked);
  const hit = ledger[trip], first = ledger[trip + 1];
  assert.equal(hit.date, date(255)); assert.equal(hit.lockedAtOpen, false);
  assert.ok(hit.drawdown >= 0.08 && hit.grossWeight > 0.30);
  assert.equal(first.lockedAtOpen, true);
  assert.ok(first.positions.reduce((a, p) => a + p.openWeight, 0) <= 0.30);
  for (const [i, d] of ledger.entries()) {
    if (d.lockedAtOpen) {
      assert.equal(d.buySpend, 0);
      assert.ok(d.positions.every((p, j) => p.shares <= ledger[i - 1].positions[j].shares));
      assert.equal(d.locked, d.drawdown > 0.04);
    } else assert.equal(d.locked, d.drawdown >= 0.08);
  }
  assert.ok(ledger.some(d => d.lockedAtOpen && !d.locked));
});

test("slow or unsupported names abstain; never forward-fill a held security or pick a conflicting print", () => {
  const m = fixture();
  m.companies[0].prices = m.companies[0].prices.slice(-40);
  m.companies[1].basis = "raw action status unknown";
  m.companies[2].prices = [];
  const { book } = buildPortfolio(m, through);
  assert.deepEqual(book.positions.slice(0, 3).map(p => [p.p, p.shares, p.nextTargetWeight]), Array(3).fill([null, 0, 0]));
  assert.match(book.positions[1].signal.reason, /Unverified share basis/);
  const held = book.positions.findIndex(p => p.shares > 0);
  m.companies[held].prices.splice(320, 1);
  assert.throws(() => buildPortfolio(m, through), /lacks verified mark/);
  const conflicting = fixture();
  conflicting.companies[0].prices.splice(250, 0, { ...conflicting.companies[0].prices[250], close: 5 });
  assert.throws(() => buildPortfolio(conflicting, through), /conflicting/);
  assert.throws(() => buildPortfolio(fixture(), date(260)), /postdates/);
});

test("stress uses marked INR exposures, shocks cash by zero and reconciles position contributions", () => {
  const m = fixture();
  m.companies[5].sector = "Financial Services"; // a non-bank member of the same cap group
  const { book } = buildPortfolio(m, through);
  for (const scenario of book.stress) {
    let sum = 0;
    for (const [i, p] of scenario.positions.entries()) {
      const amount = Math.round(paise(book.positions[i].value) * -p.shockPct / 100);
      assert.equal(paise(p.lossRupees), amount || 0); sum += amount;
    }
    assert.equal(paise(scenario.lossRupees), sum);
    assert.equal(paise(scenario.navAfterShock) + sum, paise(book.nav));
  }
  assert.deepEqual(book.stress.find(s => s.id === "combined")!.positions.map(p => p.shockPct), [-15, -15, -10, -5, -5, -5]);
  assert.deepEqual(book.stress.find(s => s.id === "bank-8")!.positions.map(p => p.shockPct), [-8, -8, 0, 0, 0, 0]);
});

test("CLI atomically pins a compact dated book; later retrieval cannot backdate or replace it", t => {
  const root = mkdtempSync(join(tmpdir(), "paper-book-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateDir = join(root, ".local", "portfolio");
  const archive = join(root, "data", "portfolios");
  mkdirSync(privateDir, { recursive: true });
  const path = join(privateDir, "market.json"), m = fixture();
  m.companies = m.companies.slice(0, 4);
  Object.assign(m.companies[2], { symbol: "INFY", isin: "INE009A01021" });
  Object.assign(m.companies[3], { symbol: "ITC", isin: "INE154A01025", sector: "Fast Moving Consumer Goods" });
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const reviewDir = join(root, "data", "universe");
  mkdirSync(reviewDir, { recursive: true });
  const fixtureSource = { url: m.sourceUrl, sourceSha256: hash("unit-test classification") };
  writeFileSync(join(reviewDir, "research.json"), JSON.stringify({
    asOf: date(0), classification: { ...fixtureSource, bankSourceUrl: m.sourceUrl, bankSourceSha256: fixtureSource.sourceSha256 },
    companies: m.companies.map(({ symbol, isin, sector }) => ({
      symbol, isin, sector, bank: symbol.endsWith("BANK"),
      fact: { ...fixtureSource, published: date(0), locator: "unit fixture", text: "Artificial accounting test context." },
    })),
  }));
  const writeReview = () => writeFileSync(join(reviewDir, "provenance.json"), JSON.stringify({
    sourceRevision: "fixture", sourceUrl: m.sourceUrl, terms: m.sourceUrl, basis: m.companies[0].basis,
    verifiedFrom: date(0), verifiedThrough: date(329), sessionCount: 330, calendarSha256: hash(m.sessions!.join("\n") + "\n"),
    companyPricesSha256: Object.fromEntries(m.companies.map(c => [c.symbol,
      hash(c.prices.map(r => `${r.date},${r.open.toFixed(2)},${r.close.toFixed(2)}\n`).join(""))])),
    actionReview: { reviewedActionsSha256: hash("fixture"), inWindowOrdinaryDividends: {}, inWindowOtherActions: 0 },
  }));
  writeReview();
  const cli = fileURLToPath(new URL("../scripts/build-portfolio.ts", import.meta.url));
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, stdio: "pipe" });
  writeFileSync(path, JSON.stringify(m));
  const published = JSON.parse(String(run()));
  const book = portfolioFor(published.asOf, archive)!;
  assert.equal(portfolioFor("2000-01-01", archive), null);
  assert.deepEqual(portfolioFor("2099-01-01", archive), book);
  assert.equal(JSON.parse(String(run("--check"))).id, book.id);
  assert.equal(JSON.parse(String(run())).id, book.id);
  assert.match(book.id, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(readFileSync(join(archive, `${book.id}.json`), "utf8"), /"(prices|open|close)":/);
  assert.equal(book.observationDate, date(329));
  assert.ok(book.positions.every(p => p.companyEvidence?.sourceSha256.length === 64));
  m.retrievedAt = `${through}T12:01:00Z`; // repeat acquisition of the same reviewed source
  writeFileSync(path, JSON.stringify(m));
  assert.equal(JSON.parse(String(run("--check"))).id, book.id);
  m.companies[0].prices[0].open += 1;
  writeFileSync(path, JSON.stringify(m));
  assert.throws(() => run(), /does not match the reviewed/);
  writeReview();
  assert.throws(() => run(), /Immutable book/);
  assert.deepEqual(portfolioFor(published.asOf, archive), book);
  writeFileSync(join(archive, `${book.id}.json`), JSON.stringify({ ...book, cash: book.cash + 1 }));
  assert.throws(() => portfolioFor(published.asOf, archive), /verification/);
});

test("a flat artificial price series produces an all-cash book without trades, fees or shock losses", () => {
  const market = fixture();
  for (const company of market.companies) {
    for (const price of company.prices) price.open = price.close = 42;
  }
  const { book } = buildPortfolio(market, through);
  assert.ok(book.positions.every(p => p.signal.upWindows === 0 && p.shares === 0));
  assert.deepEqual([book.capital, book.nav, book.cash, book.peakNav, book.drawdown], [100_000, 100_000, 100_000, 100_000, 0]);
  assert.deepEqual([book.backtest.tradedSessions, book.backtest.investedCloses, book.backtest.lockEntries, book.backtest.feesRupees], [0, 0, 0, 0]);
  assert.ok(book.stress.every(s => s.lossRupees === 0 && s.navAfterShock === book.nav));
  assert.ok(book.stress.find(s => s.id === "bank-8")!.positions.every(p => p.shockPct === (p.symbol.endsWith("BANK") ? -8 : 0)));
});
