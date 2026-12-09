import assert from "node:assert/strict";
import test from "node:test";
import { computeForecast, type Forecast, type PriceSeries } from "../src/lib/forecast.ts";

// Synthetic session schedule and closes for arithmetic tests only.
function fixture(length: number, endpoints: number[] = []): PriceSeries {
  const date = new Date("2022-01-03T00:00:00Z");
  const prices = Array.from({ length }, (_, i) => {
    const close = i % 20 === 0 ? endpoints[i / 20] ?? 100 : 100;
    const row = { date: date.toISOString().slice(0, 10), close };
    do { date.setUTCDate(date.getUTCDate() + 1); } while ([0, 6].includes(date.getUTCDay()));
    return row;
  });
  return {
    exchange: "NSE", symbol: "INFY", currency: "INR", sourceUrl: "https://example.invalid/synthetic",
    retrievedAt: "2025-01-01T10:00:00Z", basis: "split-adjusted-close",
    verifiedFrom: "2022-01-03", verifiedThrough: "2025-01-01", prices,
  };
}

function available(forecast: Forecast) {
  assert.equal(forecast.status, "available");
  return forecast;
}

function abstains(forecast: Forecast, reasonCode: Extract<Forecast, { status: "abstained" }>["reasonCode"]) {
  assert.equal(forecast.status, "abstained");
  assert.equal(forecast.probability, null);
  assert.equal(forecast.reasonCode, reasonCode);
}

test("no settled windows means no estimate, including an empty or all-future series", () => {
  abstains(computeForecast(fixture(0), "2022-03-01"), "insufficient-history");
  const series = fixture(41, [100, 105, 99]);
  abstains(computeForecast(series, "2022-01-02"), "insufficient-history");
  abstains(computeForecast(series, series.prices[19].date), "insufficient-history");
  const first = available(computeForecast(series, series.prices[20].date));
  assert.equal(first.originDate, series.prices[0].date);
  assert.equal(first.observationDate, series.prices[20].date);
  assert.equal(first.observationClose, 105);
  assert.equal(first.settledWindows, 1);
  assert.equal(first.probability, 2 / 3);
  assert.equal(first.direction, "higher");
  assert.deepEqual(first.backtest, {
    sampleSize: 0, predictions: [], modelBrier: null, naiveBrier: null, expandingBaseBrier: null,
  });
});

test("touching endpoints settle only once; ties count as no and new sessions do not re-anchor", () => {
  const series = fixture(61, [100, 100, 101, 102]);
  series.prices[39].close = 1; // an off-grid origin would tell a different story
  const tie = available(computeForecast(series, series.prices[39].date));
  assert.deepEqual([tie.upWindows, tie.settledWindows, tie.probability, tie.direction], [0, 1, 1 / 3, "not-higher"]);
  const endpoint = available(computeForecast(series, series.prices[40].date));
  assert.deepEqual([endpoint.upWindows, endpoint.settledWindows, endpoint.probability, endpoint.direction], [1, 2, 0.5, "no-lean"]);
  const next = available(computeForecast(series, series.prices[41].date));
  assert.equal(next.originDate, tie.originDate);
  assert.deepEqual(next.backtest, endpoint.backtest);
  assert.equal(next.observationDate, series.prices[41].date);
  assert.notEqual(next.version, endpoint.version);
  const later = available(computeForecast(series, series.prices[60].date));
  assert.deepEqual(later.backtest.predictions.slice(0, 1), endpoint.backtest.predictions);
  assert.deepEqual(later.backtest.predictions.map(p => [p.originDate, p.settlementDate]),
    [[20, 40], [40, 60]].map(pair => pair.map(i => series.prices[i].date)));
});

test("eighteen settled windows with ten increases give 11/20; an open interval adds no label", () => {
  const endpoints = Array.from({ length: 19 }, (_, i) => i <= 10 ? 100 + i : 120 - i);
  const series = fixture(378, endpoints);
  const cutoff = series.prices.at(-1)!.date;
  const forecast = available(computeForecast(series, cutoff));
  assert.deepEqual([forecast.upWindows, forecast.settledWindows, forecast.probability], [10, 18, 11 / 20]);
  series.prices.at(-1)!.close = 1000;
  const revised = available(computeForecast(series, cutoff));
  assert.equal(revised.probability, forecast.probability);
  assert.deepEqual(revised.backtest, forecast.backtest);
  assert.notEqual(revised.version, forecast.version);
});

