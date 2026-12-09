// node scripts/source-public-evidence.ts [--offline | --from-dir <download-directory>]
// Default: GET only these official documents and check the working tree's pins.
// For a local check, download each rawUrl using the basename in the offline report.
// Output is a receipt, never HTML, a rewritten pin, or an admission to the registry.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { publicSources } from "../src/lib/public-source-data.ts";
import { publicFacts, type PublicFact } from "../src/lib/public-registry.ts";
import { cleanText, sourceHtml, type SourceElement } from "../src/lib/market-refresh.ts";

const sources = Object.values(publicSources);
type Source = typeof sources[number];
const archives = new Map(sources.map(s => [s.rawUrl, s]));
const dateEvidenceUrl = publicSources.policy.publicationUrl;
const annualDateUrl = publicSources.annual.publicationUrl;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function limitFor(url: string) {
  if (url === dateEvidenceUrl || url === annualDateUrl) return 384 * 1024;
  const source = archives.get(url);
  if (!source) throw new Error("URL is not in the public-source manifest.");
  return source.rawBytes + 1024; // Enough to distinguish a small publisher edit from an oversized response.
}

export async function acquireBytes(url: string, transport = fetch): Promise<Buffer> {
  const limit = limitFor(url);
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await transport(url, {
      redirect: "error", credentials: "omit", signal: controller.signal,
      headers: { "Accept-Encoding": "identity", ...(new URL(url).hostname === "www.sec.gov" && {
        "User-Agent": process.env.CROSSCHECK_SEC_USER_AGENT ||
          "Crosscheck-Promptwaves public evidence (https://github.com/Sarvesh5273/crosscheck-promptwaves)",
      }) },
    });
    if (res.status !== 200 || res.redirected || res.url !== url || !res.body) throw new Error(`Publisher unavailable (HTTP ${res.status} or redirected response).`);
    if (Number(res.headers.get("content-length")) > limit) throw new Error("Publisher content exceeds byte limit.");
    const mime = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const expected = url.endsWith(".txt") ? "text/plain" : url.endsWith(".pdf") ? "application/pdf" : "text/html";
    if (mime !== expected) throw new Error("Unexpected publisher content type.");
    const reader = res.body.getReader(), pieces: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > limit || pieces.length >= 32_768) throw new Error("Publisher content exceeds streaming limit.");
      pieces.push(value);
    }
    return Buffer.concat(pieces, n);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function localBytes(source: Source, directory: string) {
  const file = await open(join(directory, basename(new URL(source.rawUrl).pathname)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat(), max = limitFor(source.rawUrl);
    if (!stat.isFile() || stat.size > max) throw new Error("Expected a bounded regular document file.");
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== stat.size) throw new Error("Document changed during read.");
    return bytes.subarray(0, size);
  } finally { await file.close(); }
}

/** In this exhibit a bold, stand-alone paragraph introduces the next speaker.
 * A matching quote elsewhere in the call cannot establish who answered whom. */
export function verifyTranscriptTurns(doc: SourceElement, facts: readonly PublicFact[]) {
  const turns: { speaker: string; paragraphs: string[] }[] = [];
  for (const paragraph of doc.querySelectorAll("p")) {
    const text = cleanText(paragraph);
    if (!text) continue;
    if (cleanText(paragraph.querySelector("b,strong")) === text) turns.push({ speaker: text, paragraphs: [] });
    else turns.at(-1)?.paragraphs.push(text);
  }
  const located = new Map<string, number>();
  for (const fact of facts) {
    const matches = turns.flatMap((turn, i) => turn.paragraphs.some(p => p.includes(fact.passage)) ? [i] : []);
    const speaker = turns[matches[0]]?.speaker;
    if (matches.length !== 1 || !speaker || (fact.speaker && fact.speaker !== speaker) ||
        !fact.locator.includes(speaker) || !fact.statement.includes(speaker)) {
      throw new Error(`Transcript passage does not identify the attributed speaker: ${fact.id}`);
    }
    located.set(fact.id, matches[0]);
  }
  for (const answer of facts.filter(f => f.replyTo)) {
    const question = facts.find(f => f.id === answer.replyTo);
    if (question?.kind !== "question" || located.get(question.id)! + 1 !== located.get(answer.id)) {
      throw new Error(`Transcript reply does not immediately follow its cited question: ${answer.id}`);
    }
  }
}

