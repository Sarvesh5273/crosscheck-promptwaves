import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { openingPolicy, policyDocuments } from "../src/lib/policy-sources.ts";
import { initialResearchRun } from "../src/lib/research.ts";

test("read-only public cold start requires no operator files, signing key or network", t => {
  const root = mkdtempSync(join(tmpdir(), "desk-empty-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const worker = fileURLToPath(new URL("./fixtures/readonly-desk.mjs", import.meta.url));
  for (const env of [{ NODE_ENV: "production" }, { NODE_ENV: "production", CROSSCHECK_DEPLOYMENT_SCOPE: "private" }] as const) {
    const child = spawnSync(process.execPath, ["--permission", "--allow-fs-read=*", worker], {
      env, cwd: root, encoding: "utf8", timeout: 15_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(readdirSync(root), []);
  }
});

test("absent operator inputs are unavailable; corruption and I/O errors stay distinct", t => {
  const previous = process.cwd(), root = mkdtempSync(join(tmpdir(), "desk-corrupt-"));
  process.chdir(root);
  t.after(() => { process.chdir(previous); rmSync(root, { recursive: true, force: true }); });
  assert.deepEqual(policyDocuments("2030-01-01"), []);
  assert.throws(() => initialResearchRun(), /policy baseline unavailable/i);
  mkdirSync("data/policy-releases", { recursive: true });
  writeFileSync("data/policy-releases/90321001.json", "{");
  assert.throws(openingPolicy, /invalid policy receipt/i);
  rmSync("data/policy-releases/90321001.json");
  writeFileSync(".local", "not a directory");
  assert.throws(() => policyDocuments("2030-01-01"), { code: "ENOTDIR" });
});
