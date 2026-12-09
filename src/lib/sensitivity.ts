import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ForecastCard } from "./forecast-book.ts";
import { computeForecast, type PriceSeries } from "./forecast.ts";

/**
 * Research protocol fixed before running the private series. No model,
 * hyperparameter, warm-up, or alignment is selected using a backtest score.
 */
export const sensitivityMethod = {
  version: "infy-20s-offsets-prev-direction-w10-v1",
  horizonSessions: 20,
  minSettledWindows: 1,
  priorWeight: 10,
  alignment: "For offset k = 0..19, train only on complete windows from k + 20j to k + 20(j+1).",
  base: "At origin i, b = (up + 1)/(settled + 2), using only this offset's windows settled at or before i.",
  feature: "At origin i, higher if close[i] > close[i-20], otherwise not higher (including ties). Absent before index 20.",
  challenger: "Within that offset's matching feature group, p = (groupUp + 10*b)/(groupSettled + 10). Missing-feature windows train only the base. An empty group uses b.",
  scoring: "Predict at the origin close with at least one prior settled window and an observed feature. Score all three forecasts on that same origin only when its target settles by cutoff. The first window is training only.",
  estimates: "Each offset predicts the same target from the last observed close, using its settled training history and the feature measured at that close.",
  weighting: "Report arithmetic means of the 20 offset estimates and the 20 within-offset mean Brier scores (not pooled errors). Withhold a mean if any offset is ineligible.",
  interpretation: "Returns overlap across offsets. Counts are descriptive and not independent trials. Offset zero's expanding base remains the issued forecast; the challenger is exploratory.",
} as const;

type History = PriceSeries["prices"];
type Direction = "higher" | "not-higher";
type Counts = { up: number; settled: number };

const horizon = sensitivityMethod.horizonSessions;
const emptyCounts = (): Counts => ({ up: 0, settled: 0 });

function directionAt(history: History, origin: number): Direction | null {
  if (origin < horizon) return null;
  return history[origin].close > history[origin - horizon].close ? "higher" : "not-higher";
}

function estimate(base: Counts, group: Counts | null) {
  if (base.settled < sensitivityMethod.minSettledWindows || group === null) return null;
  const expanding = (base.up + 1) / (base.settled + 2);
  const weight = sensitivityMethod.priorWeight;
  const conditional = group.settled === 0 ? expanding : (group.up + weight * expanding) / (group.settled + weight);
  return { expanding, conditional };
}

function evaluateOffset(history: History, offset: number, observationFeature: Direction) {
  const base = emptyCounts();
  const groups = { higher: emptyCounts(), "not-higher": emptyCounts() };
  let scored = 0;
  let expandingError = 0;
  let conditionalError = 0;
  let constantError = 0;
  let firstScoredOrigin: string | null = null;
  let lastScoredOrigin: string | null = null;
  let lastSettlement: string | null = null;

  for (let origin = offset; origin + horizon < history.length; origin += horizon) {
    // All previous windows on this grid have settled by this origin's close.
    const feature = directionAt(history, origin);
    const group = feature === null ? null : groups[feature];
    const prediction = estimate(base, group);

    // Only now reveal the target. The pair trains later predictions, never its own.
    const end = history[origin + horizon];
    const outcome = end.close > history[origin].close ? 1 : 0;
    if (prediction) {
      scored++;
      firstScoredOrigin ??= history[origin].date;
      lastScoredOrigin = history[origin].date;
      expandingError += (prediction.expanding - outcome) ** 2;
      conditionalError += (prediction.conditional - outcome) ** 2;
      constantError += (0.5 - outcome) ** 2;
    }
    base.settled++;
    base.up += outcome;
    if (group) {
      group.settled++;
      group.up += outcome;
    }
    lastSettlement = end.date;
  }

  const currentGroup = groups[observationFeature];
  const current = estimate(base, currentGroup);
  return {
    offset, firstOrigin: history[offset].date, lastSettlement,
    up: base.up, settled: base.settled, currentGroup,
    expandingProbability: current?.expanding ?? null, conditionalProbability: current?.conditional ?? null,
    scored, firstScoredOrigin, lastScoredOrigin,
    expandingBrier: scored ? expandingError / scored : null,
    conditionalBrier: scored ? conditionalError / scored : null,
    constantBrier: scored ? constantError / scored : null,
  };
}

