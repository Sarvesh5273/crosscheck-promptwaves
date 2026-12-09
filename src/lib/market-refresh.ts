import { createHash } from "node:crypto";
// Next 16.5 ships this parser (without declarations). No DOM scripts, frames or links are executed.
// @ts-expect-error No declarations in the pinned Next distribution.
import htmlParser from "next/dist/compiled/node-html-parser/index.js";

export const issuerQuotePage = "https://www.infosys.com/investors/shares/share-price-nse.html";
export const quoteUrl = "https://content.dionglobal.in/infosyschart/shareprice_nse.aspx";
export const companyIndexes = {
  news: "https://www.infosys.com/newsroom/press-releases.html",
  filing: "https://www.infosys.com/investors/reports-filings/exchange-filings.html",
} as const;
const newsUrl = /^https:\/\/www\.infosys\.com\/newsroom\/press-releases\/20\d\d\/[a-zA-Z0-9_-]{1,190}\.html$/;
const filingUrl = /^https:\/\/www\.infosys\.com\/investors\/documents\/exchange-filings\/20\d\d\/[a-zA-Z0-9_-]{1,190}\.pdf$/;
export function companyDocumentUrl(url: string, kind: keyof typeof companyIndexes) {
  return (kind === "news" ? newsUrl : filingUrl).test(url);
}

export interface SourceElement {
  readonly textContent: string;
  remove(): void;
  getAttribute(name: string): string | undefined;
  querySelector(selector: string): SourceElement | null;
  querySelectorAll(selector: string): SourceElement[];
}
export function sourceHtml(raw: Buffer): SourceElement {
  const html = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  // Turbopack honors __esModule and imports the parse function itself; Node ESM imports
  // the CommonJS exports object. Both are provided by this same pinned Next package.
  const parse = typeof htmlParser === "function" ? htmlParser : htmlParser.parse;
  const doc: SourceElement = parse(html, { comment: false });
  for (const node of doc.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]')) node.remove();
  return doc;
}
export const sourceHash = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
export const cleanText = (node?: SourceElement | null) => (node?.textContent ?? "").replace(/\s+/gu, " ").trim();
export function asOfTime(value: string) {
  const ms = Date.parse(value);
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !Number.isFinite(ms) || new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error("Expected an ISO timestamp with a time zone");
  }
  return ms;
}
const minute = 60_000;
const day = 24 * 60 * minute;
export const indiaDay = (ms: number) => new Date(ms + 330 * minute).toISOString().slice(0, 10);

function pdfEnvelope(bytes: Buffer) {
  const tail = /startxref\s+(\d{1,8})\s+%%EOF\s*$/.exec(bytes.subarray(-1024).toString("latin1"));
  if (!/^%PDF-(?:1\.[0-7]|2\.0)\b/.test(bytes.subarray(0, 9).toString("latin1")) || !tail) return false;
  const offset = Number(tail[1]);
  if (offset < 8 || offset >= bytes.length) return false;
  const xref = bytes.subarray(offset, offset + 2048).toString("latin1");
  return /^xref\b/.test(xref) || /^\d+\s+\d+\s+obj\b[\s\S]{0,2000}\/Type\s*\/XRef\b/.test(xref);
}

/** Fixed issuer/Dion locations only. Size is checked on decompressed bytes as well as headers. */
export async function readResearchSource(url: string) {
  const pdf = companyDocumentUrl(url, "filing");
  if (![issuerQuotePage, quoteUrl, ...Object.values(companyIndexes)].includes(url) &&
      !companyDocumentUrl(url, "news") && !pdf) throw new Error("Unsupported source URL");
  const type = pdf ? "application/pdf" : "text/html";
  const limit = pdf ? 5 * 1024 * 1024 : url === quoteUrl ? 64 * 1024 : 768 * 1024;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch(url, {
      redirect: "error", credentials: "omit", cache: "no-store", signal: controller.signal, headers: { Accept: type },
    });
    if (response.status !== 200 || !response.body || response.url !== url || response.redirected) {
      throw new Error(`Source did not serve the requested document (HTTP ${response.status})`);
    }
    if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== type) throw new Error("Unexpected source MIME type");
    if (Number(response.headers.get("content-length")) > limit) throw new Error("Source exceeds byte limit");
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error("Source exceeds byte limit");
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    if (pdf && !pdfEnvelope(bytes)) throw new Error("Invalid PDF envelope");
    return { bytes, retrievedAt: new Date().toISOString(), sourceSha256: sourceHash(bytes) };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export type MarketObservation = {
  symbol: "INFY"; exchange: "NSE"; currency: "INR"; provider: "Dion Global Solutions";
  kind: "delayed-last-trade"; rawPrice: string; price: number; rawObservedAt: string;
  observedAt: string; precision: "minute"; timeZone: "Asia/Kolkata"; retrievedAt: string; url: string;
  sourcePage: string; sourceSha256: string; locator: string;
};
export type MarketFreshness = "delayed-in-session" | "latest-session-last-trade" | "stale" | "unknown";
export type MarketRefresh = {
  asOf: string; attemptedAt: string; status: "retrieved" | "cached" | "fallback" | "unavailable";
  freshness: MarketFreshness; observation: MarketObservation | null; error: string | null;
  usage: "private-research-only";
};

