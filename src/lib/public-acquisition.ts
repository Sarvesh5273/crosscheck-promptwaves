import { createHash } from "node:crypto";
// The pinned Next distribution ships this non-executing HTML parser without declarations.
// @ts-expect-error No declarations in the pinned distribution.
import parser from "next/dist/compiled/node-html-parser/index.js";
import type { PublicFact } from "./public-registry.ts";

type Result = { status: "verified" | "unavailable" | "unsupported"; facts: PublicFact[]; message: string };
type Element = {
  tagName: string;
  structuredText: string;
  parentNode: Element | null;
  nextElementSibling: Element | null;
  previousElementSibling: Element | null;
  getAttribute(name: string): string | undefined;
  querySelectorAll(selector: string): Element[];
  remove(): void;
};
const text = (el: Element) => el.structuredText.replace(/\s+/gu, " ").trim();
const months = "January February March April May June July August September October November December".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secOrigin = "https://www.sec.gov";
const secFolder = "/Archives/edgar/data/1067491/";
const pibBase = "https://www.pib.gov.in/PressReleasePage.aspx?PRID=";
const rights = "Only attributed normalized facts are eligible for reuse. Source prose, images and third-party material are excluded.";

class Unsupported extends Error {}
class Unavailable extends Error {}
const requestTimes: number[] = [];
function reserveRead() {
  const now = Date.now();
  while (requestTimes.length && now - requestTimes[0] >= 60_000) requestTimes.shift();
  if (requestTimes.length >= 8) throw new Unavailable("The official-source lookup budget is temporarily exhausted.");
  requestTimes.push(now);
}
function requireEvidence(condition: unknown, message = "The document does not match a supported, fully qualified source layout."): asserts condition {
  if (!condition) throw new Unsupported(message);
}
function only<T>(items: T[]): T {
  requireEvidence(items.length === 1);
  return items[0];
}
function day(year: string, month: number, date: number) {
  const result = `${year}-${pad(month)}-${pad(date)}`;
  const ms = Date.parse(`${result}T00:00:00Z`);
  requireEvidence(/^20\d{2}-\d\d-\d\d$/.test(result) && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(result));
  return result;
}
function cutoffTime(value: string) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  requireEvidence(m, "Expected a dated review cutoff.");
  day(m[1], +m[2], +m[3]);
  return Date.parse(value.length === 10 ? `${value}T23:59:59.999Z` : value);
}
function eligible(publishedAt: string, cutoff: number) {
  requireEvidence(Date.parse(publishedAt) <= cutoff, "The official publication postdates the review cutoff; it is ineligible for this review.");
  requireEvidence(Date.parse(publishedAt) <= Date.now(), "The source publication time is in the future.");
}

type Reference =
  | { kind: "pib"; id: string; url: string }
  | { kind: "sec"; accession: string; dir: string; index: string; exhibit: string | null; url: string };
