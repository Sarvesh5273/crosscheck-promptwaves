import { z } from "zod";
import { analyze, AnalysisCapacityError } from "../../../src/lib/analysis.ts";
import { InvalidReceiptError, MAX_DESK_TOKEN, MAX_PAYLOAD_BYTES, ReceiptLimitError, SigningKeyError, signingKey } from "../../../src/lib/receipt.ts";
import { privateDeskDenied } from "../../../src/lib/data-release.ts";
import { HostedBudgetError } from "../../../src/lib/spend-guard.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const input = z.strictObject({
  operation: z.enum(["run", "refresh", "restore"]), deskToken: z.string().min(1).max(MAX_DESK_TOKEN),
  reportToken: z.string().min(1).max(MAX_PAYLOAD_BYTES).optional(),
});
const json = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
});

function failure(err: unknown) {
  if (err instanceof HostedBudgetError) {
    return { status: ["daily-budget", "concurrency"].includes(err.reason) ? 429 : 503, error: err.message };
  }
  if (err instanceof AnalysisCapacityError) return { status: 429, error: err.message };
  if (err instanceof InvalidReceiptError) return { status: 409, error: "A receipt is invalid, belongs to another desk, or predates this workflow. Open a fresh current desk." };
  if (err instanceof ReceiptLimitError) return { status: 413, error: "The research exceeded the portable receipt limit. Your previous receipt is still valid." };
  if (err instanceof SigningKeyError) return { status: 503, error: err.message };
  return { status: 503, error: "Research could not complete: check the configured provider and the integrity or availability of the server’s reviewed evidence. The previous receipt remains valid." };
}

export async function POST(req: Request) {
  const denied = privateDeskDenied();
  if (denied) return denied;
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return json({ error: "Send application/json." }, 415);
  const reader = req.body?.getReader();
  if (!reader) return json({ error: "Missing request." }, 400);
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  let values;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_PAYLOAD_BYTES + MAX_DESK_TOKEN + 1024) {
        await reader.cancel();
        return json({ error: "Research receipt is too large." }, 413);
      }
      chunks.push(value);
    }
    values = input.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    return json({ error: "Expected a desk receipt, operation, and optional signed analysis receipt." }, 400);
  }
  try {
    const key = signingKey();
    if (req.headers.get("accept")?.split(",").map(v => v.trim()).includes("application/x-ndjson")) {
      const encoder = new TextEncoder();
      let disconnected = false;
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (event: unknown) => {
            if (!disconnected) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
          };
          try { emit({ type: "result", data: await analyze(values, key, emit) }); }
          catch (err) { emit({ type: "error", ...failure(err) }); }
          finally { if (!disconnected) controller.close(); }
        },
        cancel() { disconnected = true; },
      }), { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff" } });
    }
    return json(await analyze(values, key));
  } catch (err) {
    const { error, status } = failure(err);
    return json({ error }, status);
  }
}