function unique(parent: SourceElement, selector: string) {
  const nodes = parent.querySelectorAll(selector);
  if (nodes.length !== 1) throw new Error("Missing or ambiguous provider field");
  return nodes[0];
}

function tradeTime(raw: string) {
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
    throw new Error(`Last Trade gives the date ${raw} but no provider time; minute-level price freshness cannot be verified.`);
  }
  const match = /^(\d\d)-(\d\d)-(20\d\d) (1[0-2]|0?[1-9]):([0-5]\d)\s*(AM|PM)$/i.exec(raw);
  if (!match) throw new Error("Missing or invalid provider Last Trade time");
  const [, d, m, y, h, min, period] = match;
  const hour = Number(h) % 12 + (period.toUpperCase() === "PM" ? 12 : 0);
  const date = `${y}-${m}-${d}`;
  const ms = Date.parse(`${date}T${String(hour).padStart(2, "0")}:${min}:00+05:30`);
  if (!Number.isFinite(ms) || indiaDay(ms) !== date) throw new Error("Invalid provider trade date");
  return new Date(ms).toISOString();
}
function priceValue(raw: string) {
  if (!/^(?:\d{1,7}|\d{1,3}(?:,\d{3}){1,2})\.\d{2}$/.test(raw)) throw new Error("Invalid provider Price field");
  const value = Number(raw.replaceAll(",", ""));
  if (value <= 0) throw new Error("Invalid non-positive trade price");
  return value;
}

function quoteFrom(capture: Awaited<ReturnType<typeof readResearchSource>>): MarketObservation {
  const tables = sourceHtml(capture.bytes).querySelectorAll("table").filter(t => cleanText(t.querySelector("caption")) === "NSE (Stock Quotes)");
  if (tables.length !== 1) throw new Error("NSE quote table unavailable");
  const table = tables[0];
  const headers = unique(table, "thead").querySelectorAll("th").map(cleanText);
  if (headers.join("|") !== "Currency: Rupees|Code: INFYEQ") throw new Error("Currency or equity series mismatch");
  const fields = new Map<string, string>();
  const rows = unique(table, "tbody").querySelectorAll("tr");
  for (const row of rows) {
    const cells = row.querySelectorAll("td").map(cleanText);
    for (let i = 0; i < cells.length; i += 2) {
      if (fields.has(cells[i])) throw new Error("Duplicate provider field");
      fields.set(cells[i], cells[i + 1] ?? "");
    }
  }
  const rawPrice = fields.get("Price") ?? "";
  const rawObservedAt = fields.get("Last Trade") ?? "";
  return {
    symbol: "INFY", exchange: "NSE", currency: "INR", provider: "Dion Global Solutions",
    kind: "delayed-last-trade", rawPrice, price: priceValue(rawPrice), rawObservedAt, observedAt: tradeTime(rawObservedAt),
    precision: "minute", timeZone: "Asia/Kolkata", retrievedAt: capture.retrievedAt, url: quoteUrl, sourcePage: issuerQuotePage,
    sourceSha256: capture.sourceSha256, locator: "NSE (Stock Quotes) / INFYEQ / Price and Last Trade",
  };
}

// NSE capital market circulars 71775, 72260, 72349, 76941; sources and limitations in docs/market-sources.md.
const holidays2026 = new Set("01-15 01-26 03-03 03-26 03-31 04-03 04-14 05-01 05-28 06-26 09-14 10-02 10-20 11-10 11-24 12-25".split(" "));
function session(date: string): { open: number; end: number } | "closed" | "unknown" {
  if (!date.startsWith("2026-")) return "unknown";
  const weekend = [0, 6].includes(new Date(`${date}T00:00Z`).getUTCDay());
  const special = date === "2026-02-01" || date === "2026-11-08";
  if (!special && (weekend || holidays2026.has(date.slice(5)))) return "closed";
  return {
    open: Date.parse(`${date}T${date === "2026-11-08" ? "14:20" : "09:15"}:00+05:30`),
    end: Date.parse(`${date}T16:00:00+05:30`), // Includes the post-closing session.
  };
}