function acrossOffsets(values: (number | null)[]) {
  const eligible = values.filter(value => value !== null);
  if (eligible.length !== horizon) return null;
  return {
    mean: eligible.reduce((sum, value) => sum + value, 0) / horizon,
    min: Math.min(...eligible),
    max: Math.max(...eligible),
  };
}

/** Reconstruct the issued model's verified prefix. Only return derived aggregates. */
export function computeSensitivity(series: PriceSeries, asOf: string) {
  const baseline = computeForecast(series, asOf);
  if (baseline.status !== "available") throw new Error(`Research unavailable (${baseline.reasonCode}): ${baseline.reason}`);
  const history = series.prices.filter(row => row.date <= asOf);
  const observationFeature = directionAt(history, history.length - 1);
  if (observationFeature === null) throw new Error("Research requires a preceding 20-session interval.");
  const offsets = Array.from({ length: horizon }, (_, offset) => evaluateOffset(history, offset, observationFeature));
  // Hash the dated two-decimal close series. The forecast version additionally
  // binds the full-precision prefix, basis and source.
  const prefixHash = createHash("sha256");
  for (const { date, close } of history) prefixHash.update(`${date},${close.toFixed(2)}\n`);

  return {
    kind: "FORECAST_SENSITIVITY",
    method: sensitivityMethod,
    asOf, firstSession: baseline.originDate, observationDate: baseline.observationDate, sessions: history.length,
    exchange: series.exchange, symbol: series.symbol, currency: series.currency, sourceUrl: series.sourceUrl,
    basis: baseline.basis, target: baseline.target, settlementRule: baseline.settlementRule, observationFeature,
    forecastVersion: baseline.version, pricePrefixSha256: prefixHash.digest("hex"),
    allOffsets: {
      offsetCount: offsets.length,
      totalSettled: offsets.reduce((sum, row) => sum + row.settled, 0),
      totalScored: offsets.reduce((sum, row) => sum + row.scored, 0),
      expandingProbability: acrossOffsets(offsets.map(row => row.expandingProbability)),
      conditionalProbability: acrossOffsets(offsets.map(row => row.conditionalProbability)),
      expandingBrier: acrossOffsets(offsets.map(row => row.expandingBrier)),
      conditionalBrier: acrossOffsets(offsets.map(row => row.conditionalBrier)),
      constantBrier: acrossOffsets(offsets.map(row => row.constantBrier)),
    },
    offsets,
  };
}

/** Reviewed, fully scored reports are the only research exposed by the desk. */
type Summary = ReturnType<typeof computeSensitivity>;
type FullyScored<T> = { [K in keyof T]: NonNullable<T[K]> };
export type SensitivityReport = Omit<Summary, "allOffsets" | "offsets"> & {
  allOffsets: FullyScored<Summary["allOffsets"]>;
  offsets: FullyScored<Summary["offsets"][number]>[];
  forecastReceiptId: string;
  sourceFileSha256: string;
};

export function sensitivityFor(card: ForecastCard | null): SensitivityReport | null {
  if (card?.status !== "available" || !/^\d{4}-\d\d-\d\d$/.test(card.asOf)) return null;
  let bytes: Buffer;
  try {
    // A private operator pins independently reviewed reports by date; the
    // forecast-sensitivity command itself cannot approve a digest.
    const pins = JSON.parse(readFileSync(/* turbopackIgnore: true */ ".local/sensitivity/reviewed-digests.json", "utf8"));
    const digest = pins?.[card.asOf];
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) return null;
    bytes = readFileSync(/* turbopackIgnore: true */ join("data", "sensitivity", `${card.asOf}.json`));
    if (createHash("sha256").update(bytes).digest("hex") !== digest) return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const report: SensitivityReport = JSON.parse(bytes.toString("utf8"));
  return report.forecastReceiptId === card.id && report.forecastVersion === card.version && report.asOf === card.asOf &&
    report.method.version === sensitivityMethod.version && report.offsets.length === horizon &&
    report.offsets.every(row => row.scored > 0) && report.allOffsets.expandingProbability && report.allOffsets.conditionalProbability &&
    report.allOffsets.expandingBrier && report.allOffsets.conditionalBrier && report.allOffsets.constantBrier
    ? report : null;
}
