import { execFile } from "node:child_process";
import {
  asOfTime, cleanText, companyDocumentUrl, companyIndexes, indiaDay, readResearchSource, sourceHash, sourceHtml,
} from "./market-refresh.ts";

export type CompanyKind = keyof typeof companyIndexes;
export type CompanyTone = "issuer-favorable" | "administrative" | "undetermined";
export type CompanyTopic = "collaboration" | "capability-assessment" | "share-allotment" | "investor-meeting" | "publication";
export type CompanyItem = {
  id: string; eventId: string; kind: CompanyKind; issuer: "Infosys Limited"; published: string;
  title: string; passage: string; locator: string; digest: string; url: string; evidenceUrl: string;
  retrievedAt: string; sourceSha256: string; indexUrl: string; indexSha256: string; indexRetrievedAt: string;
  evidenceFormat: "release-html" | "filing-pdf-page-1" | "issuer-index-html"; evidenceSha256: string;
  originalLinks: string[]; topic: CompanyTopic; sentiment: CompanyTone; method: "issuer-wording-v1"; uncertainty: "high";
};
export type CompanySource = {
  kind: CompanyKind; url: string; attemptedAt: string; retrievedAt: string | null; sourceSha256: string | null;
  status: "retrieved" | "cached" | "partial" | "fallback" | "unavailable"; error: string | null;
  excludedAfterCutoff: number;
};
export type CompanyModelFact = Pick<CompanyItem, "eventId" | "kind" | "published" | "topic" | "sentiment" | "uncertainty"> & {
  sourceStatus: CompanySource["status"]; statement: string;
};
export type CompanyFeed = {
  asOf: string; usage: "private-research-only"; sources: CompanySource[]; items: CompanyItem[]; modelFacts: CompanyModelFact[];
};
type Capture = Awaited<ReturnType<typeof readResearchSource>>;
type Listing = { url: string; title: string; published: string; passage: string; anchor: string };
const maxPerSource = 2;
const months = "January February March April May June July August September October November December".split(" ");
const minute = 60_000;
const retention = 7 * 24 * 60 * minute;

function printedDate(raw: string) {
  const date = /^([A-Z][a-z]+) (\d{1,2}), (20\d\d)$/.exec(raw);
  if (!date || !months.includes(date[1])) return null;
  const day = `${date[3]}-${String(months.indexOf(date[1]) + 1).padStart(2, "0")}-${date[2].padStart(2, "0")}`;
  const value = Date.parse(`${day}T00:00Z`);
  return Number.isFinite(value) && new Date(value).toISOString().startsWith(day) ? day : null;
}
function printable(value: string, limit: number) {
  return value.length > 0 && value.length <= limit && !/[<>\p{Cf}\p{Cc}]/u.test(value);
}
function visible(published: string, retrievedAt: string, cutoff: number | undefined) {
  const capture = Date.parse(retrievedAt);
  if (!Number.isFinite(capture) || published > indiaDay(capture)) return false;
  // For live collection this document has just been observed; finish the snapshot after all reads.
  if (cutoff === undefined) return true;
  // A date-only release captured later cannot establish availability *during* that same day.
  return published < indiaDay(cutoff) || (published === indiaDay(cutoff) && capture <= cutoff);
}
function list(capture: Capture, kind: CompanyKind, cutoff: number | undefined) {
  const root = sourceHtml(capture.bytes);
  const cards = root.querySelectorAll("#pr_list .pr-list-item");
  if (!cards.length || cards.length > 160) throw new Error("Issuer index layout unavailable");
  const found: Listing[] = [];
  let excludedAfterCutoff = 0;
  for (const card of cards) {
    const heading = card.querySelector("h2");
    const link = heading?.querySelector("a");
    const href = link?.getAttribute("href") ?? "";
    if (!href.startsWith("/") || href.startsWith("//")) continue;
    const url = "https://www.infosys.com" + href;
    if (!companyDocumentUrl(url, kind)) continue;
    const published = printedDate(cleanText(card.querySelector(".pr-right-items span")));
    if (!published) throw new Error("Issuer index date unrecognized");
    if (!visible(published, capture.retrievedAt, cutoff)) { excludedAfterCutoff++; continue; }
    const title = cleanText(link);
    const passage = cleanText(card.querySelector(".pr-para"));
    const anchor = heading?.getAttribute("id") ?? "";
    if (!printable(title, 320) || !printable(passage, 2000) || !/^[A-Za-z]+-pr-list-\d{1,3}$/.test(anchor)) {
      throw new Error("Issuer index entry unrecognized");
    }
    if (!found.some(x => x.url === url)) found.push({ url, published, title, passage, anchor });
  }
  if (!found.length && !excludedAfterCutoff) throw new Error("Issuer returned no supported document links");
  found.sort((a, b) => b.published.localeCompare(a.published));
  return { entries: found.slice(0, maxPerSource), excludedAfterCutoff };
}

