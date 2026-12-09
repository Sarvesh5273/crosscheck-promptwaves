import assert from "node:assert/strict";
import test from "node:test";
import { analyze, nextCouncilWaitMs } from "../src/lib/analysis.ts";
import { researchClock } from "../src/lib/clock.ts";
import { initialResearchRun, researchView } from "../src/lib/research.ts";
import { buildPacket } from "../src/lib/research-packet.ts";
import { signReceipt } from "../src/lib/receipt.ts";
import { operatorUnit } from "./fixtures/operator-unit.ts";

test("only server-approved atoms cross into inference, never pasted prose, source markup or audit attempts", t => {
  operatorUnit(t);
  const run = initialResearchRun(new Date("2030-02-01T12:15:00Z"));
  const desk = researchView(run);
  const smuggled = "This string is from an untrusted display record";
  desk.evidence[0] = { ...desk.evidence[0], passage: smuggled };
  desk.history = [{ status: "unverified", evidenceIds: [], reason: smuggled }];
  const { packet } = buildPacket(desk, desk.reviewDate, [], desk.sensitivity);
  assert.ok(packet.evidence.length > 0);
  assert.equal(JSON.stringify(packet).includes(smuggled), false);
  assert.ok(packet.evidence.some(e => e.category === "filing"));
  assert.ok(!packet.evidence.some(e => e.category === "forecast"));
});

test("during outages a portable incomplete review retains source statuses and never invents a model result", async t => {
  operatorUnit(t);
  // This test worker has no provider. Test dependencies fail; the app's normal
  // result must be unavailable, never a fake finding or a successful paid call.
  process.env.CROSSCHECK_MODEL_PROVIDER = "groq";
  delete process.env.GROQ_API_KEY;
  const external = t.mock.method(globalThis, "fetch", async () => { throw new Error("test outage"); });
  const run = initialResearchRun();
  const key = Buffer.alloc(32, 9);
  const deskToken = signReceipt(run, key);
  const result = await analyze({ operation: "run", deskToken }, key);
  assert.equal(result.callsThisRequest, 0);
  assert.equal(result.report.council.status, "unavailable");
  assert.equal(result.report.council.verdict, null);
  assert.equal(result.report.market.status, "unavailable");
  assert.ok(result.report.feed.sources.every(s => s.status === "unavailable" && s.error));
  const calls = external.mock.callCount();
  const restored = await analyze({ operation: "restore", reportToken: result.token, deskToken }, key);
  assert.deepEqual(restored.report, result.report);
  assert.equal(external.mock.callCount(), calls);
  const other = signReceipt(initialResearchRun(), key);
  await assert.rejects(analyze({ operation: "restore", deskToken: other, reportToken: result.token }, key));
  await assert.rejects(analyze({ operation: "restore", deskToken, reportToken: deskToken }, key));
  assert.equal(result.report.packet.asOf, researchClock(new Date(result.report.capturedAt)).reviewDate);
});

test("a consecutive review budgets sibling analyst calls against one measured per-model TPM bucket", () => {
  const completedAt = "2026-12-09T13:00:00Z";
  const now = Date.parse(completedAt);
  const attempt = (requestedModel: string, remaining: string) => ({
    requestedModel, usage: { inputTokens: 1600, outputTokens: 200, totalTokens: 1800, cachedInputTokens: null },
    rateLimits: { "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": remaining },
  });
  const council = { provider: { kind: "groq" }, attempts: [
    attempt("20b", "6400"), attempt("20b", "4000"), attempt("120b", "6200"), attempt("20b", "1200"),
  ] };
  // Three 20B calls plus one of measured headroom need 7200. Latest 20B header says
  // 1200 remaining, missing 6000 / 8000 of a minute. 120B is a separate bucket.
  assert.equal(nextCouncilWaitMs({ completedAt, council }, now), 45_000);
  assert.equal(nextCouncilWaitMs({ completedAt, council }, now + 20_000), 25_000);
  assert.equal(nextCouncilWaitMs({ completedAt, council }, now + 65_000), 0);
  assert.equal(nextCouncilWaitMs({ completedAt, council: { ...council, provider: { kind: "local" } } }, now), 0);
});

test("concurrent revisions of converged signed branches join only their own parent", async t => {
  operatorUnit(t);
  const variables = ["CROSSCHECK_MODEL_PROVIDER", "GROQ_API_KEY", "CROSSCHECK_MODEL_BASE_URL", "CROSSCHECK_MODEL", "CROSSCHECK_DEPLOYMENT_SCOPE"];
  const old = variables.map(v => process.env[v]);
  t.after(() => variables.forEach((v, i) => {
    if (old[i] === undefined) delete process.env[v]; else process.env[v] = old[i];
  }));
  process.env.CROSSCHECK_MODEL_PROVIDER = "groq";
  delete process.env.GROQ_API_KEY;
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "private";
  let calls = 0, joined = 0;
  const gate = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (!String(url).startsWith("http://127.0.0.1:9/")) throw new Error("offline test capture");
    if (++calls === 6) gate.resolve();
    await gate.promise;
    return new Response(null, { status: 403 });
  });
  const key = Buffer.alloc(32, 22);
  const deskToken = signReceipt(initialResearchRun(), key);
  const first = await analyze({ operation: "run", deskToken }, key);
  const second = await analyze({ operation: "run", deskToken, reportToken: first.token }, key);
  assert.notEqual(first.report.id, second.report.id);
  assert.deepEqual(first.report.packet, second.report.packet);
  Object.assign(process.env, { CROSSCHECK_MODEL_PROVIDER: "compatible", CROSSCHECK_MODEL: "fixture", CROSSCHECK_MODEL_BASE_URL: "http://127.0.0.1:9/v1" });
  const revise = (reportToken: string) => analyze({ operation: "run", deskToken, reportToken }, key, event => {
    // Also release if a regression joins BOTH branches, so it fails rather than hanging.
    if (event.message.startsWith("Joining") && ++joined === 2) gate.resolve();
  });
  const [a, duplicate, b] = await Promise.all([revise(first.token), revise(first.token), revise(second.token)]);
  assert.equal(calls, 6);
  assert.equal(joined, 1);
  assert.deepEqual([a.callsThisRequest, duplicate.callsThisRequest].sort(), [0, 3]);
  assert.equal(b.callsThisRequest, 3);
  assert.equal(a.report.parentReportId, first.report.id);
  assert.equal(b.report.parentReportId, second.report.id);
});