test("walk-forward probabilities and actual Brier errors use only labels settled at each origin", () => {
  const series = fixture(101, [100, 110, 120, 120, 115, 116]); // outcomes: 1, 1, 0, 0, 1
  const forecast = available(computeForecast(series, series.prices[100].date));
  const bt = forecast.backtest;
  assert.deepEqual(bt.predictions.map(p => [p.priorUpWindows, p.priorSettledWindows, p.probability, p.naiveProbability, p.outcome]),
    [[1, 1, 2 / 3, 0.5, 1], [2, 2, 3 / 4, 0.5, 0], [2, 3, 3 / 5, 0.5, 0], [2, 4, 1 / 2, 0.5, 1]]);
  for (const prediction of bt.predictions) {
    const atOrigin = available(computeForecast(series, prediction.originDate));
    assert.equal(atOrigin.probability, prediction.probability);
    assert.equal(atOrigin.upWindows, prediction.priorUpWindows);
  }
  assert.equal(bt.sampleSize, 4);
  const expected = (1 / 9 + 9 / 16 + 9 / 25 + 1 / 4) / 4;
  assert.ok(bt.modelBrier !== null && Math.abs(bt.modelBrier - expected) < 1e-14);
  assert.equal(bt.expandingBaseBrier, bt.modelBrier);
  assert.equal(bt.naiveBrier, 0.25);
  assert.ok(bt.modelBrier > bt.naiveBrier); // publish the predeclared model even when it loses
  assert.equal(forecast.probability, 4 / 7);
});

test("cutoff version and predictions survive later downloads, appended closes and future corrections", () => {
  const series = fixture(81, [100, 105, 104, 109, 103]);
  const cutoff = series.prices[59].date;
  const archived = { ...series, prices: series.prices.slice(0, 60), verifiedThrough: cutoff, retrievedAt: cutoff };
  const before = available(computeForecast(archived, cutoff));
  assert.deepEqual(computeForecast(series, cutoff), before);
  series.prices[60].close = NaN;
  series.prices[61].date = series.prices[60].date;
  assert.deepEqual(computeForecast(series, cutoff), before);
  const nextDay = new Date(`${cutoff}T00:00:00Z`); // synthetic Friday; as-of may be a non-session
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const weekend = available(computeForecast(archived, nextDay.toISOString().slice(0, 10)));
  assert.equal(weekend.observationDate, cutoff);
  assert.notEqual(weekend.asOf, cutoff);
  assert.equal(weekend.version, before.version);
  const rerendered = { ...archived, prices: archived.prices.map(({ date, close }) => ({ close, date })) };
  assert.deepEqual(computeForecast(rerendered, cutoff), before);
  const historicalRevision = structuredClone(archived);
  historicalRevision.prices[1].close++;
  assert.notEqual(available(computeForecast(historicalRevision, cutoff)).version, before.version);
});

test("an unresolved split, unknown adjustments or incomplete action coverage withholds a number", () => {
  const series = fixture(61, [200, 100, 101, 102]); // raw tape with a synthetic 2-for-1 split
  const cutoff = series.prices[60].date;
  for (const basis of ["raw-close", "total-return", "unknown"]) {
    abstains(computeForecast({ ...series, basis }, cutoff), "unsupported-basis");
  }
  const raw = { ...series, basis: "raw-close-verified-no-splits-or-bonuses", verifiedFrom: series.prices[20].date };
  abstains(computeForecast(raw, cutoff), "unverified-coverage");
  const clean = fixture(61, [100, 100, 101, 102]); // split-adjusted equivalents
  for (const basis of [clean.basis, raw.basis]) {
    const verified = { ...clean, basis, verifiedFrom: clean.prices[0].date, verifiedThrough: cutoff };
    assert.equal(available(computeForecast(verified, cutoff)).upWindows, 2);
    abstains(computeForecast({ ...verified, verifiedThrough: clean.prices[59].date }, cutoff), "unverified-coverage");
    abstains(computeForecast({ ...verified, verifiedFrom: "" }, cutoff), "unverified-coverage");
  }
});

test("reject invalid cutoff, dates, order, duplicates, provenance and nonpositive or nonfinite closes", () => {
  const series = fixture(41);
  const cutoff = series.prices[40].date;
  abstains(computeForecast(series, "2022-02-30"), "invalid-input");
  for (const date of ["2022-02-29", "2022-1-04", series.prices[2].date, series.prices[0].date]) {
    const prices = structuredClone(series.prices);
    prices[3].date = date;
    abstains(computeForecast({ ...series, prices }, cutoff), "invalid-input");
  }
  for (const close of [0, -1, Infinity, NaN]) {
    const prices = structuredClone(series.prices);
    prices[1].close = close;
    abstains(computeForecast({ ...series, prices }, cutoff), "invalid-input");
  }
  for (const sourceUrl of ["", "not-a-url", "javascript:alert(0)"]) {
    abstains(computeForecast({ ...series, sourceUrl }, cutoff), "invalid-input");
  }
  for (const retrievedAt of ["2022-01-03", "2025-02-30T01:59:00Z", "2025-01-01T24:01:00Z"]) {
    abstains(computeForecast({ ...series, retrievedAt }, cutoff), "invalid-input");
  }
  abstains(computeForecast({ ...series, verifiedFrom: "2022-04-01", verifiedThrough: cutoff }, cutoff), "unverified-coverage");
});
