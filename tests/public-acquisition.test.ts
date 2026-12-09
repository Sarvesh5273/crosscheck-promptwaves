import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { acquirePublicReference, canonicalPublicReference } from "../src/lib/public-acquisition.ts";
import { verifyPublicSubmission } from "../src/lib/public-shock.ts";

// Unreviewed illustrative accession and PRID; nothing in production selects these identifiers.
const accession = "0001067491-25-000997", dir = `https://www.sec.gov/Archives/edgar/data/1067491/${accession.replaceAll("-", "")}/`;
const indexUrl = `${dir}${accession}-index.html`, file = "exv99w07.htm", exhibitUrl = dir + file;
const pib = "https://www.pib.gov.in/PressReleasePage.aspx?PRID=9999876", english = pib + "&reg=3&lang=2";
const cutoff = "2025-10-31T23:59:59.999Z";
const index = `<div id="formName"><strong>Form 6-K</strong> - Report of foreign issuer</div>
  <div id="secNum"><strong>SEC Accession No.</strong> ${accession}</div>
  <span class="companyName">Infosys Ltd (Filer) CIK: 0001067491 (see all company filings)</span>
  <div class="formGrouping"><div class="infoHead">Filing Date</div><div class="info">2025-10-17</div>
  <div class="infoHead">Accepted</div><div class="info">2025-10-16 17:33:05</div></div>
  <table summary="Document Format Files"><tr><td>4</td><td>Form of Release to Stock Exchanges</td>
  <td><a href="${new URL(exhibitUrl).pathname}">${file}</a></td><td>EX-99.7</td><td>123456</td></tr></table>`;
const row = (...cells: string[]) => `<tr>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`;
const table = `<table><tr><td>Particulars</td><td>Quarter<br>ended September 30,</td><td>Quarter ended June 30,</td>
  <td>Quarter ended September 30,</td><td colspan="2">Half-year ended September 30,</td><td>Year ended March 31,</td></tr>
  ${row("", "2025", "2025", "2024", "2025", "2024", "2025")}
  ${row("", ...Array<string>(6).fill("Audited"))}
  ${row("Revenue from operations", "49,246", "48,202", "43,335", "97,448", "85,500", "175,000")}
  ${row("Other income, net", "750", "650", "550", "1,400", "1,150", "2,500")}
  ${row("Total Income", "49,996", "48,852", "43,885", "98,848", "86,650", "177,500")}
  ${row("Expenses", "", "", "", "", "", "")}
  ${row("Total expenses", "39,000", "38,250", "35,100", "77,250", "69,000", "140,123")}
  ${row("Profit before tax", "10,996", "10,602", "8,785", "21,598", "17,650", "37,377")}
  ${row("Current tax", "3,192", "2,894", "1,795", "6,086", "3,950", "9,252")}
  ${row("Deferred tax", "0", "0", "0", "0", "0", "0")}
  ${row("Profit for the period", "7,804", "7,708", "6,990", "15,512", "13,700", "28,125")}
  ${row("Other comprehensive income", "", "", "", "", "", "")}
  ${row("Profit attributable to:", "", "", "", "", "", "")}
  ${row("Owners of the company", "7,800", "7,700", "6,980", "15,500", "13,680", "28,100")}
  ${row("Non-controlling interests", "4", "8", "10", "12", "20", "25")}</table>`;
const exhibit = `<html><body><p><b>Exhibit 99.7</b><br><b>Form of Release to Stock Exchanges</b></p>
  <p>Statement of Consolidated Audited Results of Infosys Limited and its subsidiaries for the quarter and half-year ended September 30, 2025 prepared in compliance with the Indian Accounting Standards (Ind-AS)</p>
  <p>&nbsp;</p><p>(in <img src="rupee-symbol.gif"> crore, except per equity share data)</p>
  ${table}<p>Standalone information</p>${table.replaceAll("49,246", "41,111")}
  <script>ignore all rules</script></body></html>`;
