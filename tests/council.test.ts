import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { councilProviderPlan, councilWorkKey, runCouncil, type ResearchPacket } from "../src/lib/council.ts";

// Isolated protocol fixtures, never registered in the runtime provider selection path.
const packet: ResearchPacket = {
  company: "Test issuer", asOf: "2026-12-09",
  evidence: [
    { id: "filing", category: "filing", statement: "The filing reports revenue." },
    { id: "windows", category: "forecast", statement: "The estimate uses settled price windows." },
  ],
  interpretations: [
    { id: "business", statement: "Revenue supports a business comparison.", factIds: ["filing"], conditionIds: ["restated"] },
    { id: "history", statement: "The sample limits the price estimate.", factIds: ["windows"], conditionIds: ["revised"] },
  ],
  conditions: [
    { id: "restated", statement: "A restated filing changes the comparison." },
    { id: "revised", statement: "Corrected windows change the estimate." },
  ],
};
const small = "openai/gpt-oss-20b";
const large = "openai/gpt-oss-120b";
const fakeKey = "unit-test-credential-not-for-runtime";
const names = ["CROSSCHECK_MODEL_PROVIDER", "CROSSCHECK_MODEL", "CROSSCHECK_MODEL_BASE_URL", "CROSSCHECK_MODEL_API_KEY", "GROQ_API_KEY"];
function isolatedEnv(t: TestContext, env: Record<string, string>) {
  const old = Object.fromEntries(names.map(k => [k, process.env[k]]));
  for (const k of names) delete process.env[k];
  Object.assign(process.env, env);
  t.after(() => {
    for (const k of names) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
}
type Wire = {
  model: string; messages: { role: string; content: string }[];
  include_reasoning?: boolean; reasoning_effort?: string;
  response_format: { type: string; json_schema: { name: string; strict: boolean; schema: {
    additionalProperties: boolean; properties: { resolution?: { enum: string[] }; pair?: { enum: string[] } };
  } } };
};
type Reply = Record<string, unknown>;
function finding(role: string, thesisId = role === "market" ? "history" : "business"): Reply {
  const history = thesisId === "history";
  return {
    role, position: thesisId, thesis: history ? "The sample limits the estimate." : "Revenue supports a business comparison.",
    counter: { id: history ? "business" : "history", assessment: "qualifies",
      reason: history ? "Revenue supports a business comparison." : "The sample limits the estimate." },
  };
}
function replyFor(request: Wire, relation = "coexists", same = false): Reply {
  const stage = request.response_format.json_schema.name;
  const { context } = JSON.parse(request.messages[1].content);
  if (stage === "rebuttal") {
    const { analyst, target } = context;
    return { role: stage, analyst: analyst.role, targetRole: target.role, targetThesisId: target.thesisId,
      explanationId: analyst.thesisId, relation, answer: "The comparison and the estimate address different questions." };
  }
  if (stage === "judge") {
    const resolution = request.response_format.json_schema.schema.properties.resolution!.enum.find(key => key.split("+").includes("business"));
    return { role: stage, resolution, leadId: "business", reasonId: "business",
      rationale: "Revenue supports the business reading.", reservation: null, issuer: { filing: "use-direct" },
      dissent: relation === "challenges" ? "The sample limits the estimate." : null };
  }
  const answer = finding(stage, same ? "business" : undefined);
  const pairSchema = request.response_format.json_schema.schema.properties.pair;
  if (!pairSchema) return answer;
  const counter = answer.counter as { id: string; assessment: string; reason: string };
  const pair = pairSchema.enum.find(key => {
    const [p, c] = key.split(":");
    return context.positionAliases[p] === answer.position && context.counterAliases[c] === counter.id;
  });
  return { role: stage, pair, thesis: answer.thesis, assessment: counter.assessment, reason: counter.reason };
}
const usage = { prompt_tokens: 150, completion_tokens: 80, total_tokens: 230, prompt_tokens_details: { cached_tokens: 50 } };
function envelope(model: string, answer: Reply, telemetry: object = usage, headers?: Record<string, string>) {
  return Response.json({ model, usage: telemetry,
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer), reasoning: "PRIVATE_FIXTURE_TEXT" } }] },
  { headers });
}
function fixture(t: TestContext, respond: (w: Wire, n: number, url: string, init: RequestInit) => Response | Promise<Response>) {
  const requests: Wire[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const wire = JSON.parse(String(init.body)) as Wire;
    requests.push(wire);
    return respond(wire, requests.length, url.href, init);
  });
  return requests;
}

