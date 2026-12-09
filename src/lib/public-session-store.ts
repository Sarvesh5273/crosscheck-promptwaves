import { createHash, createHmac, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

type Kind = "shock" | "advance" | "council";
const hour = 3_600_000;
const sessionMs = 6 * hour;
const leaseMs = 15 * 60_000;
const fleetStarts = 24, visitorStarts = 6, slots = 4;
const operations = 24, councils = 3;
const resultBytes = 512 * 1024, sessionBytes = 2 * 1024 * 1024;
const prefix = "crosscheck:{public-sessions}:v1";

const errors = {
  invalid: [400, "Invalid public session or operation identifier."],
  conflict: [409, "This receipt is no longer the available tip, or another mutation is in progress."],
  pending: [425, "This operation is still running. Retry the identical request."],
  uncertain: [409, "The operation did not confirm its outcome. Start a new run to continue."],
  expired: [410, "The public session expired or does not exist. Start a new run."],
  limited: [429, "Public session admission limit reached."],
  busy: [429, "All public operation slots are in use."],
  result: [500, "Work must return a bounded JSON response with a new receipt ID."],
  storage: [503, "Public session storage is unavailable."],
  configuration: [503, "Public session storage is not configured."],
} as const;

export class PublicSessionError extends Error {
  readonly status: number;
  readonly reason: keyof typeof errors;
  constructor(reason: keyof typeof errors) {
    super(errors[reason][1]);
    this.name = "PublicSessionError";
    this.reason = reason;
    this.status = errors[reason][0];
  }
}

const deny = (reason: keyof typeof errors): never => { throw new PublicSessionError(reason); };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const identifier = (value: unknown, max = 256): value is string =>
  typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= max;

// One HASH per run; the fixed TTL applies to the tip, fences and completed
// responses together. Keys touched by each EVAL share a Redis cluster hash tag.
// Failed/in-doubt mutations never become claimable again upon lease expiry.
const script = `
local session, active = KEYS[1], KEYS[2]
local action, parent, op, owner = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local function rate(key, maximum)
  local n = redis.call('GET', key)
  if not n then return true end
  return redis.call('PTTL', key) > 0 and tonumber(n) < maximum
end
local function charge(key)
  if redis.call('INCR', key) == 1 then redis.call('PEXPIRE', key, ${hour}) end
end
if action == 'init' then
  if redis.call('EXISTS', session) == 1 then return {'conflict'} end
  if not rate(KEYS[3], ${fleetStarts}) or not rate(KEYS[4], ${visitorStarts}) then return {'limited'} end
  charge(KEYS[3])
  charge(KEYS[4])
  redis.call('HSET', session, 'tip', parent, 'seen:'..parent, 1, 'ops', 0,
    'councils', 0, 'bytes', 0, 'pending', '', 'owner', '')
  redis.call('PEXPIRE', session, ${sessionMs})
  return {'ok'}
end
if redis.call('PTTL', session) <= 0 then return {'expired'} end
local tip, pending, fence = unpack(redis.call('HMGET', session, 'tip', 'pending', 'owner'))
if not tip or not pending or not fence then return {'storage'} end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local function live()
  return tonumber(redis.call('ZSCORE', active, fence) or '0') > now
end
if action == 'claim' then
  local result = redis.call('HGET', session, 'result:'..op)
  if result then return {'cached', result} end
  if pending ~= '' then
    if pending == 'failed' or not live() then return {'uncertain'} end
    if pending == op then return {'wait'} end
    return {'conflict'}
  end
  if tip ~= parent then return {'conflict'} end
  local n, c, b = unpack(redis.call('HMGET', session, 'ops', 'councils', 'bytes'))
  local cost = ARGV[5] == 'council' and 1 or 0
  if tonumber(n) >= ${operations} or tonumber(c) + cost > ${councils}
    or tonumber(b) + ${resultBytes} > ${sessionBytes} then return {'limited'} end
  redis.call('ZREMRANGEBYSCORE', active, '-inf', now)
  if redis.call('ZCARD', active) >= ${slots} then return {'busy'} end
  redis.call('ZADD', active, now + ${leaseMs}, owner)
  redis.call('PEXPIRE', active, ${leaseMs})
  redis.call('HSET', session, 'ops', tonumber(n)+1, 'councils', tonumber(c)+cost,
    'pending', op, 'owner', owner)
  return {'ok'}
end
if tip ~= parent or pending ~= op or fence ~= owner or not live() then return {'uncertain'} end
if action == 'fail' then
  redis.call('HSET', session, 'pending', 'failed')
elseif action == 'commit' then
  local child, body = ARGV[5], ARGV[6]
  if redis.call('HEXISTS', session, 'seen:'..child) == 1 then return {'result'} end
  local bytes = tonumber(redis.call('HGET', session, 'bytes')) + string.len(body)
  if string.len(body) > ${resultBytes} or bytes > ${sessionBytes} then return {'result'} end
  redis.call('HSET', session, 'tip', child, 'seen:'..child, 1, 'result:'..op, body,
    'bytes', bytes, 'pending', '', 'owner', '')
else return {'storage'} end
redis.call('ZREM', active, owner)
return {'ok'}
`;

type Command = (session: string, action: "init" | "claim" | "fail" | "commit",
  parent: string, op: string, owner: string, value?: string, body?: string) => Promise<string[]>;

type LocalSession = {
  expires: number; tip: string; seen: Set<string>; results: Map<string, string>;
  ops: number; councils: number; bytes: number; pending: string; owner: string;
};
const localSessions = new Map<string, LocalSession>();
const localStarts = new Map<string, { n: number; expires: number }>();
const localActive = new Map<string, number>();

// Test/development only. No awaits between inspecting and mutating the maps.
// Admission counters bound map cardinalities; never evict a live run to admit another.
const local: Command = async (id, action, parent, op, owner, value = "", body = "") => {
  const now = Date.now();
  for (const [key, s] of localSessions) if (s.expires <= now) localSessions.delete(key);
  for (const [key, s] of localStarts) if (s.expires <= now) localStarts.delete(key);
  for (const [key, expiry] of localActive) if (expiry <= now) localActive.delete(key);
  const s = localSessions.get(id);
  if (action === "init") {
    if (s) return ["conflict"];
    if ((localStarts.get("fleet")?.n ?? 0) >= fleetStarts ||
        (localStarts.get(value)?.n ?? 0) >= visitorStarts) return ["limited"];
    for (const key of ["fleet", value]) {
      const bucket = localStarts.get(key) ?? { n: 0, expires: now + hour };
      bucket.n++;
      localStarts.set(key, bucket);
    }
    localSessions.set(id, {
      expires: now + sessionMs, tip: parent, seen: new Set([parent]), results: new Map(),
      ops: 0, councils: 0, bytes: 0, pending: "", owner: "",
    });
    return ["ok"];
  }
  if (!s) return ["expired"];
  if (action === "claim") {
    const cached = s.results.get(op);
    if (cached) return ["cached", cached];
    if (s.pending) {
      if (s.pending === "failed" || !localActive.has(s.owner)) return ["uncertain"];
      return [s.pending === op ? "wait" : "conflict"];
    }
    if (s.tip !== parent) return ["conflict"];
    if (s.ops >= operations || (value === "council" && s.councils >= councils) ||
        s.bytes + resultBytes > sessionBytes) return ["limited"];
    if (localActive.size >= slots) return ["busy"];
    s.ops++;
    if (value === "council") s.councils++;
    s.pending = op; s.owner = owner;
    localActive.set(owner, now + leaseMs);
    return ["ok"];
  }
  if (s.tip !== parent || s.pending !== op || s.owner !== owner || !localActive.has(owner)) return ["uncertain"];
  if (action === "fail") s.pending = "failed";
  else {
    if (s.seen.has(value)) return ["result"];
    s.seen.add(value);
    s.results.set(op, body);
    s.tip = value; s.bytes += Buffer.byteLength(body);
    s.pending = ""; s.owner = "";
  }
  localActive.delete(owner);
  return ["ok"];
};

type Evaluate = (lua: string, keys: string[], args: string[]) => Promise<string[]>;

function redisEvaluator(): Evaluate | null {
  const env = process.env;
  const dev = (env.NODE_ENV === "test" || env.NODE_ENV === "development") &&
    ![env.VERCEL, env.VERCEL_ENV, env.AWS_LAMBDA_FUNCTION_NAME, env.NETLIFY, env.K_SERVICE,
      env.FUNCTIONS_WORKER_RUNTIME, env.CF_PAGES].some(Boolean);
  const address = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (dev && address === undefined && env.UPSTASH_REDIS_REST_TOKEN === undefined) return null;
  if (!address || !token || !URL.canParse(address)) return deny("configuration");
  const url = new URL(address);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(dev && loopback && url.protocol === "http:"))) return deny("configuration");
  return async (lua, keys, args) => {
    try {
      const response = await fetch(url, {
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(["EVAL", lua, keys.length, ...keys, ...args]),
      });
      if (response.ok) {
        const reply = await response.json();
        if (reply && !Object.hasOwn(reply, "error") && Array.isArray(reply.result) &&
            reply.result.every((item: unknown) => typeof item === "string")) return reply.result;
      }
    } catch { /* A lost reply is ambiguous. Never retry work or change backends. */ }
    return deny("storage");
  };
}

