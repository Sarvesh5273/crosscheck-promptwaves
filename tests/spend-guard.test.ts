import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { deploymentScope, HostedBudgetError, withHostedBudget, type CouncilPermit } from "../src/lib/spend-guard.ts";
import type { CouncilAttempt } from "../src/lib/council.ts";

const small = "openai/gpt-oss-20b", large = "openai/gpt-oss-120b";
const plan = { kind: "groq" as const, models: { fundamental: small, market: small, sceptic: large, rebuttal: small, judge: large } };
const key = "crosscheck:{hosted-councils}:v1";
const full = 266_000;
const empty = async () => ({ attempts: [] });
const rejected = (reason: HostedBudgetError["reason"]) =>
  (error: unknown) => error instanceof HostedBudgetError && error.reason === reason;
const variables = ["NODE_ENV", "CROSSCHECK_DEPLOYMENT_SCOPE", "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "VERCEL_ENV", "AWS_LAMBDA_FUNCTION_NAME", "NETLIFY", "K_SERVICE",
  "FUNCTIONS_WORKER_RUNTIME", "CF_PAGES"];
function isolate(t: TestContext) {
  const prior = variables.map(name => process.env[name]);
  for (const name of variables) delete process.env[name];
  t.after(() => variables.forEach((name, i) => {
    if (prior[i] === undefined) delete process.env[name]; else process.env[name] = prior[i];
  }));
}
function dispatch(permit: CouncilPermit, stage: CouncilAttempt["stage"], fields = {}) {
  const model = plan.models[stage];
  const body = JSON.stringify({ model, stream: false, max_completion_tokens: 900, ...fields });
  permit.beforeAttempt("groq", stage, model, body, 75_000);
}
function receipt(stage: CouncilAttempt["stage"], usage: CouncilAttempt["usage"] = null) {
  return { stage, attempt: 1 as const, model: plan.models[stage], requestedModel: plan.models[stage], usage };
}

