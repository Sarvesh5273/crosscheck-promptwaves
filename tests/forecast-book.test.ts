import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { forecastVersion, forecastVersions, saveForecast } from "../src/lib/forecast-book.ts";
import type { PriceSeries } from "../src/lib/forecast.ts";

const cli = fileURLToPath(new URL("../scripts/run-forecast.ts", import.meta.url));
const run = promisify(execFile);
const local = ".local/forecast-versions";
const checkpoint = "data/forecast-versions";

function workspace(t: TestContext) {
  const original = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "forecast-book-"));
  process.chdir(directory);
  t.after(() => {
    process.chdir(original);
    rmSync(directory, { recursive: true, force: true });
  });
}

// Artificial schedule and sentinel prices, used only in these isolated temporary books.
function fixture(): PriceSeries {
  const prices = Array.from({ length: 61 }, (_, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    close: 851.23456 + i,
  }));
  return {
    exchange: "NSE", symbol: "INFY", currency: "INR",
    sourceUrl: "https://example.invalid/synthetic", retrievedAt: "2025-06-30",
    basis: "split-adjusted-close", verifiedFrom: prices[0].date, verifiedThrough: prices[60].date, prices,
  };
}

test("content-addressed receipts contain the actual evaluation and no source rows", t => {
  workspace(t);
  const series = fixture();
  const asOf = series.prices[40].date;
  assert.deepEqual(forecastVersions(asOf), []);
  const card = saveForecast(series, asOf);
  assert.equal(card.status, "available");
  assert.equal(card.observationDate, asOf);
  assert.equal(card.sessionCount, 41);
  assert.deepEqual([card.upWindows, card.settledWindows, card.probability], [2, 2, 3 / 4]);
  assert.equal(card.backtest.sampleSize, 1);
  assert.deepEqual(card.backtest.predictions.map(row => [row.probability, row.outcome]), [[2 / 3, 1]]);
  assert.equal(card.backtest.modelBrier, (2 / 3 - 1) ** 2);
  assert.equal(card.backtest.naiveBrier, 0.25);
  const filename = `${card.id}.json`;
  const bytes = readFileSync(join(local, filename), "utf8");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), card.id);
  assert.equal(JSON.parse(bytes).kind, "FORECAST");
  assert.doesNotMatch(bytes, /"prices"|"close"|"observationClose"|851\.23456|891\.23456|retrievedAt/);
  assert.equal(existsSync(checkpoint), false);
  assert.deepEqual(forecastVersion(card.id), card);
  assert.deepEqual(saveForecast(series, asOf, { checkpoint: true }), card);
  assert.equal(readFileSync(join(checkpoint, filename), "utf8"), bytes);
  assert.deepEqual(forecastVersions(asOf), [card]);
  rmSync(join(local, filename));
  assert.deepEqual(forecastVersion(card.id), card); // deployable without the raw file or local book
});

test("a changed retrieval date or extended future data cannot rewrite an earlier result", t => {
  workspace(t);
  const series = fixture();
  const asOf = series.prices[40].date;
  const first = saveForecast({
    ...series, retrievedAt: asOf, verifiedThrough: asOf, prices: series.prices.slice(0, 41),
  }, asOf);
  series.prices[43].close += 500;
  assert.deepEqual(saveForecast(series, asOf), first);
  assert.deepEqual(readdirSync(local), [`${first.id}.json`]);
  // Changing an interior historical close can leave every probability unchanged.
  series.prices[1].close += 1;
  const revised = saveForecast(series, asOf);
  assert.equal(revised.probability, first.probability);
  assert.notEqual(revised.id, first.id);
  const later = saveForecast(series, series.prices[60].date);
  assert.deepEqual(forecastVersion(first.id), first);
  assert.deepEqual(forecastVersions(series.prices[39].date), []);
  assert.deepEqual(new Set(forecastVersions(asOf).map(v => v.id)), new Set([first.id, revised.id]));
  assert.deepEqual(forecastVersions(later.asOf)[0], later);
  const stale = saveForecast({ ...series, prices: series.prices.slice(0, 41) }, later.asOf);
  assert.equal(stale.observationDate, asOf);
  assert.ok(!forecastVersions(asOf).some(card => card.id === stale.id));
});

test("an invalid ID, missing receipt or modified file fails closed, including on republish", t => {
  workspace(t);
  assert.throws(() => forecastVersion("../forecast-book"));
  assert.throws(() => forecastVersion("0".repeat(64)), /not found/);
  const series = fixture();
  const asOf = series.prices[60].date;
  const card = saveForecast(series, asOf);
  const filename = join(local, `${card.id}.json`);
  const changed = readFileSync(filename, "utf8").replace('"upWindows": 3', '"upWindows": 0');
  writeFileSync(filename, changed);
  assert.throws(() => forecastVersion(card.id), /SHA-256/);
  assert.throws(() => forecastVersions(asOf), /SHA-256/);
  assert.throws(() => saveForecast(series, asOf), /SHA-256/);
  assert.equal(readFileSync(filename, "utf8"), changed);
});

test("short or unverified history produces an explicit abstention with honest coverage", t => {
  workspace(t);
  const series = fixture();
  const short = saveForecast(series, series.prices[10].date);
  assert.equal(short.status, "abstained");
  assert.equal(short.probability, null);
  assert.equal(short.sessionCount, 11);
  assert.equal(short.observationDate, short.asOf);
  series.prices[11].close++;
  assert.deepEqual(saveForecast(series, short.asOf), short);
  series.prices[1].close++;
  assert.notEqual(saveForecast(series, short.asOf).id, short.id);
  const unsupported = saveForecast({ ...series, basis: "unknown" }, series.prices[60].date);
  assert.equal(unsupported.status, "abstained");
  assert.equal(unsupported.reasonCode, "unsupported-basis");
  assert.equal(unsupported.sessionCount, null);
  assert.equal(unsupported.observationDate, null);
  assert.equal(saveForecast(series, "2024-12-31").sessionCount, 0);
  assert.throws(() => saveForecast(series, "2025-02-30"), /Invalid forecast input/);
});

test("parallel CLI imports publish exactly one intact version per directory", async t => {
  workspace(t);
  const series = fixture();
  const file = "input.json";
  writeFileSync(file, JSON.stringify(series));
  const args = [cli, file, series.prices[60].date];
  const results = await Promise.all([run(process.execPath, args), run(process.execPath, args),
    run(process.execPath, [...args, "--checkpoint"]), run(process.execPath, [...args, "--checkpoint"])]);
  const card = JSON.parse(results[0].stdout);
  for (const result of results) assert.deepEqual(JSON.parse(result.stdout), card);
  assert.deepEqual(forecastVersion(card.id), card);
  assert.deepEqual(readdirSync(checkpoint), [`${card.id}.json`]);
  assert.deepEqual(readdirSync(local), [`${card.id}.json`]);
  await assert.rejects(run(process.execPath, [...args, "--unknown"]), /Usage:/);
  await assert.rejects(run(process.execPath, [cli, file, "2025-02-30"]), /Invalid forecast input/);
});