function backend(): Command {
  const evaluate = redisEvaluator();
  if (!evaluate) return local;
  return (id, action, parent, op, owner, value = "", body = "") => {
    const keys = [`${prefix}:run:${id}`, `${prefix}:active`];
    if (action === "init") keys.push(`${prefix}:starts`, `${prefix}:visitor:${value}`);
    return evaluate(script, keys, [action, parent, op, owner, value, body]);
  };
}

function check(status: string) {
  if (status === "ok") return;
  return deny(Object.hasOwn(errors, status) ? status as keyof typeof errors : "storage");
}

/** For new, server-generated IDs only. Never call this on a resumed receipt.
 * Pass an optional stable identity only from trusted ingress or a verified
 * server-issued browser identifier. The fleet cap also covers clients that discard cookies. */
export async function initializePublicSession(sessionId: string, parent: string, visitor?: string, visitorKey?: Buffer): Promise<void> {
  if (!identifier(sessionId) || !identifier(parent) || (visitor !== undefined && !identifier(visitor))) return deny("invalid");
  let bucket = "anonymous";
  if (visitor !== undefined) {
    const key = visitorKey ?? process.env.CROSSCHECK_PUBLIC_RECEIPT_KEY;
    if (!key || Buffer.byteLength(key) < 32) return deny("configuration");
    bucket = createHmac("sha256", key).update("crosscheck.public.visitor.v1\0").update(visitor).digest("hex");
  }
  const [status] = await backend()(digest(sessionId), "init", parent, "", "", bucket);
  check(status);
}

