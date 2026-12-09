import { createHash } from "node:crypto";
import type { PolicyDocument } from "../../src/lib/policy-sources.ts";

// Artificial decision for verifier and replay unit tests. The replay day's
// calendar is fixed by the method; this is not a published RBI observation.
export const syntheticPassage = "The unit-test MPC moved the policy repo rate for an artificial replay scenario.";
export const syntheticPolicy: PolicyDocument = {
  id: "rbi-pr-unit", url: "https://example.invalid/unit/decision", title: "Artificial unit-test decision",
  published: "2026-12-04", retrieved: "2026-12-05T00:00:00.000Z", changeBps: 37, beforePct: 9, afterPct: 9.37,
  passage: syntheticPassage, digest: createHash("sha256").update(syntheticPassage).digest("hex"),
  sourceSha256: createHash("sha256").update("test-only decision bytes").digest("hex"),
  locator: "Resolution body: first decision sentence in numbered paragraph 2.", termsUrl: "https://www.rbi.org.in/Scripts/Disclaimer.aspx",
};
export const syntheticClaim = { text: "On Dec 4, 2026 the MPC raised the repo rate from 9% to 9.37%.", source: syntheticPolicy.url };
