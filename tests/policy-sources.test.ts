import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensurePolicySource, importPolicyRelease, policyDocuments } from "../src/lib/policy-sources.ts";

const prefix = "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=";
// Mock HTML for a parser unit test. Dates, decision, meeting and amounts are artificial.
const day = "2002-10-07";
const passage = "The MPC decided to raise its repo rate by 37 bps to 9.37 per cent.";
const title = "Resolution of the MPC: October 5 to 7, 2002";
const page = `<div id="doublescroll"><table class="tablebg">
  <tr><td align="right" class="tableheader"><b> Date : Oct 07, 2002</b></td></tr>
  <tr><td align="center" class="tableheader"><b>${title}</b></td></tr>
  <tr class="tablecontent1"><td><table class="td"><tr><td>
  <p class="head">Monetary Policy Decisions</p>
  <p>The Monetary Policy Committee (MPC) held its 1st meeting from October 5 to 7, 2002, under the chairmanship of Example Official.</p>
  <p>2. ${passage} The second sentence is not evidence for the decision parser.</p>
  <p class="head">Growth and Inflation Outlook</p><p>3. This section is outside the test decision.</p>
  </td></tr></table></td></tr></table></div>`;

function sandbox(t: TestContext) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "policy-source-test-"));
  process.chdir(dir);
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true }); });
  return dir;
}

