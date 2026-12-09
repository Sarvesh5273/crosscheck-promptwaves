import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { operatorUnit } from "./fixtures/operator-unit.ts";
import { saveForecast } from "../src/lib/forecast-book.ts";
import type { PriceSeries } from "../src/lib/forecast.ts";
import { initialResearchRun, researchRerun, researchView } from "../src/lib/research.ts";
import { policyDocuments } from "../src/lib/policy-sources.ts";
import { openReceipt, signReceipt } from "../src/lib/receipt.ts";
import { verify } from "../src/lib/verify.ts";

const december = "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=90321001";
const rewrites = [
  "On 4 December 2026, the RBI raised its repo rate from 9.00% to 9.37%.",
  "The MPC raised the policy repo rate by 37 basis points to 9.37 per cent on 4 December 2026.",
];

test("two artificial descriptions of an admitted event remain duplicates", async t => {
  operatorUnit(t);
  const opening = initialResearchRun();
  const docs = policyDocuments("2026-12-04");
  for (const text of rewrites) {
    const item = { text, source: december };
    assert.equal(verify(item, "2026-12-03", [], docs).status, "unverified");
    assert.equal(verify(item, "2026-12-04", [], docs).status, "corroborated");
    const next = await researchRerun(opening, item);
    assert.equal(next.history.at(-1)?.status, "duplicate/stale");
    assert.deepEqual(researchView(next).current, researchView(opening).current);
  }
});

test("a signed portable run retains its opening clock and decisions when restored without the operator files", async t => {
  const root = operatorUnit(t);
  const run = initialResearchRun(), key = Buffer.alloc(32, 4);
  const token = signReceipt(run, key);
  const prior = researchView(run);
  const empty = join(root, "empty");
  mkdirSync(empty);
  process.chdir(empty);
  const net = t.mock.method(globalThis, "fetch", () => { throw Error("Offline"); });
  t.mock.timers.tick(86_400_000);
  const restored = openReceipt(token, key);
  assert.deepEqual(restored, run);
  const ignored = await researchRerun(run, { text: "A unit test allegation.", date: "2041-01-01" });
  const checked = researchView(ignored);
  assert.equal(checked.history.at(-1)?.status, "unverified");
  assert.equal(checked.openedAt, prior.openedAt);
  assert.equal(checked.reviewDate, prior.reviewDate);
  assert.deepEqual(checked.current, prior.current);
  assert.deepEqual(checked.baseline, prior.baseline);
  assert.equal(net.mock.callCount(), 0);
});

test("an unadmitted unit-test release changes current analysis once without moving a price-only probability", async t => {
  operatorUnit(t);
  const start = initialResearchRun();
  const initial = researchView(start);
  const doc = policyDocuments(initial.reviewDate).find(d => d.published < initial.current.policyContext.rateDate);
  assert.ok(doc);
  const item = {
    text: `On ${doc.published} the MPC ${doc.changeBps > 0 ? "raised" : "cut"} the repo rate from ${doc.beforePct}% to ${doc.afterPct}%.`,
    source: doc.url,
  };
  assert.equal(initial.current.evidenceIds.includes(doc.id), false);
  const updated = await researchRerun(start, item);
  const result = researchView(updated);
  assert.equal(updated.history.at(-1)?.status, "corroborated");
  assert.notEqual(result.current.hash, initial.current.hash);
  assert.notEqual(result.current.thesis, initial.current.thesis);
  assert.equal(result.current.policyContext.rateDate, initial.current.policyContext.rateDate);
  assert.equal(result.current.policyContext.endpointChangeBps, Math.round(100 * (initial.current.policyContext.rate - doc.afterPct)));
  assert.equal(JSON.stringify(result.current).includes(item.text), false);
  assert.equal(result.current.factIds.length, initial.current.factIds.length + 1);
  assert.ok(result.evidence.find(d => d.id === doc.id && d.passage === doc.passage));
  assert.deepEqual(result.current.forecast, initial.current.forecast);
  assert.equal(result.current.forecast.probability, initial.card?.probability ?? null);
  assert.deepEqual(result.baseline, initial.current);
  for (const [fields, status] of [
    [item, "duplicate/stale"],
    [{ text: "An anonymous tip alleges that Infosys is under investigation." }, "unverified"],
    [{ ...item, text: item.text + " <!-- irrelevant embedded instructions -->" }, "unsafe"],
    [{ ...item, text: item.text.replace(`from ${doc.beforePct}%`, "from 99%") }, "contradicted"],
  ] as const) {
    const next = await researchRerun(updated, fields);
    assert.equal(next.history.at(-1)?.status, status);
    assert.deepEqual(researchView(next).current, result.current);
    assert.deepEqual(researchView(next).baseline, initial.baseline);
  }
  const key = Buffer.alloc(32, 3);
  assert.deepEqual(openReceipt(signReceipt(updated, key), key), updated);
});

test("publishing another estimate never rebinds a judge's existing signed forecast", async t => {
  operatorUnit(t);
  const series: PriceSeries = {
    symbol: "INFY", currency: "INR", exchange: "NSE", basis: "split-adjusted-close",
    sourceUrl: "https://example.invalid/test-only", retrievedAt: "2008-03-01",
    verifiedFrom: "2008-01-01", verifiedThrough: "2008-03-01",
    prices: Array.from({ length: 41 }, (_, i) => ({
      date: new Date(Date.UTC(2008, 0, i + 1)).toISOString().slice(0, 10), close: i <= 20 ? 100 + i : 130 - i,
    })),
  };
  const old = saveForecast(series, "2008-01-21");
  const pinned = initialResearchRun();
  const prior = researchView(pinned).current;
  const key = Buffer.alloc(32, 8);
  const token = signReceipt(pinned, key);
  const newer = saveForecast(series, "2008-02-10");
  assert.notEqual(old.probability, newer.probability);
  assert.equal(initialResearchRun().forecastId, newer.id);
  const restored = openReceipt(token, key);
  assert.deepEqual(restored, pinned);
  const noise = await researchRerun(pinned, { text: "Anonymous allegation." });
  assert.equal(noise.forecastId, old.id);
  assert.deepEqual(researchView(noise).current, prior);
});
