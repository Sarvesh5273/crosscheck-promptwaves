import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { firstPublicForecast, initializePublicSession as start, PublicSessionError, runPublicOperation as mutate } from "../src/lib/public-session-store.ts";

function isolate(t: TestContext) {
  const keys = ["NODE_ENV", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "CROSSCHECK_PUBLIC_RECEIPT_KEY",
    "VERCEL", "VERCEL_ENV", "AWS_LAMBDA_FUNCTION_NAME", "NETLIFY", "K_SERVICE", "FUNCTIONS_WORKER_RUNTIME", "CF_PAGES"];
  const prior = keys.map(k => process.env[k]);
  keys.forEach(k => delete process.env[k]);
  Object.assign(process.env, { NODE_ENV: "test", CROSSCHECK_PUBLIC_RECEIPT_KEY: randomUUID() });
  t.after(() => keys.forEach((k, i) => {
    if (prior[i] === undefined) delete process.env[k]; else process.env[k] = prior[i];
  }));
}
const status = (code: number) => (e: unknown) => e instanceof PublicSessionError && e.status === code;
const forbidden = async () => assert.fail("must not call the source or provider");
const create = async () => {
  const id = randomUUID();
  await start(id, "root", randomUUID());
  return id;
};

async function checkCAS() {
  const id = await create();
  const admitted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const make = async () => {
    calls++;
    admitted.resolve();
    await release.promise;
    return { receiptId: "child", detail: [randomUUID(), "₹"] };
  };
  const first = mutate(id, "root", "same", "shock", make);
  await admitted.promise;
  const follower = mutate(id, "root", "same", "shock", make);
  try {
    await assert.rejects(mutate(id, "root", "other", "shock", forbidden), status(409));
    await assert.rejects(mutate(id, "root", "same", "advance", forbidden), status(409));
    await assert.rejects(start(id, "other", randomUUID()), status(409));
  } finally { release.resolve(); }
  const [result, duplicate] = await Promise.all([first, follower]);
  assert.deepEqual(duplicate, result);
  assert.equal(calls, 1);
  assert.deepEqual(await mutate(id, "root", "same", "shock", forbidden), result);
  await mutate(id, "child", "same", "shock", async () => ({ receiptId: "grandchild" }));
  // Recovering an old *response* never makes its receipt the live tip again.
  assert.deepEqual(await mutate(id, "root", "same", "shock", forbidden), result);
  await assert.rejects(mutate(id, "child", "another", "shock", forbidden), status(409));
  await assert.rejects(mutate(id, "root", "other", "shock", forbidden), status(409));
  await assert.rejects(mutate(id, "grandchild", "bad-result", "shock", async () => ({ receiptId: "root" })), status(500));
  await assert.rejects(mutate(id, "grandchild", "replacement", "shock", forbidden), status(409));
}

test("bounded development store coalesces identical operations and CAS-fences all other writers", async t => {
  isolate(t);
  await checkCAS();
  for (const value of [{}, { receiptId: 123 }, { receiptId: "r", body: "é".repeat(300_000) }]) {
    const id = await create();
    await assert.rejects(mutate(id, "root", "bad", "shock", async () => value), status(500));
    await assert.rejects(mutate(id, "root", "bad", "shock", forbidden), status(409));
  }
  await assert.rejects(mutate(randomUUID(), "root", "x", "advance", forbidden), status(410));
});

test("missing, partial and broken fleet configuration cannot enable a production memory fallback", async t => {
  isolate(t);
  for (const mode of ["production", ""]) {
    Object.assign(process.env, { NODE_ENV: mode });
    await assert.rejects(start(randomUUID(), "root"), status(503));
    await assert.rejects(firstPublicForecast("d".repeat(64), null), status(503));
  }
  Object.assign(process.env, { NODE_ENV: "development", VERCEL_ENV: "preview" });
  await assert.rejects(start(randomUUID(), "root"), status(503));
  delete process.env.VERCEL_ENV;
  process.env.UPSTASH_REDIS_REST_TOKEN = randomUUID();
  await assert.rejects(start(randomUUID(), "root"), status(503));
  process.env.UPSTASH_REDIS_REST_URL = "http://example.invalid";
  await assert.rejects(start(randomUUID(), "root"), status(503));
  process.env.UPSTASH_REDIS_REST_URL = "http://localhost:0";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "unknown" }));
  await assert.rejects(start(randomUUID(), "root"), status(503));
});

