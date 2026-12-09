import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { journalPublicStudy } from "../src/lib/public-issuance.ts";

test("a public forecast can be first-issued only prospectively, never by improving an old reconstruction", async t => {
  const old = process.cwd(), dir = mkdtempSync(join(tmpdir(), "public-issue-"));
  const env = { ...process.env };
  Object.assign(process.env, { NODE_ENV: "test" });
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.chdir(dir);
  t.after(() => {
    for (const k of ["NODE_ENV", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) {
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
    process.chdir(old); rmSync(dir, { recursive: true, force: true });
  });
  const key = randomBytes(32), now = new Date("2031-01-10T10:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  // Artificial study; tests the issuer, not any security's performance.
  const study = { status: "available", summary: "Unit test result.", probability: 0.57,
    issueKey: "unit:origin-1", issueBefore: "2031-01-11T09:00:00Z" };
  const cutoff = now.toISOString();
  assert.equal((await journalPublicStudy(study, "company", "july", cutoff, key)).issuedAt, null);
  assert.deepEqual(readdirSync(dir), []);
  const first = await journalPublicStudy(study, "company", "current", cutoff, key);
  assert.equal(first.issuance, "issued");
  assert.equal(first.issuedAt, cutoff);
  t.mock.timers.tick(2 * 86_400_000);
  const corrected = await journalPublicStudy({ ...study, probability: 0.95 }, "company", "current", new Date().toISOString(), key);
  assert.equal(corrected.probability, 0.57);
  assert.equal(corrected.issueReceipt, first.issueReceipt);
  const missed = await journalPublicStudy({ ...study, issueKey: "unit:unissued" }, "company", "current", cutoff, key);
  assert.equal(missed.issueReceipt, null);
  assert.equal(missed.issuance, "issuance-window-closed");
});
