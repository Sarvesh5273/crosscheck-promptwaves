import { z } from "zod";
import { initialRun, rerun, view, type Run } from "../../../src/lib/desk.ts";
import {
  InvalidReceiptError, MAX_DESK_TOKEN, openReceipt, ReceiptLimitError, signingKey, SigningKeyError, signReceipt,
} from "../../../src/lib/receipt.ts";
import { initialResearchRun, isResearch, researchRerun, researchView } from "../../../src/lib/research.ts";
import { privateDeskDenied } from "../../../src/lib/data-release.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 48_000;
const mode = z.enum(["current", "replay"]);
const token = z.string().min(1).max(MAX_DESK_TOKEN);
const input = z.union([
  z.strictObject({ token }),
  z.strictObject({
    token, text: z.string().trim().min(1).max(4000),
    source: z.string().trim().max(1500).optional(), date: z.iso.date().optional(),
  }),
]);
const response = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
function send(run: Run, key: Buffer) {
  return response({ ...(isResearch(run) ? researchView(run) : view(run)), token: signReceipt(run, key) });
}

function deskError(error: unknown, opening: boolean) {
  if (error instanceof InvalidReceiptError) {
    return response({ error: "This receipt could not be authenticated by this desk." }, 409);
  }
  if (error instanceof ReceiptLimitError) {
    if (opening) {
      console.error("Desk opening exceeds receipt capacity:", error);
      return response({ error: "The configured opening inputs exceed the session receipt limit." }, 503);
    }
    return response({ error: "This review exceeds the session receipt limit. The prior receipt is still valid." }, 413);
  }
  // Failures reading/verifying the trusted archive or configuring its key are
  // server failures. Do not invalidate the visitor's token or record a verdict.
  console.error("Desk service unavailable:", error);
  const message = error instanceof SigningKeyError
    ? "Desk signing is not configured. Set a stable CROSSCHECK_RECEIPT_KEY of at least 32 bytes."
    : "Desk checkpoint or receipt storage is unavailable. The existing receipt has not been changed.";
  return response({ error: message }, 503);
}

export function GET(req: Request) {
  const denied = privateDeskDenied();
  if (denied) return denied;
  const selected = mode.safeParse(new URL(req.url).searchParams.get("mode") ?? "current");
  if (!selected.success) return response({ error: "Unknown desk mode." }, 400);
  try {
    const key = signingKey();
    return send(selected.data === "current" ? initialResearchRun() : initialRun("replay"), key);
  } catch (error) {
    return deskError(error, true);
  }
}

export async function POST(req: Request) {
  const denied = privateDeskDenied();
  if (denied) return denied;
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return response({ error: "Send application/json." }, 415);
  }
  const reader = req.body?.getReader();
  if (!reader) return response({ error: "Missing request." }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let body: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return response({ error: "Receipt or feed item is too large." }, 413);
      }
      chunks.push(value);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return response({ error: "Malformed JSON." }, 400);
  }
  const parsed = input.safeParse(body);
  if (!parsed.success) return response({ error: "Invalid feed fields. Use text of 1–4,000 characters, an optional source, and an ISO date." }, 400);
  try {
    const key = signingKey();
    let run = openReceipt(parsed.data.token, key);
    if ("text" in parsed.data) {
      run = isResearch(run) ? await researchRerun(run, parsed.data) : rerun(run, parsed.data);
    }
    return send(run, key);
  } catch (error) {
    return deskError(error, false);
  }
}
