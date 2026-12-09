import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { computeForecast, type PriceSeries } from "./forecast.ts";

const local = join(".local", "forecast-versions");
const checkpoints = join("data", "forecast-versions");
const date = z.iso.date();
const count = z.number().int().nonnegative();
const probability = z.number().min(0).max(1);
const prediction = z.strictObject({
  originDate: date, settlementDate: date, priorUpWindows: count, priorSettledWindows: count,
  probability, naiveProbability: probability, outcome: z.union([z.literal(0), z.literal(1)]),
});

// This is the durable v1 format, independent of the code currently computing new estimates.
// Only the approved derived fields can enter either book; never serialize the input series.
const common = {
  kind: z.literal("FORECAST"), schemaVersion: z.literal(1), asOf: date,
  windowVersion: z.string(), model: z.string(), horizonSessions: count, minSettledWindows: count,
  target: z.string(), settlementRule: z.string(), reason: z.string(),
  exchange: z.enum(["NSE", "BSE"]), symbol: z.literal("INFY"), currency: z.literal("INR"),
  sourceUrl: z.url({ protocol: /^https?$/ }),
};
const receipt = z.discriminatedUnion("status", [
  z.strictObject({
    ...common, status: z.literal("available"), version: z.string(), basis: z.string(),
    originDate: date, observationDate: date, sessionCount: count, upWindows: count, settledWindows: count,
    probability, direction: z.enum(["higher", "not-higher", "no-lean"]),
    backtest: z.strictObject({
      sampleSize: count, modelBrier: probability.nullable(), expandingBaseBrier: probability.nullable(),
      naiveBrier: probability.nullable(), predictions: z.array(prediction),
    }),
  }),
  z.strictObject({
    ...common, status: z.literal("abstained"), reasonCode: z.string(), probability: z.null(),
    originDate: date.nullable(), observationDate: date.nullable(), sessionCount: count.nullable(),
    prefixDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }),
]);

export type ForecastCard = z.infer<typeof receipt> & { id: string };
const digest = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");
const versionId = /^[a-f0-9]{64}$/;

function readCard(directory: string, id: string): ForecastCard {
  const bytes = readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ directory, `${id}.json`));
  if (digest(bytes) !== id) throw new Error(`Forecast receipt ${id} failed its SHA-256 check`);
  return { ...receipt.parse(JSON.parse(bytes.toString("utf8"))), id };
}

/** Read the exact archived result, without running today's forecasting code. */
export function forecastVersion(id: string): ForecastCard {
  if (!versionId.test(id)) throw new Error("Invalid forecast receipt ID");
  for (const directory of [local, checkpoints]) {
    try { return readCard(directory, id); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  throw new Error(`Forecast receipt ${id} not found`);
}

/** A later reconstruction cannot become eligible just because it used a stale last close. */
export function forecastVersions(asOf: string): ForecastCard[] {
  date.parse(asOf);
  const eligible = new Map<string, ForecastCard>();
  const reviewed = new Set<string>();
  for (const directory of [local, checkpoints]) {
    let names: string[];
    // Both receipt directories are runtime inputs, excluded from the public bundle.
    try { names = readdirSync(/* turbopackIgnore: true */ directory); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!versionId.test(id)) throw new Error(`Invalid forecast receipt filename: ${name}`);
      const card = readCard(directory, id);
      if (card.asOf <= asOf && (card.observationDate === null || card.observationDate <= asOf)) {
        eligible.set(id, card);
        if (directory === checkpoints) reviewed.add(id);
      }
    }
  }
  return [...eligible.values()].sort((a, b) =>
    (b.observationDate ?? "").localeCompare(a.observationDate ?? "") ||
    b.asOf.localeCompare(a.asOf) || Number(reviewed.has(b.id)) - Number(reviewed.has(a.id)) || a.id.localeCompare(b.id));
}

/** Called by the trusted file-import CLI. The browser can neither supply a series nor publish a result. */
export function saveForecast(series: PriceSeries, asOf: string, { checkpoint = false } = {}): ForecastCard {
  const result = computeForecast(series, asOf);
  if (result.status === "abstained" && result.reasonCode === "invalid-input") {
    throw new Error(`Invalid forecast input: ${result.reason}`);
  }
  const source = { kind: "FORECAST", schemaVersion: 1, exchange: series.exchange,
    symbol: series.symbol, currency: series.currency, sourceUrl: series.sourceUrl };
  // For short but verified series the model checked the prefix before abstaining.
  // An unsupported basis or failed coverage check supplies no verified observations.
  const prefix = result.status === "available" || result.reasonCode === "insufficient-history"
    ? series.prices.filter(row => row.date <= asOf) : null;
  let payload: z.infer<typeof receipt>;
  if (result.status === "available") {
    const { observationClose: _privateClose, ...derived } = result;
    payload = receipt.parse({
      ...source, ...derived, sessionCount: prefix!.length,
      reason: `${result.upWindows} of ${result.settledWindows} settled windows closed higher. ` +
        `Smoothed estimate: (${result.upWindows} + 1) / (${result.settledWindows} + 2).`,
    });
  } else {
    payload = receipt.parse({
      ...source, ...result, originDate: prefix?.[0]?.date ?? null,
      observationDate: prefix?.at(-1)?.date ?? null, sessionCount: prefix?.length ?? null,
      ...(prefix && { prefixDigest: digest(JSON.stringify(prefix.map(({ date, close }) => [date, close]))) }),
    });
  }

  const bytes = JSON.stringify(payload, null, 2) + "\n";
  const id = digest(bytes);
  const directory = checkpoint ? checkpoints : local;
  mkdirSync(directory, { recursive: true, mode: checkpoint ? 0o755 : 0o700 });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  writeFileSync(temporary, bytes, { flag: "wx", mode: checkpoint ? 0o644 : 0o600 });
  try {
    linkSync(temporary, join(directory, `${id}.json`));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally { unlinkSync(temporary); }
  // Concurrent publication is a success only if the existing file is intact.
  return readCard(directory, id);
}
