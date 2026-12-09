import { CitationList } from "./public-workspace-types";
import type { Desk, Inspect } from "./public-workspace-types";

export function CouncilReview({ desk, busy, run, inspect }: { desk: Desk; busy: boolean; run: () => void; inspect: Inspect }) {
  const { status, message, result } = desk.council;
  const sources = (ids?: string[]) => desk.facts.filter(f => ids?.includes(f.id));
  const previous = /previous|stale|prior/i.test(status);
  const attempts = result?.attempts ?? [];
  const providerLimited = !previous && status !== "complete" && !result?.verdict && attempts.some((a, i) =>
    a.httpStatus === 429 && !attempts.slice(i + 1).some(later => later.stage === a.stage));
  return <>
    <section className="pw-panel pw-council-status" aria-labelledby="pw-review-title"><div aria-live="polite" aria-atomic="true">
      <p className="pw-kicker">Review status</p><h2 id="pw-review-title">{providerLimited ? "Model rate limit reached" : status.replace(/[-_]/g, " ")}</h2>
      {providerLimited && <p>{result?.findings.length ?? 0} of 3 analyst findings validated. No final verdict was issued.
        {" "}Stay in this desk and try again later. You can <a href="#market-shock">check a claim</a> or <a href="#evidence">inspect its sources</a> now.</p>}
      <p>{message}</p></div>
      <button className="pw-primary" type="button" onClick={run} disabled={busy}>{busy ? "Running council…" : status === "partial" ? "Resume Council" : "Run Council"} <span aria-hidden="true">→</span></button>
      {status === "not-run" && <p className="pw-footnote">Live analysis uses shared model capacity. Checking a claim and reading its sources do not use a model call.</p>}
    </section>
    <section className="pw-panel" aria-labelledby="pw-findings-title">
      <p className="pw-kicker">Analysts / Rebuttal / Judge</p>
      <h2 id="pw-findings-title">{previous ? "Previous review record" : "Review record"}</h2>
      {!result && <p className="pw-empty">No findings or verdict were returned for this review. A council run must be requested explicitly.</p>}
      {result && <>
        {!result.findings?.length && <p className="pw-empty">No analyst findings returned.</p>}
        {result.findings?.map((f, i) => <article key={i} className="pw-council-item">
          <p className="pw-kicker">{f.role} analyst</p><h3>{f.thesis}</h3><CitationList facts={sources(f.factIds)} inspect={inspect} />
          {f.findingAttribution && <p className="pw-attribution">Finding: {f.findingAttribution}</p>}
          {f.strongestObjection && <><p><strong>Objection:</strong> {f.strongestObjection}</p><CitationList facts={sources(f.objectionFactIds)} inspect={inspect} /></>}
          {f.counterevidence && <><p><strong>Counterevidence:</strong> {f.counterevidence.reason}</p>
            <CitationList facts={sources(f.counterevidence.factIds)} inspect={inspect} /></>}
          {f.invalidation && <p><strong>What would change this view:</strong> {f.invalidation}</p>}
          {f.invalidationAttribution && <p className="pw-attribution">Invalidation: {f.invalidationAttribution}</p>}
        </article>)}
        <article className="pw-council-item"><p className="pw-kicker">Rebuttal</p>
          {result.rebuttal ? <><h3>{result.rebuttal.analyst} → {result.rebuttal.targetRole} · {result.rebuttal.relation}</h3><p>{result.rebuttal.answer}</p>
            {result.rebuttal.synthesisAttribution && <p className="pw-attribution">Rebuttal: {result.rebuttal.synthesisAttribution}</p>}
            <CitationList facts={sources(result.rebuttal.factIds)} inspect={inspect} /></> : <p>No rebuttal returned.</p>}</article>
        <article className="pw-council-item"><p className="pw-kicker">{previous ? "Previous verdict" : "Judge’s verdict"}</p>
          {result.verdict ? <><h3>{result.verdict.relation}</h3><p>{result.verdict.rationale}</p>
            {result.verdict.synthesisAttribution && <p className="pw-attribution">Verdict: {result.verdict.synthesisAttribution}</p>}
            <CitationList facts={sources(result.verdict.factIds)} inspect={inspect} />
            {result.verdict.dissent && <p><strong>Dissent:</strong> {result.verdict.dissent}</p>}
            {result.verdict.reservation && <><p><strong>Reservation:</strong> {result.verdict.reservation.text}</p>
              <CitationList facts={sources(result.verdict.reservation.factIds)} inspect={inspect} /></>}</> :
            <p>No verdict returned. The review has not produced a conclusion.</p>}</article>
        <details className="pw-fold"><summary>Stage receipts and attempts</summary>
          {result.stageReceipts?.map((r, i) => <div key={i} className="pw-receipt"><strong>{r.stage} · {r.mode}</strong>
            {r.outputHash && <p>Output · <code>{r.outputHash}</code></p>}</div>)}
          {result.attempts?.map((a, i) => <p className="pw-receipt" key={i}>{a.stage} · Attempt {a.attempt} · {a.status}
            {a.model || a.requestedModel ? ` · ${a.model || a.requestedModel}` : ""}</p>)}
          {!result.stageReceipts?.length && !result.attempts?.length && <p>No stage receipts or attempts returned.</p>}
        </details>
      </>}
    </section>
  </>;
}
