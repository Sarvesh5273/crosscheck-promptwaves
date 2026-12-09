import { createHash } from "node:crypto";
import type { PublicFact } from "./public-registry.ts";
import receipts from "./public-sources/bis-policy-levels.json" with { type: "json" };

export const bisSeriesUrl = "https://data.bis.org/topics/CBPOL/BIS,WS_CBPOL,1.0/D.IN";
const api = "https://stats.bis.org/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/D.IN";
const byteLimit = 8_192;
const dayMs = 86_400_000;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const oneDayUrl = (day: string) => `${api}?startPeriod=${day}&endPeriod=${day}&lastNObservations=1&format=csv`;
const credit = "Reserve Bank of India, via Bank for International Settlements (BIS)";
const timing = "BIS releases daily observations around mid-week. The observation date is not an announcement date or a publication timestamp.";
const terms = "Free English-language reproduction of attributed statistics; no endorsement, no surcharge for inclusion. Translations must be identified as unofficial.";

type BisFact = PublicFact & {
  retrievedAt: string; availabilityBasis: "retrieval"; requestUrl: string;
  termsUrl: string; methodologyUrl: string; allowedUses: string;
};
type Result = { status: "verified" | "unavailable" | "unsupported"; facts: PublicFact[]; message: string };
const empty = (status: "unavailable" | "unsupported", message: string): Result => ({ status, facts: [], message });

function validDay(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const stamp = Date.parse(day);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day;
}
function cutoffTime(input: string) {
  if (input === "now") return Infinity; // Explicit current check: use actual receipt time after reading the body.
  if (typeof input !== "string" || !validDay(input.slice(0, 10))) return NaN;
  if (input.length === 10) return Date.parse(input) + dayMs - 1;
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(input)) return NaN;
  return Date.parse(input);
}

