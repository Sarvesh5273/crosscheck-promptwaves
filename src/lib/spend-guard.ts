import { randomUUID } from "node:crypto";
import { redisRestCredentials } from "./redis-config.ts";
import { groqPricing, type CouncilAttempt, type CouncilProvider, type CouncilResult } from "./council.ts";

type Plan = Pick<CouncilProvider, "kind" | "models"> | null;
type Stage = CouncilAttempt["stage"];
type Receipt = Pick<CouncilAttempt, "stage" | "attempt" | "requestedModel" | "model" | "usage">;
type Outcome = { attempts: Receipt[] };
type Reason = "configuration" | "storage" | "concurrency" | "daily-budget" | "run-limit";

export class HostedBudgetError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(`Hosted council authorization denied: ${reason}.`);
    this.reason = reason;
  }
}

const deny = (reason: Reason): never => { throw new HostedBudgetError(reason); };
const stages: Stage[] = ["fundamental", "market", "sceptic", "rebuttal", "judge"];
const maxRetries = 3;
const maxInputTokens = 131_072; // Entire model context, including provider-side formatting.
const maxOutputTokens = 900;
const maxRunMicros = 266_000;
const maxAttemptMs = 75_000;
const leaseMs = 900_000;
const ledgerKey = "crosscheck:{hosted-councils}:v1";
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

const allowedGroqModel = (model: string): model is keyof typeof groqPricing.models =>
  model === "openai/gpt-oss-20b" || model === "openai/gpt-oss-120b";

function upperMicros(model: string, input: number, output: number) {
  if (!allowedGroqModel(model)) return deny("run-limit");
  const price = groqPricing.models[model];
  // Cents per million tokens -> integer micro-USD, rounding each attempt UP.
  const cents = (rate: number) => {
    const value = Math.round(rate * 100);
    if (!count(value) || value <= 0 || value / 100 !== rate) return deny("run-limit");
    return value;
  };
  return Math.ceil((input * cents(price.input) + output * cents(price.output)) / 100);
}

function reservation(models: NonNullable<Plan>["models"], fresh: Set<Stage>) {
  const attempts = [...fresh].map(stage => upperMicros(models[stage], maxInputTokens, maxOutputTokens));
  const repairs = [...attempts].sort((a, b) => b - a).slice(0, maxRetries);
  const bound = [...attempts, ...repairs].reduce((sum, amount) => sum + amount, 0);
  if (bound > maxRunMicros) return deny("run-limit");
  return bound;
}

// All workers use one preinitialized, persistent ledger. A missing key could be
// eviction or data loss: never infer "zero spent" or recreate it from the app.
// One final SET commits both counters and leases, even on a Redis command error.
const ledgerScript = `
local key = KEYS[1]
if redis.call('PTTL', key) ~= -1 then return 'storage' end
local state = cjson.decode(redis.call('GET', key))
local function integer(n, min, max)
  return type(n) == 'number' and n == math.floor(n) and n >= min and n <= max
end
local clock = redis.call('TIME')
local day = math.floor(tonumber(clock[1]) / 86400)
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
if state.version ~= 1 or not integer(state.day, 0, day)
  or not integer(state.dailyMicros, 1, 1000000000000)
  or not integer(state.usedMicros, 0, 1000000000000)
  or not integer(state.maxConcurrent, 1, 100)
  or type(state.leases) ~= 'table'
  or (state.day == 0 and state.usedMicros ~= 0) then return 'storage' end
local active, held = 0, 0
for id, lease in pairs(state.leases) do
  if type(id) ~= 'string' or type(lease) ~= 'table'
    or not integer(lease.day, 1, state.day)
    or not integer(lease.amount, 1, 1000000000000)
    or not integer(lease.expires, 1, 9007199254740991) then return 'storage' end
  if lease.day == state.day then held = held + lease.amount end
  if lease.expires <= now then state.leases[id] = nil else active = active + 1 end
end
if held > state.usedMicros then return 'storage' end
if day > state.day then state.day = day; state.usedMicros = 0 end
local action, id, amount = ARGV[1], ARGV[2], tonumber(ARGV[3])
if action == 'reserve' then
  if state.leases[id] then return 'storage' end
  if active >= state.maxConcurrent then return 'concurrency' end
  if state.usedMicros + amount > state.dailyMicros then return 'daily-budget' end
  state.usedMicros = state.usedMicros + amount
  state.leases[id] = {day=day, amount=amount, expires=now+tonumber(ARGV[4])}
elseif action == 'settle' then
  local lease = state.leases[id]
  if not lease then return 'closed' end
  if not integer(amount, 0, lease.amount) then return 'storage' end
  if lease.day == day then state.usedMicros = state.usedMicros - (lease.amount - amount) end
  state.leases[id] = nil
else return 'storage' end
redis.call('SET', key, cjson.encode(state))
return 'ok'
`;

