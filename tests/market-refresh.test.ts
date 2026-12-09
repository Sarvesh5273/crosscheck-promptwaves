import assert from "node:assert/strict";
import test from "node:test";
import { issuerQuotePage, marketFreshness, quoteUrl, refreshMarket, sourceHash } from "../src/lib/market-refresh.ts";

// Artificial quote HTML and timestamps for the parser and cache unit tests.
const asOf = "2026-07-15T13:11:00.000Z";
const page = `<iframe src="${quoteUrl}"></iframe>`;
const quote = `<table><caption>NSE (Stock Quotes)</caption><thead><tr><th>Currency: Rupees</th><th>Code: INFYEQ</th></tr></thead>
  <tbody><tr><td>Price</td><td>8,765.43</td><td>Bid</td><td>111.11</td></tr>
  <tr><td>Last Trade</td><td>15-07-2026&nbsp; 3:45PM</td><td>Prev. Closing</td><td>2,222.22</td></tr></tbody></table>`;
function response(url: string, body: string, mime = "text/html") {
  const r = new Response(body, { headers: { "content-type": mime } });
  Object.defineProperty(r, "url", { value: url });
  return r;
}
test("issuer-published iframe, exact NSE equity table, provider-local clock and raw Price bytes", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(asOf) });
  const f = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.ok([issuerQuotePage, quoteUrl].includes(url));
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal);
    return response(url, url === issuerQuotePage ? page : quote);
  });
  const result = await refreshMarket(asOf);
  assert.deepEqual(f.mock.calls.map(c => c.arguments[0]), [issuerQuotePage, quoteUrl]);
  assert.equal(result.status, "retrieved");
  assert.equal(result.freshness, "latest-session-last-trade");
  const o = result.observation!;
  assert.deepEqual([o.price, o.rawPrice, o.currency, o.exchange, o.symbol], [8765.43, "8,765.43", "INR", "NSE", "INFY"]);
  assert.deepEqual([o.rawObservedAt, o.observedAt, o.retrievedAt], ["15-07-2026 3:45PM", "2026-07-15T10:15:00.000Z", asOf]);
  assert.equal(o.sourceSha256, sourceHash(quote));

  t.mock.timers.tick(60_000);
  const cached = await refreshMarket(new Date().toISOString(), result);
  assert.equal(cached.status, "cached");
  assert.deepEqual(cached.observation, o);
  assert.equal(f.mock.callCount(), 2);
  t.mock.timers.tick(5 * 60_000);
  f.mock.mockImplementation(async () => { throw new Error("offline"); });
  const fallback = await refreshMarket(new Date().toISOString(), cached);
  assert.equal(fallback.status, "fallback");
  assert.ok(fallback.error);
  assert.deepEqual(fallback.observation, o);
  const retry = await refreshMarket(fallback.asOf, fallback);
  assert.equal(retry.status, "fallback");
  assert.equal(retry.attemptedAt, fallback.attemptedAt);
  t.mock.timers.tick(8 * 86400_000);
  assert.equal((await refreshMarket(new Date().toISOString(), retry)).observation, null);
});

test("cannot substitute an ADR, previous close, undated price, impossible timestamp, oversized HTML or off-origin iframe", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(asOf) });
  let issuer = page;
  let html = quote;
  let final = quoteUrl;
  let mime = "text/html";
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => url === issuerQuotePage
    ? response(url, issuer) : response(final, html, mime));
  for (const bad of [
    quote.replace("NSE (Stock Quotes)", "NYSE (Stock Quotes)"),
    quote.replace("INFYEQ", "INFY"), quote.replace("Rupees", "USD"),
    quote.replace("Price", "Previous Close"), quote.replace("Price", "Last Trade"),
    quote.replace("8,765.43", "87,65.43"), quote.replace("8,765.43", "0.00"),
    quote.replace("15-07-2026", "31-02-2026"), quote.replace("15-07-2026", "16-07-2026"),
    quote.replace("3:45PM", ""), quote.repeat(2), quote.padEnd(70_000, " "),
  ]) {
    html = bad;
    assert.equal((await refreshMarket(asOf)).observation, null);
  }
  html = quote;
  for (const cutoff of ["2026-07-15T10:14:00.000Z", "2026-07-15T10:15:10.000Z"]) {
    assert.match((await refreshMarket(cutoff)).error ?? "", /review cutoff/);
  }
  mime = "application/json";
  assert.equal((await refreshMarket(asOf)).observation, null);
  mime = "text/html";
  final = `${quoteUrl}?redirected`;
  assert.equal((await refreshMarket(asOf)).observation, null);
  issuer = page.replace(quoteUrl, "https://external.example/quote");
  const start = fetch.mock.callCount();
  assert.equal((await refreshMarket(asOf)).observation, null);
  assert.equal(fetch.mock.callCount(), start + 1);
  await assert.rejects(refreshMarket("2026-07-15"));
  await assert.rejects(refreshMarket("2026-02-30T10:00:00Z"));
});

test("Kolkata delayed, post-close, weekends, added holiday, budget Sunday and Muhurat; no invented calendar outside 2026", () => {
  const check = (trade: string, asOf: string, expected: string) =>
    assert.equal(marketFreshness(`${trade}+05:30`, `${asOf}+05:30`), expected);
  check("2026-07-15T13:11:00", "2026-07-15T13:26:00", "delayed-in-session");
  check("2026-07-15T09:30:00", "2026-07-15T16:30:00", "stale");
  check("2026-07-10T15:45:00", "2026-07-13T08:55:00", "latest-session-last-trade");
  check("2026-07-10T15:45:00", "2026-07-13T10:00:00", "stale");
  check("2026-01-14T15:57:00", "2026-01-15T18:00:00", "latest-session-last-trade");
  check("2026-01-30T15:58:00", "2026-02-01T16:31:00", "stale");
  check("2026-02-01T15:58:00", "2026-02-02T08:00:00", "latest-session-last-trade");
  check("2026-11-06T15:58:00", "2026-11-08T13:30:00", "latest-session-last-trade");
  check("2026-11-06T15:58:00", "2026-11-08T15:00:00", "stale");
  check("2026-11-08T15:56:00", "2026-11-08T18:00:00", "latest-session-last-trade");
  check("2026-11-07T15:58:00", "2026-11-08T08:00:00", "unknown");
  check("2026-12-31T15:58:00", "2027-01-02T11:00:00", "unknown");
});

test("deadline includes a stalled streaming response body", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        init.signal!.addEventListener("abort", () => controller.error(new Error("aborted")), { once: true });
        began();
      },
    });
    const r = new Response(stream, { headers: { "content-type": "text/html" } });
    Object.defineProperty(r, "url", { value: url });
    return r;
  });
  const run = refreshMarket(asOf);
  await started;
  t.mock.timers.tick(6500);
  assert.equal((await run).status, "unavailable");
});