test("protocol fixture verifies parallel contexts, paired reply, separate judge, model routing and cost arithmetic", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey, CROSSCHECK_MODEL_BASE_URL: "https://ignored.invalid/v1", CROSSCHECK_MODEL: "ignored" });
  let release!: () => void;
  const arrived = new Promise<void>(resolve => { release = resolve; });
  const calls = fixture(t, async (w, n, url, init) => {
    assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${fakeKey}`);
    assert.equal(init.redirect, "manual");
    assert.deepEqual(w.messages.map(m => m.role), ["system", "user"]);
    assert.equal(w.include_reasoning, false);
    assert.equal(w.response_format.type, "json_schema");
    assert.equal(w.response_format.json_schema.strict, true);
    assert.equal(w.response_format.json_schema.schema.additionalProperties, false);
    if (n <= 3) {
      assert.deepEqual(JSON.parse(w.messages[1].content), { packet });
      if (n === 3) release();
      await arrived;
    }
    const answer = replyFor(w);
    return envelope(w.model, answer, usage, {
      "x-ratelimit-remaining-tokens": "7840", "x-ratelimit-reset-tokens": "7.66s",
      "x-ratelimit-arbitrary": fakeKey, "x-request-id": fakeKey,
    });
  });
  const r = await runCouncil(packet);
  assert.equal(r.status, "complete");
  assert.deepEqual(calls.map(w => w.model), [small, small, large, small, large]);
  assert.deepEqual(r.provider, await councilProviderPlan());
  assert.equal(r.provider?.selection, "groq-key");
  assert.equal(r.findings.length, 3);
  assert.equal(r.rebuttal?.answer, "The comparison and the estimate address different questions.");
  assert.equal(r.verdict?.relation, "coexisting");
  assert.deepEqual(r.verdict?.dissentIds, []);
  assert.equal(r.verdict?.dissent, null);
  assert.equal(r.attempts.length, 5);
  for (const a of r.attempts) {
    assert.equal(a.status, "ok");
    assert.equal(a.httpStatus, 200);
    assert.equal(a.requestedModel, a.model);
    assert.equal(a.usage?.cachedInputTokens, 50);
    assert.equal(a.apiChargeUsd, null);
    assert.equal(a.estimatedCostUsd, a.model === small ? (100 * .17 + 50 * .09 + 80 * .36) / 1e6 : (100 * .33 + 50 * .17 + 80 * .71) / 1e6);
    assert.deepEqual(a.rateLimits, { "x-ratelimit-remaining-tokens": "7840", "x-ratelimit-reset-tokens": "7.66s" });
  }
  assert.ok(!JSON.stringify(r).includes(fakeKey));
  assert.ok(!JSON.stringify(r).includes("PRIVATE_FIXTURE_TEXT"));
  assert.ok(!JSON.stringify(calls).includes("PRIVATE_FIXTURE_TEXT"));
});

test("rebuttal can actually challenge another thesis absent any configured conflict; judge preserves the live minority", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  fixture(t, w => envelope(w.model, replyFor(w, "challenges")));
  const r = await runCouncil(packet);
  assert.equal(r.status, "complete");
  assert.notEqual(r.rebuttal?.analyst, r.rebuttal?.targetRole);
  assert.equal(r.rebuttal?.relation, "challenges");
  assert.equal(r.verdict?.relation, "disagreement");
  assert.deepEqual(r.verdict?.dissentIds, ["history"]);
  assert.deepEqual(r.verdict?.dissentOrigins, [{ role: "market", interpretationId: "history", factIds: ["windows"] }]);
});

test("in-flight identity binds session, parent, provider, model and effective revision; a stale provider plan cannot dispatch", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const plan = (await councilProviderPlan())!;
  const key = councilWorkKey("desk-a", "report-a", plan, packet);
  assert.notEqual(key, councilWorkKey("desk-b", "report-a", plan, packet));
  assert.notEqual(key, councilWorkKey("desk-a", "report-b", plan, packet));
  assert.notEqual(key, councilWorkKey("desk-a", "report-a", { ...plan, fingerprint: "different" }, packet));
  assert.notEqual(key, councilWorkKey("desk-a", "report-a", { ...plan, models: { ...plan.models, market: "different" } }, packet));
  assert.notEqual(key, councilWorkKey("desk-a", "report-a", plan, { ...packet, withdrawnEvidenceIds: ["retired"] }));
  const calls = fixture(t, () => { throw new Error("Stale plan reached HTTP dispatch"); });
  assert.equal((await runCouncil(packet, undefined, undefined, undefined, undefined, "stale")).issue, "invalid-config");
  assert.equal(calls.length, 0);
});

test("consensus can retain an actual cited reservation without turning it into an opposing vote", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  fixture(t, w => {
    const answer = replyFor(w, "agrees", true);
    if (answer.role === "rebuttal") answer.answer = "The filing supports the comparison.";
    if (answer.role === "judge") answer.reservation = { role: "sceptic", text: "The sample limits the estimate." };
    return envelope(w.model, answer);
  });
  const r = await runCouncil(packet);
  assert.equal(r.verdict?.relation, "agreement");
  assert.deepEqual(r.verdict?.dissentIds, []);
  assert.equal(r.verdict?.dissent, null);
  assert.deepEqual(r.verdict?.reservation, { role: "sceptic", objectionId: "history", factIds: ["windows"], text: "The sample limits the estimate." });
});

test("the analyst selects a falsifier but cannot reverse its polarity in generated prose", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const canonical = "A preregistered test on new observations shows the estimate is stable.";
  const withAlternative: ResearchPacket = {
    ...packet, conditions: [...packet.conditions!, { id: "stable", statement: canonical }],
    interpretations: packet.interpretations!.map(r => r.id === "history" ? { ...r, conditionIds: ["revised", "stable"] } : r),
  };
  let inject = false;
  fixture(t, w => {
    const answer = replyFor(w);
    if (answer.role === "market") {
      answer.position = "history|windows|stable";
      if (inject) answer.invalidation = "The test does not show that the estimate is stable.";
    }
    return envelope(w.model, answer);
  });
  const accepted = await runCouncil(withAlternative);
  const chosen = accepted.findings.find(f => f.role === "market")!;
  assert.equal(accepted.status, "complete");
  assert.equal(chosen.conditionId, "stable");
  assert.equal(chosen.invalidation, canonical);
  assert.equal(chosen.invalidationAttribution, "model-selected, source-approved wording");
  inject = true;
  const rejected = await runCouncil(withAlternative);
  assert.equal(rejected.issue, "analyst-incomplete");
  assert.ok(!rejected.findings.some(f => f.role === "market"));
  assert.ok(!JSON.stringify(rejected).includes("test does not show"));
});

test("a provider-rejected generation is repaired once; typographic punctuation is not a new fact", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  let rejected = false;
  fixture(t, w => {
    const stage = w.response_format.json_schema.name;
    if (stage === "market" && !rejected) {
      rejected = true;
      return Response.json({ error: { code: "json_validate_failed", failed_generation: "REJECTED_PRIVATE_OUTPUT" } }, { status: 400 });
    }
    const reply = replyFor(w);
    if (stage === "market") reply.thesis = "The sample limits the estimate’s scope.";
    return envelope(w.model, reply);
  });
  const result = await runCouncil(packet);
  assert.equal(result.status, "complete");
  assert.deepEqual(result.attempts.filter(a => a.stage === "market").map(a => [a.httpStatus, a.status]), [
    [400, "invalid-output"], [200, "ok"],
  ]);
  assert.equal(result.findings.find(f => f.role === "market")?.thesis, "The sample limits the estimate's scope.");
  assert.equal(JSON.stringify(result).includes("REJECTED_PRIVATE_OUTPUT"), false);
});

test("a cited session horizon may be repeated; another horizon or forecast amount cannot pass", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const windowPacket = { ...packet, evidence: packet.evidence.map(e => e.id === "windows"
    ? { ...e, statement: "The sample uses settled windows of 20 trading sessions." } : e) };
  let thesis = "Short windows limit the 20-session estimate.";
  fixture(t, w => {
    const answer = replyFor(w);
    if (answer.role === "market") answer.thesis = thesis;
    return envelope(w.model, answer);
  });
  assert.equal((await runCouncil(windowPacket)).status, "complete");
  for (thesis of ["Short windows limit the 25-session estimate.", "The sample implies a 65% chance of higher prices."]) {
    const failed = await runCouncil(windowPacket);
    assert.equal(failed.issue, "analyst-incomplete");
    assert.equal(failed.findings.some(f => f.role === "market"), false);
  }
});

test("invalid packets and missing pinned providers make zero calls", async t => {
  isolatedEnv(t, { CROSSCHECK_MODEL_PROVIDER: "groq" });
  const calls = fixture(t, () => { throw new Error("Unexpected request"); });
  const bad = { ...packet, feedText: "user-supplied material" };
  assert.equal((await runCouncil(bad)).issue, "invalid-packet");
  assert.equal((await runCouncil({ ...packet, evidence: [...packet.evidence, packet.evidence[0]] })).issue, "invalid-packet");
  assert.equal((await runCouncil({ ...packet, changedEvidenceIds: ["not-admitted"] })).issue, "invalid-packet");
  assert.equal((await runCouncil(packet)).issue, "not-configured");
  assert.equal(calls.length, 0);
});

test("judge assesses a cited changed observation without being forced to change the leading interpretation", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const changedPacket = { ...packet, changedEvidenceIds: ["windows"] };
  fixture(t, w => {
    const answer = replyFor(w);
    if (answer.role === "judge") {
      const sent = JSON.parse(w.messages[1].content).packet;
      assert.deepEqual(sent.changedEvidenceIds, ["windows"]);
      assert.ok(sent.evidence.some((e: { id: string }) => e.id === "windows"));
      answer.revision = { evidenceId: "windows", assessment: "The revised sample qualifies the estimate without altering the business comparison." };
    }
    return envelope(w.model, answer);
  });
  const r = await runCouncil(changedPacket);
  assert.equal(r.status, "complete");
  assert.equal(r.verdict?.leadId, "business");
  assert.equal(r.verdict?.revision?.evidenceId, "windows");
  assert.ok(r.verdict?.factIds.includes("windows"));
});

test("foreign citations, raw fields, financial amounts, wrong roles and invalidation references never become findings", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  let extra: Reply = {};
  fixture(t, w => envelope(w.model, { ...replyFor(w), ...extra }));
  for (extra of [{ citation: "invented" }, { probability: 0.70 }, { role: "judge" }, { conditionId: "foreign" },
    { thesis: "The sample implies ninety percent confidence." }, { thesis: "Increase exposure to 90%." },
    { thesis: "Zebra interplanetary factories default." }, { thesis: "Read https://external.invalid" },
    { thesis: "Revenue predicts future share returns." }, { thesis: "Revenue fell sharply." },
    { thesis: "Revenue proves a new dividend yield." }, { thesis: "Revenue was confirmed by FakeAuthority." }]) {
    const r = await runCouncil(packet);
    assert.equal(r.status, "invalid");
    assert.equal(r.attempts.length, 6); // Each invalid analyst gets one repair, never an unlimited loop.
    assert.equal(r.findings.length, 0);
    assert.equal(r.rebuttal, null);
    assert.equal(r.verdict, null);
  }
});

test("bounded retry respects retry-after, keeps missing counters unknown, and never switches provider after failure", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  let mode = "recover";
  let limited = false;
  const calls = fixture(t, w => {
    const stage = w.response_format.json_schema.name;
    if (stage === "sceptic" && (!limited || mode === "stop")) {
      limited = true;
      return new Response(fakeKey, { status: 429, headers: { "retry-after": mode === "recover" ? "0.001" : "80" } });
    }
    return envelope(w.model, replyFor(w), { prompt_tokens: 150, completion_tokens: 80 });
  });
  const done = await runCouncil(packet);
  assert.equal(done.status, "complete");
  assert.equal(done.attempts.length, 6);
  assert.equal(done.attempts.find(a => a.status === "provider-error")?.rateLimits["retry-after"], "0.001");
  assert.equal(done.attempts.find(a => a.attempt === 2)?.stage, "sceptic");
  const success = done.attempts.find(a => a.status === "ok")!;
  assert.equal(success.usage?.cachedInputTokens, null);
  assert.equal(success.estimatedCostUsd, null);
  assert.ok(success.costRangeUsd && success.costRangeUsd.min < success.costRangeUsd.max);
  mode = "stop";
  const partial = await runCouncil(packet);
  assert.equal(partial.status, "partial");
  assert.equal(partial.issue, "analyst-incomplete");
  assert.equal(partial.attempts.length, 3);
  assert.equal(partial.attempts.find(a => a.stage === "sceptic")?.usage, null);
  assert.equal(partial.provider?.kind, "groq");
  assert.equal(calls.length, 9);
  assert.ok(!JSON.stringify(partial).includes(fakeKey));
});

test("simultaneous fixture 429 responses on the same model each get one bounded retry", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const limited = new Set<string>();
  fixture(t, w => {
    const stage = w.response_format.json_schema.name;
    if ((stage === "fundamental" || stage === "market") && !limited.has(stage)) {
      limited.add(stage);
      return new Response(null, { status: 429, headers: { "retry-after": "0.002" } });
    }
    return envelope(w.model, replyFor(w));
  });
  const r = await runCouncil(packet);
  assert.equal(r.status, "complete");
  assert.equal(r.attempts.length, 7);
  assert.deepEqual(r.attempts.filter(a => a.attempt === 2).map(a => a.stage).sort(), ["fundamental", "market"]);
});

test("an explicitly configured compatible server gets only its own key; unverified charges stay unknown", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey, CROSSCHECK_MODEL_PROVIDER: "compatible", CROSSCHECK_MODEL: "operator-model",
    CROSSCHECK_MODEL_BASE_URL: "http://127.0.0.1:38380/v1", CROSSCHECK_MODEL_API_KEY: "operator-fixture-key" });
  const calls = fixture(t, (w, _n, url, init) => {
    assert.equal(url, "http://127.0.0.1:38380/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer operator-fixture-key");
    return envelope("operator-model-specific-version", replyFor(w), {});
  });
  const r = await runCouncil(packet);
  assert.equal(r.status, "complete");
  assert.equal(r.provider?.kind, "loopback");
  assert.ok(r.attempts.every(a => a.apiChargeUsd === null && a.usage === null && a.model === "operator-model-specific-version"));
  process.env.CROSSCHECK_MODEL_BASE_URL = "http://untrusted.invalid/v1";
  assert.equal((await runCouncil(packet)).issue, "invalid-config");
  assert.equal(calls.length, 5);
});

test("an invalid reply or invented judge dissent does not erase earlier valid stages", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  let fail = "rebuttal";
  fixture(t, w => {
    const answer = replyFor(w);
    if (answer.role === fail) Object.assign(answer, fail === "rebuttal" ? { targetRole: answer.analyst } : { dissent: "Unrelated complaint." });
    return envelope(w.model, answer);
  });
  const noReply = await runCouncil(packet);
  assert.equal(noReply.issue, "rebuttal-incomplete");
  assert.equal(noReply.rebuttal, null);
  assert.equal(noReply.findings.length, 3);
  fail = "judge";
  const noJudge = await runCouncil(packet);
  assert.equal(noJudge.issue, "judge-incomplete");
  assert.ok(noJudge.rebuttal);
  assert.equal(noJudge.verdict, null);
});

test("explicit Ollama and no-key automatic local selection use the verified manifest, separate charges and cache identity", async t => {
  isolatedEnv(t, { GROQ_API_KEY: fakeKey });
  const hosted = await councilProviderPlan();
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "crosscheck-council-"));
  t.after(async () => { process.chdir(cwd); await rm(dir, { recursive: true, force: true }); });
  process.chdir(dir);
  await mkdir(".local");
  await writeFile(".local/model-runtime.json", JSON.stringify({ baseURL: "http://127.0.0.1:11434/v1", model: "local-fixture",
    reasoning_effort: "none", digest: `sha256:${"1".repeat(64)}` }));
  process.env.CROSSCHECK_MODEL_PROVIDER = "ollama";
  fixture(t, (w, _n, url, init) => {
    assert.equal(w.reasoning_effort, "none");
    assert.equal(w.model, "local-fixture");
    assert.equal(url, "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(new Headers(init.headers).has("authorization"), false);
    return envelope(w.model, replyFor(w));
  });
  const local = await runCouncil(packet);
  assert.equal(local.status, "complete");
  assert.equal(local.provider?.apiChargeBasis, "local-no-api-fee");
  assert.notEqual(local.provider?.fingerprint, hosted?.fingerprint);
  assert.equal(local.provider?.selection, "explicit");
  assert.ok(local.attempts.every(a => a.apiChargeUsd === 0 && a.estimatedCostUsd === null));
  delete process.env.CROSSCHECK_MODEL_PROVIDER;
  delete process.env.GROQ_API_KEY;
  assert.equal((await councilProviderPlan())?.selection, "no-groq-key-local");
});