function deployed() {
  const env = process.env;
  return Boolean(env.NODE_ENV === "production" || env.VERCEL || env.VERCEL_ENV || env.AWS_LAMBDA_FUNCTION_NAME ||
    env.NETLIFY || env.K_SERVICE || env.FUNCTIONS_WORKER_RUNTIME || env.CF_PAGES);
}
export function deploymentScope(): "public" | "private" {
  const env = process.env;
  const scope = env.CROSSCHECK_DEPLOYMENT_SCOPE;
  if (scope === "public" || scope === "private") return scope;
  if (scope !== undefined) return deny("configuration");
  return deployed() ? "public" : "private";
}

function fleetStore(required: boolean) {
  const { address, token } = redisRestCredentials();
  if (!required && address === undefined && token === undefined) return null;
  if (!address || !token || !URL.canParse(address)) return deny("configuration");
  const url = new URL(address);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.search || url.hash || url.username || url.password ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && local))) return deny("configuration");

  return async (action: "reserve" | "settle", id: string, micros: number) => {
    let result: unknown;
    try {
      const response = await fetch(url, {
        method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(["EVAL", ledgerScript, "1", ledgerKey, action, id, String(micros), String(leaseMs)]),
      });
      if (response.ok) {
        const reply = await response.json();
        if (reply && !Object.hasOwn(reply, "error")) result = reply.result;
      }
    } catch { /* Never surface the URL, token, Redis reply or request body. */ }
    if (result === "ok" || (action === "settle" && result === "closed")) return;
    if (result === "concurrency" || result === "daily-budget") return deny(result);
    return deny("storage");
  };
}

const bodyFields = new Set(["model", "stream", "temperature", "max_completion_tokens", "reasoning_effort",
  "include_reasoning", "messages", "response_format", "service_tier"]);
function boundedRequest(body: string, model: string) {
  // Covers messages, expanded enums, history and schema, not just the packet.
  // The model context, rather than a bytes/token guess, bounds billed input.
  if (Buffer.byteLength(body) > 131_072) return deny("run-limit");
  let wire;
  try { wire = JSON.parse(body); } catch { return deny("run-limit"); }
  if (!wire || Object.keys(wire).some(key => !bodyFields.has(key)) || wire.model !== model ||
      (wire.service_tier !== undefined && wire.service_tier !== "on_demand") || wire.stream !== false ||
      !count(wire.max_completion_tokens) || wire.max_completion_tokens < 1 ||
      wire.max_completion_tokens > maxOutputTokens) return deny("run-limit");
  return wire.max_completion_tokens as number;
}

type Dispatched = { model: string; maxOutput: number };
function retainedMicros(attempts: Receipt[], dispatched: Map<string, Dispatched>, bound: number) {
  if (!Array.isArray(attempts) || attempts.length !== dispatched.size) return bound;
  const seen = new Set<string>();
  let retained = 0;
  for (const receipt of attempts) {
    const id = `${receipt.stage}:${receipt.attempt}`;
    const call = dispatched.get(id);
    if (!call || seen.has(id) || receipt.requestedModel !== call.model) return bound;
    seen.add(id);
    const u = receipt.usage;
    if ((receipt.model !== null && receipt.model !== call.model) ||
        (u?.inputTokens != null && (!count(u.inputTokens) || u.inputTokens > maxInputTokens)) ||
        (u?.outputTokens != null && (!count(u.outputTokens) || u.outputTokens > call.maxOutput))) return bound;
    if (receipt.model === null || !u || !count(u.inputTokens) || !count(u.outputTokens) ||
        (u.totalTokens !== null && u.totalTokens !== u.inputTokens + u.outputTokens)) {
      // Timeout, rejected generation, missing identity/counters, etc. Unused
      // stages can be released, but this attempt still has its entire liability.
      retained += upperMicros(call.model, maxInputTokens, call.maxOutput);
    } else {
      retained += upperMicros(call.model, u.inputTokens, u.outputTokens);
    }
  }
  return retained;
}