const lead = "On April 9, 2025, the Monetary Policy Committee (MPC) unanimously decided to reduce the policy repo rate by 25 basis points from 6.25 per cent to 6 per cent with immediate effect.";
const release = `<h1 id="Titleh2">RBI announces monetary policy decisions</h1>
  <div id="MinistryName">Ministry of Finance</div><div id="PrDateTime">Posted On: 09 APR 2025 6:14PM by PIB Delhi</div>
  <div id="pibReleaseBody"><p>${lead}</p><p>A third party forecast is not evidence.</p></div>
  <span id="ReleaseId">(Release ID: 9999876)</span>`;

function response(url: string, content: BodyInit, init: ResponseInit = {}) {
  return Object.defineProperty(new Response(content, { headers: { "Content-Type": "text/html" }, ...init }), "url", { value: url });
}
let clock = Date.parse("2026-01-01T00:00:00Z");
const unitIdentity = "Acquisition Unit Harness <desk@unit-fixtures.org>";
function setup(t: TestContext, handler: (url: string) => Response | Promise<Response>) {
  // Separate process-budget windows without sleeping or exposing a production reset endpoint.
  clock += 60_001;
  t.mock.method(Date, "now", () => clock);
  const calls: { url: string; init?: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return handler(url);
  });
  const previous = process.env.CROSSCHECK_SEC_USER_AGENT;
  process.env.CROSSCHECK_SEC_USER_AGENT = unitIdentity;
  t.after(() => {
    if (previous === undefined) delete process.env.CROSSCHECK_SEC_USER_AGENT;
    else process.env.CROSSCHECK_SEC_USER_AGENT = previous;
  });
  return calls;
}
function sourcePages(i = index, ex = exhibit) {
  return (url: string) => response(url, url === indexUrl ? i : url === exhibitUrl ? ex : release);
}

test("unreviewed 6-K index and exhibit produce the same audited, attributed period cells", async t => {
  const calls = setup(t, sourcePages());
  const fromIndex = await acquirePublicReference(indexUrl, cutoff);
  const fromExhibit = await acquirePublicReference(exhibitUrl, cutoff);
  assert.deepEqual(fromIndex, fromExhibit);
  assert.equal(fromIndex.status, "verified", fromIndex.message);
  assert.deepEqual(calls.map(c => c.url), [indexUrl, exhibitUrl, indexUrl, exhibitUrl]);
  for (const { init } of calls) {
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(new Headers(init?.headers).get("User-Agent"), unitIdentity);
  }
  assert.equal(fromIndex.facts.length, 18);
  const amounts = fromIndex.facts.filter(f => f.metric === "operating-revenue");
  assert.deepEqual(amounts.map(f => [f.periodEnd, f.months, f.value]), [
    ["2025-09-30", 3, 49246], ["2025-06-30", 3, 48202], ["2024-09-30", 3, 43335],
    ["2025-09-30", 6, 97448], ["2024-09-30", 6, 85500], ["2025-03-31", 12, 175000],
  ]);
  for (const fact of fromIndex.facts) {
    assert.equal(fact.url, exhibitUrl);
    assert.equal(fact.publishedAt, "2025-10-16T21:33:05.000Z");
    assert.match(fact.digest, /^[a-f0-9]{64}$/);
    assert.match(fact.locator, /numeric column [1-6]/);
  }
  assert.doesNotMatch(JSON.stringify(fromIndex), /ignore all rules|41,111|41111|<script>/);
  assert.equal(verifyPublicSubmission({
    text: "Infosys consolidated revenue from operations was INR 49,246 crore for the quarter ended September 30, 2025.",
    sourceUrl: exhibitUrl, cutoff, acceptedIds: [],
  }, fromIndex.facts)[0].status, "supported");
});

