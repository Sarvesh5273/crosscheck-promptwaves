import { createHash } from "node:crypto";

export type PriceSeries = {
  exchange: "NSE" | "BSE";
  symbol: "INFY";
  currency: "INR";
  sourceUrl: string;
  retrievedAt: string;
  basis: string;
  verifiedFrom: string;
  verifiedThrough: string;
  prices: { date: string; close: number }[];
};

type PriceBasis = "split-adjusted-close" | "raw-close-verified-no-splits-or-bonuses";

const method = {
  horizonSessions: 20,
  windowVersion: "infy-20s-first-session-beta11-v1",
  minSettledWindows: 1,
  model: "Expanding base: (up windows + 1) / (settled windows + 2)",
  target: "Infosys close strictly higher after 20 trading sessions",
  settlementRule: "Compare the observation close with the close 20 exchange sessions later on the same split/bonus-adjusted share basis. A tie counts as no. Exclude cash dividends. Raw closes require verified absence of splits and bonuses through settlement.",
} as const;

export type WalkForwardPrediction = {
  originDate: string;
  settlementDate: string;
  priorUpWindows: number;
  priorSettledWindows: number;
  probability: number;
  naiveProbability: 0.5;
  outcome: 0 | 1;
};

export type Forecast = typeof method & { asOf: string } & ({
  status: "available";
  version: string;
  basis: PriceBasis;
  originDate: string;
  observationDate: string;
  observationClose: number;
  upWindows: number;
  settledWindows: number;
  probability: number;
  direction: "higher" | "not-higher" | "no-lean";
  backtest: {
    sampleSize: number;
    modelBrier: number | null;
    naiveBrier: number | null;
    expandingBaseBrier: number | null;
    predictions: WalkForwardPrediction[];
  };
} | {
  status: "abstained";
  probability: null;
  reasonCode: "invalid-input" | "unsupported-basis" | "unverified-coverage" | "insufficient-history";
  reason: string;
});

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

// Session dates are exchange-local. Allow a date or an ISO timestamp with an explicit offset.
function retrievalSessionDate(value: string): string | null {
  if (isDate(value)) return value;
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !isDate(match[1])) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time + 330 * 60_000).toISOString().slice(0, 10);
}

function isSourceUrl(value: string): boolean {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

const expandingBase = (up: number, settled: number) => (up + 1) / (settled + 2);

/**
 * The input contract is one completed close per exchange session from a fixed first
 * session, with adjustment/completeness verified by the data provider or importer.
 * Dates alone cannot distinguish an exchange holiday from a missing record.
 * Windows start at indices 0, 20, 40, ...; adjacent windows share one close,
 * never a return. Re-importing a different first session creates a different version.
 * Replays reconstruct predictions from this snapshot; they are not live issuance logs.
 */
export function computeForecast(series: PriceSeries, asOf: string): Forecast {
  const common = { ...method, asOf };
  const abstain = (reasonCode: Extract<Forecast, { status: "abstained" }>["reasonCode"], reason: string): Forecast =>
    ({ ...common, status: "abstained", probability: null, reasonCode, reason });

  if (!isDate(asOf)) return abstain("invalid-input", "Cutoff must be a valid ISO calendar date.");
  if (!series || !Array.isArray(series.prices) || !["NSE", "BSE"].includes(series.exchange) ||
      series.symbol !== "INFY" || series.currency !== "INR" || !isSourceUrl(series.sourceUrl)) {
    return abstain("invalid-input", "Expected a sourced NSE or BSE daily INFY close series in INR.");
  }
  const retrievedDate = retrievalSessionDate(series.retrievedAt);
  if (!retrievedDate) return abstain("invalid-input", "Missing or invalid retrieval date.");
  const { basis, verifiedFrom, verifiedThrough } = series;
  if (basis !== "split-adjusted-close" && basis !== "raw-close-verified-no-splits-or-bonuses") {
    return abstain("unsupported-basis", "Need split-adjusted closes or raw closes explicitly verified free of splits and bonuses.");
  }
  if (!isDate(verifiedFrom) || !isDate(verifiedThrough) || verifiedFrom > verifiedThrough) {
    return abstain("unverified-coverage", "The series needs valid, inclusive adjustment-verification dates.");
  }

  const history: PriceSeries["prices"] = [];
  for (const row of series.prices) {
    if (!isDate(row?.date)) return abstain("invalid-input", "A row has no valid ISO session date.");
    if (row.date > asOf) continue;
    if (history.length && row.date <= history[history.length - 1].date) {
      return abstain("invalid-input", "Session dates through the cutoff must be unique and strictly increasing.");
    }
    if (!Number.isFinite(row.close) || row.close <= 0) {
      return abstain("invalid-input", "Every close through the cutoff must be finite and positive.");
    }
    history.push({ date: row.date, close: row.close });
  }
  const first = history[0];
  const last = history.at(-1);
  if (!last) return abstain("insufficient-history", "No completed close at or before the cutoff.");
  if (last.date > retrievedDate) return abstain("invalid-input", "An observation postdates retrieval.");
  if (verifiedFrom > first.date || verifiedThrough < last.date) {
    return abstain("unverified-coverage", "Split and bonus verification must cover the first session through the observation close.");
  }
  if (history.length <= method.horizonSessions) {
    return abstain("insufficient-history", "Need at least 21 verified closes for one settled 20-session window.");
  }

  let upWindows = 0;
  let settledWindows = 0;
  let baseSquaredError = 0;
  let naiveSquaredError = 0;
  const predictions: WalkForwardPrediction[] = [];
  for (let end = method.horizonSessions; end < history.length; end += method.horizonSessions) {
    const origin = history[end - method.horizonSessions];
    const settlement = history[end];
    const outcome = settlement.close > origin.close ? 1 : 0;
    // At this origin's close the preceding window has settled. Match the live
    // minimum-history rule: the very first window is training only for both scores.
    if (settledWindows >= method.minSettledWindows) {
      const probability = expandingBase(upWindows, settledWindows);
      predictions.push({ originDate: origin.date, settlementDate: settlement.date,
        priorUpWindows: upWindows, priorSettledWindows: settledWindows, probability, naiveProbability: 0.5, outcome });
      baseSquaredError += (probability - outcome) ** 2;
      naiveSquaredError += (0.5 - outcome) ** 2;
    }
    settledWindows++;
    upWindows += outcome;
  }
  const sampleSize = predictions.length;
  const modelBrier = sampleSize ? baseSquaredError / sampleSize : null;
  const probability = expandingBase(upWindows, settledWindows);
  // Hash only the dated information used for this estimate, in canonical key
  // order. A later download or extended verification cannot rewrite a past run.
  const digest = createHash("sha256").update(JSON.stringify([
    method.windowVersion, series.exchange, series.symbol, series.currency, series.sourceUrl, basis, history,
  ])).digest("hex");
  return {
    ...common, status: "available", basis, version: `${method.windowVersion}:${digest}`,
    originDate: first.date, observationDate: last.date, observationClose: last.close,
    upWindows, settledWindows, probability, direction: probability === 0.5 ? "no-lean" : probability > 0.5 ? "higher" : "not-higher",
    backtest: { sampleSize, modelBrier, expandingBaseBrier: modelBrier,
      naiveBrier: sampleSize ? naiveSquaredError / sampleSize : null, predictions },
  };
}
