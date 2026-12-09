import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeForecast, type PriceSeries } from "../src/lib/forecast.ts";
import { saveForecast } from "../src/lib/forecast-book.ts";
import { computeSensitivity, sensitivityFor, sensitivityMethod } from "../src/lib/sensitivity.ts";

function fixture(length: number, anchors: number[] = []): PriceSeries {
  const prices = Array.from({ length }, (_, i) => ({
    date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
    close: (i % 20 === 0 ? anchors[i / 20] : undefined) ?? 100 + ((i * 17) % 29),
  }));
  return { prices, exchange: "NSE", symbol: "INFY", currency: "INR", basis: "split-adjusted-close",
    verifiedFrom: "2020-01-01", verifiedThrough: "2021-01-01", retrievedAt: "2021-01-01",
    sourceUrl: "https://example.invalid/synthetic" };
}

function near(actual: number | null | undefined, expected: number) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-14, `Expected ${actual} to equal ${expected}`);
}

test("only an independently pinned summary for this exact forecast receipt can restore", t => {
  const cwd = process.cwd(), root = mkdtempSync(join(tmpdir(), "sensitivity-unit-"));
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const series = fixture(101), asOf = series.prices.at(-1)!.date;
  const card = saveForecast(series, asOf);
  assert.equal(card.status, "available");
  const summary = { ...computeSensitivity(series, asOf), forecastReceiptId: card.id, sourceFileSha256: "a".repeat(64) };
  const bytes = JSON.stringify(summary);
  const file = join("data/sensitivity", `${asOf}.json`);
  mkdirSync("data/sensitivity", { recursive: true });
  writeFileSync(file, bytes);
  assert.equal(sensitivityFor(card), null);
  mkdirSync(".local/sensitivity", { recursive: true });
  writeFileSync(".local/sensitivity/reviewed-digests.json", JSON.stringify({ [asOf]: createHash("sha256").update(bytes).digest("hex") }));
  assert.deepEqual(sensitivityFor(card), summary);
  assert.equal(sensitivityFor({ ...card, id: "b".repeat(64) }), null);
  assert.equal(sensitivityFor({ ...card, version: `${card.version}-other` }), null);
  writeFileSync(file, bytes + "\n");
  assert.equal(sensitivityFor(card), null);
});

test("warm-up, missing history, empty feature groups and unverified dates", () => {
  const series = fixture(41, [100, 100, 100]);
  const date = (i: number) => series.prices[i].date;
  assert.throws(() => computeSensitivity(series, date(19)), /insufficient-history/);
  assert.throws(() => computeSensitivity({ ...series, verifiedThrough: date(39) }, date(40)), /unverified-coverage/);
  const first = computeSensitivity(series, date(20));
  assert.equal(first.observationFeature, "not-higher"); // tie
  const zero = first.offsets[0];
  assert.deepEqual([zero.up, zero.settled, zero.scored, zero.conditionalBrier], [0, 1, 0, null]);
  assert.deepEqual(zero.currentGroup, { up: 0, settled: 0 }); // absent at origin 0, never imputed as a tie
  assert.equal(zero.expandingProbability, 1 / 3);
  assert.equal(zero.conditionalProbability, zero.expandingProbability);
  assert.equal(first.offsets[1].conditionalProbability, null);
  assert.equal(first.allOffsets.expandingProbability, null); // no renormalizing over the eligible subset
  const next = computeSensitivity(series, date(40));
  assert.equal(next.offsets[0].firstScoredOrigin, date(20));
  assert.deepEqual(next.offsets[0].currentGroup, { up: 0, settled: 1 });
  near(next.offsets[0].conditionalBrier, 1 / 9);
  assert.equal(next.allOffsets.conditionalBrier, null);
});

test("hand-calculated matched Brier and fixed contemporaneous shrinkage with ties", () => {
  const series = fixture(101, [100, 110, 120, 120, 115, 116]);
  const asOf = series.prices[100].date;
  const row = computeSensitivity(series, asOf).offsets[0];
  // Grid outcomes: 1 (warm-up), 1, 0 (tie), 0, 1.
  // The first scored higher and not-higher origins each have an empty group.
  assert.deepEqual([row.settled, row.up, row.scored, row.constantBrier], [5, 3, 4, 0.25]);
  near(row.expandingBrier, (1 / 9 + (3 / 4) ** 2 + (3 / 5) ** 2 + 1 / 4) / 4);
  near(row.conditionalBrier, (1 / 9 + (8.5 / 11) ** 2 + (3 / 5) ** 2 + (5 / 11 - 1) ** 2) / 4);
  assert.deepEqual(row.currentGroup, { up: 1, settled: 2 });
  near(row.conditionalProbability, (1 + 10 * 4 / 7) / 12);
  const issued = computeForecast(series, asOf);
  assert.equal(issued.status, "available");
  assert.equal(row.expandingBrier, issued.backtest.modelBrier);
  assert.equal(row.expandingProbability, issued.probability);
});

