"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { ShockClaim } from "../../src/lib/public-shock.ts";
import { SourceReader } from "../public-workspace-evidence";
import { CitationList, displayInstant } from "../public-workspace-types";
import type { PublicFact } from "../public-workspace-types";

type CheckResult = { cutoff: string; claims: ShockClaim[]; facts: PublicFact[] };

export default function ClaimCheck() {
  const [result, setResult] = useState<CheckResult | null>(null);
  const [source, inspect] = useState<PublicFact | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => setReady(true), []);

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch("/api/public/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: fields.get("text"), sourceUrl: fields.get("sourceUrl") || undefined }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw Error(data?.error ?? "The claim check is unavailable. Please try again.");
      setResult(data);
      requestAnimationFrame(() => resultsHeading.current?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The claim check is unavailable. Please try again.");
    } finally { setBusy(false); }
  }

  return <>
    <section className="pw-panel" aria-label="Claim input">
      <p className="pw-muted" id="claim-coverage">This check uses Crosscheck’s pinned public evidence, including selected Infosys filings and policy records. It does not look up new sources or save a desk decision.</p>
      <noscript><p className="pw-empty">JavaScript is required to check a claim. You can still use the <a href="/filings">filing reader</a>.</p></noscript>
      <form className="pw-form" method="post" onSubmit={check} aria-describedby="claim-coverage">
        <fieldset disabled={!ready || busy}>
          <label>Claim text<textarea name="text" rows={5} maxLength={8192} required
            placeholder="Include the reporting period, metric, amount and scope where relevant." /></label>
          <label>Registered source URL <span className="pw-optional">optional</span>
            <input type="url" name="sourceUrl" maxLength={640} placeholder="https://…" />
          </label>
          <button className="pw-action" type="submit">{busy ? "Checking…" : "Check a claim"} <span aria-hidden="true">→</span></button>
        </fieldset>
      </form>
      {error && <p className="pw-error" role="alert">{error}</p>}
    </section>
    {result && <section className="pw-panel" aria-labelledby="claim-results">
      <h2 ref={resultsHeading} id="claim-results" tabIndex={-1}>Claim results</h2>
      <p className="pw-footnote">Evidence cutoff: <time dateTime={result.cutoff}>{displayInstant(result.cutoff)}</time></p>
      {result.claims.map((claim, i) => <article className="pw-claim" key={i}>
        <span className="pw-tag" data-disposition={claim.status}>{claim.status.replaceAll("-", " ")}</span>
        <p className="pw-claim-text">{claim.text}</p>
        <p>{claim.reason}</p>
        <CitationList facts={result.facts.filter(f => (claim.citationIds ?? claim.factIds).includes(f.id))} inspect={inspect} label="Open a passage" />
        {["unverified", "verification-unavailable"].includes(claim.status) &&
          <p className="pw-footnote">Coverage is limited to registered evidence and checkable assertions. An unverified claim may still be true.</p>}
      </article>)}
    </section>}
    {source && <SourceReader fact={source} close={() => inspect(null)} />}
  </>;
}