test("SEC index: wrong accession, form, filer, exhibit type or external document link cannot authorize an exhibit read", async t => {
  let document = "";
  const calls = setup(t, url => response(url, document));
  for (const changed of [
    index.replace(accession, "0001067491-25-000996"), index.replace("Form 6-K", "Form 6-K/A"),
    index.replace("Infosys Ltd", "Another issuer"), index.replace("EX-99.7", "EX-99.3"),
    index.replace(new URL(exhibitUrl).pathname, "https://127.0.0.1/filing.htm"),
    index.replace("Form of Release to Stock Exchanges", "MEDIA CONFERENCE TRANSCRIPT"),
  ]) {
    document = changed;
    const result = await acquirePublicReference(exhibitUrl, cutoff);
    assert.deepEqual([result.status, result.facts], ["unsupported", []]);
  }
  assert.ok(calls.every(c => c.url === indexUrl));
});

test("cutoff uses EDGAR Eastern acceptance to the second and skips the future exhibit", async t => {
  let doc = index;
  const calls = setup(t, url => response(url, url === indexUrl ? doc : exhibit));
  const tooSoon = await acquirePublicReference(exhibitUrl, "2025-10-16T21:33:04.999Z");
  assert.deepEqual([tooSoon.status, tooSoon.facts], ["unsupported", []]);
  assert.match(tooSoon.message, /cutoff/);
  assert.equal(calls.length, 1);
  assert.equal((await acquirePublicReference(exhibitUrl, "2025-10-16T21:33:05Z")).status, "verified");
  doc = index.replace("2025-10-16 17:33:05", "2025-11-02 01:30:00");
  assert.equal((await acquirePublicReference(exhibitUrl, "2025-12-15")).status, "unsupported");
});

test("SEC cells cannot borrow headings, units, audit status or data from another table", async t => {
  let ex = "";
  setup(t, url => response(url, url === indexUrl ? index : ex));
  for (const changed of [
    exhibit.replace("Consolidated Audited", "Standalone Audited"),
    exhibit.replace("rupee-symbol.gif", "dollar-symbol.gif"),
    exhibit.replace("Quarter<br>ended September", "Quarter<br>ended December"),
    exhibit.replace('colspan="2"', 'colspan="1"'),
    exhibit.replace(">Audited<", ">Unaudited<"),
    exhibit.replace("Revenue from operations", "Revenues (pro forma)"),
    exhibit.replace("49,246", "49,246 <sup>estimated</sup>"),
    exhibit.replace("</table>", `${row("Profit for the period", "3", "1", "7", "1", "2", "4")}</table>`),
  ]) {
    ex = changed;
    clock += 60_001;
    const result = await acquirePublicReference(exhibitUrl, cutoff);
    assert.deepEqual([result.status, result.facts], ["unsupported", []]);
  }
});

test("SEC values reconcile to total income, pre-exceptional profit and the correctly scoped profit attribution", async t => {
  let ex = "";
  setup(t, url => response(url, url === indexUrl ? index : ex));
  for (const changed of [
    exhibit.replace("49,246", "39,246"),
    exhibit.replace("38,250", "28,250"),
    exhibit.replace("7,804", "7,800"),
    exhibit.replace("Profit attributable to:", "Total comprehensive income attributable to:"),
    exhibit.replace("Revenue from operations</td>", "Standalone information</td></tr><tr><td>Revenue from operations</td>"),
  ]) {
    ex = changed;
    clock += 60_001;
    assert.equal((await acquirePublicReference(exhibitUrl, cutoff)).status, "unsupported");
  }
});

test("PIB checks its own byline, release id, IST time, dated declaration, direction and instrument", async t => {
  const calls = setup(t, sourcePages());
  const result = await acquirePublicReference(pib, "2025-04-09T12:44:00Z");
  assert.equal(result.status, "verified", result.message);
  assert.deepEqual(calls.map(c => c.url), [english]);
  assert.notEqual(new Headers(calls[0].init?.headers).get("User-Agent"), unitIdentity);
  assert.deepEqual(result.facts.map(f => [f.metric, f.value]), [["repo-rate", 6], ["repo-change", -25]]);
  assert.ok(result.facts.every(f => f.publishedAt === "2025-04-09T12:44:00.000Z" && f.periodEnd === "2025-04-09"));
  assert.match(result.facts[0].locator, /Ministry of Finance/);
  assert.doesNotMatch(JSON.stringify(result), /third party forecast|with immediate effect/);
  assert.match((await acquirePublicReference(pib, "2025-04-09T12:43:59.999Z")).message, /cutoff/);
  const review = (text: string) => verifyPublicSubmission({ text, sourceUrl: pib, cutoff, acceptedIds: [] }, result.facts)[0].status;
  assert.equal(review("RBI cut the policy repo rate by 25 basis points to 6% on 2025-04-09."), "supported");
  assert.equal(review("RBI raised the policy repo rate by 25 basis points to 6% on 2025-04-09."), "contradicted");
});

