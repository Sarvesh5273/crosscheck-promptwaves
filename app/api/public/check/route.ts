import { z } from "zod";
import { factsAt } from "../../../../src/lib/public-registry.ts";
import { portableLibrary } from "../../../../src/lib/public-rights.ts";
import { verifyPublicSubmission } from "../../../../src/lib/public-shock.ts";

const textLimit = 8192;
// A JSON escape can take up to six bytes per input character.
const requestLimit = 6 * (textLimit + 640) + 128;
const submission = z.strictObject({
  text: z.string().trim().min(1).max(textLimit).refine(text => Buffer.byteLength(text, "utf8") <= textLimit),
  sourceUrl: z.url({ protocol: /^https?$/ }).max(640).optional(),
});

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function POST(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return json({ error: "Use the checker on its own origin." }, 403);
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return json({ error: "Send application/json." }, 415);
  const reader = req.body?.getReader();
  if (!reader) return json({ error: "Missing claim text." }, 400);

  let input: z.infer<typeof submission>;
  try {
    let bytes = 0;
    const parts: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > requestLimit) {
        await reader.cancel();
        return json({ error: "The claim request is too large." }, 413);
      }
      parts.push(value);
    }
    input = submission.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))));
  } catch {
    return json({ error: "Enter a claim of up to 8 KiB of text and, optionally, a valid HTTP or HTTPS source URL." }, 400);
  }

  const cutoff = new Date().toISOString();
  const registry = factsAt(cutoff);
  const claims = verifyPublicSubmission({ ...input, cutoff, acceptedIds: [] }, registry);
  const citations = new Set(claims.flatMap(claim => claim.citationIds ?? claim.factIds));
  return json({ cutoff, claims, facts: portableLibrary(registry).filter(fact => citations.has(fact.id)) });
}
