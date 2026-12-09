import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { GET, POST } from "../app/api/desk/route.ts";
import { POST as analysis } from "../app/api/analysis/route.ts";
import { signReceipt } from "../src/lib/receipt.ts";
import { initialRun } from "../src/lib/desk.ts";
import { syntheticPolicy } from "./fixtures/policy.ts";

test("public endpoints reject private receipts, source overrides and provider instructions before network or body access", async t => {
  const oldScope = process.env.CROSSCHECK_DEPLOYMENT_SCOPE, oldKey = process.env.CROSSCHECK_RECEIPT_KEY;
  t.after(() => {
    if (oldScope === undefined) delete process.env.CROSSCHECK_DEPLOYMENT_SCOPE; else process.env.CROSSCHECK_DEPLOYMENT_SCOPE = oldScope;
    if (oldKey === undefined) delete process.env.CROSSCHECK_RECEIPT_KEY; else process.env.CROSSCHECK_RECEIPT_KEY = oldKey;
  });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected network access"); });
  process.env.CROSSCHECK_RECEIPT_KEY = randomBytes(32).toString("hex");
  const token = signReceipt(initialRun("current", syntheticPolicy), Buffer.from(process.env.CROSSCHECK_RECEIPT_KEY));
  const handlers: [string, (req: Request) => Response | Promise<Response>, object?][] = [
    ["desk?mode=replay", GET], ["desk", POST, { token }],
    ["desk", POST, { token, source: "https://example.invalid/unit", text: "unit claim", verified: true }],
    ["analysis", analysis, { deskToken: token, operation: "restore", reportToken: token }],
    ["analysis", analysis, { deskToken: token, operation: "run", packet: {}, baseURL: "https://example.invalid" }],
  ];
  for (const scope of [undefined, "private", "public"]) {
    if (scope === undefined) delete process.env.CROSSCHECK_DEPLOYMENT_SCOPE; else process.env.CROSSCHECK_DEPLOYMENT_SCOPE = scope;
    for (const [path, handler, data] of handlers) {
      const req = new Request(`http://example.invalid/api/${path}`, data && {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
      });
      const response = await handler(req);
      assert.equal(req.bodyUsed, false);
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.json();
      assert.deepEqual(Object.keys(body).sort(), ["error", "publicPath"]);
      assert.equal(body.publicPath, "/");
      assert.equal(body.error.includes(token), false);
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});
