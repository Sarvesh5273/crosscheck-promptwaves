import { createHash, randomUUID } from "node:crypto";
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { researchClock } from "./clock.ts";

const prefix = "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=";
const termsUrl = "https://www.rbi.org.in/Scripts/Disclaimer.aspx";
const locator = "Resolution body: first decision sentence in numbered paragraph 2.";
const numericId = /^[1-9]\d{0,7}$/;
const maxPageBytes = 512 * 1024;
const months = "January February March April May June July August September October November December".split(" ");

function trackedDir() { return join(process.cwd(), "data", "policy-releases"); }
function liveDir() { return join(process.cwd(), ".local", "policy-releases"); }
function sha256(bytes: string | Buffer) { return createHash("sha256").update(bytes).digest("hex"); }

function releaseId(url: string) {
  if (typeof url !== "string" || !url.startsWith(prefix)) return null;
  const id = url.slice(prefix.length);
  return numericId.test(id) ? id : null;
}

function validDay(day: string) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

function printedDay(year: string, monthName: string, day: string) {
  const month = months.findIndex(m => m === monthName || m.slice(0, 3) === monthName) + 1;
  const date = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (!validDay(date)) throw new Error("Invalid RBI publication or meeting date");
  return date;
}

// This is deliberately a reader for one observed RBI resolution layout. If
// the heading, date, meeting or paragraph moves, do not hunt elsewhere for a rate.
function plainText(fragment: string) {
  const text = fragment.replace(/<\/?(?:b|strong|em|i|sup)>/gi, "")
    .replace(/<br\s*\/?>|&nbsp;|&#160;/gi, " ").replace(/\s+/gu, " ").trim();
  if (/[<>&\p{Cf}\p{Cc}]/u.test(text)) throw new Error("Unexpected markup in RBI decision");
  return text;
}

function meetingRange(title: string, published: string) {
  const match = /^(?:Monetary Policy Statement, \d{4}-\d{2} )?Resolution of the (?:Monetary Policy Committee|MPC)[: ]+(([A-Z][a-z]+) (\d{1,2}) to (\d{1,2}), (\d{4}))$/.exec(title);
  if (!match || printedDay(match[5], match[2], match[4]) !== published ||
      printedDay(match[5], match[2], match[3]) > published) {
    throw new Error("Expected a dated MPC resolution ending on the publication day");
  }
  return match[1];
}

function decisionFields(html: string) {
  const marker = '<div id="doublescroll">';
  const start = html.indexOf(marker);
  if (start < 0 || html.indexOf(marker, start + marker.length) !== -1) throw new Error("Missing RBI release container");
  const block = html.slice(start, start + 20_000);
  const body = '<tr class="tablecontent1">';
  const boundary = block.indexOf(body);
  if (boundary < 0) throw new Error("Missing RBI release body");
  const headerCell = /<td align="(right|center)" class="tableheader">\s*<b>([^<]{1,320})<\/b>\s*<\/td>/g;
  const headers = [...block.slice(0, boundary).matchAll(headerCell)];
  if (headers.length !== 2 || headers[0][1] !== "right" || headers[1][1] !== "center") {
    throw new Error("Missing RBI release date and title");
  }
  const date = /^Date\s*:\s*([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(plainText(headers[0][2]));
  if (!date) throw new Error("Missing RBI publication day");
  const published = printedDay(date[3], date[1], date[2]);
  const title = plainText(headers[1][2]);
  const range = meetingRange(title, published);
  const [heading, meetingHtml, decisionHtml] = block.slice(boundary + body.length).split("</p>", 3);
  if (!/^\s*<td>\s*<table [^>]{1,300}>\s*<tr>\s*<td>\s*<p class="head">Monetary Policy Decisions$/.test(heading) ||
      !meetingHtml?.trimStart().startsWith("<p>") || !decisionHtml?.trimStart().startsWith("<p>")) {
    throw new Error("Missing MPC decision section");
  }
  const meetingText = plainText(meetingHtml.trimStart().slice(3));
  const meeting = /^The Monetary Policy Committee \(MPC\) held its \d+(?:st|nd|rd|th) meeting from (.+?),? under the chairmanship of /.exec(meetingText);
  if (meeting?.[1] !== range) throw new Error("MPC meeting and release dates do not agree");
  const paragraph = plainText(decisionHtml.trimStart().slice(3));
  const firstSentence = /^2\. (.+?\.(?= |$))/.exec(paragraph);
  if (!firstSentence) throw new Error("Missing paragraph 2 decision");
  return { published, title, passage: firstSentence[1] };
}

function rates(passage: string) {
  const subject = /^(?:After (?:assessing|a detailed assessment of|an assessment of) [a-zA-Z ,–-]{1,220}, the MPC|The MPC) /.exec(passage);
  if (!subject) throw new Error("Missing MPC decision");
  const vote = /^(?:voted|decided)(?: unanimously)? to (increase|raise|reduce|lower) (?:its|the) (?:policy )?repo rate /.exec(passage.slice(subject[0].length));
  if (!vote) throw new Error("Unsupported MPC policy repo decision");
  const units = passage.slice(subject[0].length + vote[0].length).replace(/^under the liquidity adjustment facility \(LAF\) /, "");
  const match = /^by ([1-9]\d{0,3}) (?:bps|basis points(?: \(bps\))?)(?: from (\d{1,2}(?:\.\d{1,2})?) per cent)? to (\d{1,2}(?:\.\d{1,2})?) per cent(?: with immediate effect)?\.$/.exec(units);
  if (!match) throw new Error("Unsupported or missing MPC rate units");
  const changeBps = Number(match[1]) * (["reduce", "lower"].includes(vote[1]) ? -1 : 1);
  const afterBps = Math.round(Number(match[3]) * 100);
  const beforeBps = afterBps - changeBps;
  if (beforeBps < 0 || beforeBps >= 10000 || (match[2] && Math.round(Number(match[2]) * 100) !== beforeBps)) {
    throw new Error("Inconsistent MPC rate levels");
  }
  return { changeBps, beforePct: beforeBps / 100, afterPct: afterBps / 100 };
}

type Fields = ReturnType<typeof decisionFields>;

function documentFor(id: string, fields: Fields, retrieved: string, sourceSha256: string) {
  // The page prints an Indian calendar day; the capture clock records a UTC instant.
  const indiaDay = researchClock(new Date(retrieved)).reviewDate;
  if (fields.published > indiaDay) throw new Error("RBI release postdates its retrieval");
  return Object.freeze({
    id: `rbi-pr-${id}`, url: prefix + id, ...fields, retrieved, locator, ...rates(fields.passage),
    digest: sha256(fields.passage), sourceSha256, termsUrl,
  });
}

export type PolicyDocument = ReturnType<typeof documentFor>;

class PolicyLookupError extends Error {
  readonly status: "unavailable" | "not-found" | "unsupported-document";
  constructor(status: PolicyLookupError["status"], message: string, cause?: unknown) {
    super(message, { cause });
    this.status = status;
  }
}

async function acquire(id: string, timeoutMs: number): Promise<PolicyDocument> {
  // No caller controls the host, path, query keys, headers or redirect destination.
  if (!numericId.test(id)) throw new Error("Unsupported RBI release id");
  const url = prefix + id;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: "error", signal: controller.signal, cache: "no-store", credentials: "omit",
      headers: { Accept: "text/html" },
    });
    if (response.status === 404 || response.status === 410) {
      throw new PolicyLookupError("not-found", "RBI has no release at this reference.");
    }
    if (response.status !== 200) throw new PolicyLookupError("unavailable", "RBI did not return the requested release.");
    if (response.url !== url || response.redirected || !response.body ||
        !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
      throw new PolicyLookupError("unsupported-document", "RBI did not return the requested HTML release.");
    }
    if (Number(response.headers.get("content-length")) > maxPageBytes) {
      throw new PolicyLookupError("unsupported-document", "RBI release exceeds size limit.");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxPageBytes) throw new PolicyLookupError("unsupported-document", "RBI release exceeds size limit.");
      chunks.push(value);
    }
    const raw = Buffer.concat(chunks);
    try {
      const fields = decisionFields(new TextDecoder("utf-8", { fatal: true }).decode(raw));
      return documentFor(id, fields, new Date().toISOString(), sha256(raw));
    } catch (cause) {
      throw new PolicyLookupError("unsupported-document", "RBI returned no supported, internally consistent rate-change resolution.", cause);
    }
  } catch (cause) {
    if (cause instanceof PolicyLookupError) throw cause;
    throw new PolicyLookupError("unavailable", "The RBI lookup did not complete.", cause);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }

class InvalidPolicyFile extends Error {}

function readReceipt(dir: string, id: string): PolicyDocument | null {
  const file = join(dir, `${id}.json`);
  let json: string;
  try {
    const stat = lstatSync(/* turbopackIgnore: true */ file);
    if (!stat.isFile() || stat.size > 8192) throw new InvalidPolicyFile("Invalid policy receipt file");
    json = readFileSync(/* turbopackIgnore: true */ file, "utf8");
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  try {
    return parseReceipt(id, json);
  } catch (cause) {
    throw new InvalidPolicyFile("Invalid policy receipt", { cause });
  }
}

function parseReceipt(id: string, json: string) {
  const stored = JSON.parse(json);
  if (!stored || typeof stored.title !== "string" || typeof stored.passage !== "string" ||
      !validDay(stored.published) || typeof stored.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(stored.sourceSha256) ||
      typeof stored.retrieved !== "string" || new Date(stored.retrieved).toISOString() !== stored.retrieved) {
    throw new Error("Invalid policy receipt");
  }
  meetingRange(stored.title, stored.published);
  const { title, passage, published } = stored;
  const doc = documentFor(id, { title, passage, published }, stored.retrieved, stored.sourceSha256);
  if (!Object.entries(doc).every(([key, value]) => stored[key] === value)) throw new Error("Policy receipt mismatch");
  return doc;
}

function lookup(id: string) {
  return readReceipt(trackedDir(), id) ?? readReceipt(liveDir(), id);
}

// Select by the replay's opening date, never from a user claim or the latest rate.
export function openingPolicy(pinned: readonly PolicyDocument[] = [], day = "2026-12-04"): PolicyDocument {
  const candidates = pinned.length ? pinned : policyDocuments(day, "checkpoint");
  const matching = candidates.filter(doc => doc.published === day);
  if (matching.length !== 1) {
    throw new Error("Private policy baseline unavailable: supply one reviewed operator resolution for the opening date under data/policy-releases/.");
  }
  return matching[0];
}

// Historical replay is based on public availability (publication day), not
// the day this installation happened to download its copy. No network I/O.
export function policyDocuments(asOf: string, scope: "checkpoint" | "archive" = "archive"): PolicyDocument[] {
  if (!validDay(asOf)) return [];
  const docs = new Map<string, PolicyDocument>();
  for (const dir of scope === "checkpoint" ? [trackedDir()] : [trackedDir(), liveDir()]) {
    let names: string[];
    try {
      names = readdirSync(/* turbopackIgnore: true */ dir);
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    for (const name of names) {
      const id = /^([1-9]\d{0,7})\.json$/.exec(name)?.[1];
      if (!id || docs.has(id)) continue;
      try {
        const doc = readReceipt(dir, id);
        if (!doc) throw new Error("Policy receipt disappeared while reading the archive.");
        docs.set(id, doc);
      } catch (error) {
        // A malformed optional local import is not evidence. I/O failures and
        // damage to the reviewed checkpoint must reach the operator.
        if (!(dir === liveDir() && error instanceof InvalidPolicyFile)) throw error;
        console.warn(`Ignoring invalid optional local policy import: ${id}`);
      }
    }
  }
  return [...docs.values()].filter(doc => doc.published <= asOf)
    .sort((a, b) => a.published.localeCompare(b.published) || a.id.localeCompare(b.id));
}

/** Old v2 tokens referenced installed files. Only recover local releases the signed audit actually used. */
export function legacyPolicyDocuments(asOf: string, referencedIds: Set<string>): PolicyDocument[] {
  const docs = policyDocuments(asOf, "checkpoint");
  for (const reference of referencedIds) {
    const id = /^rbi-pr-([1-9]\d{0,7})$/.exec(reference)?.[1];
    if (!id || docs.some(doc => doc.id === reference)) continue;
    const doc = readReceipt(liveDir(), id);
    if (!doc || doc.published > asOf) throw new Error(`Missing legacy policy receipt: ${reference}`);
    docs.push(doc);
  }
  return docs;
}

function publish(dir: string, id: string, doc: PolicyDocument) {
  mkdirSync(dir, { recursive: true });
  const temporary = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try { writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`); }
    finally { closeSync(fd); }
    // Readers only see a complete file. A second worker cannot replace the first receipt.
    try { linkSync(temporary, join(dir, `${id}.json`)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally {
    unlinkSync(temporary);
  }
  const installed = readReceipt(dir, id);
  if (!installed) throw new Error("Policy receipt disappeared");
  return installed;
}

/** Operator CLI. A snapshot installs a separately reviewed receipt under data/policy-releases/. */
export async function importPolicyRelease(reference: string, snapshot = false): Promise<PolicyDocument> {
  const id = numericId.test(reference) ? reference : releaseId(reference);
  if (!id) throw new Error("Expected a supported RBI release id or exact resolution URL");
  const known = lookup(id);
  if (known && !snapshot) return known;
  return publish(snapshot ? trackedDir() : liveDir(), id, known ?? await acquire(id, 10_000));
}

// Per server process: at most four uncached lookups per minute and two in flight.
// Include failures in the budget and coalesce simultaneous requests for the same id.
const attempts = new Map<string, number>();
const pending = new Map<string, Promise<PolicyDocument>>();

type PolicyLookup =
  | { status: "found"; document: PolicyDocument }
  | { status: "unsupported-reference" | "after-cutoff" | "limited" | PolicyLookupError["status"]; reason: string };

/** Request path: a read from the publisher. Never consult or publish a mutable server cache. */
export async function lookupPolicySource(source: string, asOf: string): Promise<PolicyLookup> {
  const id = releaseId(source);
  if (!id || !validDay(asOf)) return { status: "unsupported-reference", reason: "Not a supported RBI release reference." };
  let request = pending.get(id);
  if (!request) {
    const now = Date.now();
    for (const [key, start] of attempts) if (now - start >= 60_000) attempts.delete(key);
    if (attempts.has(id) || attempts.size >= 4 || pending.size >= 2) {
      return { status: "limited", reason: "The RBI lookup budget is temporarily exhausted. This claim was not checked against a new release." };
    }
    attempts.set(id, now);
    request = acquire(id, 4_000).finally(() => pending.delete(id));
    pending.set(id, request);
  }
  try {
    const doc = await request;
    return doc.published <= asOf ? { status: "found", document: doc }
      : { status: "after-cutoff", reason: "The RBI release was published after the review cutoff." };
  } catch (error) {
    if (error instanceof PolicyLookupError) return { status: error.status, reason: error.message };
    throw error;
  }
}

/** Compatibility for local import/cache callers. Desk requests use lookupPolicySource instead. */
export async function ensurePolicySource(source: string, asOf: string): Promise<PolicyDocument | null> {
  const id = releaseId(source);
  if (!id || !validDay(asOf)) return null;
  const checkpoint = readReceipt(trackedDir(), id);
  if (checkpoint) return checkpoint.published <= asOf ? checkpoint : null;
  try {
    const local = readReceipt(liveDir(), id);
    if (local) return local.published <= asOf ? local : null;
  } catch (error) {
    if (error instanceof InvalidPolicyFile) {
      console.warn(`Cannot use invalid optional local policy import: ${id}`);
      return null;
    }
    throw error;
  }
  const result = await lookupPolicySource(source, asOf);
  if (result.status !== "found") return null;
  const installed = publish(liveDir(), id, result.document);
  return installed.published <= asOf ? installed : null;
}