function reference(input: string): Reference | null {
  if (typeof input !== "string" || input.length > 250 || /[\s\\%#@]/u.test(input)) return null;
  const pib = /^https:\/\/(?:www\.)?pib\.gov\.in\/PressRelease(?:Iframe)?Page\.aspx\?PRID=([1-9]\d{0,7})(?:&reg=(?:3|48)&lang=2|&lang=2&reg=(?:3|48))?$/.exec(input);
  if (pib) return { kind: "pib", id: pib[1], url: pibBase + pib[1] };
  const sec = /^https:\/\/(?:www\.)?sec\.gov\/Archives\/edgar\/data\/(?:000)?1067491\/(\d{10})(\d{2})(\d{6})\/([a-z\d.-]+)$/.exec(input);
  if (!sec) return null;
  const accession = `${sec[1]}-${sec[2]}-${sec[3]}`;
  const dir = `${secOrigin}${secFolder}${sec[1]}${sec[2]}${sec[3]}/`;
  const index = `${dir}${accession}-index.html`;
  const exhibit = /^exv99w\d{2,3}\.htm$/.test(sec[4]) ? sec[4] : null;
  if (!exhibit && sec[4] !== `${accession}-index.html`) return null;
  return { kind: "sec", accession, dir, index, exhibit, url: exhibit ? dir + exhibit : index };
}

/** Normalize only supported document references. An accession index is not a synonym for every exhibit. */
export function canonicalPublicReference(url: string): string | null {
  return reference(url)?.url ?? null;
}

function secIdentity() {
  const userAgent = process.env.CROSSCHECK_SEC_USER_AGENT;
  const missing = "SEC lookup unavailable: configure CROSSCHECK_SEC_USER_AGENT with the application/operator name and a monitored, non-example contact address.";
  if (!userAgent || userAgent.length > 200 || /[^\x20-\x7e]/.test(userAgent)) throw new Unavailable(missing);
  const split = userAgent.lastIndexOf(" ");
  const name = userAgent.slice(0, split), contact = userAgent.slice(split + 1);
  const email = contact.replace(/^<([^<>]+)>$|^\(([^()]+)\)$/, (_, a, b) => a ?? b);
  const match = /^[A-Z0-9][A-Z0-9._+-]{0,62}[A-Z0-9_+-]?@((?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,63})$/i.exec(email);
  if (split < 2 || !/^[A-Z0-9][A-Z0-9 &/()._+-]{1,95}$/i.test(name) || !match || email.includes("..") || email.includes(".@") ||
      /^(?:no-?reply|do-?not-?reply|your[._-]?email)@/i.test(email) ||
      /(?:^|\.)(?:example|invalid|localhost|test)(?:\.|$)|(?:^|\.)(?:yourdomain|yourcompany|domain)\.(?:com|org|net)$/i.test(match[1])) {
    throw new Unavailable(missing);
  }
  return userAgent;
}

// Called only with URLs constructed from validated identifiers; HTML hrefs never become request targets.
async function readPage(url: string, limit: number, signal: AbortSignal, userAgent = "CrosscheckPublicResearch/1.0") {
  reserveRead();
  const response = await fetch(url, {
    cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { Accept: "text/html", "User-Agent": userAgent },
  });
  if (response.status === 403 || response.status === 429) throw new Unavailable(`The official source denied the lookup (HTTP ${response.status}). No new evidence was admitted.`);
  if (response.status !== 200 || !response.body || response.url !== url || response.redirected) {
    throw new Error("Publisher did not return the requested document.");
  }
  requireEvidence(/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""), "The source did not serve HTML.");
  requireEvidence(Number(response.headers.get("content-length")) <= limit, "The official document exceeds the acquisition size limit.");
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    requireEvidence(size <= limit && chunks.length < 8192, "The official document exceeds the acquisition size limit.");
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks);
  try {
    const html = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    requireEvidence(html.split("<", 32_001).length <= 32_000);
    const parse = typeof parser === "function" ? parser : parser.parse;
    const doc: Element = parse(html, { comment: false });
    for (const node of doc.querySelectorAll("script,style,template,noscript,iframe,[hidden],[inert],[aria-hidden=true]")) node.remove();
    for (const node of doc.querySelectorAll("[style]")) {
      if (/(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[;\s!]|$))/i.test(node.getAttribute("style") ?? "")) node.remove();
    }
    return doc;
  } catch {
    throw new Unsupported("The publisher returned unsupported HTML or encoding.");
  }
}

// EDGAR's index prints US Eastern civil time. Reject nonexistent and ambiguous wall times.
const eastern = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
function acceptedTime(doc: Element) {
  const head = only(doc.querySelectorAll(".formGrouping .infoHead").filter(el => text(el) === "Accepted"));
  const cell = head.nextElementSibling;
  requireEvidence(cell?.getAttribute("class") === "info");
  const local = text(cell);
  requireEvidence(/^20\d\d-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(local));
  const instants = ["-04:00", "-05:00"].map(offset => Date.parse(local.replace(" ", "T") + offset));
  return new Date(only(instants.filter(ms => Number.isFinite(ms) && eastern.format(ms) === local))).toISOString();
}
function selectExhibit(doc: Element, ref: Extract<Reference, {kind: "sec"}>) {
  requireEvidence(text(only(doc.querySelectorAll("#formName strong"))) === "Form 6-K");
  requireEvidence(text(only(doc.querySelectorAll("#secNum"))) === `SEC Accession No. ${ref.accession}`);
  requireEvidence(/^Infosys (?:Ltd\.?|Limited) \(Filer\) CIK: 0001067491(?: \(see all company filings\))?$/i.test(text(only(doc.querySelectorAll(".companyName")))));
  const publishedAt = acceptedTime(doc);
  requireEvidence(publishedAt.slice(2, 4) === ref.accession.slice(11, 13));
  const files = only(doc.querySelectorAll('table[summary="Document Format Files"]'));
  const candidates: { file: string; number: number }[] = [];
  for (const row of files.querySelectorAll("tr")) {
    const cells = row.querySelectorAll("td");
    if (cells.length !== 5 || text(cells[1]).toUpperCase() !== "FORM OF RELEASE TO STOCK EXCHANGES") continue;
    const file = text(cells[2]);
    if (ref.exhibit && file !== ref.exhibit) continue;
    const number = /^exv99w(\d{2,3})\.htm$/.exec(file);
    const type = /^EX-99\.(\d{1,3})(?: [A-Z ]+)?$/.exec(text(cells[3]));
    const href = only(cells[2].querySelectorAll("a")).getAttribute("href");
    requireEvidence(number && type && +number[1] === +type[1] && +type[1] > 0 &&
      (href === file || href === ref.dir.slice(secOrigin.length) + file || href === ref.dir + file));
    candidates.push({ file, number: +type[1] });
  }
  return { ...only(candidates), publishedAt };
}

