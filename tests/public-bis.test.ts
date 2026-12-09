import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { acquireBisReference, bisSeriesUrl, isBisReference, pinnedBisFacts } from "../src/lib/public-bis.ts";
import receipts from "../src/lib/public-sources/bis-policy-levels.json" with { type: "json" };
import { factsAt } from "../src/lib/public-registry.ts";
import { verifyPublicSubmission } from "../src/lib/public-shock.ts";

const [april, october] = receipts.captures;
const csv = (row = october.row) => `${receipts.header}\n${row}\n`;
const testTime = new Date("2026-12-10T10:00:00Z");
const response = (url: string, text: string, init: ResponseInit = {}) => Object.defineProperty(
  new Response(text, { headers: { "content-type": "text/csv;charset=UTF-8" }, ...init }), "url", { value: url });

test("a BIS level cannot prove an RBI decision, and does not invalidate a separate official decision record", t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  const cutoff = testTime.toISOString(), facts = factsAt(cutoff);
  const pib = facts.find(f => f.sourceId === "pib-2120509")!;
  const bis = facts.find(f => f.availabilityBasis === "retrieval" && f.periodEnd === "2025-04-09")!;
  const check = (sourceUrl?: string) => verifyPublicSubmission({ text: "RBI cut its policy repo rate by 25 basis points to 6% on April 9, 2025.",
    cutoff, acceptedIds: [bis.id], sourceUrl }, facts)[0];
  assert.equal(check(bis.url).status, "unverified");
  for (const source of [undefined, pib.url]) {
    assert.equal(check(source).status, "supported");
    assert.deepEqual(check(source).factIds, [pib.id]);
  }
});

test("retained origin bytes, SHA-256, source, unit, exact observation dates and capture-time admission", t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  const pinned = pinnedBisFacts("now");
  assert.deepEqual(pinned.map(f => [f.periodEnd, f.value]), [["2025-04-09", 6], ["2026-10-19", 5.5]]);
  for (const [i, capture] of receipts.captures.entries()) {
    const bytes = Buffer.from(csv(capture.row));
    assert.equal(bytes.length, capture.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), capture.sha256);
    const f = pinned[i];
    assert.equal(f.digest, capture.sha256);
    assert.equal(f.requestUrl, capture.url);
    assert.equal(f.url, capture.url);
    assert.equal(f.publishedAt, capture.retrievedAt);
    assert.equal(f.retrievedAt, f.publishedAt);
    assert.equal(f.availabilityBasis, "retrieval");
    assert.match(f.statement, /Reserve Bank of India, via Bank for International Settlements/);
    assert.doesNotMatch(f.statement, /\b(announced|cut|hiked|voted|effective|unchanged)\b/i);
    assert.equal(f.termsUrl, "https://data.bis.org/help/legal");
    assert.ok(!pinnedBisFacts(new Date(Date.parse(capture.retrievedAt) - 1).toISOString()).some(row => row.id === f.id));
    assert.ok(pinnedBisFacts(capture.retrievedAt).some(row => row.id === f.id));
  }
  assert.deepEqual(pinnedBisFacts("2026-10-31"), []);
});

test("only exact references; no fetch for unsupported targets, invalid cutoffs or unwitnessed replay vintages", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected network call"); });
  for (const url of [bisSeriesUrl, april.url.split("?")[0], april.url, october.url]) assert.ok(isBisReference(url));
  for (const url of [bisSeriesUrl + "#x", bisSeriesUrl.replace("D.IN", "M.IN"), bisSeriesUrl.replace("data.bis.org", "data.bis.org.invalid"),
    bisSeriesUrl.replace("https:", "http:"), october.url + "&redirect=https://example.org", april.url.replace("2025-04-09", "2025-04-10")]) {
    assert.equal(isBisReference(url), false);
    assert.equal((await acquireBisReference(url, "now")).status, "unsupported");
  }
  for (const cutoff of ["2026-02-30", "2026-12-09T11:11:11", "yesterday", ""]) {
    assert.equal((await acquireBisReference(bisSeriesUrl, cutoff)).status, "unsupported");
  }
  for (const url of [bisSeriesUrl, october.url]) {
    const historical = await acquireBisReference(url, "2026-10-31T23:59:59.999Z");
    assert.equal(historical.status, "unavailable");
    assert.deepEqual(historical.facts, []);
  }
  assert.equal((await acquireBisReference(october.url, october.retrievedAt)).status, "verified");
  assert.equal(fetch.mock.callCount(), 0);
});

test("portal acquisition constructs a bounded GET; an exact recheck preserves the original eligible receipt", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, "https://stats.bis.org/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/D.IN");
    assert.equal(target.searchParams.get("c[TIME_PERIOD]"), "ge:2026-09-12+le:2026-12-10");
    assert.equal(target.searchParams.get("lastNObservations"), "1");
    assert.equal(target.searchParams.get("format"), "csv");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal);
    return response(url, csv());
  });
  const got = await acquireBisReference(bisSeriesUrl, testTime.toISOString());
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(got.status, "verified");
  assert.deepEqual(got.facts, [pinnedBisFacts("now")[1]]);
  assert.match(got.message, /Direct BIS check/);
});

test("a newly witnessed response cannot be backdated even to the start of the same request", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  const different = csv(october.row.replace("2026-10-19", "2026-10-20"));
  t.mock.method(globalThis, "fetch", async (url: string) => {
    t.mock.timers.tick(10);
    return response(url, different);
  });
  const late = await acquireBisReference(bisSeriesUrl, testTime.toISOString());
  assert.equal(late.status, "unavailable");
  assert.deepEqual(late.facts, []);
  const live = await acquireBisReference(bisSeriesUrl, "now");
  assert.equal(live.status, "verified");
  assert.equal(live.facts[0].publishedAt, new Date(testTime.getTime() + 20).toISOString());
  assert.equal(live.facts[0].periodEnd, "2026-10-20");
});

test("rejects wrong, suppressed, ambiguous, missing, oversized or misdirected responses", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: testTime });
  let result: (url: string) => Response;
  t.mock.method(globalThis, "fetch", async (url: string) => result(url));
  for (const row of [
    october.row.replace("D,IN", "M,IN"), october.row.replace("D,IN", "D,ID"), october.row.replace("368,0", "368,3"),
    october.row.replace("Reserve Bank of India,", "Other source,"), october.row.replace("5.5,A,F", "5.5,A,C"),
    october.row.replace("5.5,A,F", "5.5,E,F"), october.row.replace("5.5,A,F", "NaN,A,F"),
    october.row.replace("2026-10-19", "2026-10-32"), october.row.replace("2026-10-19", "2026-12-11"),
    october.row.replace("2026-10-19", "2026-08-01"), october.row + "\n" + october.row, "x".repeat(8193),
  ]) {
    result = url => response(url, csv(row));
    assert.equal((await acquireBisReference(bisSeriesUrl, "now")).status, "unavailable");
  }
  for (const wrong of [
    (url: string) => response(url, csv(), { status: 429 }),
    (url: string) => response(url, csv(), { headers: { "content-type": "text/html" } }),
    () => response("https://example.org/", csv()),
    () => { throw Error("Offline"); },
  ]) {
    result = wrong;
    assert.equal((await acquireBisReference(bisSeriesUrl, "now")).status, "unavailable");
  }
  assert.equal((await acquireBisReference(october.url, "now")).status, "unavailable");
  assert.equal(pinnedBisFacts("now")[1].publishedAt, october.retrievedAt);
});
