import assert from "node:assert/strict";
import test from "node:test";
import { initialResearchRun, researchView } from "../src/lib/research.ts";
import { operatorUnit } from "./fixtures/operator-unit.ts";
import { saveForecast } from "../src/lib/forecast-book.ts";
import { buildPacket } from "../src/lib/research-packet.ts";
import { analyze, stageAdmission } from "../src/lib/analysis.ts";
import { signReceipt } from "../src/lib/receipt.ts";
import type { CouncilAttempt, CouncilResult } from "../src/lib/council.ts";

test("current decisions use the marked paper book and pin the statement rows supporting the margin", t => {
  operatorUnit(t);
  const prices = Array.from({ length: 62 }, (_, i) => ({
    date: new Date(Date.UTC(2007, 0, 1 + i)).toISOString().slice(0, 10), close: 41 + i,
  }));
  const asOf = prices.at(-1)!.date;
  saveForecast({ exchange: "NSE", symbol: "INFY", currency: "INR", basis: "split-adjusted-close",
    sourceUrl: "https://example.invalid/artificial-unit-history", verifiedFrom: prices[0].date,
    verifiedThrough: asOf, retrievedAt: asOf, prices }, asOf);
  const start = initialResearchRun(new Date("2030-02-01T15:00:00Z")), desk = researchView(start);
  assert.ok(desk.portfolio && desk.financials);
  assert.equal(desk.financials.metrics.quarter.bridge.change, 105);
  assert.equal(desk.financials.metrics.quarter.bridge.taxChange, 35);
  assert.ok(desk.financials.metrics.quarter.bridge.inputs.includes("deferredTax.priorQuarter"));
  const book = desk.portfolio;
  assert.equal(desk.current.method, "infosys-four-name-paper-v1");
  assert.deepEqual(desk.current.weights.map(w => w.name).sort(), ["Cash", "HDFCBANK", "ICICIBANK", "INFY", "ITC"]);
  assert.equal(desk.current.stressLossRupees, book.stress.find(s => s.id === "bank-8")?.lossRupees);
  assert.equal(desk.current.portfolioId, book.id);
  assert.equal(desk.current.markedNav, book.nav);
  const hosted = buildPacket(desk, desk.reviewDate, [], desk.sensitivity, "hosted");
  const local = buildPacket(desk, desk.reviewDate, [], desk.sensitivity, "local");
  assert.ok(local.packet.evidence.some(e => e.id === "price_history"));
  assert.ok(hosted.packet.evidence.some(e => e.id === "profit_margin" && e.statement.includes("53.75%")));
  assert.ok(hosted.references.find(r => r.id === "profit_margin")?.sources.some(s => s.locator.includes("430 / 800")));
  assert.ok(hosted.withheldIds.includes("price_history") && hosted.withheldIds.includes("paper_stress"));
  assert.equal(hosted.packet.evidence.some(e => ["forecast", "price"].includes(e.category)), false);
});

test("admission charges only fresh roles, once per dispatch, and does not block an independent model", () => {
  const now = Date.parse("2026-12-09T14:05:00Z");
  const sample = (stage: CouncilAttempt["stage"], model: string, left: number) => ({
    stage, status: "ok", requestedModel: model, usage: { totalTokens: 1500 },
    rateLimits: { "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": `${left}` },
  });
  const attempts = [sample("fundamental","20b",2000),sample("rebuttal","20b",2000),sample("judge","120b",100)];
  const gate = stageAdmission({ completedAt: new Date(now).toISOString(), council: { provider: {kind:"groq"}, attempts } as unknown as CouncilResult });
  assert.equal(gate("fundamental", now), 0);
  assert.equal(gate("judge", now + 5000), 6063);
  assert.equal(gate("rebuttal", now + 10000), 0);
});

test("a compact judge amendment reserves measured prompt density rather than an entire repeated hearing", () => {
  const completedAt = "2026-12-09T15:00:00Z", now = Date.parse(completedAt);
  const accepted = {stage: "judge", status: "ok", requestedModel: "model", usage: {
    inputTokens: 1800, outputTokens: 200, totalTokens: 2000,
  }, rateLimits: {"x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "1000"}};
  const council = {provider: {kind: "groq"}, attempts:[accepted],
    stageReceipts:[{sourceAttempt:accepted,sourceRequestBytes:8000}]} as unknown as CouncilResult;
  assert.equal(stageAdmission({completedAt,council})("judge",now,{requestBytes:1600}), 0);
  assert.equal(stageAdmission({completedAt,council})("judge",now,{requestBytes:8000}), 8250);
});

test("analysis progress reports source capture and an incomplete result during provider outage", async t => {
  operatorUnit(t);
  const key = Buffer.alloc(32, 7);
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "private";
  process.env.CROSSCHECK_MODEL_PROVIDER = "groq";
  delete process.env.GROQ_API_KEY;
  t.mock.method(globalThis, "fetch", async () => { throw Error("test outage"); });
  const token = signReceipt(initialResearchRun(), key);
  const events: string[] = [];
  const result = await analyze({ deskToken: token, operation: "run" }, key, e => events.push(e.message));
  assert.ok(events.some(message => message.includes("unavailable")));
  assert.equal(result.report.council.status, "unavailable");
  assert.equal(result.callsThisRequest, 0);
  const restored = await analyze({ operation: "restore", deskToken: token, reportToken: result.token }, key);
  assert.equal(restored.report.id, result.report.id);
});