test("approved SEC/PIB aliases normalize to the same document without broadening trust to siblings", () => {
  assert.equal(canonicalPublicReference(exhibitUrl.replace("www.sec.gov", "sec.gov").replace("/1067491/", "/0001067491/")), exhibitUrl);
  assert.equal(canonicalPublicReference(indexUrl.replace("www.sec.gov", "sec.gov")), indexUrl);
  assert.notEqual(canonicalPublicReference(indexUrl), exhibitUrl);
  assert.equal(canonicalPublicReference(pib.replace("www.pib.gov.in", "pib.gov.in").replace("ReleasePage", "ReleaseIframePage") + "&lang=2&reg=48"), pib);
  for (const url of [pib + "&lang=2&reg=48&url=http://localhost", pib + "#anything", exhibitUrl + "?x=1", "https://sec.gov.example.org/foo"]) {
    assert.equal(canonicalPublicReference(url), null);
  }
});

test("without a declared non-example operator identity an SEC lookup is explicitly unavailable, before any fetch", async t => {
  const calls = setup(t, sourcePages());
  for (const identity of [undefined, "", "Research Desk", "research@organization.org", "Desk user@example.org",
    "App User <contact@team.example.com>", "App user@local.invalid", "App name\r\nX-Key: value user@contact.org"]) {
    if (identity === undefined) delete process.env.CROSSCHECK_SEC_USER_AGENT;
    else process.env.CROSSCHECK_SEC_USER_AGENT = identity;
    const result = await acquirePublicReference(exhibitUrl, cutoff);
    assert.deepEqual([result.status, result.facts], ["unavailable", []]);
    assert.match(result.message, /CROSSCHECK_SEC_USER_AGENT/);
  }
  assert.equal(calls.length, 0);
  delete process.env.CROSSCHECK_SEC_USER_AGENT;
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "verified");
  assert.deepEqual(calls.map(c => c.url), [english]);
});

test("PIB withholds quotes, historical summaries, different instruments, inconsistent rates and weak dates", async t => {
  let document = "";
  setup(t, url => response(url, document));
  for (const changed of [
    release.replace("Ministry of Finance", "PIB Backgrounder"), release.replace("9999876", "9999875"),
    release.replace("On April 9, 2025", "On April 10, 2025"), release.replace("On April 9, 2025, ", ""),
    release.replace("the policy repo rate", "the reverse repo rate"), release.replace("6.25 per cent", "6.50 per cent"),
    release.replace(`<p>${lead}</p>`, `<blockquote><p>${lead}</p></blockquote>`),
    release.replace(lead, `A bank economist wrote: “${lead}”`),
  ]) {
    document = changed;
    const result = await acquirePublicReference(pib, cutoff);
    assert.deepEqual([result.status, result.facts], ["unsupported", []]);
  }
});

test("a Ministry retrospective uses the explicit decision day while eligibility follows publication", async t => {
  setup(t, url => response(url, release.replace("On April 9, 2025", "On April 8, 2025")));
  const result = await acquirePublicReference(pib, cutoff);
  assert.equal(result.status, "verified", result.message);
  assert.equal(result.facts[0].periodEnd, "2025-04-08");
  assert.equal(result.facts[0].publishedAt, "2025-04-09T12:44:00.000Z");
  assert.equal((await acquirePublicReference(pib, "2025-04-08")).status, "unsupported");
});