// Decode *only* the first page with an optional, local PDF reader in a bounded child.
// No document becomes executable, no links are resolved, no extracted text is sent to a model.
const extractFirstPage = `
import io, resource, sys
resource.setrlimit(resource.RLIMIT_CPU, (2, 2))
if sys.platform.startswith("linux"):
    resource.setrlimit(resource.RLIMIT_AS, (256 * 1024**2, 256 * 1024**2))
try:
    from pypdf import PdfReader
except ImportError:
    sys.exit(42)
reader = PdfReader(io.BytesIO(sys.stdin.buffer.read(5 * 1024**2 + 1)), strict=True)
sys.stdout.buffer.write((reader.pages[0].extract_text() or "")[:5200].encode("utf-8"))
`;
function pdfFirstPage(bytes: Buffer): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = execFile("python3", ["-B", "-E", "-c", extractFirstPage], {
      cwd: "/", timeout: 3000, killSignal: "SIGKILL", maxBuffer: 32 * 1024, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: process.env.NODE_ENV },
    }, (error, out) => {
      if (!error) return resolve(out);
      if (error.code === 42 || (error as NodeJS.ErrnoException).code === "ENOENT") return resolve(null);
      reject(new Error("PDF first page could not be parsed within reader limits"));
    });
    child.stdin?.on("error", () => { /* A missing parser or early exit closes the pipe. */ });
    child.stdin?.end(bytes);
  });
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, " ").trim();
function excerpt(s: string) {
  if (!printable(s, 5000)) throw new Error("Publication passage invalid");
  if (s.length <= 480) return s;
  const end = s.lastIndexOf(" ", 479);
  if (end < 100) throw new Error("Publication passage unrecognized");
  return s.slice(0, end) + "…";
}

