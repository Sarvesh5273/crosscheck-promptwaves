import assert from "node:assert/strict";
import test from "node:test";
import { redisRestCredentials } from "../src/lib/redis-config.ts";

test("the marketplace write token is used only with its own endpoint", () => {
  const kv = { KV_REST_API_URL: "https://market.invalid", KV_REST_API_TOKEN: " test-write " };
  assert.deepEqual(redisRestCredentials(kv), { address: kv.KV_REST_API_URL, token: "test-write" });
  assert.deepEqual(redisRestCredentials({ ...kv, UPSTASH_REDIS_REST_URL: "https://other.invalid" }),
    { address: "https://other.invalid", token: undefined });
  assert.deepEqual(redisRestCredentials({ ...kv, UPSTASH_REDIS_REST_TOKEN: "direct" }), { address: undefined, token: "direct" });
  assert.equal(redisRestCredentials({ KV_REST_API_READ_ONLY_TOKEN: "test-reader" }).token, undefined);
});
