import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { MAX_PAYLOAD_BYTES, ReceiptLimitError } from "../../../../src/lib/signed-payload.ts";
import { openPublicDesk, publicSigningKey, revisePublicDesk, PublicDeskError } from "../../../../src/lib/public-research.ts";
import { PublicSessionError } from "../../../../src/lib/public-session-store.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const token = z.string().min(1).max(MAX_PAYLOAD_BYTES);
const action = z.union([
  z.strictObject({ op: z.literal("shock"), token, text: z.string().trim().max(32_768).refine(s => Buffer.byteLength(s, "utf8") <= 32_768).default(""),
    format: z.enum(["text", "html"]).optional(), sourceUrl: z.url().max(640).optional(),
    hypothetical: z.boolean().optional() }).refine(v => !!v.text || (!!v.sourceUrl && !v.hypothetical && v.format !== "html")),
  z.strictObject({ op: z.enum(["advance", "council", "restore"]), token }),
]);
const cookieName = "crosscheck_public_browser";

function json(value: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "private, no-store", "Vary": "Cookie", "X-Content-Type-Options": "nosniff" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(value, { status, headers });
}
function proof(id: string, key: Buffer) {
  return createHmac("sha256", key).update(`crosscheck.public.browser.v1\0${id}`).digest("base64url");
}
function browserId(req: Request, key: Buffer) {
  const match = /(?:^|;\s*)crosscheck_public_browser=([a-f0-9]{64})\.([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.get("cookie") ?? "");
  return match && timingSafeEqual(Buffer.from(match[2]), Buffer.from(proof(match[1], key))) ? match[1] : undefined;
}
function failed(err: unknown) {
  if (err instanceof PublicDeskError || err instanceof PublicSessionError) return json({ error: err.message }, err.status);
  if (err instanceof ReceiptLimitError) return json({ error: "Session receipt exceeds its safe size. The prior receipt remains valid." }, 413);
  return json({ error: "Public research is unavailable. The independent filing reader is still available at /filings." }, 503);
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = z.enum(["current", "july", "october"]).safeParse(url.searchParams.get("mode") ?? "current");
  if (!mode.success) return json({ error: "Choose current, July replay or October replay." }, 400);
  if (req.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Open the research desk on its own origin." }, 403);
  try {
    const key = publicSigningKey();
    const existing = browserId(req, key);
    const browser = existing ?? randomBytes(32).toString("hex");
    const edgeClient = process.env.VERCEL === "1" ? req.headers.get("x-vercel-forwarded-for")?.trim() : undefined;
    const visitor = edgeClient && isIP(edgeClient) ? `edge:${edgeClient}` : `browser:${browser}`;
    const desk = await openPublicDesk(mode.data, browser, key, new Date(), visitor);
    const secure = url.protocol === "https:" || !!process.env.VERCEL;
    return json(desk, 200, existing ? undefined :
      `${cookieName}=${browser}.${proof(browser, key)}; Path=/api/public/research; HttpOnly; SameSite=Strict; Max-Age=21600${secure ? "; Secure" : ""}`);
  } catch (err) { return failed(err); }
}

export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  // Next can construct req.url with an internal localhost even when the browser
  // legitimately addressed 127.0.0.1. The incoming Host is the browser origin's
  // authority; don't trust caller-supplied forwarded-host headers.
  const endpoint = new URL(req.url);
  const authority = req.headers.get("host") ?? endpoint.host;
  const protocol = process.env.VERCEL === "1" ? "https:" : endpoint.protocol;
  if ((origin && origin !== `${protocol}//${authority}`) || req.headers.get("sec-fetch-site") === "cross-site") {
    return json({ error: "Use the original public research session." }, 403);
  }
  let key: Buffer;
  try { key = publicSigningKey(); } catch (err) { return failed(err); }
  const browser = browserId(req, key);
  if (!browser) return json({ error: "Open a public research session first." }, 401);
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return json({ error: "Send application/json." }, 415);
  const reader = req.body?.getReader();
  if (!reader) return json({ error: "Missing research request." }, 400);
  let bytes = 0;
  const parts: Uint8Array[] = [];
  let body: z.infer<typeof action>;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_PAYLOAD_BYTES + 135_168) {
        await reader.cancel();
        return json({ error: "Research request is too large." }, 413);
      }
      parts.push(value);
    }
    body = action.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))));
  } catch { return json({ error: "Invalid research operation, document, or public receipt." }, 400); }
  try { return json(await revisePublicDesk(body, browser, key)); }
  catch (err) { return failed(err); }
}