function tone(kind: CompanyKind, title: string, passage: string): CompanyTone {
  if (kind === "filing" && ["investor-meeting", "share-allotment"].includes(topic(kind, title, passage))) return "administrative";
  // Attribute self-descriptions only when the title AND opening paragraph use that framing.
  // Agreements, financial results, awards by others and unsupported claims carry no directional signal.
  const negated = /\b(?:not|never|no longer|denies?|denied|disputes?|claimed|alleged)\b/i;
  if (kind === "news" && !negated.test(`${title} ${passage}`)) {
    const headline = /^Infosys\s+(.+)$/i.exec(title)?.[1] ?? "";
    const assertion = /\bannounced that it has\s+([^.!?]+)/i.exec(passage)?.[1] ?? "";
    const milestone = /^becomes? (?:the )?(?:(?:world|industry)[’']s )?first (?:organi[sz]ation|company) to (achieve|be assessed)\b/i;
    const rankingClaim = /^(?:been )?positioned as a leader in\b/i;
    const selfAssessment = milestone.exec(headline)?.[1].toLowerCase() === "achieve" &&
      milestone.exec(assertion)?.[1].toLowerCase() === "be assessed";
    const ranking = rankingClaim.test(headline) && rankingClaim.test(assertion);
    if (selfAssessment || ranking) return "issuer-favorable";
  }
  return "undetermined";
}

function topic(kind: CompanyKind, title: string, passage: string): CompanyTopic {
  if (/\b(?:not|denies?|denied|no longer|conditional on|terminated|cancelled|alleged)\b/i.test(`${title} ${passage}`)) return "publication";
  if (kind === "filing") {
    if (/\ballotment\b/i.test(title) && /\bshares?\b/i.test(title) &&
        /\b(?:company|issuer) (?:has )?allotted [\d,]+ (?:equity )?shares\b/i.test(passage)) return "share-allotment";
    if (/\binvestor meetings?\b/i.test(title) &&
        /\b(?:management|representatives?)\b.{0,32}\bwill (?:be participating|attend)\b/i.test(passage)) return "investor-meeting";
  } else {
    if (/\bcollaboration\b/i.test(title) && /\btoday announced a (?:long-term |strategic )?collaboration\b/i.test(passage)) return "collaboration";
    if (/\bmaturity\b/i.test(title) && /\bto be assessed at maturity level\b/i.test(passage)) return "capability-assessment";
  }
  return "publication";
}

async function document(kind: CompanyKind, listing: Listing, index: Capture, cutoff: number | undefined): Promise<CompanyItem> {
  const capture = await readResearchSource(listing.url);
  if (!visible(listing.published, capture.retrievedAt, cutoff)) throw new Error("Publication availability at cutoff unknown");
  let evidenceFormat: CompanyItem["evidenceFormat"] = "issuer-index-html";
  let evidenceUrl = companyIndexes[kind] as string;
  let locator = `#${listing.anchor}: linked filing description (.pr-para); PDF bytes checked, no PDF passage verified`;
  let passage = excerpt(listing.passage);
  let evidenceSha256 = index.sourceSha256;
  if (kind === "news") {
    const html = sourceHtml(capture.bytes);
    const canonical = html.querySelector('link[rel="canonical"]')?.getAttribute("href");
    const main = html.querySelector("main");
    const title = cleanText(main?.querySelector("h1"));
    const date = cleanText(main?.querySelector(".location-date")).match(/[A-Z][a-z]+ \d{1,2}, 20\d\d$/)?.[0];
    if (canonical !== listing.url || normalize(title) !== normalize(listing.title) || printedDate(date ?? "") !== listing.published) {
      throw new Error("Release identity, title or publication date differs from index");
    }
    const paragraphs = main!.querySelectorAll("p");
    const dateIndex = paragraphs.findIndex(p => (p.getAttribute("class") ?? "").split(/\s+/).includes("location-date"));
    const lead = cleanText(paragraphs[dateIndex + 1]);
    if (dateIndex < 0 || !/\bInfosys\b/.test(lead)) throw new Error("Release lead unavailable");
    passage = excerpt(lead);
    locator = "main / first body paragraph after .location-date";
    evidenceFormat = "release-html";
    evidenceUrl = listing.url;
    evidenceSha256 = capture.sourceSha256;
  } else {
    const firstPage = await pdfFirstPage(capture.bytes);
    if (firstPage) {
      const text = firstPage.replace(/\r/g, "").trim();
      const letter = /NATIONAL STOCK EXCHANGE OF INDIA LIMITED[\s\S]{0,180}?\b([A-Z][a-z]+ \d{1,2}, 20\d\d)\s+Dear Sir\s*\/\s*Madam,\s*(?:Subject|Sub)\s*:\s*([^\n]+)\n\s*([\s\S]+?)(?:\n\s*\n|$)/i.exec(text);
      if (letter && /For Infosys Limited/i.test(text)) {
        if (printedDate(letter[1]) !== listing.published || normalize(letter[2]) !== normalize(listing.title)) {
          throw new Error("Filing letter title or publication date differs from index");
        }
        passage = excerpt(letter[3].replace(/\s+/gu, " ").trim());
        evidenceFormat = "filing-pdf-page-1";
        evidenceUrl = listing.url;
        evidenceSha256 = capture.sourceSha256;
        locator = "PDF p. 1 / exchange letter, first paragraph after Subject";
      }
    }
  }
  const id = `infy-doc-${sourceHash(listing.url).slice(0, 24)}`;
  // A mirrored PDF or an identically dated/titled release with the same lead is one publication event.
  const eventKey = kind === "filing" ? capture.sourceSha256 : JSON.stringify([listing.published, normalize(listing.title), normalize(passage)]);
  return {
    id, eventId: `infy-event-${sourceHash(eventKey).slice(0, 24)}`, kind, issuer: "Infosys Limited",
    published: listing.published, title: listing.title, passage, locator, digest: sourceHash(passage), url: listing.url,
    evidenceUrl, retrievedAt: capture.retrievedAt, sourceSha256: capture.sourceSha256,
    indexUrl: companyIndexes[kind], indexSha256: index.sourceSha256, indexRetrievedAt: index.retrievedAt,
    evidenceFormat, evidenceSha256, originalLinks: [listing.url],
    topic: topic(kind, listing.title, passage), sentiment: tone(kind, listing.title, passage), method: "issuer-wording-v1", uncertainty: "high",
  };
}

type Slice = { source: CompanySource; items: CompanyItem[] };
async function refreshSource(kind: CompanyKind, cutoff: number | undefined, previous?: CompanyFeed): Promise<Slice> {
  const url = companyIndexes[kind];
  const now = Date.now();
  const priorSource = previous?.sources.find(s => s.kind === kind && s.url === url);
  const retained = priorSource?.retrievedAt && now >= Date.parse(priorSource.retrievedAt) &&
    now - Date.parse(priorSource.retrievedAt) <= retention;
  const prior = retained ? (previous?.items ?? []).filter(i => i.kind === kind && companyDocumentUrl(i.url, kind) &&
    Date.parse(i.retrievedAt) <= now && visible(i.published, i.retrievedAt, cutoff ?? now)).slice(0, maxPerSource) : [];
  const priorCutoff = Date.parse(previous?.asOf ?? "");
  const cacheCompatible = previous && priorSource && (cutoff === priorCutoff ||
    (!priorSource.error && !priorSource.excludedAfterCutoff && (cutoff ?? now) >= priorCutoff));
  if (cacheCompatible && (retained || priorSource.status === "unavailable")) {
    const age = now - Date.parse(priorSource.attemptedAt);
    if (age >= 0 && age < (priorSource.error ? minute : 15 * minute)) {
      return { source: { ...priorSource, status: priorSource.error ? priorSource.status : "cached" }, items: prior };
    }
  }
  const attemptedAt = new Date(now).toISOString();
  let index: Capture | undefined;
  let excludedAfterCutoff = 0;
  try {
    index = await readResearchSource(url);
    const listing = list(index, kind, cutoff);
    excludedAfterCutoff = listing.excludedAfterCutoff;
    const results = await Promise.allSettled(listing.entries.map(entry => document(kind, entry, index!, cutoff)));
    const items = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
    const failed = results.length - items.length;
    if (failed && !items.length) throw new Error("No linked original could be verified");
    return { items, source: { kind, url, attemptedAt, retrievedAt: index.retrievedAt, sourceSha256: index.sourceSha256,
      excludedAfterCutoff, status: failed ? "partial" : "retrieved", error: failed ? `${failed} linked original(s) unavailable or unsupported` : null } };
  } catch {
    return { items: prior, source: { kind, url, attemptedAt, status: prior.length ? "fallback" : "unavailable",
      retrievedAt: prior.length ? priorSource!.retrievedAt : index?.retrievedAt ?? null,
      sourceSha256: prior.length ? priorSource!.sourceSha256 : index?.sourceSha256 ?? null,
      excludedAfterCutoff, error: index ? "Index layout or linked original could not be verified" : "Issuer index unavailable, oversized, or timed out" } };
  }
}

function distinct(items: CompanyItem[]) {
  const events: CompanyItem[] = [];
  for (const item of items.sort((a, b) => a.published.localeCompare(b.published) || a.url.localeCompare(b.url))) {
    const existing = events.find(e => e.eventId === item.eventId || e.url === item.url || e.sourceSha256 === item.sourceSha256 ||
      (e.published === item.published && normalize(e.title) === normalize(item.title) && normalize(e.passage) === normalize(item.passage)));
    if (!existing) events.push({ ...item, originalLinks: [...item.originalLinks] });
    else existing.originalLinks = [...new Set([...existing.originalLinks, ...item.originalLinks])].slice(0, 4);
  }
  return events.sort((a, b) => b.published.localeCompare(a.published) || a.url.localeCompare(b.url));
}

function refreshChannels(cutoff: number | undefined, previous?: CompanyFeed) {
  return Promise.all((["news", "filing"] as const).map(kind => refreshSource(kind, cutoff, previous)));
}
function feedResult(asOfISO: string, slices: Slice[]): CompanyFeed {
  const items = distinct(slices.flatMap(s => s.items));
  const modelFacts = items.map(({ eventId, kind, published, topic, sentiment, uncertainty }) => {
    const sourceStatus = slices.find(slice => slice.source.kind === kind)!.source.status;
    return { eventId, kind, published, topic, sentiment, uncertainty, sourceStatus,
      statement: `Infosys published ${kind === "news" ? "a newsroom release" : "an exchange filing"} on ${published}.` };
  });
  return { asOf: asOfISO, usage: "private-research-only", sources: slices.map(s => s.source), items, modelFacts };
}

/** Historical review: never move the supplied cutoff to accommodate a late retrieval. */
export async function refreshCompanyFeed(asOfISO: string, previous?: CompanyFeed): Promise<CompanyFeed> {
  return feedResult(asOfISO, await refreshChannels(asOfTime(asOfISO), previous));
}

/** Server-clock live snapshot, including date-only publications observed by completion.
 * `previous` must be an authenticated receipt. Only modelFacts contains model-safe strings. */
export async function refreshLiveCompanyFeed(previous?: CompanyFeed): Promise<CompanyFeed> {
  const slices = await refreshChannels(undefined, previous);
  // Use actual readings only. Include receipt instants in case the wall clock was adjusted during I/O.
  const finish = Math.max(Date.now(), ...slices.flatMap(({ source, items }) => [
    Date.parse(source.attemptedAt), ...(source.retrievedAt ? [Date.parse(source.retrievedAt)] : []),
    ...items.flatMap(item => [Date.parse(item.indexRetrievedAt), Date.parse(item.retrievedAt)]),
  ]));
  return feedResult(new Date(finish).toISOString(), slices);
}