function checkDocument(source: Source, bytes: Buffer) {
  const rawSha256 = hash(bytes);
  if (source.rawSha256 !== rawSha256 || source.rawBytes !== bytes.length) {
    throw new Error("Source bytes differ from the reviewed pin.");
  }
  if ("start" in source) {
    const document = bytes.subarray(source.start, source.end);
    const header = bytes.subarray(0, 2000).toString("ascii").split("</SEC-HEADER>")[0];
    if (!header.includes(`<ACCEPTANCE-DATETIME>${source.acceptanceET}\n`) ||
        !document.subarray(0, 220).includes(Buffer.from(`<FILENAME>${source.filename}\n`)) ||
        !document.subarray(-20).includes(Buffer.from("</DOCUMENT>\n")) || hash(document) !== source.digest) {
      throw new Error("EDGAR submission header or exhibit byte range no longer matches.");
    }
    // Parse only after the original bytes match. Table excerpts retain cell
    // boundaries so finding the right digits in unrelated prose isn't enough.
    const doc = sourceHtml(document), text = cleanText(doc);
    const printedRows = new Set(doc.querySelectorAll("tr").map(tr =>
      tr.querySelectorAll("td,th").map(cleanText).filter(Boolean).join(" | ")));
    const facts = publicFacts.filter(f => f.sourceId === source.id);
    if (source.id === publicSources.transcript.id) verifyTranscriptTurns(doc, facts);
    for (const fact of facts) {
      for (const excerpt of fact.passage.split("\n")) {
        const found = excerpt.includes(" | ") ? printedRows.has(excerpt) : text.includes(excerpt);
        if (!found) throw new Error(`Reviewed passage does not match the filing: ${fact.id}`);
      }
    }
  }
  return { rawSha256, bytes: bytes.length };
}

export async function auditSources(mode: "live" | "local" | "offline", directory = "") {
  const output = [];
  const captures = new Map<string, Promise<Buffer>>();
  for (const source of sources) {
    const pin = { id: source.id, reviewedOn: "2026-12-09", publishedAt: source.publishedAt, url: source.url, publicationUrl: source.publicationUrl,
      rawUrl: source.rawUrl, filename: basename(new URL(source.rawUrl).pathname), rawSha256: source.rawSha256,
      digest: source.digest, digestKind: source.digestKind, termsUrl: source.termsUrl, allowedUses: source.allowedUses };
    if (mode === "offline") { output.push({ ...pin, status: "offline-pin" }); continue; }
    let bytes: Buffer;
    try {
      if (!captures.has(source.rawUrl)) captures.set(source.rawUrl, mode === "local" ? localBytes(source, directory) : acquireBytes(source.rawUrl));
      bytes = await captures.get(source.rawUrl)!;
    } catch (err) {
      output.push({ ...pin, status: "offline-pin", reason: (err as Error).message }); continue;
    }
    try {
      const actual = checkDocument(source, bytes);
      let dateStatus = "as-filed SGML header";
      if (!("start" in source)) {
        dateStatus = "reviewed publication page pin";
        if (mode === "live") {
          let page: Buffer;
          try { page = await acquireBytes(source.publicationUrl); }
          catch (err) {
            output.push({ ...pin, status: "raw-match-date-offline", actual, dateStatus, reason: (err as Error).message });
            continue;
          }
          const text = page.toString().replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
          if (source === publicSources.policy ? !text.includes("09 APR 2025 6:14PM by PIB Delhi") || !page.includes(source.rawUrl)
            : !text.includes("2026-06-15 11:03:56")) throw new Error("Publication time or linked document is unconfirmed.");
          dateStatus = "live publication page";
        }
      }
      output.push({ ...pin, status: `${mode}-match`, actual, dateStatus });
    } catch (err) {
      output.push({ ...pin, status: "requires-review", reason: (err as Error).message });
    }
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!(args.length === 0 || (args.length === 1 && args[0] === "--offline") || (args.length === 2 && args[0] === "--from-dir"))) {
    throw new Error("Usage: node scripts/source-public-evidence.ts [--offline | --from-dir DIRECTORY]");
  }
  const mode = args.length === 0 ? "live" : args[0] === "--offline" ? "offline" : "local";
  const results = await auditSources(mode, args[1]);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), mode, results }, null, 2));
  if (mode !== "offline" && !results.every(r => r.status === `${mode}-match`)) process.exitCode = 1;
}