const heading = /^Statement of Consolidated Audited Results of Infosys Limited and its subsidiaries for the quarter(?: and (half-year|nine months|year))? ended (March 31|June 30|September 30|December 31), (20\d{2}) prepared in compliance with the Indian Accounting Standards \(Ind-AS\)$/i;
function nextContent(start: Element) {
  let next = start.nextElementSibling;
  // Some releases use a blank table as a page spacer.
  while (next && ["P", "TABLE"].includes(next.tagName) && !text(next) && !next.querySelectorAll("img").length) next = next.nextElementSibling;
  requireEvidence(next);
  return next;
}
type Period = { months: number; periodEnd: string };
function columns(rows: Element[][], title: RegExpExecArray) {
  const lengths: Record<string, number> = { quarter: 3, "half-year": 6, "nine months": 9, year: 12 };
  const [headers, years, audit] = rows;
  requireEvidence(text(headers[0]) === "Particulars" && !text(years[0]) && !text(audit[0]));
  const layout: Period[] = [];
  for (const cell of headers.slice(1)) {
    const m = /^(Quarter|Half-year|Nine months|Year) ended (March 31|June 30|September 30|December 31),$/i.exec(text(cell));
    const span = cell.getAttribute("colspan") ?? "1";
    requireEvidence(m && /^[12]$/.test(span));
    const [name, d] = m[2].split(" ");
    for (let i = 0; i < +span; i++) {
      const year = years[layout.length + 1];
      requireEvidence(year && /^20\d\d$/.test(text(year)));
      layout.push({ months: lengths[m[1].toLowerCase()], periodEnd: day(text(year), months.indexOf(name) + 1, +d) });
    }
  }
  requireEvidence(years.length === layout.length + 1 && audit.length === years.length &&
    audit.slice(1).every(el => text(el) === "Audited") && ![...years, ...audit].some(el => el.getAttribute("colspan")));
  const [name, d] = title[2].split(" ");
  const month = months.indexOf(name) + 1, year = +title[3];
  const end = day(title[3], month, +d);
  // Validate every column against the issuer's printed fiscal layout, including the intervening quarter.
  const quarterEnd = (offset: number) => new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10);
  const expected: Period[] = [
    { months: 3, periodEnd: end }, { months: 3, periodEnd: quarterEnd(-3) }, { months: 3, periodEnd: quarterEnd(-12) },
  ];
  const cumulative = (month + 9) % 12 || 12;
  requireEvidence(cumulative === (title[1] ? lengths[title[1].toLowerCase()] : 3));
  if (cumulative > 3) expected.push({ months: cumulative, periodEnd: end }, { months: cumulative, periodEnd: quarterEnd(-12) });
  if (cumulative < 12) expected.push({ months: 12, periodEnd: `${year}-03-31` });
  requireEvidence(layout.length === expected.length && layout.every((p, i) => p.periodEnd === expected[i].periodEnd && p.months === expected[i].months));
  return layout;
}
function normalizedFact(fields: Omit<PublicFact, "permissions" | "digest">): PublicFact {
  // The portable digest covers the normalized observation and its source/locator.
  // A changing PIB view-state token or EDGAR navigation bar is not a fact revision.
  return { ...fields, digest: hash(JSON.stringify(fields)),
    permissions: { storage: true, processing: true, model: true, display: true, serialize: true, export: true } };
}
function amounts(cells: Element[], width: number) {
  requireEvidence(cells.length === width + 1 && cells.every(c => !c.getAttribute("colspan") && !c.querySelectorAll("img,sup,del,s").length));
  return cells.slice(1).map(cell => {
    const amount = text(cell);
    requireEvidence(/^(?:0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2})$/.test(amount));
    return Number(amount.replaceAll(",", ""));
  });
}
function operatingRows(data: Element[][], width: number) {
  const rows = data.filter(cells => cells.some(c => text(c)));
  const labels = rows.map(cells => text(cells[0]));
  const find = (label: string) => only(rows.map((_, i) => i).filter(i => labels[i] === label));
  const revenue = find("Revenue from operations"), expenses = find("Total expenses"), profit = find("Profit for the period");
  const allocation = find("Profit attributable to:");
  requireEvidence(revenue === 0 && /^Other income, net(?: \(refer to note \d+\([a-z]\)\))?$/i.test(labels[1]) &&
    labels[2]?.toLowerCase() === "total income" && labels[3] === "Expenses" && expenses > 3 &&
    ["Profit before tax", "Profit before exceptional item and tax"].includes(labels[expenses + 1]) &&
    profit > expenses && labels[profit - 1] === "Deferred tax" && labels[profit + 1] === "Other comprehensive income" &&
    allocation > profit && labels[allocation + 1] === "Owners of the company" && labels[allocation + 2] === "Non-controlling interests");
  const values = (i: number) => amounts(rows[i], width);
  const sales = values(revenue), costs = values(expenses), earnings = values(profit);
  const other = values(1), income = values(2), before = values(expenses + 1);
  const owners = values(allocation + 1), minorities = values(allocation + 2);
  requireEvidence(sales.every((s, i) => s + other[i] === income[i] && income[i] - costs[i] === before[i] &&
    owners[i] + minorities[i] === earnings[i]), "The consolidated table cells do not reconcile within the printed columns.");
  return [
    { metric: "operating-revenue", label: labels[revenue], values: sales },
    { metric: "total-expenses", label: labels[expenses], values: costs },
    { metric: "net-profit", label: labels[profit], values: earnings },
  ];
}
function filingFacts(doc: Element, ref: Extract<Reference, {kind: "sec"}>, entry: ReturnType<typeof selectExhibit>) {
  const body = only(doc.querySelectorAll("body"));
  const paragraphs = body.querySelectorAll("p").filter(el => el.parentNode === body);
  const exhibitHeading = paragraphs.find(el => text(el));
  requireEvidence(exhibitHeading && text(exhibitHeading) === `Exhibit 99.${entry.number} Form of Release to Stock Exchanges`);
  const titleNode = only(paragraphs.filter(el => heading.test(text(el))));
  const title = heading.exec(text(titleNode))!;
  const units = nextContent(titleNode);
  requireEvidence(units.tagName === "P");
  const unitText = text(units);
  const symbols = units.querySelectorAll("img");
  requireEvidence(symbols.length === 0 ? /^\(in (?:₹|INR) crore, except per equity share data\)$/i.test(unitText)
    : symbols.length === 1 && symbols[0].getAttribute("src") === "rupee-symbol.gif" && unitText === "(in crore, except per equity share data)");
  const table = nextContent(units);
  requireEvidence(table.tagName === "TABLE" && !table.querySelectorAll("table,[rowspan]").length);
  const rows = table.querySelectorAll("tr").map(el => el.querySelectorAll("td,th"));
  requireEvidence(rows.length >= 6 && rows.length <= 160 && rows.every(r => r.length >= 1 && r.length <= 7));
  const periods = columns(rows, title);
  requireEvidence(periods[0].periodEnd <= entry.publishedAt.slice(0, 10));
  const sourceId = `sec-${ref.accession}-ex99-${entry.number}`;
  return operatingRows(rows.slice(3), periods.length).flatMap(({ metric, label, values }) =>
    periods.map(({ periodEnd, months }, i) => {
      const value = values[i];
      const statement = `Infosys reported consolidated ${label.toLowerCase()} of INR ${value} crore for the ${months} months ended ${periodEnd} (Ind-AS).`;
      return normalizedFact({
        id: `${sourceId}-${metric}-${periodEnd}-${months}m`, eventKey: `infosys:${metric}:${periodEnd}:${months}:consolidated:INR`,
        kind: "filing", sourceId, entity: "Infosys", metric, label, periodEnd, months, scope: "consolidated", basis: "INR",
        unit: "INR crore", value, statement, url: ref.dir + entry.file, publishedAt: entry.publishedAt,
        locator: `6-K ${ref.accession}, Exhibit 99.${entry.number}; consolidated audited Ind-AS results, ${label}, numeric column ${i + 1} (${months} months ended ${periodEnd}).`,
        passage: `${label} | ${months} months ended ${periodEnd} | ${value} INR crore`,
      });
    }));
}