test("development forecast issuance survives process restarts and never overwrites the first signed candidate", async t => {
  isolate(t);
  const directory = await mkdtemp(join(tmpdir(), "cc-first-issue-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = new URL("../src/lib/public-session-store.ts", import.meta.url).href;
  const key = "a".repeat(64);
  const call = async (value: string | null) => {
    const source = `import { firstPublicForecast } from ${JSON.stringify(file)};
      console.log(JSON.stringify(await firstPublicForecast(${JSON.stringify(key)}, ${JSON.stringify(value)})));`;
    const { stdout } = await exec(process.execPath, ["--input-type=module", "-e", source], { cwd: directory });
    return JSON.parse(stdout) as string | null;
  };
  assert.equal(await call(null), null);
  await assert.rejects(stat(join(directory, ".local")), { code: "ENOENT" });
  const candidates = Array.from({ length: 6 }, () => randomUUID());
  const originals = await Promise.all(candidates.map(call));
  assert.equal(new Set(originals).size, 1);
  assert.ok(candidates.some(c => c === originals[0]));
  assert.equal(await call(null), originals[0]);
  const dir = join(directory, ".local", "public-forecast-issues");
  assert.deepEqual(await readdir(dir), [key]);
  assert.equal((await stat(join(dir, key))).mode & 0o777, 0o600);
  for (const bad of ["../" + key, key + "\n", key.toUpperCase(), ""]) {
    await assert.rejects(firstPublicForecast(bad, "opaque"), status(400));
  }
  await assert.rejects(firstPublicForecast(key, "é".repeat(210_000)), status(400));
});

const installed = ["redis-server", "redis-cli"].every(bin =>
  spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0);
const exec = promisify(execFile);
const prefix = "crosscheck:{public-sessions}:v1";
const runKey = (id: string) => `${prefix}:run:${createHash("sha256").update(id).digest("hex")}`;

test("real Redis executes the production Lua across workers, lost replies and expired fences", {
  skip: !installed && "requires redis-server and redis-cli on PATH",
}, async t => {
  isolate(t);
  const directory = await mkdtemp(join(tmpdir(), "cc-session-"));
  const socket = join(directory, "s");
  const redis = spawn("redis-server", ["--port", "0", "--unixsocket", socket, "--unixsocketperm", "700",
    "--save", "", "--appendonly", "no", "--dir", directory], { stdio: "ignore" });
  const stopped = once(redis, "exit");
  t.after(async () => {
    redis.kill("SIGTERM");
    await stopped;
    await rm(directory, { recursive: true, force: true });
  });
  const command = async (...args: string[]) => {
    const { stdout } = await exec("redis-cli", ["-s", socket, "--json", ...args]);
    return JSON.parse(stdout);
  };
  let ready = false;
  for (let i = 0; !ready && i < 100; i++) {
    try { ready = await command("PING") === "PONG"; } catch { await pause(20); }
  }
  assert.ok(ready, "isolated Redis started");
  const token = randomUUID();
  let drop = "";
  const rest = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      const chunks = [];
      for await (const data of req) chunks.push(data);
      const args: string[] = JSON.parse(Buffer.concat(chunks).toString()).map(String);
      assert.equal(args[0], "EVAL");
      const action = args[3 + Number(args[2])];
      const result = await command(...args);
      if (action === drop) { drop = ""; res.destroy(); return; }
      res.end(JSON.stringify({ result }));
    } catch { res.writeHead(500).end(); }
  });
  rest.listen(0, "127.0.0.1");
  await once(rest, "listening");
  t.after(() => new Promise<void>(resolve => rest.close(() => resolve())));
  const address = rest.address();
  assert.ok(address && typeof address !== "string");
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${address.port}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = token;
  const ledgerKey = "crosscheck:{hosted-councils}:v1";
  await command("SET", ledgerKey, "existing spend ledger");

  await t.test("coalesces, replays exact results and rejects concurrent or stale parents", checkCAS);

  await t.test("first issue is atomic, persistent and independent of expiring sessions; null is read-only", async () => {
    const digest = "f".repeat(64);
    const key = `crosscheck:{public-forecasts}:v1:${digest}`;
    assert.equal(await firstPublicForecast(digest, null), null);
    assert.equal(await command("EXISTS", key), 0);
    const candidates = Array.from({ length: 12 }, () => randomUUID());
    const all = await Promise.all(candidates.map(signed => firstPublicForecast(digest, signed)));
    assert.equal(new Set(all).size, 1);
    assert.ok(candidates.some(c => c === all[0]));
    assert.equal(await command("PTTL", key), -1);
    assert.equal(await command("GET", key), all[0]);
    assert.equal(await firstPublicForecast(digest, "newer"), all[0]);
    assert.equal(await firstPublicForecast(digest, null), all[0]);
    await command("PEXPIRE", key, "60000");
    await assert.rejects(firstPublicForecast(digest, "replacement"), status(503));
    assert.equal(await command("GET", key), all[0]);
    const second = "e".repeat(64);
    drop = "issue";
    await assert.rejects(firstPublicForecast(second, "committed-but-unacknowledged"), status(503));
    assert.equal(await firstPublicForecast(second, "retry"), "committed-but-unacknowledged");
  });

  await t.test("a dropped claim is never dispatched; a dropped commit recovers exactly once", async () => {
    const id = await create();
    drop = "claim";
    await assert.rejects(mutate(id, "root", "mutate", "shock", forbidden), status(503));
    assert.ok(await command("HGET", runKey(id), "pending"));
    await assert.rejects(mutate(id, "root", "different", "shock", forbidden), status(409));
    const recover = await create();
    const response = { receiptId: randomUUID(), token: randomUUID(), calls: 1 };
    drop = "commit";
    await assert.rejects(mutate(recover, "root", "one", "council", async () => response), status(503));
    assert.deepEqual(await mutate(recover, "root", "one", "council", forbidden), response);
    assert.equal(await command("HGET", runKey(recover), "councils"), "1");
    await command("ZREM", `${prefix}:active`, await command("HGET", runKey(id), "owner"));
  });

  await t.test("a crashed process cannot be replaced; releasing its global slot cannot resurrect its parent", async () => {
    const id = await create();
    const url = new URL("../src/lib/public-session-store.ts", import.meta.url).href;
    const worker = spawn(process.execPath, ["--input-type=module", "-e", `
      import { runPublicOperation } from ${JSON.stringify(url)};
      await runPublicOperation(${JSON.stringify(id)}, "root", "paid", "council", async () => {
        process.send("running"); await new Promise(() => {}); return {receiptId: "never"};
      });`], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const exit = once(worker, "exit");
    try {
      const [msg] = await Promise.race([once(worker, "message"), exit]);
      assert.equal(msg, "running");
      await assert.rejects(mutate(id, "root", "other", "council", forbidden), status(409));
    } finally { worker.kill("SIGKILL"); await exit; }
    const owner = await command("HGET", runKey(id), "owner");
    await command("ZADD", `${prefix}:active`, "1", owner); // Simulate the crash lease aging out.
    await assert.rejects(mutate(id, "root", "paid", "council", forbidden), status(409));
    await assert.rejects(mutate(id, "root", "different", "shock", forbidden), status(409));
    assert.equal(await command("HGET", runKey(id), "tip"), "root");
    await command("PEXPIRE", runKey(id), "1");
    await pause(10);
    await assert.rejects(mutate(id, "root", "paid", "council", forbidden), status(410));
    assert.equal(await command("EXISTS", runKey(id)), 0);
  });

  await t.test("source/provider work is bounded fleet-wide independently of browser, worker and action kind", async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, create));
    const release = Promise.withResolvers<void>(), admitted = Promise.withResolvers<void>();
    let running = 0;
    const winners = ids.slice(0, 4).map(id => mutate(id, "root", "x", "shock", async () => {
      if (++running === 4) admitted.resolve();
      await release.promise;
      return { receiptId: "next" };
    }));
    try {
      await Promise.race([admitted.promise, pause(5000, undefined, { ref: false }).then(() => assert.fail("slots not acquired"))]);
      await assert.rejects(mutate(ids[4], "root", "x", "advance", forbidden), status(429));
      await assert.rejects(mutate(ids[5], "root", "x", "council", forbidden), status(429));
    } finally { release.resolve(); await Promise.all(winners); }
    assert.deepEqual(await mutate(ids[5], "root", "x", "council", async () => ({ receiptId: "ok" })), { receiptId: "ok" });
  });

  await t.test("session quotas and fixed TTL survive key churn and cannot be refreshed by reuse", async () => {
    const id = await create();
    const key = runKey(id);
    await command("PEXPIRE", key, "60000");
    let parent = "root";
    for (let i = 1; i <= 3; i++) {
      const receiptId = `step-${i}`;
      await mutate(id, parent, `ask-${i}`, "council", async () => ({ receiptId }));
      parent = receiptId;
    }
    await assert.rejects(mutate(id, parent, randomUUID(), "council", forbidden), status(429));
    assert.deepEqual(await mutate(id, "root", "ask-1", "council", forbidden), { receiptId: "step-1" });
    await mutate(id, parent, "verify", "shock", async () => ({ receiptId: "checked" }));
    const ttl = await command("PTTL", key);
    assert.ok(ttl > 0 && ttl <= 60_000);
    await command("HSET", key, "ops", "24");
    await assert.rejects(mutate(id, "checked", "verify", "shock", forbidden), status(429));
    await command("HSET", key, "ops", "0", "bytes", String(2 * 1024 * 1024));
    await assert.rejects(mutate(id, "checked", "verify", "shock", forbidden), status(429));
  });

  await t.test("creation limits are independent of session IDs and cookies", async () => {
    const anon = await Promise.allSettled(Array.from({ length: 12 }, () => start(randomUUID(), "root")));
    assert.equal(anon.filter(r => r.status === "fulfilled").length, 6);
    assert.ok(anon.every(r => r.status === "fulfilled" || status(429)(r.reason)));
    // Distinct trusted ingress identities can get past the anonymous group,
    // but even an endless stream of fresh identities hits one global quota.
    const already = Number(await command("GET", `${prefix}:starts`));
    const more = await Promise.allSettled(Array.from({ length: 25 }, create));
    assert.equal(more.filter(r => r.status === "fulfilled").length, 24 - already);
    assert.ok(more.every(r => r.status === "fulfilled" || status(429)(r.reason)));
    assert.equal(await command("GET", `${prefix}:starts`), "24");
  });
  assert.equal(await command("GET", ledgerKey), "existing spend ledger");
  assert.equal(await command("PTTL", ledgerKey), -1);
});