/** Authenticate the parent first. The operation key must bind every normalized
 * input; put all external work inside the callback. Successful replays are
 * reads of the original JSON response, never writes to the current tip. */
export async function runPublicOperation<T>(sessionId: string, parent: string, operationKey: string,
  kind: Kind, work: () => Promise<T>): Promise<T> {
  if (!identifier(sessionId) || !identifier(parent) || !identifier(operationKey, 8192) ||
      !["shock", "advance", "council"].includes(kind)) return deny("invalid");
  const command = backend();
  const id = digest(sessionId), op = digest(JSON.stringify([parent, kind, operationKey])), owner = randomUUID();
  const deadline = performance.now() + 30_000;
  let waitMs = 150;
  for (;;) {
    const [status, cached] = await command(id, "claim", parent, op, owner, kind);
    if (status === "cached") {
      try { return JSON.parse(cached) as T; } catch { return deny("storage"); }
    }
    if (status !== "wait") { check(status); break; }
    if (performance.now() >= deadline) return deny("pending");
    await pause(waitMs);
    waitMs = Math.min(2000, waitMs * 2);
  }
  try {
    const result = await work();
    let body: string;
    try { body = JSON.stringify(result); } catch { return deny("result"); }
    if (!body || Buffer.byteLength(body) > resultBytes) return deny("result");
    const snapshot = JSON.parse(body);
    if (!identifier(snapshot?.receiptId)) return deny("result");
    const [status] = await command(id, "commit", parent, op, owner, snapshot.receiptId, body);
    check(status);
    return snapshot as T;
  } catch (error) {
    // Owner/tip CAS prevents poisoning a committed result after a lost reply.
    // If this write also fails, the orphaned fence still blocks re-execution.
    try { await command(id, "fail", parent, op, owner); } catch { /* keep the original failure */ }
    throw error;
  }
}

const issueBytes = 400 * 1024;
const firstIssueScript = `
local key = KEYS[1]
if ARGV[1] == 'issue' then redis.call('SET', key, ARGV[2], 'NX') end
local ttl = redis.call('PTTL', key)
if ttl == -2 then return {'absent'} end
if ttl ~= -1 or redis.call('STRLEN', key) > ${issueBytes} then return {'storage'} end
return {'cached', redis.call('GET', key)}
`;

async function readIssue(file: string) {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > issueBytes) return deny("storage");
    return await handle.readFile("utf8");
  } finally { await handle.close(); }
}

async function localIssue(key: string, candidate: string | null) {
  const dir = join(process.cwd(), ".local", "public-forecast-issues");
  const file = join(dir, key);
  const stored = await readIssue(file);
  if (stored !== null || candidate === null) return stored;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.issue-${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(candidate, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    try { await link(temp, file); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    const directory = await open(dir, "r");
    try { await directory.sync(); } finally { await directory.close(); }
    return await readIssue(file) ?? deny("storage");
  } finally { await unlink(temp); }
}

/** First signed forecast per server-defined event/origin. Never pass visitor-
 * derived keys. A null candidate is a read, including after the issue window.
 * The caller authenticates the returned envelope and checks its issue identity. */
export async function firstPublicForecast(keyDigest: string, signedCandidate: string | null): Promise<string | null> {
  if (typeof keyDigest !== "string" || keyDigest.length !== 64 || !/^[a-f0-9]{64}$/.test(keyDigest) ||
      (signedCandidate !== null && !identifier(signedCandidate, issueBytes))) return deny("invalid");
  const evaluate = redisEvaluator();
  if (!evaluate) {
    try { return await localIssue(keyDigest, signedCandidate); } catch { return deny("storage"); }
  }
  const [status, stored] = await evaluate(firstIssueScript, [`crosscheck:{public-forecasts}:v1:${keyDigest}`],
    signedCandidate === null ? ["read"] : ["issue", signedCandidate]);
  if (status === "absent" && signedCandidate === null) return null;
  if (status !== "cached" || !identifier(stored, issueBytes)) return deny("storage");
  return stored;
}