test("all 20 fixed offsets, tails excluded, same observation feature and equally weighted scores", () => {
  const series = fixture(107);
  const asOf = series.prices.at(-1)!.date;
  const summary = computeSensitivity(series, asOf);
  assert.deepEqual(summary.offsets.map(row => row.offset), Array.from({ length: 20 }, (_, k) => k));
  assert.equal(summary.allOffsets.totalSettled, 107 - 20);
  assert.equal(summary.allOffsets.totalScored, 107 - 40);
  const currentHigher = series.prices[106].close > series.prices[86].close;
  let expandingMean = 0;
  let conditionalBrierMean = 0;
  let conditionalBrierSum = 0;
  for (const row of summary.offsets) {
    const ends = series.prices.map((_, i) => i).filter(i => i >= row.offset + 20 && (i - row.offset) % 20 === 0);
    const upAt = (i: number) => series.prices[i].close > series.prices[i - 20].close;
    const up = ends.filter(upAt).length;
    const matched = ends.slice(1).filter(end => upAt(end - 20) === currentHigher);
    assert.deepEqual([row.up, row.settled, row.scored], [up, ends.length, ends.length - 1]);
    assert.deepEqual(row.currentGroup, { up: matched.filter(upAt).length, settled: matched.length });
    assert.equal(row.firstScoredOrigin, series.prices[row.offset + 20].date);
    assert.equal(row.lastSettlement, series.prices[ends.at(-1)!].date);
    const base = (up + 1) / (ends.length + 2);
    near(row.conditionalProbability, (row.currentGroup.up + 10 * base) / (matched.length + 10));
    expandingMean += base / 20;
    conditionalBrierMean += row.conditionalBrier! / 20;
    conditionalBrierSum += row.scored * row.conditionalBrier!;
  }
  near(summary.allOffsets.expandingProbability?.mean, expandingMean);
  near(summary.allOffsets.conditionalBrier?.mean, conditionalBrierMean);
  assert.notEqual(summary.allOffsets.conditionalBrier?.mean, conditionalBrierSum / summary.allOffsets.totalScored);
});

test("split at every prediction origin: reproduce later scores with only the available prefix", () => {
  const series = fixture(104);
  const full = computeSensitivity(series, series.prices.at(-1)!.date);
  const errors = Array.from({ length: 20 }, () => ({ expanding: 0, conditional: 0 }));
  for (let origin = 20; origin + 20 < series.prices.length; origin++) {
    const asOf = series.prices[origin].date;
    const prefix = { ...series, prices: series.prices.slice(0, origin + 1), verifiedThrough: asOf, retrievedAt: asOf };
    const atOrigin = computeSensitivity(prefix, asOf);
    assert.deepEqual(computeSensitivity(series, asOf), atOrigin);
    const offset = origin % 20;
    const outcome = Number(series.prices[origin + 20].close > prefix.prices[origin].close);
    errors[offset].expanding += (atOrigin.offsets[offset].expandingProbability! - outcome) ** 2;
    errors[offset].conditional += (atOrigin.offsets[offset].conditionalProbability! - outcome) ** 2;
  }
  for (const row of full.offsets) {
    near(row.expandingBrier, errors[row.offset].expanding / row.scored);
    near(row.conditionalBrier, errors[row.offset].conditional / row.scored);
    assert.equal(row.constantBrier, 0.25);
  }
});

test("a synthetic sensitivity summary reconciles to its cutoff forecast and contains only aggregates", () => {
  assert.equal(sensitivityFor(null), null);
  const series = fixture(151);
  for (const i of [80, 150]) {
    const asOf = series.prices[i].date;
    const summary = computeSensitivity(series, asOf);
    const receipt = computeForecast(series, asOf);
    assert.equal(receipt.status, "available");
    assert.deepEqual(summary.method, sensitivityMethod);
    assert.deepEqual([summary.forecastVersion, summary.asOf, summary.observationDate, summary.sessions],
      [receipt.version, receipt.asOf, receipt.observationDate, i + 1]);
    const issued = summary.offsets[0];
    assert.deepEqual([issued.up, issued.settled, issued.expandingProbability, issued.scored, issued.expandingBrier, issued.constantBrier],
      [receipt.upWindows, receipt.settledWindows, receipt.probability, receipt.backtest.sampleSize,
        receipt.backtest.expandingBaseBrier, receipt.backtest.naiveBrier]);
    assert.equal(summary.offsets.length, 20);
    assert.equal(summary.allOffsets.totalSettled, summary.sessions - 20);
    assert.equal(summary.allOffsets.totalScored, summary.sessions - 40);
    assert.doesNotMatch(JSON.stringify(summary), /"(?:prices|close|observationClose|predictions|outcome)":/);
  }
});
