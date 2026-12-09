# Operating the public research desk

`/` uses a Node.js service at `/api/public/research`. `/filings` is the independent filing reader; it remains usable without session storage, live source access or model credentials. `npm ci` and `npm run dev` start a loopback development server (Node 22.18+). `npm run export:public` produces the static filing artifact, not an interactive research API.

## Production configuration

Set these **server-side** on every instance. Do not use a `NEXT_PUBLIC_` prefix.

With the Vercel Marketplace Upstash integration, production can use its injected `KV_REST_API_URL` and writable `KV_REST_API_TOKEN` directly. If either `UPSTASH_REDIS_REST_*` setting below is provided, both must come from that database. The read-only token is never a substitute.

| Setting | Value / purpose |
|---|---|
| `CROSSCHECK_DEPLOYMENT_SCOPE` | `public` on the public service. |
| `CROSSCHECK_PUBLIC_RECEIPT_KEY` | A new, stable, high-entropy signing secret (at least 32 UTF-8 bytes). Generate from at least 32 random bytes; store the encoded string in the secret manager. Use the same value on all workers for this deployment. Never copy a private `CROSSCHECK_RECEIPT_KEY`. Losing or rotating the key also affects verification of previously issued forecasts. |
| `UPSTASH_REDIS_REST_URL` | The HTTPS REST command endpoint for one shared **writable, persistent** database. No query, fragment, embedded credentials, redirects or read-replica endpoint. |
| `UPSTASH_REDIS_REST_TOKEN` | Server-only token authorized to execute the store's Lua `EVAL`, reads and writes. A read-only token won't work. |
| `CROSSCHECK_SEC_USER_AGENT` | For live SEC acquisition, identify the actual operator/application and a monitored contact address in the outbound `User-Agent`, e.g. `Research Desk research-operations@example.org` with the operator's **own** address substituted. A host or publisher denying access leaves the submission unverified; a filed observation already in the library can still be reviewed. |
| `CROSSCHECK_PUBLIC_INFERENCE` | Leave unset or `disabled` for no public provider calls. Only the exact value `enabled` opts in. |
| `GROQ_API_KEY` | A funded, server-only Groq key for opt-in inference. Select `CROSSCHECK_MODEL_PROVIDER=groq` explicitly or leave provider selection unset with the key configured. Public inference also requires the initialized shared spend ledger below. |

Use an HTTPS origin that routes the application **and** API and preserves the same-origin `HttpOnly` browser cookie. Do not cache API responses at a CDN. Use the Node runtime, not static/Edge hosting. Allow outbound HTTPS to the Redis endpoint and, for enabled features, the allowlisted publishers and Groq. Configure the host's request duration for council work: the route requests `maxDuration = 300` seconds, but the platform can enforce a lower limit. A disconnected client or terminated worker does not prove upstream calls were cancelled.

Use one authoritative Redis primary for every worker/region sharing a funding pool. Configure persistence, sufficient memory, backups and **no eviction**, including under memory pressure. Session keys expire intentionally. The spend ledger and issued forecasts must not expire or be evicted. A database fork, flush, lost write, stale backup restored as current, or separate regional budgets defeats those guarantees. Disable dispatch and reconcile durable records before resuming after a storage incident. Use separate development/preview credentials and test funds; do not grant a separate budget namespace to another deployment spending the same allocation.

## Seed the spend ledger once

1. Leave public inference disabled. Confirm that the chosen database is new for this funding pool, has no prior ledger or in-flight work, and that the operator has approved a **finite daily USD liability** and concurrency limit. If the ledger already existed and is now missing, stop: absence is not evidence of zero spend.
2. In a trusted Redis administration console issue this **single** command for a *new* pool. Example policy: **1,000,000 micro-USD ($1.00) per UTC day**, **one concurrent council**. Substitute the approved finite integers, not a remaining balance from a previous deployment.

   ```redis
   SET crosscheck:{hosted-councils}:v1 '{"version":1,"day":0,"dailyMicros":1000000,"usedMicros":0,"maxConcurrent":1,"leases":{}}' NX
   ```

   The command takes **no** `EX`/`PX` option. Only `OK` means it created the key. `nil`/null means a record already exists: **do not overwrite it**. Verify `PTTL crosscheck:{hosted-councils}:v1` is `-1` and `GET` shows the intended record. `-2` means missing. Do not seed from app startup, a migration rerun, a cron or a deploy hook.