export type CouncilPermit = {
  beforeAttempt(kind: CouncilProvider["kind"], stage: Stage, model: string, body: string, timeoutMs: number): void;
};

let privateActive = 0; // Deliberately per worker. Never consulted for distributed admission.

/** Wrap the actual execution, after deduplication/waits; call beforeAttempt
 * synchronously at every HTTP dispatch, including retries, with the same body
 * and request timeout that fetch uses. Receipts must be from this execution. */
export async function withHostedBudget<T extends Outcome = CouncilResult>(
  plan: Plan, work: (permit: CouncilPermit) => Promise<T>, freshStages: readonly Stage[] = stages,
  billing: "metered" | "free" = "metered",
): Promise<T> {
  // Restrict data visibility and paid dispatch independently. Declaring a
  // protected deployment private is not permission to dispense with a fleet cap.
  const required = deploymentScope() === "public" || deployed();
  const kind = plan?.kind;
  const fresh = new Set(freshStages);
  if (fresh.size !== freshStages.length || freshStages.some(stage => !stages.includes(stage))) return deny("run-limit");
  if (fresh.size && (kind === "hosted" || (kind === "loopback" && required))) return deny("run-limit");
  const models = plan && { ...plan.models };
  const bounded = kind === "groq" && fresh.size > 0;
  if (billing === "free" && (kind !== "groq" || [...fresh].some(stage => !models || !allowedGroqModel(models[stage])))) {
    return deny("run-limit");
  }
  // The operator must explicitly select a Groq project on the Free plan.
  // Groq owns its quota; retain the provider, request and retry guards below.
  const metered = bounded && billing === "metered";
  const amount = metered && models ? reservation(models, fresh) : 0;
  const store = metered ? fleetStore(required) : null;
  const id = randomUUID();
  const started = performance.now();
  const wallStarted = Date.now();
  if (store) await store("reserve", id, amount);
  else if (metered) {
    if (privateActive >= 2) return deny("concurrency");
    privateActive++;
  }

  const dispatched = new Map<string, Dispatched>();
  let closed = false;
  let outcome: T | undefined;
  try {
    outcome = await work({
      beforeAttempt(actual, stage, model, body, timeoutMs) {
        if (closed || !fresh.has(stage) || actual !== kind || model !== models?.[stage]) return deny("run-limit");
        if (!bounded) return;
        const age = Math.max(performance.now() - started, Date.now() - wallStarted);
        if (!count(timeoutMs) || !timeoutMs || timeoutMs > maxAttemptMs || age + timeoutMs + 5_000 >= leaseMs ||
            dispatched.size >= fresh.size + maxRetries) return deny("run-limit");
        const maxOutput = boundedRequest(body, model);
        const first = `${stage}:1`;
        const attempt = dispatched.has(first) ? 2 : 1;
        const key = `${stage}:${attempt}`;
        if (dispatched.has(key) || (attempt === 2 && [...dispatched.keys()].filter(k => k.endsWith(":2")).length >= maxRetries)) {
          return deny("run-limit");
        }
        dispatched.set(key, { model, maxOutput });
      },
    });
    return outcome;
  } finally {
    closed = true;
    if (store) {
      // A rejected Promise.all can leave sibling requests in flight. In that
      // case let the lease expire with the full reservation still on the books.
      if (outcome || dispatched.size === 0) {
        await store("settle", id, outcome ? retainedMicros(outcome.attempts, dispatched, amount) : 0);
      }
    } else if (metered) {
      if (outcome || dispatched.size === 0) privateActive--;
      else setTimeout(() => { privateActive--; }, maxAttemptMs).unref();
    }
  }
}
