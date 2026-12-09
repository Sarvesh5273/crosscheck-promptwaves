import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { view, type Run } from "./desk.ts";
import { isResearch, pinResearchInputs, researchView } from "./research.ts";

import { authentic, checkKey, fields, invalid, openPayload, signPayload, ReceiptLimitError, SigningKeyError } from "./signed-payload.ts";
export { InvalidReceiptError, ReceiptLimitError, SigningKeyError, MAX_PAYLOAD_BYTES, openPayload, signPayload } from "./signed-payload.ts";
export const MAX_DESK_TOKEN = 32_000;
const deskDomain = "desk.run";

export function signReceipt(run: Run, key: Buffer) {
  const token = signPayload(deskDomain, run, key);
  if (token.length > MAX_DESK_TOKEN) throw new ReceiptLimitError("Desk session receipt is full.");
  return token;
}

export function openReceipt(token: string, key: Buffer): Run {
  const { payload, signature } = fields(token, MAX_DESK_TOKEN);
  let run: Run;
  // The original two releases signed bare JSON, with no domain prefix.
  // Only the desk accepts this legacy MAC, never a general-purpose payload reader.
  if (!payload.startsWith("~") && authentic("", payload, signature, key)) {
    try { run = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
    catch { return invalid(); }
  } else {
    run = openPayload<Run>(deskDomain, token, key);
  }
  if (isResearch(run)) {
    const pinned = pinResearchInputs(run);
    researchView(pinned);
    return pinned;
  }
  view(run);
  return run;
}

// First local start creates a key with private permissions. Publish only complete files if workers race.
export function signingKey() {
  const configured = process.env.CROSSCHECK_RECEIPT_KEY;
  if (configured !== undefined && configured !== "") return checkKey(Buffer.from(configured));
  const dir = join(process.cwd(), ".local");
  const file = join(dir, "receipt.key");
  if (process.env.NODE_ENV === "production" || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.NETLIFY || process.env.K_SERVICE || /^(1|true)$/i.test(process.env.CROSSCHECK_READ_ONLY ?? "") ||
      (process.permission && !process.permission.has("fs.write", file))) {
    throw new SigningKeyError("Set a stable CROSSCHECK_RECEIPT_KEY for all production or read-only instances.");
  }
  try { return checkKey(readFileSync(file)); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `key-${randomBytes(12).toString("hex")}`);
  writeFileSync(temporary, randomBytes(32), { flag: "wx", mode: 0o600 });
  try { linkSync(temporary, file); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally { unlinkSync(temporary); }
  return checkKey(readFileSync(file));
}