test("public deployments require a fleet store; only an explicit private scope overrides a serverless host", async t => {
  isolate(t);
  for (const name of ["VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "NETLIFY", "K_SERVICE"]) {
    process.env[name] = "1";
    await assert.rejects(withHostedBudget(plan, () => assert.fail("no dispatch")), rejected("configuration"));
    delete process.env[name];
  }
  Object.assign(process.env, { NODE_ENV: "production" });
  assert.equal(deploymentScope(), "public");
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "public";
  await assert.rejects(withHostedBudget(plan, empty), rejected("configuration"));
  await withHostedBudget(plan, async permit => {
    assert.throws(() => dispatch(permit, "judge"), rejected("run-limit"));
    return empty();
  }, []);
  await assert.rejects(withHostedBudget({ ...plan, kind: "hosted" }, empty), rejected("run-limit"));
  await assert.rejects(withHostedBudget({ ...plan, kind: "loopback" }, empty), rejected("run-limit"));
  process.env.VERCEL = "1";
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "invalid";
  await assert.rejects(withHostedBudget(plan, empty), rejected("configuration"));
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "private";
  assert.equal(deploymentScope(), "private");
  await assert.rejects(withHostedBudget(plan, empty), rejected("configuration"));
  delete process.env.VERCEL;
  Reflect.deleteProperty(process.env, "NODE_ENV");
  assert.deepEqual(await withHostedBudget(plan, empty), { attempts: [] });
  process.env.UPSTASH_REDIS_REST_TOKEN = randomUUID();
  await assert.rejects(withHostedBudget(plan, empty), rejected("configuration"));
  process.env.UPSTASH_REDIS_REST_URL = "http://example.invalid";
  await assert.rejects(withHostedBudget(plan, empty), rejected("configuration"));
});

test("private permits enforce the per-stage and global retry limits and reject unbounded requests at dispatch", async t => {
  isolate(t);
  await withHostedBudget(plan, async permit => {
    for (const fields of [{ max_completion_tokens: 901 }, { n: 2 }, { tools: [] }, { stream: true },
      { service_tier: "auto" }, { model: large }, { messages: "é".repeat(70_000) }]) {
      assert.throws(() => dispatch(permit, "fundamental", fields), rejected("run-limit"));
    }
    assert.throws(() => permit.beforeAttempt("hosted", "judge", large, "", 75_000), rejected("run-limit"));
    for (const stage of ["fundamental", "judge", "sceptic"] as const) {
      dispatch(permit, stage);
      dispatch(permit, stage);
      assert.throws(() => dispatch(permit, stage), rejected("run-limit"));
    }
    dispatch(permit, "market");
    assert.throws(() => dispatch(permit, "market"), rejected("run-limit"));
    dispatch(permit, "rebuttal");
    assert.throws(() => dispatch(permit, "rebuttal"), rejected("run-limit"));
    return empty();
  });
  await assert.rejects(withHostedBudget({ ...plan, models: { ...plan.models, judge: "unpriced" } }, empty), rejected("run-limit"));
  await assert.rejects(withHostedBudget({ ...plan, models: { ...plan.models, market: large } }, empty), rejected("run-limit"));
});

test("private worker cap and dispatch deadline are enforced without fleet storage", async t => {
  isolate(t);
  const release = Promise.withResolvers<void>();
  const hold = () => withHostedBudget(plan, async () => { await release.promise; return empty(); });
  const workers = [hold(), hold()];
  try { await assert.rejects(withHostedBudget(plan, empty), rejected("concurrency")); }
  finally { release.resolve(); await Promise.all(workers); }
  await withHostedBudget(plan, async permit => {
    const tooLate = Date.now() + 900_000 - 75_000;
    t.mock.method(Date, "now", () => tooLate);
    assert.throws(() => dispatch(permit, "judge"), rejected("run-limit"));
    return empty();
  });
});

const hasRedis = ["redis-server", "redis-cli"].every(bin =>
  spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0);
const run = promisify(execFile);
type Ledger = {
  version: number; maxConcurrent: number; dailyMicros: number; day: number; usedMicros: number;
  leases: Record<string, { day: number; expires: number; amount: number }>;
};
const seed = (maxConcurrent: number, dailyMicros: number): Ledger => ({
  version: 1, maxConcurrent, dailyMicros, day: 0, usedMicros: 0, leases: {},
});

test("REST admission and settlement against atomic Lua in a real, isolated Redis process", {
  skip: !hasRedis && "requires redis-server and redis-cli on PATH",
}, async t => {
  isolate(t);
  const dir = await mkdtemp(join(tmpdir(), "cc-redis-"));
  const socket = join(dir, "s");
  const redis = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--unixsocketperm", "700",
    "--save", "", "--appendonly", "no", "--dir", dir], { stdio: "ignore" });
  const exited = once(redis, "exit");
  t.after(async () => {
    redis.kill("SIGTERM");
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  async function command(...args: string[]) {
    const { stdout } = await run("redis-cli", ["-s", socket, "--json", ...args]);
    return JSON.parse(stdout);
  }
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    try { ready = await command("PING") === "PONG"; } catch { await pause(20); }
  }
  assert.ok(ready, "isolated Redis started");
  const put = (state: Ledger) => command("SET", key, JSON.stringify(state));
  const read = async (): Promise<Ledger> => JSON.parse(await command("GET", key));
  const token = randomUUID();
  let lastReserve: string[] = [], lastSettle: string[] = [];
  let loseReply: "reserve" | "settle" | undefined;
  // HTTP framing only. Redis executes every production script unchanged; no
  // JS implementation of locks, counters, time, expiry or refunds exists here.
  const http = createServer(async (req, res) => {
    try {
      assert.ok(req.method === "POST" && req.headers.authorization === `Bearer ${token}`);
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const args: string[] = JSON.parse(Buffer.concat(body).toString()).map(String);
      assert.equal(args[0], "EVAL");
      if (args[4] === "reserve") lastReserve = args;
      if (args[4] === "settle") lastSettle = args;
      const result = await command(...args);
      if (loseReply && args[4] === loseReply) { loseReply = undefined; res.destroy(); return; }
      res.end(JSON.stringify({ result }));
    } catch {
      res.writeHead(500).end('{"error":"command failed"}');
    }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => new Promise<void>(resolve => http.close(() => resolve())));
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${address.port}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = token;
  process.env.CROSSCHECK_DEPLOYMENT_SCOPE = "public";
  const tryReserve = () => withHostedBudget(plan, () => assert.fail("must not authorize any work"));

  await t.test("absent, expired, malformed and inconsistent ledgers fail closed", async () => {
    await assert.rejects(tryReserve(), rejected("storage"));
    await put(seed(2, full));
    await command("EXPIRE", key, "3600");
    await assert.rejects(tryReserve(), rejected("storage"));
    await command("SET", key, "broken");
    await assert.rejects(tryReserve(), rejected("storage"));
    for (const field of [{ maxConcurrent: 0 }, { dailyMicros: -1 }, { usedMicros: -1 }, { day: 999999 }]) {
      await put({ ...seed(2, full), ...field });
      await assert.rejects(tryReserve(), rejected("storage"));
    }
  });

  await t.test("independent simultaneous REST requests cannot oversubscribe either cap", async () => {
    for (const [limit, daily, reason] of [[2, 10 * full, "concurrency"], [10, 2 * full, "daily-budget"]] as const) {
      await put(seed(limit, daily));
      // Every script races; admitted work waits until the eight losers have
      // completed. No timing assumptions about HTTP or Redis scheduling.
      const release = Promise.withResolvers<void>();
      const winners = Promise.withResolvers<void>();
      const losers = Promise.withResolvers<void>();
      let admitted = 0, denied = 0;
      const runs = Array.from({ length: 10 }, () => withHostedBudget(plan, async () => {
        if (++admitted === 2) winners.resolve();
        await release.promise;
        return empty();
      }).catch(e => {
        if (!rejected(reason)(e)) { losers.reject(e); return; }
        if (++denied === 8) losers.resolve();
      }));
      try {
        await Promise.race([Promise.all([winners.promise, losers.promise]),
          pause(5_000, undefined, { ref: false }).then(() => assert.fail("admission race timed out"))]);
        assert.equal(admitted, 2);
        const state = await read();
        assert.equal(Object.keys(state.leases).length, 2);
        assert.equal(state.usedMicros, full * 2);
      } finally { release.resolve(); await Promise.all(runs); }
      assert.equal((await read()).usedMicros, 0);
    }
  });

  await t.test("measured uncached-price upper and unknown-attempt liability; duplicate settlement has no effect", async () => {
    await put(seed(1, full));
    await withHostedBudget(plan, async permit => {
      dispatch(permit, "fundamental");
      dispatch(permit, "judge");
      assert.equal((await read()).usedMicros, full);
      return { attempts: [
        receipt("fundamental", { inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedInputTokens: null }),
        receipt("judge", { inputTokens: 1, outputTokens: null, totalTokens: null, cachedInputTokens: null }),
      ] };
    });
    const state = await read();
    assert.equal(state.usedMicros, 25 + 43_893);
    assert.deepEqual(state.leases, {});
    assert.equal(await command(...lastSettle), "closed");
    assert.deepEqual(await read(), state);
    await assert.rejects(tryReserve(), rejected("daily-budget"));
  });

  await t.test("unmatched receipts do not reduce the full reservation", async () => {
    await put(seed(1, full));
    await withHostedBudget(plan, async permit => { dispatch(permit, "judge"); return empty(); });
    assert.equal((await read()).usedMicros, full);
  });

  await t.test("a judge-only revision reserves its output cap and one repair, rejects unreserved stages", async () => {
    await put(seed(1, 2 * 43_893));
    await withHostedBudget(plan, async permit => {
      assert.equal((await read()).usedMicros, 2 * 43_893);
      assert.throws(() => dispatch(permit, "judge", { max_completion_tokens: 901 }), rejected("run-limit"));
      assert.throws(() => dispatch(permit, "market"), rejected("run-limit"));
      dispatch(permit, "judge");
      return { attempts: [receipt("judge")] };
    }, ["judge"]);
    assert.equal((await read()).usedMicros, 43_893);
  });

  await t.test("a lost reserve reply never dispatches; a lost settle reply cannot refund twice", async () => {
    await put(seed(1, full));
    loseReply = "reserve";
    await assert.rejects(tryReserve(), rejected("storage"));
    assert.equal((await read()).usedMicros, full);
    await put(seed(1, full));
    loseReply = "settle";
    await assert.rejects(withHostedBudget(plan, async permit => {
      dispatch(permit, "judge");
      return { attempts: [receipt("judge")] };
    }), rejected("storage"));
    assert.equal((await read()).usedMicros, 43_893);
    assert.equal(await command(...lastSettle), "closed");
    assert.equal((await read()).usedMicros, 43_893);
  });

  await t.test("a separate worker's crash releases only the slot at expiry, never its spend liability", async () => {
    await put(seed(1, 2 * full));
    const moduleUrl = new URL("../src/lib/spend-guard.ts", import.meta.url).href;
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { withHostedBudget } from ${JSON.stringify(moduleUrl)};
      await withHostedBudget(${JSON.stringify(plan)}, async () => {
        process.send("admitted"); await new Promise(() => {}); return { attempts: [] };
      });`], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const stopped = once(child, "exit");
    try {
      const [message] = await Promise.race([once(child, "message"), stopped]);
      assert.equal(message, "admitted");
      await assert.rejects(tryReserve(), rejected("concurrency"));
    } finally { child.kill("SIGKILL"); await stopped; }
    const crashed = await read();
    assert.equal(Object.keys(crashed.leases).length, 1);
    // Move only the fixture's expiry into the past. Production Lua still
    // consults the actual Redis clock; the writer cannot supply "now".
    Object.values(crashed.leases)[0].expires = 1;
    await put(crashed);
    await withHostedBudget(plan, async () => {
      const active = await read();
      assert.equal(active.usedMicros, 2 * full);
      // A tardy settlement of the expired lease cannot refund the crash
      // liability or remove the new worker's live lease.
      const stale = [...lastReserve];
      stale[4] = "settle";
      stale[5] = Object.keys(crashed.leases)[0];
      stale[6] = "0";
      assert.equal(await command(...stale), "closed");
      assert.deepEqual(await read(), active);
      return empty();
    });
    assert.equal((await read()).usedMicros, full);
    assert.deepEqual((await read()).leases, {});
  });

  await t.test("a lease from the previous UTC authorization day cannot refund today's liability", async () => {
    await put(seed(2, 2 * full));
    await withHostedBudget(plan, async () => {
      const prior = await read();
      assert.equal(prior.day, Math.floor(Number((await command("TIME"))[0]) / 86400));
      Object.values(prior.leases)[0].day = --prior.day;
      await put(prior);
      await withHostedBudget(plan, async permit => {
        dispatch(permit, "market");
        return { attempts: [receipt("market")] };
      });
      return empty();
    });
    assert.equal((await read()).usedMicros, 22_607);
    assert.deepEqual((await read()).leases, {});
  });
});
