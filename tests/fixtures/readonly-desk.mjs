import assert from "node:assert/strict";
import { GET, POST } from "../../app/api/desk/route.ts";
import { POST as analysis } from "../../app/api/analysis/route.ts";

assert.equal(process.permission.has("fs.write"), false);
let attempts = 0;
globalThis.fetch = () => { attempts++; throw Error("Network disabled"); };
for (const [method, route, handler] of [["GET", "desk", GET], ["POST", "desk", POST], ["POST", "analysis", analysis]]) {
  const response = await handler(new Request(`http://example.invalid/api/${route}`, { method }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).publicPath, "/");
}
assert.equal(attempts, 0);
