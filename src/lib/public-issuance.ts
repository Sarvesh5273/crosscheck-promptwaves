import { createHash } from "node:crypto";
import { openPayload, signPayload } from "./signed-payload.ts";
import { firstPublicForecast } from "./public-session-store.ts";

type Study = { status: string; summary: string; issueKey?: string; issueBefore?: string; issueNotBefore?: string; availableAt?: string };
type Ticket<T> = { contract: string; issuedAt: string; informationCutoff: string; study: T };
const domain = "public.forecast.issue.v1";

/** A study is reproducible arithmetic. An issue additionally requires a real
 * server clock and a non-expiring first-writer record for this contract/origin. */
export async function journalPublicStudy<T extends Study>(study: T, track: "company" | "currency",
  mode: "current" | "july" | "october", cutoff: string, key: Buffer) {
  const historical = mode !== "current";
  if (study.status !== "available" || historical || !study.issueKey || !study.issueBefore) {
    return { ...study, issuance: historical ? "historical-replay" : "not-issued", issuedAt: null, issueReceipt: null };
  }
  const contract = createHash("sha256").update(JSON.stringify([domain, track, study.issueKey])).digest("hex");
  const issuedAt = new Date().toISOString();
  const earliest = study.issueNotBefore ?? study.availableAt;
  const eligible = Date.parse(issuedAt) < Date.parse(study.issueBefore) && Date.parse(cutoff) <= Date.parse(issuedAt) &&
    (!earliest || Date.parse(cutoff) >= Date.parse(earliest));
  try {
    const proposed = eligible ? signPayload(domain, { contract, issuedAt, informationCutoff: cutoff, study }, key) : null;
    const token = await firstPublicForecast(contract, proposed);
    if (token) {
      const original = openPayload<Ticket<T>>(domain, token, key);
      const stamp = Date.parse(original.issuedAt), deadline = Date.parse(original.study.issueBefore ?? "");
      const notBefore = original.study.issueNotBefore ?? original.study.availableAt;
      if (original.contract !== contract || original.study.issueKey !== study.issueKey || !Number.isFinite(stamp) ||
          !Number.isFinite(deadline) || stamp >= deadline || (notBefore && stamp < Date.parse(notBefore))) {
        throw new Error("Invalid immutable issue");
      }
      return { ...original.study, issuance: "issued", issuedAt: original.issuedAt, issueReceipt: token,
        informationCutoff: original.informationCutoff };
    }
    return { ...study, issuance: "issuance-window-closed", issuedAt: null, issueReceipt: null };
  } catch {
    // Do not manufacture a new stamp after a failed write or an unverifiable restoration.
    return { ...study, issuance: "study-only: issuance store unavailable", issuedAt: null, issueReceipt: null };
  }
}
