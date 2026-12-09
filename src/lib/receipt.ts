import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { view, type Run } from "./desk.ts";
import { isResearch, pinResearchInputs, researchView } from "./research.ts";

export class InvalidReceiptError extends Error {}
export class ReceiptLimitError extends Error {}
export class SigningKeyError extends Error {}
export const MAX_PAYLOAD_BYTES = 400 * 1024;
export const MAX_DESK_TOKEN = 32_000;
const deskDomain = "desk.run";

function checkKey(key: Buffer) {
  if (!Buffer.isBuffer(key) || key.length < 32) throw new SigningKeyError("CROSSCHECK_RECEIPT_KEY must have at least 32 bytes.");
  return key;
}

function invalid(): never { throw new InvalidReceiptError("Invalid receipt"); }

function context(domain: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9./:_-]{0,95}$/.test(domain)) throw new Error("Invalid signing domain");
  return `crosscheck.payload\0v1\0${domain}\0`;
}

function fields(token: string, maxLength: number) {
  if (typeof token !== "string" || !token.length || token.length > maxLength) return invalid();
  const [payload, signature, extra] = token.split(".", 3);
  if (!/^~?[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]{43}$/.test(signature ?? "") || extra !== undefined) return invalid();
  return { payload, signature };
}

const mac = (prefix: string, payload: string, key: Buffer) =>
  createHmac("sha256", checkKey(key)).update(prefix).update(payload).digest("base64url");

function authentic(prefix: string, payload: string, signature: string, key: Buffer) {
  return timingSafeEqual(Buffer.from(signature), Buffer.from(mac(prefix, payload, key)));
}

/** A bounded, versioned envelope. The caller checks its own application payload schema. */
export function signPayload(domain: string, value: unknown, key: Buffer): string {
  const prefix = context(domain);
  if (value === undefined) throw new Error("Missing receipt payload");
  const bytes = Buffer.from(JSON.stringify({ version: 1, type: domain, value }));
  if (bytes.length > MAX_PAYLOAD_BYTES) throw new ReceiptLimitError("Receipt exceeds the uncompressed payload limit.");
  const payload = bytes.length < 4096 ? bytes.toString("base64url") : `~${deflateRawSync(bytes).toString("base64url")}`;
  const token = `${payload}.${mac(prefix, payload, key)}`;
  if (token.length > MAX_PAYLOAD_BYTES) throw new ReceiptLimitError("Receipt exceeds the transport limit.");
  return token;
}

export function openPayload<T = unknown>(domain: string, token: string, key: Buffer): T {
  const { payload, signature } = fields(token, MAX_PAYLOAD_BYTES);
  if (!authentic(context(domain), payload, signature, key)) return invalid();
  try {
    const raw = payload.startsWith("~")
      ? inflateRawSync(Buffer.from(payload.slice(1), "base64url"), { maxOutputLength: MAX_PAYLOAD_BYTES })
      : Buffer.from(payload, "base64url");
    const envelope = JSON.parse(raw.toString("utf8"));
    if (envelope?.version === 1 && envelope.type === domain && Object.hasOwn(envelope, "value")) return envelope.value;
  } catch { /* Authenticated but unreadable envelope. */ }
  return invalid();
}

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