3. Set the authorized Groq credentials and opt-in flag only after the database is ready. The application never provisions or resets this ledger. To suspend new paid work, turn off `CROSSCHECK_PUBLIC_INFERENCE` across the fleet; retain the ledger, including used liability and outstanding leases.

`withHostedBudget` reserves worst-case attempts **before** dispatch, using integer micro-USD at the allowlisted prices in `src/lib/council.ts`. The current full-plan reservation is 266,000 micro-USD; smaller revisions may reserve less. A cap too small for a proposed plan denies that run. Redis `TIME` selects the UTC authorization day. Its script advances the day on use; no operator “daily reset” exists. Accounted receipts can release unused liability. Missing usage, ambiguous calls and expired crash leases do not turn into refunds. This is a cap on the application's modeled Groq liability, not a statement of the provider invoice or control over other uses of the provider key.

## Session concurrency and replay

| Admission control | Limit |
|---|---|
| Run lifetime | Six hours from creation, with no sliding extension. |
| Run creation | 24 fleet-wide and six per visitor bucket per fixed one-hour window starting with its first admission. On Vercel the route uses a single valid IP in the platform's `x-vercel-forwarded-for` header; otherwise it uses a random server-issued, MAC-authenticated browser ID. Redis sees only a keyed digest. Deleting cookies does not bypass the fleet limit. Ordinary forwarded headers and unsigned caller identifiers do not choose buckets. |
| Work | One mutation per run; four simultaneous mutation callbacks across the fleet. This covers outbound source acquisition inside the callbacks. A crashed callback occupies its global slot for up to 15 minutes; its session cannot take over the operation after that. These are concurrency limits, not requests-per-second or a substitute for publisher policy. |
| Run history | At most 24 admitted mutations, including at most three council operations. Each response must fit in 512 KiB of UTF-8 JSON. Up to 2 MiB per session for response bodies, with space for the largest response required before admitting the next callback. |

Only the server initializes a run, with a **fresh random ID** and an authenticated initial receipt ID. Resuming a signed receipt must never initialize a missing session. The route authenticates the session/owner first and binds the operation key to its complete normalized arguments. Redis atomically claims the current parent before running any external work. A second, different writer gets `409`. The owner commits a new, previously unseen `receiptId`, exact response and new tip together.

An identical operation on the same parent returns the original JSON, even after a lost commit reply. Recovering an old result is a read; it cannot move the tip backwards or authorize another branch. While a matching operation is running, callers wait up to about 30 seconds, then receive `425` and may retry **the identical request**. `429` indicates a full slot or quota. `410` means the run is gone. An uncertain or failed mutation closes the run to new work; a process crash never authorizes a second attempt against the same parent. Existing signed receipts may still be inspected. Storage or configuration failures return `503`; the application does not switch to a different store.

## First-issued forecasts

Session snapshots and forecast issuance have different lifetimes. For each **server-defined track, event and origin** the issuer hashes its contract to 64 lowercase hexadecimal characters. Under `crosscheck:{public-forecasts}:v1:<digest>`, a single Redis script performs `SET ... NX` (without TTL) and returns the original signed envelope. No cookie, visitor ID or user-supplied key belongs in this record. An existing record with a TTL is a storage error. A null candidate only reads; even an absent record stays absent. This is how a later review can recover an earlier issue without writing a backdated forecast.

The issuer checks the signature, domain, contract and timing before labeling a result **issued**. An arithmetic reconstruction, historical replay or failed store read/write is not proof of issuance. A study can remain visible when issuance is unavailable. Keep the issuance records and their verification key across releases; never delete an old issue to publish a revised one.

## Local checks

With neither Redis setting present, **only** single-process `NODE_ENV=development` or `test` outside a detected hosted runtime can use bounded in-memory sessions. Bind development to loopback. Forecast issues use atomic file creation under ignored `.local/public-forecast-issues/` instead, so a process restart does not erase the first write. To verify those issues across restarts, configure a stable development-only `CROSSCHECK_PUBLIC_RECEIPT_KEY`. A partial Redis configuration fails closed; there is no production disk or memory fallback.

```sh
node --test tests/public-session-store.test.ts tests/spend-guard.test.ts
```

With `redis-server` and `redis-cli` installed, these tests execute the production Lua against disposable local Unix-socket Redis processes through a loopback REST bridge. They exercise cross-worker races, crash fences, response loss, issuance, UTC accounting and independent limits without contacting a publisher, real Upstash database or paid provider. The Redis portions report a skip if those binaries are missing.