/** Assesses a last trade, not an official closing-price print or an exchange status signal. */
export function marketFreshness(observedAt: string, asOf: string): MarketFreshness {
  const observed = asOfTime(observedAt);
  const cutoff = asOfTime(asOf);
  const printedSession = session(indiaDay(observed));
  if (typeof printedSession === "string" || observed < printedSession.open || observed > printedSession.end || observed > cutoff) return "unknown";
  for (let back = 0; back <= 7; back++) {
    const target = session(indiaDay(cutoff - back * day));
    if (target === "unknown") return "unknown";
    if (target === "closed" || cutoff < target.open) continue;
    if (observed < target.open) return "stale";
    if (cutoff < target.end) return cutoff - observed <= 30 * minute ? "delayed-in-session" : "stale";
    // A near-end timestamp is evidence of a trade in the latest session, not a guarantee it was the final trade.
    if (observed >= target.end - 15 * minute) return "latest-session-last-trade";
    return "stale";
  }
  return "unknown";
}

function eligiblePrevious(previous: MarketRefresh | undefined, cutoff: number, now: number) {
  const p = previous?.observation;
  if (!p || p.url !== quoteUrl || p.sourcePage !== issuerQuotePage || p.kind !== "delayed-last-trade" ||
      p.exchange !== "NSE" || p.symbol !== "INFY" || p.currency !== "INR" || !/^[a-f0-9]{64}$/.test(p.sourceSha256)) return null;
  try {
    const at = asOfTime(p.observedAt);
    const retrieved = asOfTime(p.retrievedAt);
    if (p.observedAt !== tradeTime(p.rawObservedAt) || p.price !== priceValue(p.rawPrice) ||
        at > retrieved || Math.min(at + minute - 1, retrieved) > cutoff || retrieved > now || now - retrieved > 7 * day) return null;
    return p;
  } catch { return null; }
}

/** Server-only. `previous` must come from the server's authenticated receipt, never from a client quote. */
export async function refreshMarket(asOfISO: string, previous?: MarketRefresh): Promise<MarketRefresh> {
  const cutoff = asOfTime(asOfISO);
  const now = Date.now();
  const prior = eligiblePrevious(previous, cutoff, now);
  const base = { asOf: asOfISO, usage: "private-research-only" as const };
  const tried = Date.parse(previous?.attemptedAt ?? "");
  const cacheCompatible = previous && (previous.asOf === asOfISO || (prior && !previous.error && cutoff >= Date.parse(previous.asOf)));
  if (cacheCompatible && tried <= now && now - tried < (previous.error ? minute : 5 * minute) && (prior || !previous.observation)) {
    return { ...base, attemptedAt: previous.attemptedAt, status: previous.error ? (prior ? "fallback" : "unavailable") : "cached",
      observation: prior, freshness: prior ? marketFreshness(prior.observedAt, asOfISO) : "unknown", error: previous.error };
  }
  const attemptedAt = new Date(now).toISOString();
  try {
    const page = await readResearchSource(issuerQuotePage);
    const embeds = sourceHtml(page.bytes).querySelectorAll("iframe").filter(f => f.getAttribute("src") === quoteUrl);
    if (embeds.length !== 1) throw new Error("Issuer no longer identifies the supported NSE quote iframe");
    const observation = quoteFrom(await readResearchSource(quoteUrl));
    const observed = Date.parse(observation.observedAt);
    const retrieved = Date.parse(observation.retrievedAt);
    if (observed > retrieved || Math.min(observed + minute - 1, retrieved) > cutoff) throw new Error("Last Trade is after or overlaps the review cutoff or capture");
    if (prior && observation.observedAt < prior.observedAt) throw new Error("Provider returned an older trade than the prior observation");
    return { ...base, attemptedAt, status: "retrieved", observation, freshness: marketFreshness(observation.observedAt, asOfISO), error: null };
  } catch (err) {
    const detail = err instanceof Error && /^(Issuer |NSE |Currency |Invalid |Source |Unexpected |Duplicate |Missing |Provider |Last Trade )/.test(err.message)
      ? err.message : "Provider request, timeout, or document parsing failed";
    return { ...base, attemptedAt, status: prior ? "fallback" : "unavailable", observation: prior,
      freshness: prior ? marketFreshness(prior.observedAt, asOfISO) : "unknown", error: detail };
  }
}
