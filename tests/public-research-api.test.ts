import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { GET, POST } from "../app/api/public/research/route.ts";

const origin = "http://127.0.0.1:3000";
const url = `${origin}/api/public/research`;
function offline(t: TestContext) {
  const names = ["NODE_ENV", "CROSSCHECK_PUBLIC_RECEIPT_KEY", "CROSSCHECK_PUBLIC_INFERENCE", "CROSSCHECK_MODEL_PROVIDER",
    "GROQ_API_KEY", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"];
  const previous = Object.fromEntries(names.map(k => [k, process.env[k]]));
  for (const n of names) delete process.env[n];
  Object.assign(process.env, { NODE_ENV: "test" });
  process.env.CROSSCHECK_PUBLIC_RECEIPT_KEY = randomBytes(32).toString("hex");
  t.after(() => { for (const n of names) {
    if (previous[n] === undefined) delete process.env[n]; else process.env[n] = previous[n];
  } });
  return t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected external request"); });
}
async function start(mode = "october") {
  const response = await GET(new Request(`${url}?mode=${mode}`));
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
  return { data, cookie: response.headers.get("set-cookie")!.split(";")[0] };
}
async function post(cookie: string, data: unknown, from = origin) {
  return POST(new Request(url, { method: "POST", headers: { origin: from, cookie, "content-type": "application/json" },
    body: JSON.stringify(data) }));
}

test("both clocks are server-owned: July does not return or sign October evidence; advancing binds a new public receipt", async t => {
  const fetch = offline(t);
  const { data, cookie } = await start("july");
  assert.ok(data.facts.length > 0);
  assert.ok(data.facts.every((f: {publishedAt: string}) => f.publishedAt <= data.cutoff));
  assert.doesNotMatch(JSON.stringify(data.facts), /00010674912600004[24]/);
  const action = { op: "advance", token: data.token };
  const next = await post(cookie, action);
  const result = await next.json();
  assert.equal(next.status, 200, result.error);
  assert.equal(result.mode, "october");
  assert.notEqual(result.receiptId, data.receiptId);
  assert.notEqual(result.qualification, data.qualification);
  assert.equal(result.history.at(-1).parentReceiptId, data.receiptId);
  const retry = await post(cookie, action);
  assert.equal((await retry.json()).receiptId, result.receiptId);
  assert.equal(fetch.mock.callCount(), 0);
});

test("visitor inputs cannot supply trusted state or cross sessions, origins or receipt domains", async t => {
  offline(t);
  const a = await start(), b = await start();
  const action = { op: "restore", token: a.data.token };
  assert.equal((await post(a.cookie, action)).status, 200);
  assert.equal((await post(b.cookie, action)).status, 409);
  assert.equal((await post(a.cookie, { ...action, token: `x${a.data.token}` })).status, 409);
  assert.equal((await post(a.cookie, action, "https://other.invalid")).status, 403);
  assert.equal((await post(a.cookie, { ...action, facts: [], mode: "current", cutoff: "2099-01-01" })).status, 400);
  assert.equal((await post(a.cookie, { ...action, op: "shock", text: "₹".repeat(12_000) })).status, 400);
  assert.equal((await post("", action)).status, 401);
  const [name, signed] = a.cookie.split("=");
  const unsigned = signed.split(".")[0];
  assert.equal((await post(`${name}=${unsigned}`, action)).status, 401);
  const proxied = await POST(new Request("http://localhost:3000/api/public/research", {
    method: "POST", headers: { host: "127.0.0.1:3000", origin, cookie: a.cookie, "content-type": "application/json" },
    body: JSON.stringify(action),
  }));
  assert.equal(proxied.status, 200);
});

test("a signed browser can open a new desk after the previous hourly cap", async t => {
  offline(t);
  const visitor = await start();
  for (let i = 1; i <= 21; i++) {
    assert.equal((await GET(new Request(`${url}?mode=october`, { headers: { cookie: visitor.cookie } }))).status, 200);
  }
  assert.ok((await start()).data.receiptId);
});

test("a free Council shows the provider's real 429 and resumes once the provider accepts requests", async t => {
  const fetch = offline(t);
  Object.assign(process.env, { CROSSCHECK_PUBLIC_INFERENCE: "free", GROQ_API_KEY: "fixture-free-provider",
    CROSSCHECK_MODEL_PROVIDER: "groq" });
  let throttled = true;
  const stages: string[] = [];
  fetch.mock.mockImplementation(async (target: string | URL | Request, init?: RequestInit) => {
    assert.ok(target instanceof URL);
    assert.equal(target.host, "api.groq.com");
    const wire = JSON.parse(String(init?.body));
    const { name: role, schema: { properties } } = wire.response_format.json_schema;
    const { packet, context } = JSON.parse(wire.messages[1].content);
    stages.push(role);
    if (role === "sceptic" && throttled) return new Response(null, { status: 429, headers: { "retry-after": "70" } });
    let answer;
    if (role === "rebuttal") {
      answer = { role, response: context.choices[0].key };
    } else if (role === "judge") {
      answer = { role, decision: properties.decision.enum[0], basisUse: "limits", critique: "none",
        ...(properties.issuer && { issuer: Object.fromEntries(Object.entries(properties.issuer.properties)
          .map(([key, value]) => [key, (value as { enum: string[] }).enum[0]])) }) };
    } else {
      const lead = properties.lead.enum[0];
      const testId = packet.interpretations?.find((row: { id: string }) => row.id === lead)?.conditionIds[0] ??
        Object.keys(packet.evidence.find((row: { id: string }) => row.id === lead).tests)[0];
      answer = { role, lead, test: testId, counter: properties.counter.enum.find((id: string) => id !== lead), ground: "limits-the-inference" };
    }
    return Response.json({ model: wire.model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  const { data, cookie } = await start();
  const limited = await post(cookie, { op: "council", token: data.token });
  assert.equal(limited.status, 200);
  const first = await limited.json();
  assert.equal(first.council.status, "partial");
  assert.match(first.council.message, /Groq returned HTTP 429 for sceptic.*70 seconds/);
  assert.deepEqual(stages.toSorted(), ["fundamental", "market", "sceptic"]);
  throttled = false;
  stages.length = 0;
  const resumed = await post(cookie, { op: "council", token: first.token });
  const second = await resumed.json();
  assert.equal(resumed.status, 200, second.error);
  assert.equal(second.council.status, "complete", second.council.message);
  assert.doesNotMatch(second.council.message, /429|rate limit/);
  assert.deepEqual(stages, ["sceptic", "rebuttal", "judge"]);
  assert.equal(second.council.result.verdict.factIds.length > 0, true);
});

test("false and hypothetical submissions preserve accepted inputs; disabled inference does not produce an analyst", async t => {
  const fetch = offline(t);
  const { data, cookie } = await start();
  const negative = await post(cookie, { op: "shock", token: data.token,
    text: "For the quarter ended September 30, 2026, Infosys reported consolidated operating revenue of INR 97,454 crore." });
  const checked = await negative.json();
  assert.equal(negative.status, 200, checked.error);
  assert.ok(checked.history.at(-1).claims.some((c: {status: string}) => c.status === "contradicted"));
  assert.deepEqual(checked.acceptedIds, data.acceptedIds);
  const whatIf = await post(cookie, { op: "shock", token: checked.token, hypothetical: true, text: "Assume policy rates move higher." });
  const branch = await whatIf.json();
  assert.equal(whatIf.status, 200, branch.error);
  assert.ok(branch.history.at(-1).claims.some((c: {status: string}) => c.status === "hypothetical"));
  assert.deepEqual(branch.acceptedIds, checked.acceptedIds);
  assert.equal(branch.forecast, checked.forecast);
  const inference = await post(cookie, { op: "council", token: branch.token });
  const report = await inference.json();
  assert.equal(inference.status, 200, report.error);
  assert.equal(report.council.status, "unavailable");
  assert.equal(report.council.result, undefined);
  assert.equal(fetch.mock.callCount(), 0);
});