function pibTime(doc: Element) {
  const time = /^Posted On: (\d{1,2}) ([A-Z]{3}) (20\d{2}) (1[0-2]|0?[1-9]):([0-5]\d)\s*(AM|PM) by PIB [A-Za-z ]{2,40}$/.exec(text(only(doc.querySelectorAll("#PrDateTime"))));
  requireEvidence(time);
  const date = day(time[3], months.findIndex(m => m.slice(0, 3).toUpperCase() === time[2]) + 1, +time[1]);
  const hour = +time[4] % 12 + (time[6] === "PM" ? 12 : 0);
  return { date, publishedAt: new Date(`${date}T${pad(hour)}:${time[5]}:00+05:30`).toISOString() };
}
const namedDay = "([A-Z][a-z]+) (\\d{1,2}), (20\\d{2})";
const changeSentence = /^(?:(?:The )?(?:Reserve Bank of India(?: \(RBI\))?|RBI)(?: has)? (cut|reduced|lowered|raised|increased)|(?:The )?(?:(?:RBI's |Reserve Bank of India's )?Monetary Policy Committee(?: \(MPC\))?|RBI MPC)(?: unanimously)? (?:voted|decided) to (cut|reduce|lower|raise|increase)) (?:the |its )?(?:policy )?repo rate(?: under the liquidity adjustment facility \(LAF\))? by ([1-9]\d{0,2}) (?:basis points(?: \(bps\))?|bps)(?: from (\d{1,2}(?:\.\d{1,2})?)\s*(?:%|per cent))?(?: to|, bringing it (?:down|up) to) (\d{1,2}(?:\.\d{1,2})?)\s*(?:%|per cent)(?: with immediate effect| and reverse repo rate by [1-9]\d{0,2} basis points to \d{1,2}(?:\.\d{1,2})?%)?\.$/i;
function policyFacts(doc: Element, ref: Extract<Reference, {kind: "pib"}>, cutoff: number) {
  requireEvidence(text(only(doc.querySelectorAll("#MinistryName"))) === "Ministry of Finance" &&
    text(only(doc.querySelectorAll("#ReleaseId"))) === `(Release ID: ${ref.id})`, "This is not the requested Ministry of Finance release.");
  const { date, publishedAt } = pibTime(doc);
  eligible(publishedAt, cutoff);
  const title = text(only(doc.querySelectorAll("#Titleh2")));
  requireEvidence(/^(?:RBI|Reserve Bank of India|Monetary Policy Committee)\b/i.test(title) && !/["“”‘’]|\b(?:views?|survey|expected|comment|reaction|industry)\b/i.test(title));
  const body = only(doc.querySelectorAll("#pibReleaseBody"));
  // Read only the Ministry's own lead, optionally following its dateline. No tables, quotations,
  // interview transcripts, links, captions or syndicated/embedded passages can supply a value.
  const first = only(body.querySelectorAll("p:first-child").filter(el => el.parentNode === body));
  const dateline = new RegExp(`^:?\\s*(?:[A-Za-z ]{2,32}[,:|]\\s*)?${namedDay}$`).exec(text(first));
  if (dateline) requireEvidence(day(dateline[3], months.indexOf(dateline[1]) + 1, +dateline[2]) === date);
  const lead = dateline ? first.nextElementSibling : first;
  requireEvidence(lead?.tagName === "P" && lead.querySelectorAll("*").every(el => ["SPAN", "B", "STRONG", "I", "EM", "BR"].includes(el.tagName)));
  const words = text(lead).replaceAll("’", "'");
  const firstSentence = /^(.{1,550}?\.(?=\s|$))/.exec(words);
  requireEvidence(firstSentence);
  let sentence = firstSentence[1];
  // Publication alone does not date a decision. A later report may explicitly date an earlier change.
  let decisionDay = date;
  const dated = new RegExp(`^On ${namedDay}, (.+)$`).exec(sentence);
  if (dated) {
    decisionDay = day(dated[3], months.indexOf(dated[1]) + 1, +dated[2]);
    requireEvidence(decisionDay <= date && sentence === words);
    sentence = dated[4];
  } else if (/^Today, /i.test(sentence)) {
    requireEvidence(sentence === words);
    sentence = sentence.slice(7);
  } else {
    const declared = new RegExp(`^ This has been declared by RBI Governor (?:Shri )?[A-Za-z ]{3,60} in a press conference, here today \\(${namedDay}\\)\\.`).exec(words.slice(sentence.length));
    requireEvidence(declared && day(declared[3], months.indexOf(declared[1]) + 1, +declared[2]) === date, "The Ministry release does not explicitly date a supported RBI repo decision.");
  }
  const change = changeSentence.exec(sentence);
  requireEvidence(change, "The Ministry release does not state a supported, unambiguous policy repo change.");
  const up = /^(?:rais|increas)/i.test(change[1] || change[2]);
  const delta = +change[3] * (up ? 1 : -1), level = +change[5], before = Math.round(level * 100) - delta;
  requireEvidence(before >= 0 && before < 10000 && (!change[4] || Math.round(+change[4] * 100) === before) &&
    !(up ? /bringing it down/i : /bringing it up/i).test(sentence));
  const sourceId = `pib-mof-${ref.id}`;
  requireEvidence(/\b(?:RBI|Reserve Bank of India)\b/i.test(sentence) || /^(?:RBI|Reserve Bank of India)\b/i.test(title));
  const statement = `RBI ${up ? "raised" : "cut"} the policy repo rate by ${Math.abs(delta)} basis points to ${level}% on ${decisionDay}.`;
  return [
    { metric: "repo-rate", label: "Policy repo rate reported by the Ministry of Finance", basis: "level", unit: "%", value: level },
    { metric: "repo-change", label: "Policy repo rate change reported by the Ministry of Finance", basis: "change", unit: "bps", value: delta },
  ].map(field => normalizedFact({
    ...field, id: `${sourceId}-${field.metric}`, eventKey: `rbi:${field.metric}:${decisionDay}`, sourceId, kind: "policy",
    entity: "RBI", scope: "India", months: null, periodEnd: decisionDay, publishedAt, url: ref.url, statement,
    locator: `Ministry of Finance, PIB release ${ref.id}; dated lead decision paragraph.`,
    passage: `Ministry of Finance (PIB), reported ${date}: RBI policy repo rate ${level}%; signed change ${delta} basis points on ${decisionDay}.`,
  }));
}

async function acquire(ref: Reference, cutoff: number): Promise<Result> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    let facts: PublicFact[];
    if (ref.kind === "pib") {
      // Build the English Delhi edition ourselves rather than follow a publisher locale redirect.
      const page = await readPage(`${ref.url}&reg=3&lang=2`, 768 * 1024, controller.signal);
      facts = policyFacts(page, ref, cutoff);
    } else {
      const userAgent = secIdentity();
      const index = await readPage(ref.index, 128 * 1024, controller.signal, userAgent);
      const exhibit = selectExhibit(index, ref);
      eligible(exhibit.publishedAt, cutoff);
      const page = await readPage(ref.dir + exhibit.file, 768 * 1024, controller.signal, userAgent);
      facts = filingFacts(page, ref, exhibit);
    }
    return { status: "verified", facts, message: rights };
  } catch (error) {
    if (error instanceof Unsupported) return { status: "unsupported", facts: [], message: error.message };
    if (error instanceof Unavailable) return { status: "unavailable", facts: [], message: error.message };
    return { status: "unavailable", facts: [], message: "The official source lookup did not complete. No new evidence was admitted." };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

const pending = new Map<string, Promise<Result>>();
/** Server only. Acquisition never reads local evidence, sends visitor text, or persists source pages. */
export async function acquirePublicReference(url: string, cutoff: string): Promise<Result> {
  const ref = reference(url);
  if (!ref) return { status: "unsupported", facts: [], message: "Only approved Infosys EDGAR 6-K or Ministry of Finance PIB release references are eligible." };
  let at: number;
  try { at = cutoffTime(cutoff); }
  catch { return { status: "unsupported", facts: [], message: "Invalid review cutoff." }; }
  const key = `${ref.url}:${at}`;
  const active = pending.get(key);
  if (active) return active;
  if (pending.size >= 2) return { status: "unavailable", facts: [], message: "The official-source lookup budget is temporarily exhausted." };
  const job = acquire(ref, at).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}