function parseLevel(raw: Buffer, start: string, end: string) {
  const csv = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  // This single-series response has an unquoted header and a single unquoted
  // row. If BIS changes the layout, withhold rather than guess its columns.
  const [header, row, ...rest] = csv.replace(/\r\n/g, "\n").trimEnd().split("\n");
  if (header !== receipts.header || !row || rest.length || row.includes('"')) throw Error("Unsupported BIS CSV layout.");
  const cells = row.split(",");
  const fields = header.split(",");
  if (fields.length !== cells.length) throw Error("Incomplete BIS row.");
  const r = Object.fromEntries(fields.map((key, i) => [key, cells[i]]));
  // BIS codes 368/0 = per cent per year, unscaled; A/F = normal, free.
  if (r.FREQ !== "D" || r.REF_AREA !== "IN" || r.UNIT_MEASURE !== "368" || r.UNIT_MULT !== "0" ||
      r.SOURCE_REF !== "Reserve Bank of India" || r.OBS_STATUS !== "A" || r.OBS_CONF !== "F" || r.OBS_PRE_BREAK !== "" ||
      r.TITLE.trim() !== "Central bank policy rates - India - Daily - End of period" ||
      !r.COMPILATION.startsWith("From 3 Apr 2001 onwards: official repo overnight rate;") ||
      r.DECIMALS !== "4" || !/^-?(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/.test(r.OBS_VALUE) ||
      !validDay(r.TIME_PERIOD) || r.TIME_PERIOD < "2001-04-03" || r.TIME_PERIOD < start || r.TIME_PERIOD > end) {
    throw Error("Unsupported BIS source, dimensions, units, observation status, date or value.");
  }
  return { day: r.TIME_PERIOD, value: Number(r.OBS_VALUE) };
}

function fact(day: string, value: number, rawHash: string, retrievedAt: string, requestUrl: string, url: string): BisFact {
  return {
    id: `bis-d-in-${day}-${retrievedAt}-${rawHash.slice(0, 12)}`, eventKey: `rbi:repo-rate:${day}:level`,
    sourceId: "bis-ws-cbpol-d-in", entity: "RBI", metric: "repo-rate", label: "Policy repo rate level · RBI via BIS",
    kind: "policy", periodEnd: day, months: null, scope: "India", basis: "level", unit: "%", value,
    statement: `India’s policy repo rate was ${value}% per year on ${day} (${credit}, daily series D.IN).`,
    url, requestUrl, locator: `BIS WS_CBPOL 1.0, D.IN; TIME_PERIOD=${day}; OBS_VALUE=${value}. ` +
      `Retrieved ${retrievedAt}; the SHA-256 covers the complete CSV response. ${timing}`,
    passage: `${credit}. Daily, India, ${day}: ${value}% per year (official overnight repo rate).`,
    // PublicFact's availability gate is named publishedAt. This is evidence
    // that the row was available at retrieval, not a claim about first publication.
    publishedAt: retrievedAt, retrievedAt, availabilityBasis: "retrieval", digest: rawHash,
    termsUrl: receipts.terms, methodologyUrl: receipts.methodology, allowedUses: terms,
    permissions: { storage: true, processing: true, model: true, display: true, serialize: true, export: true },
  };
}

const snapshots = receipts.captures.map(c => {
  const raw = Buffer.from(`${receipts.header}\n${c.row}\n`);
  if (raw.length !== c.bytes || hash(raw) !== c.sha256 || c.url !== oneDayUrl(c.day) ||
      !Number.isFinite(cutoffTime(c.retrievedAt)) || c.day > c.retrievedAt.slice(0, 10)) {
    throw Error("Invalid pinned BIS receipt.");
  }
  const { day, value } = parseLevel(raw, c.day, c.day);
  return fact(day, value, c.sha256, c.retrievedAt, c.url, c.url);
});

/** Suitable for the public registry without a network call. Never backdate a later BIS vintage. */
export function pinnedBisFacts(cutoff: string): BisFact[] {
  const through = Math.min(Date.now(), cutoffTime(cutoff));
  return structuredClone(snapshots.filter(s => Date.parse(s.retrievedAt) <= through));
}

/** Only the daily India series (portal or API) and the two exact dated references. */
export function isBisReference(url: string): boolean {
  return url === bisSeriesUrl || url === api || snapshots.some(s => s.url === url);
}

async function readCsv(requestUrl: string) {
  const response = await fetch(requestUrl, {
    method: "GET", cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(6_000),
    headers: { Accept: "text/csv", "User-Agent": "CrosscheckPublicResearch/1.0" },
  });
  if (response.status !== 200 || response.url !== requestUrl || response.redirected || !response.body ||
      !/^text\/csv(?:;|$)/i.test(response.headers.get("content-type") ?? "") ||
      Number(response.headers.get("content-length")) > byteLimit) {
    await response.body?.cancel();
    throw Error("The official BIS endpoint did not return the expected bounded CSV.");
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > byteLimit) {
      await reader.cancel();
      throw Error("BIS response exceeds the acquisition limit.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

export async function acquireBisReference(url: string, cutoff: string): Promise<Result> {
  if (!isBisReference(url)) return empty("unsupported", "Expected the reviewed BIS daily India policy-rate series or its dated API reference.");
  const through = cutoffTime(cutoff);
  if (Number.isNaN(through)) return empty("unsupported", "Expected a date, zoned cutoff or explicit current check.");
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
  const saved = snapshots.find(s => s.url === url);
  if (through < Date.parse(today)) {
    if (saved && Date.parse(saved.retrievedAt) <= through) {
      return { status: "verified", facts: [structuredClone(saved)], message: `Verified from the BIS capture retained at ${saved.retrievedAt}. ${timing}` };
    }
    return empty("unavailable", "No BIS capture for this reference was established by the cutoff. A later API read cannot reconstruct the earlier vintage.");
  }
  // No submitted URL or query parameter is passed to fetch. A portal lookup
  // requests only the last row within the preceding 90 UTC observation dates.
  const start = saved?.periodEnd ?? new Date(now - 89 * dayMs).toISOString().slice(0, 10);
  const end = saved?.periodEnd ?? today;
  const range = new URLSearchParams({ "c[TIME_PERIOD]": `ge:${start}+le:${end}`, lastNObservations: "1", format: "csv" });
  const request = saved ? oneDayUrl(saved.periodEnd) : `${api}?${range}`;
  try {
    const raw = await readCsv(request);
    const retrievedAt = new Date().toISOString(), { day, value } = parseLevel(raw, start, end);
    const digest = hash(raw);
    // An exact match already witnessed at the cutoff is eligible even if
    // today's recheck finishes later. A changed or unpinned row is never backdated.
    const previous = snapshots.find(s => s.periodEnd === day && s.digest === digest);
    const record = previous ?? fact(day, value, digest, retrievedAt, request, saved?.url ?? bisSeriesUrl);
    if (Date.parse(record.retrievedAt) > through) return empty("unavailable", "BIS supplied a row first captured after the review cutoff. No earlier vintage is established.");
    return { status: "verified", facts: [structuredClone(record)], message:
      `Direct BIS check at ${retrievedAt}: ${value}% per year for ${day}. ${timing}` };
  } catch {
    // An unverified live response must not silently stand in for (or be
    // replaced by) the separate, explicitly dated offline record.
    return empty("unavailable", "No verified daily India row was acquired from the BIS within the requested window. No current rate or policy decision is inferred.");
  }
}
