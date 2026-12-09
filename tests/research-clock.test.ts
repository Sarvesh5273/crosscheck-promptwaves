import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { researchClock } from "../src/lib/clock.ts";
import { openPayload, signPayload, openReceipt, signingKey, SigningKeyError, ReceiptLimitError } from "../src/lib/receipt.ts";

test("the India review day handles midnight and year boundaries", () => {
  for (const [instant, day] of [
    ["2031-03-21T18:29:59.999Z", "2031-03-21"], ["2031-03-21T18:30:00.000Z", "2031-03-22"],
    ["2031-07-19T23:52:13.123Z", "2031-07-20"], ["2035-12-31T19:00:00.000Z", "2036-01-01"],
  ]) assert.deepEqual(researchClock(new Date(instant)), { openedAt: instant, reviewDate: day });
});

test("HMAC payloads round-trip in their own domain, including compressed records; bounds and tampering fail closed", () => {
  const key = randomBytes(32);
  for (const report of [{ notes: "short" }, { notes: "artificial unit report ".repeat(1000) }]) {
    const token = signPayload("research.report", report, key);
    assert.deepEqual(openPayload("research.report", token, key), report);
    assert.throws(() => openPayload("market", token, key));
    assert.throws(() => openPayload("research.report", token, randomBytes(32)));
    assert.throws(() => openPayload("research.report", `${token}x`, key));
    assert.throws(() => openReceipt(token, key));
  }
  assert.throws(() => signPayload("market", { notes: "a".repeat(400 * 1024) }, key), ReceiptLimitError);
  assert.throws(() => openPayload("market", "a".repeat(400 * 1024 + 1), key));
  assert.throws(() => signPayload("market", {}, Buffer.from("short")), SigningKeyError);
});

test("read-only signing requires a configured key", t => {
  const old = process.env.CROSSCHECK_RECEIPT_KEY, readOnly = process.env.CROSSCHECK_READ_ONLY;
  t.after(() => {
    if (old === undefined) delete process.env.CROSSCHECK_RECEIPT_KEY; else process.env.CROSSCHECK_RECEIPT_KEY = old;
    if (readOnly === undefined) delete process.env.CROSSCHECK_READ_ONLY; else process.env.CROSSCHECK_READ_ONLY = readOnly;
  });
  process.env.CROSSCHECK_READ_ONLY = "1";
  delete process.env.CROSSCHECK_RECEIPT_KEY;
  assert.throws(signingKey, SigningKeyError);
});