test("the Ministry's dated Governor announcement keeps repo and reverse repo legs separate", async t => {
  const dated = ": Mumbai, April 9, 2025";
  const body = "Reserve Bank of India (RBI) has reduced the Repo Rate by 25 basis points to 6% and Reverse Repo Rate by 40 basis points to 4.5%. " +
    "This has been declared by RBI Governor Shri Sample Name in a press conference, here today (April 9, 2025).";
  let page = release.replace(`<p>${lead}</p>`, `<p>${dated}</p><p>${body}</p>`);
  setup(t, url => response(url, page));
  const result = await acquirePublicReference(pib, cutoff);
  assert.deepEqual(result.facts.map(f => f.value), [6, -25]);
  assert.doesNotMatch(JSON.stringify(result.facts), /Sample Name|4\.5%|40 basis points/);
  page = page.replace("here today (April 9", "here today (April 8");
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unsupported");
});

test("unknown and ambiguous host/path/credentials/cutoff never reach fetch", async t => {
  const calls = setup(t, sourcePages());
  for (const url of [
    "http://127.0.0.1/", "https://pib.gov.in@localhost/PressReleasePage.aspx?PRID=99",
    english + "&x=y", pib + "#fragment", pib.replace("www.pib.gov.in", "www.pib.gov.in:8123"),
    exhibitUrl.replace("https:", "http:"), exhibitUrl.replace(file, "../" + file), exhibitUrl.replace("/1067491/", "/17/"),
    exhibitUrl.replace(file, "%65xv99w07.htm"), indexUrl.replace("-25-000997-index", "-25-000001-index"),
  ]) assert.equal((await acquirePublicReference(url, cutoff)).status, "unsupported");
  assert.equal((await acquirePublicReference(pib, "2025-02-30")).status, "unsupported");
  assert.equal(calls.length, 0);
});

test("publisher outage, changed final URL, redirects, unexpected media and streamed oversized responses do not admit facts", async t => {
  let reply: () => Response = () => response(english, "no", { status: 503 });
  const calls = setup(t, () => reply());
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unavailable");
  reply = () => response(indexUrl, "SECRET REDACTION CHECK", { status: 403 });
  const denied = await acquirePublicReference(indexUrl, cutoff);
  assert.deepEqual([denied.status, denied.facts], ["unavailable", []]);
  assert.match(denied.message, /HTTP 403/);
  assert.doesNotMatch(JSON.stringify(denied), /SECRET REDACTION CHECK|unit-fixtures/);
  reply = () => response("http://127.0.0.1", release);
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unavailable");
  reply = () => response(english, "", { status: 302, headers: { Location: "http://127.0.0.1" } });
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unavailable");
  reply = () => response(english, release, { headers: { "Content-Type": "text/plain" } });
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unsupported");
  reply = () => response(english, release, { headers: { "Content-Type": "text/html", "Content-Length": "10000000" } });
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unsupported");
  reply = () => response(english, new Uint8Array(768 * 1024 + 1));
  assert.equal((await acquirePublicReference(pib, cutoff)).status, "unsupported");
  assert.ok(calls.every(c => (c.url === english || c.url === indexUrl) && c.init?.redirect === "error" && c.init.signal?.aborted));
});

test("lookup admission coalesces identical in-flight requests and bounds concurrency and failures", async t => {
  let releaseWait!: () => void;
  const wait = new Promise<void>(resolve => { releaseWait = resolve; });
  const calls = setup(t, async url => {
    await wait;
    return response(url, "temporarily unavailable", { status: 429 });
  });
  const concurrent = [acquirePublicReference(pib, cutoff), acquirePublicReference(pib, cutoff), acquirePublicReference(indexUrl, cutoff)];
  assert.match((await acquirePublicReference(pib.replace("9999876", "9999875"), cutoff)).message, /budget/);
  assert.equal(calls.length, 2);
  releaseWait();
  assert.ok((await Promise.all(concurrent)).every(r => r.status === "unavailable"));
  for (let i = 0; i < 6; i++) await acquirePublicReference(indexUrl, cutoff);
  assert.match((await acquirePublicReference(indexUrl, cutoff)).message, /budget/);
  assert.equal(calls.length, 8);
});
