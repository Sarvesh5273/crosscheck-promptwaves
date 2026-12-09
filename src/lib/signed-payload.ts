import { createHmac, timingSafeEqual } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

export class InvalidReceiptError extends Error {}
export class ReceiptLimitError extends Error {}
export class SigningKeyError extends Error {}
export const MAX_PAYLOAD_BYTES = 400 * 1024;

export function checkKey(key: Buffer) {
  if (!Buffer.isBuffer(key) || key.length < 32) throw new SigningKeyError("Receipt signing requires at least 32 bytes.");
  return key;
}
export function invalid(): never { throw new InvalidReceiptError("Invalid receipt"); }
function context(domain: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9./:_-]{0,95}$/.test(domain)) throw new Error("Invalid signing domain");
  return `crosscheck.payload\0v1\0${domain}\0`;
}
function mac(prefix: string, payload: string, key: Buffer) {
  return createHmac("sha256", checkKey(key)).update(prefix).update(payload).digest("base64url");
}
export function fields(token: string, maxLength: number) {
  if (typeof token !== "string" || !token.length || token.length > maxLength) return invalid();
  const [payload, signature, extra] = token.split(".", 3);
  if (!/^~?[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]{43}$/.test(signature ?? "") || extra !== undefined) return invalid();
  return { payload, signature };
}
export function authentic(prefix: string, payload: string, signature: string, key: Buffer) {
  return timingSafeEqual(Buffer.from(signature), Buffer.from(mac(prefix, payload, key)));
}

/** Domain-bound integrity, not encryption. Sign only fields the recipient is entitled to read. */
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
    const raw = payload.startsWith("~") ?
      inflateRawSync(Buffer.from(payload.slice(1), "base64url"), { maxOutputLength: MAX_PAYLOAD_BYTES }) : Buffer.from(payload, "base64url");
    const envelope = JSON.parse(raw.toString("utf8"));
    if (envelope?.version === 1 && envelope.type === domain && Object.hasOwn(envelope, "value")) return envelope.value;
  } catch { /* An authentic but unreadable envelope is still invalid. */ }
  return invalid();
}