function htmlResponse(url: string, html: string, headers?: Record<string, string>) {
  const response = new Response(html, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

test("an empty installation does not invent an archived resolution", t => {
  sandbox(t);
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Offline"); });
  assert.deepEqual(policyDocuments(day), []);
  assert.deepEqual(policyDocuments("2002-02-31"), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test("only an exact supported RBI reference can initiate a live lookup", async t => {
  sandbox(t);
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected lookup"); });
  for (const reference of [
    "", "911111", "rbi-pr-911111", "The RBI raised rates.", "https://example.org/",
    prefix.replace("https:", "http:") + "911111", prefix + "0911111", prefix + "911111#quote",
    prefix + "911111&ed=1", prefix + "-911111",
    "https://www.rbi.org.in/scripts/FS_PressRelease.aspx?fn=1&prid=911111",
  ]) assert.equal(await ensurePolicySource(reference, day), null);
  assert.equal(await ensurePolicySource(prefix + "922222", "Oct 7"), null);
  await assert.rejects(importPolicyRelease("report 922222"), /Expected a supported RBI/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("live acquisition coalesces a new ID, checks source units, then replays the immutable birth receipt", async t => {
  const dir = sandbox(t);
  const url = prefix + "922222";
  const fetch = t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(input, url);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal instanceof AbortSignal);
    return htmlResponse(input, page);
  });
  assert.deepEqual(policyDocuments(day), []);
  const [doc, simultaneous] = await Promise.all([ensurePolicySource(url, day), ensurePolicySource(url, day)]);
  assert.ok(doc);
  assert.deepEqual(simultaneous, doc);
  assert.equal(doc.id, "rbi-pr-922222");
  assert.equal(doc.title, title);
  assert.equal(doc.passage, passage);
  assert.equal(doc.published, day);
  assert.deepEqual([doc.beforePct, doc.afterPct, doc.changeBps], [9, 9.37, 37]);
  assert.equal(doc.digest, createHash("sha256").update(passage).digest("hex"));
  assert.equal(doc.sourceSha256, createHash("sha256").update(page).digest("hex"));
  assert.deepEqual(policyDocuments(day), [doc]);
  assert.deepEqual(policyDocuments("2002-10-06"), []);
  const cache = join(dir, ".local", "policy-releases");
  assert.deepEqual(readdirSync(cache), ["922222.json"]);
  assert.equal(existsSync(join(dir, "data")), false);
  const file = join(cache, "922222.json");
  const bytes = readFileSync(file);
  assert.deepEqual(await importPolicyRelease("922222"), doc);
  assert.deepEqual(await ensurePolicySource(url, day), doc);
  assert.deepEqual(readFileSync(file), bytes);
  assert.equal(fetch.mock.callCount(), 1);
  writeFileSync(file, JSON.stringify({ ...doc, afterPct: 5.75 }));
  assert.deepEqual(policyDocuments(day), []);
  assert.equal(await ensurePolicySource(url, day), null);
  assert.equal(fetch.mock.callCount(), 1);
});

test("a non-resolution, inconsistent date, wrong paragraph, missing units, or other rate cannot seed a receipt", async t => {
  const dir = sandbox(t);
  const url = prefix + "61749";
  let html = page;
  t.mock.method(globalThis, "fetch", async () => htmlResponse(url, html));
  for (const rejected of [
    page.replace(title, "Governor’s Statement, October 7, 2002"),
    page.replace(title, "Minutes of the Monetary Policy Committee Meeting"),
    page.replace("Oct 07, 2002", "Oct 08, 2002"),
    page.replace("meeting from October 5 to 7", "meeting from October 5 to 6"),
    page.replace("Monetary Policy Decisions", "Growth and Inflation Outlook"),
    page.replace("2. The MPC", "6. The MPC"),
    page.replace("2. The MPC", "2. No vote was held. The MPC"),
    page.replace("its repo rate", "its Bank Rate"),
    page.replace("its repo rate", "its inflation projection"),
    page.replace("decided to", "did not vote to"),
    page.replace("by 37 bps ", ""),
    page.replace("37 bps to", "37 per cent to"),
    page.replace("37 bps to", "37 bps from 4.00 per cent to"),
  ]) {
    html = rejected;
    await assert.rejects(importPolicyRelease("61749"));
  }
  assert.equal(await ensurePolicySource(url, day), null);
  assert.deepEqual(policyDocuments(day), []);
  assert.equal(existsSync(join(dir, ".local")), false);
});

test("redirects, non-HTML, oversize bodies and premature cutoffs do not publish receipts", async t => {
  const dir = sandbox(t);
  const url = prefix + "12345";
  const responses = [
    new Response(null, { status: 302, headers: { Location: "https://example.org/" } }),
    htmlResponse(prefix + "12346", page),
    htmlResponse(url, page, { "content-type": "text/plain" }),
    htmlResponse(url, page, { "content-length": String(512 * 1024 + 1) }),
    htmlResponse(url, page.padEnd(512 * 1024 + 1)),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => responses.shift() ?? htmlResponse(url, page));
  while (responses.length) await assert.rejects(importPolicyRelease(url));
  assert.equal(await ensurePolicySource(url, "2002-10-06"), null);
  assert.equal(fetch.mock.callCount(), 6);
  assert.equal(existsSync(join(dir, ".local")), false);
});

test("unsuccessful new references have a bounded attempt budget, including retries", async t => {
  sandbox(t);
  const nextMinute = Date.now() + 120_000;
  t.mock.method(Date, "now", () => nextMinute);
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("RBI unavailable"); });
  for (const id of ["10", "10", "11", "12", "13", "14", "15"]) {
    assert.equal(await ensurePolicySource(prefix + id, day), null);
  }
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(policyDocuments(day), []);
});

test("live acquisition aborts a stalled response body at its deadline", async t => {
  sandbox(t);
  const now = Date.now() + 240_000;
  t.mock.method(Date, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const url = prefix + "22345";
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { body = controller; },
    });
    init.signal!.addEventListener("abort", () => body!.error(new Error("Deadline exceeded")), { once: true });
    const response = new Response(stream, { headers: { "content-type": "text/html" } });
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
  const request = ensurePolicySource(url, day);
  await Promise.resolve();
  assert.ok(body);
  t.mock.timers.tick(4_000);
  assert.equal(await request, null);
  assert.deepEqual(policyDocuments(day), []);
});
