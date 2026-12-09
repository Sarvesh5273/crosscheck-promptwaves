import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AnalysisInput, AnalysisReport, AnalysisResponse } from "../src/lib/analysis";
import type { CouncilResult } from "../src/lib/council";
import type { ForecastCard } from "../src/lib/forecast-book";

export const reportStorageKey = "crosscheck:analysis:v1";
export type SavedReport = { runId: string; deskHash: string; complete: boolean; token: string };
type Operation = AnalysisInput["operation"];
type ProgressEntry = { at: string; message: string };
type Props = {
  runId: string; openedAt: string; deskHash: string; deskToken: string; reviewDate: string;
  forecast?: ForecastCard | null; saved: RefObject<SavedReport | null>;
  deskBusy: boolean; setResearchBusy: (busy: boolean) => void;
  archived?: boolean;
};

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const percent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 2 });
const roles = { fundamental: "Fundamental analyst", market: "Market analyst", sceptic: "Sceptic" };
const issueText: Record<NonNullable<CouncilResult["issue"]>, string> = {
  "invalid-packet": "The evidence packet failed validation.",
  "not-configured": "No model provider is configured.",
  "invalid-config": "The model provider configuration is invalid.",
  "analyst-incomplete": "At least one analyst did not return a valid finding.",
  "rebuttal-incomplete": "The rebuttal did not return a valid response.",
  "judge-incomplete": "The judge did not return a valid decision.",
};

function Time({ value }: { value: string }) {
  if (!value.includes("T") || Number.isNaN(Date.parse(value))) return <time dateTime={value}>{value}</time>;
  return <time dateTime={value} title={value}>{clock.format(new Date(value))} IST</time>;
}

function readSaved(): SavedReport | null {
  const raw = window.sessionStorage.getItem(reportStorageKey);
  if (!raw) return null;
  const value = JSON.parse(raw);
  if (!value || typeof value.runId !== "string" || typeof value.deskHash !== "string" ||
    typeof value.complete !== "boolean" || typeof value.token !== "string" || !value.token) {
    throw new Error("Invalid saved receipt");
  }
  return value;
}

async function readAnalysis(response: Response, op: Operation, onProgress: (entry: ProgressEntry) => void) {
  const contentType = response.headers.get("Content-Type")?.split(";")[0].trim();
  if (contentType !== "application/x-ndjson") {
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(typeof data?.error === "string" ? data.error : `Analysis service returned HTTP ${response.status}.`);
    }
    if (op === "restore" && contentType === "application/json") return response.json();
    throw new Error("The analysis service did not return an event stream.");
  }
  if (!response.body) throw new Error("The analysis response was empty.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      const lines = (pending + (value ?? "")).split("\n");
      pending = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        let event;
        try { event = JSON.parse(line); }
        catch { throw new Error("The analysis service sent an incomplete or invalid event."); }
        if (event?.type === "error" && typeof event.error === "string") throw new Error(event.error);
        if (event?.type === "result" && response.ok) return event.data;
        if (event?.type !== "progress" || typeof event.at !== "string" || typeof event.message !== "string") {
          throw new Error("The analysis service sent an unexpected event.");
        }
        onProgress({ at: event.at, message: event.message });
      }
      if (done) throw new Error("The analysis stream ended before a signed report arrived.");
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function Citations({ ids }: { ids: string[] }) {
  return <p><strong>Evidence:</strong>{" "}{ids.map((id, i) => <span key={id}>
    {i > 0 && " · "}<a href={`#research-ref-${id}`}>{id}</a>
  </span>)}</p>;
}

function ObservedSources({ report }: { report: AnalysisReport }) {
  const { market, feed } = report;
  const quote = market.observation;
  return <>
    <div className="section-heading"><div className="eyebrow">Observed · pinned source snapshot</div>
      <h2>Market quote &amp; issuer publications</h2>
      <p>Source status and freshness refer to the capture shown here. The quote is a delayed last trade, separate from the closes used for the forecast.</p>
    </div>
    <article className="record-detail">
      <h3>{quote ? `${quote.exchange}:${quote.symbol} · ₹${quote.rawPrice}` : "NSE:INFY · No eligible quote"}</h3>
      <p><strong>{market.status === "fallback" ? "Fallback · showing a retained quote" : market.status}</strong> · freshness: {market.freshness.replaceAll("-", " ")}
        {" · "}checked <Time value={market.attemptedAt} /></p>
      {market.error && <p className="error-msg">{market.error}</p>}
      {quote && <dl className="fields">
        <dt>Trade time</dt><dd><Time value={quote.observedAt} /> (minute precision)</dd>
        {report.observationAudit?.some(a => a.id === "observed_price") && <>
          <dt>Evidence use</dt><dd>{report.observationAudit.find(a => a.id === "observed_price")?.reason}</dd>
        </>}
        <dt>Retrieved</dt><dd><Time value={quote.retrievedAt} /></dd>
        <dt>Price source</dt><dd><a href={quote.url} target="_blank" rel="noopener noreferrer">{quote.provider}</a>
          {" via "}<a href={quote.sourcePage} target="_blank" rel="noopener noreferrer">Infosys investor relations</a> · {quote.locator}</dd>
      </dl>}
    </article>
    {feed.sources.map(source => {
      const items = feed.items.filter(item => item.kind === source.kind);
      return <details className="fold" key={source.kind}>
        <summary>Issuer {source.kind === "news" ? "news" : "filings"} · {items.length} · {source.status}{source.error && " · source issue"}</summary>
        <div className="record-detail">
          <p><a href={source.url} target="_blank" rel="noopener noreferrer">Publisher index</a> · checked <Time value={source.attemptedAt} />.
            {" "}{source.retrievedAt ? <>Index retrieved <Time value={source.retrievedAt} />.</> : "No index retrieval recorded."}</p>
          {source.excludedAfterCutoff > 0 && <p>{source.excludedAfterCutoff} entries excluded by the cutoff.</p>}
          {source.error && <p className="error-msg">{source.error}</p>}
          {source.status === "fallback" && <p>Showing previously retrieved publications after a failed refresh.</p>}
          {!items.length && <p>No eligible publication is included from this index.</p>}
        </div>
        {items.map(item => {
          const assessment = report.council.verdict?.issuerDispositions?.find(row => row.evidenceId === item.eventId);
          const observation = report.references.find(ref => ref.id === item.eventId);
          return <article className="record-detail" key={item.id} id={`issuer-passage-${item.eventId}`}>
            <span className="eyebrow">{item.issuer} · published <Time value={item.published} /></span>
            <h3><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a></h3>
            <p><strong>Source passage:</strong> <q cite={item.evidenceUrl}>{item.passage}</q></p>
            {observation && <p><strong>Observation supplied to the council:</strong> {observation.statement} {observation.limitation}</p>}
             <p><strong>Judge’s materiality decision:</strong> {assessment
              ? <><span className="verdict">{assessment.decision === "unresolved" ? "uncertain" : assessment.decision}</span>
                {" · "}{assessment.materiality}. {assessment.reason}</>
               : report.observationAudit?.find(a => a.id === item.eventId)?.reason ?? "No materiality assessment is recorded for this observation."}</p>
             {assessment && <p>Attribution: {assessment.attribution}.</p>}
            <p><a href={item.evidenceUrl} target="_blank" rel="noopener noreferrer">Passage location</a> · {item.locator}</p>
            <p>Document retrieved <Time value={item.retrievedAt} />.</p>
            <p><strong>Derived wording assessment:</strong> {item.sentiment} · {item.uncertainty} uncertainty.
              {" "}Rule: <code>{item.method}</code>. This describes issuer language, not investor sentiment or a return signal.</p>
          </article>;
        })}
      </details>;
    })}
  </>;
}

function Council({ report }: { report: AnalysisReport }) {
  const { council } = report;
  const { vocabulary, rebuttal, verdict } = council;
  const readings = new Map(vocabulary.interpretations.map(r => [r.id, r]));
  const conditions = new Map(vocabulary.conditions.map(c => [c.id, c.statement]));
  const statement = (id: string) => readings.get(id)?.statement ?? id;
  return <>
    <div className="section-heading">
      <div className="eyebrow">Generated interpretation · model council</div>
      <h2>Council findings <span className="verdict">{council.status}</span></h2>
      <p>Analysts give qualitative findings on the signed evidence. A separate rebuttal and judge review those findings.</p>
       {council.issue && <p className="error-msg"><strong>{issueText[council.issue]}</strong> {verdict ? "" : "No final judge verdict is available."}</p>}
       {council.amendment?.decision === "reopen" && <p>The judge explicitly requested a full reconsideration. No prior conclusion has been adopted as the new verdict. Resume the pinned review to run the full judgment.</p>}
    </div>
     {verdict && <article className="record-detail">
       <h3>Judge’s verdict · {verdict.relation}</h3>
       {verdict.amendment?.decision === "maintain" && <p><strong>Fresh judge amendment.</strong> The judge retained the prior operating conclusion, dissent record and issuer materialities after examining the changed historical context. The original ruling is identified by <code>{verdict.amendment.originVerdictHash.slice(0, 12)}</code>.</p>}
       {verdict.synthesisAttribution && <p>Wording: {verdict.synthesisAttribution}.</p>}
      <p><strong>{verdict.rationale}</strong></p>
       {verdict.revision && <div>
         <p><strong>Effect of the new evidence:</strong> {verdict.revision.assessment}</p>
         {verdict.amendment?.assessments?.map(a => <p key={a.evidenceId}>{a.evidenceId} · {a.scope} · {a.attribution}</p>)}
        <Citations ids={[verdict.revision.evidenceId]} />
      </div>}
      <p>Lead reading: {statement(verdict.leadId)}</p>
      <Citations ids={verdict.factIds} />
      {verdict.supportedIds.filter(id => id !== verdict.leadId).map(id => <p key={id}>Also supported: {statement(id)}</p>)}
      <p><strong>Dissent:</strong> {verdict.dissent ?? (verdict.dissentIds.length ? "See the retained dissenting readings below." : "None recorded by the judge.")}</p>
      {verdict.reservation && <div><p><strong>Retained reservation · {roles[verdict.reservation.role]}:</strong> {verdict.reservation.text}</p>
        <Citations ids={verdict.reservation.factIds} /></div>}
      {verdict.dissentIds.map(id => <div key={id}><p>Dissenting reading: {statement(id)}</p>
        <Citations ids={readings.get(id)?.factIds ?? []} /></div>)}
      {verdict.issuerDispositions?.map(row => <p key={row.evidenceId}>
        <strong>{row.decision === "unresolved" ? "Uncertain" : row.decision === "use" ? "Use" : "Exclude"}:</strong>{" "}
        <a href={`#issuer-passage-${row.evidenceId}`}>{report.feed.items.find(item => item.eventId === row.evidenceId)?.title ?? row.evidenceId}</a>
        {" · "}{row.reason}
      </p>)}
    </article>}
    {council.findings.map(f => <details className="fold" key={f.role}>
      <summary>{roles[f.role]} · finding and objection</summary>
      <div className="record-detail">
        {f.findingAttribution && <p>Wording: {f.findingAttribution}.</p>}
        <p><strong>Finding:</strong> {f.thesis}</p><Citations ids={f.factIds} />
        <p><strong>Strongest objection:</strong> {f.strongestObjection ?? "None selected."}</p>
        {f.objectionFactIds.length > 0 && <Citations ids={f.objectionFactIds} />}
        {f.counterevidence && <>
          <p><strong>Counterevidence · {f.counterevidence.assessment}:</strong> {statement(f.counterevidence.readingId)}</p>
          <p>{f.counterevidence.reason}</p><Citations ids={f.counterevidence.factIds} />
        </>}
        <p><strong>Analyst-selected invalidation test (approved wording):</strong> {conditions.get(f.conditionId) ?? f.invalidation}</p>
      </div>
    </details>)}
     {rebuttal && <details className="fold">
       <summary>Rebuttal · {roles[rebuttal.analyst]} to {roles[rebuttal.targetRole]}</summary>
       {rebuttal.synthesisAttribution && <p>Wording: {rebuttal.synthesisAttribution}.</p>}
      <div className="record-detail"><p><strong>Finding under review:</strong> {council.findings.find(f => f.role === rebuttal.targetRole)?.thesis ?? statement(rebuttal.targetThesisId)}</p>
        <p><strong>Response · {rebuttal.relation}:</strong> {rebuttal.answer}</p>
        <Citations ids={rebuttal.factIds} />
      </div>
    </details>}
  </>;
}

function CallRecord({ council }: { council: CouncilResult }) {
  const { provider, attempts } = council;
  const limited = attempts.filter(a => a.httpStatus === 429).length;
  return <details className="fold" open={council.status !== "complete" || undefined}>
    <summary>Model call record · {attempts.length} attempt{attempts.length === 1 ? "" : "s"} · {(council.elapsedMs / 1000).toFixed(1)} s</summary>
    <div className="record-detail">
      <dl className="fields">
        <dt>Started</dt><dd><Time value={council.startedAt} /></dd>
        <dt>Provider</dt><dd>{provider ? `${provider.kind} · ${provider.selection}` : "No provider selected"}</dd>
        <dt>Requested models</dt><dd>{provider?.requestedModel ?? "None"}</dd>
        <dt>Rate limits</dt><dd>{limited} HTTP 429 responses; {attempts.some(a => Object.keys(a.rateLimits).length)
          ? "provider quota readings below are from the time of each call." : "no quota readings returned."}</dd>
        <dt>API charges</dt><dd>{provider?.apiChargeBasis === "local-no-api-fee" ? "No per-call API fee (local inference)."
          : provider?.apiChargeBasis === "groq-list-price-estimate" ? "Estimated from Groq list prices and reported usage; billed charges are unknown."
          : attempts.length ? "Not reported by provider." : "No calls made."}</dd>
      </dl>
    </div>
    {attempts.map(a => <article className="record-detail" key={`${a.stage}:${a.attempt}`}>
      <h3>{a.stage} · attempt {a.attempt}: {a.status}{a.outputIssue ? ` (${a.outputIssue})` : ""}</h3>
      <p>{a.elapsedMs.toLocaleString("en-IN")} ms · {a.httpStatus === null ? "No HTTP response" : `HTTP ${a.httpStatus}`}
        {" · "}requested: {a.requestedModel} · returned: {a.model ?? "unknown"}{a.inputFrom.length > 0 && ` · Input from ${a.inputFrom.join(", ")}`}</p>
      <p>{a.usage ? `Tokens — input: ${a.usage.inputTokens ?? "unknown"} (cached: ${a.usage.cachedInputTokens ?? "unreported"}), output: ${a.usage.outputTokens ?? "unknown"}, total: ${a.usage.totalTokens ?? "unknown"}.` : "Token usage not reported."}</p>
      {provider?.apiChargeBasis === "groq-list-price-estimate" && <p>Estimated API cost: {a.estimatedCostUsd != null ? `$${a.estimatedCostUsd.toFixed(8)}`
        : a.costRangeUsd ? `$${a.costRangeUsd.min.toFixed(8)}–$${a.costRangeUsd.max.toFixed(8)} (cache usage unreported)` : "unknown"}.</p>}
      {["requests", "tokens"].map(unit => {
        const limit = a.rateLimits[`x-ratelimit-limit-${unit}`];
        const remaining = a.rateLimits[`x-ratelimit-remaining-${unit}`];
        const reset = a.rateLimits[`x-ratelimit-reset-${unit}`];
        if (!limit && !remaining && !reset) return null;
        return <p key={unit}>Quota · {unit}: {remaining ?? "unknown"} remaining / {limit ?? "unknown"} limit; reset: {reset ?? "unreported"}.</p>;
      })}
      {a.rateLimits["retry-after"] && <p>Retry after: {a.rateLimits["retry-after"]} seconds.</p>}
    </article>)}
  </details>;
}

function StageRecord({ council }: { council: CouncilResult }) {
  const receipts = council.stageReceipts;
  if (!receipts?.length) return <div className="record-detail"><p>No stage-level reuse receipts are recorded for this council.</p></div>;
  const inferred = receipts.filter(r => r.mode === "inferred").length;
  return <details className="fold">
    <summary>Council stage provenance · {inferred} newly inferred · {receipts.length - inferred} reused</summary>
    <div className="record-detail"><p>These are accepted outputs in the signed review. The call record counts measured attempts, including unsuccessful ones.
      A reused stage carries the model and timing of its original call.</p></div>
    {receipts.map(r => <article className="record-detail" key={r.stage}>
      <h3>{r.stage} · {r.mode === "reused" ? "Reused prior output" : r.kind === "amendment" ? "New amendment inference" : "New inference"}</h3>
      <p>Origin: <Time value={r.sourceStartedAt} /> · {r.sourceAttempt.model ?? r.sourceAttempt.requestedModel}
        {" · attempt "}{r.sourceAttempt.attempt} · {r.sourceAttempt.elapsedMs.toLocaleString("en-IN")} ms.
        {r.repairIssue && ` Accepted after repair for ${r.repairIssue}.`}</p>
      <dl className="fields">
        <dt>Origin usage</dt><dd>{r.sourceAttempt.usage ? `Input ${r.sourceAttempt.usage.inputTokens ?? "unknown"} · output ${r.sourceAttempt.usage.outputTokens ?? "unknown"} tokens`
          : "No token usage reported."}</dd>
        <dt>Prompt version</dt><dd>{r.promptVersion}</dd>
        <dt>Stage input hash</dt><dd className="mono">{r.inputHash}</dd>
        {r.sourceRequestBytes !== undefined && <><dt>Origin request bytes</dt><dd>{r.sourceRequestBytes.toLocaleString("en-IN")}</dd></>}
        <dt>Output hash</dt><dd className="mono">{r.outputHash}</dd>
        <dt>Origin packet hash</dt><dd className="mono">{r.sourcePacketHash}</dd>
        <dt>Origin request hash</dt><dd className="mono">{r.sourceInputHash}</dd>
      </dl>
    </article>)}
  </details>;
}

function References({ report }: { report: AnalysisReport }) {
  return <details className="fold">
    <summary>Evidence register · submitted and desk-only observations ({report.references.length})</summary>
    {report.references.map(ref => <article className="record-detail" key={ref.id} id={`research-ref-${ref.id}`}>
      <div className="eyebrow">{ref.category} · {ref.id}</div><p>{ref.statement}</p>
      <p>{report.observationAudit?.find(a => a.id === ref.id)?.reason ??
        (report.council.verdict?.factIds.includes(ref.id) ? "Cited in the validated final decision." : "Not cited as a basis of the final decision.")}</p>
      {ref.sources.map((source, i) => <p key={i}><a href={source.url} target={source.url.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer">{source.label}</a>
        {source.locator && ` · ${source.locator}`}</p>)}
    </article>)}
  </details>;
}

export default function AutonomousResearch({ runId, openedAt, deskHash, deskToken, reviewDate, forecast,
  saved, deskBusy, setResearchBusy, archived = false }: Props) {
  const [result, setResult] = useState<(AnalysisResponse & { operation: Operation }) | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [progress, setProgress] = useState<ProgressEntry[]>([]);
  const [lastOperation, setLastOperation] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [ready, setReady] = useState(false);
  const [hasSaved, setHasSaved] = useState(false);
  const active = useRef<AbortController | null>(null);

  async function request(op: Operation, prior: SavedReport | null) {
    if (archived && op !== "restore") return;
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setOperation(op); setLastOperation(op); setResearchBusy(true); setError(""); setProgress([]);
    try {
      const response = await fetch("/api/analysis", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: op === "restore" ? "application/json" : "application/x-ndjson" },
        cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ operation: op, deskToken, reportToken: prior?.runId === runId ? prior.token : undefined }),
      });
      const data = await readAnalysis(response, op, entry => {
        if (!controller.signal.aborted && active.current === controller) setProgress(entries => [...entries, entry]);
      });
      const expectedHash = op === "restore" ? prior?.deskHash : deskHash;
      if (typeof data?.token !== "string" || !data.token || data.report?.runId !== runId || data.report?.deskHash !== expectedHash ||
        data.report.forecastId !== (forecast?.id ?? null) || typeof data.reused !== "boolean" || !Number.isInteger(data.callsThisRequest)) {
        throw new Error("The analysis service did not return a signed report for this decision.");
      }
      if (controller.signal.aborted || active.current !== controller) return;
      const next: AnalysisResponse = data;
      const receipt = { runId, deskHash: next.report.deskHash, token: next.token, complete: next.report.council.status === "complete" };
      saved.current = receipt;
      setResult({ ...next, operation: op }); setHasSaved(true);
      try {
        window.sessionStorage.setItem(reportStorageKey, JSON.stringify(receipt));
        setStorageError("");
      } catch {
        setStorageError("This report is available in memory, but tab storage could not save it. Reloading may lose it or restore an older report.");
      }
      return receipt;
    } catch (err) {
      if (!controller.signal.aborted && active.current === controller) {
        setError(err instanceof Error ? err.message : "Could not contact the analysis service.");
      }
    } finally {
      if (!controller.signal.aborted && active.current === controller) {
        active.current = null; setOperation(null); setResearchBusy(false);
      }
    }
  }

  function cancel() {
    active.current?.abort();
    active.current = null;
    setOperation(null); setResearchBusy(false); setError("Stopped waiting for the research request.");
  }

  // Only a changed decision needs another review. A duplicate updates the desk
  // token but leaves the last report on screen and makes no model request.
  const resume = useEffectEvent(async () => {
    let prior = saved.current;
    if (!prior) {
      try { prior = readSaved(); }
      catch { setStorageError("The saved analysis could not be read from tab storage. You can still run research here."); }
    }
    if (prior && prior.runId !== runId) {
      prior = null;
      try { window.sessionStorage.removeItem(reportStorageKey); }
      catch { setStorageError("A different run’s report could not be removed from tab storage. It will be ignored."); }
    }
    saved.current = prior;
    setHasSaved(Boolean(prior)); setReady(true);
    if (!prior) return;
    if (result?.token !== prior.token) {
      // Recover the old signed report before starting a revision after a reload.
      // If the stream fails, its passages and original cutoff remain readable.
      const restored = await request("restore", prior);
      if (!restored) return;
      prior = restored;
    }
    if (prior.deskHash !== deskHash && prior.complete) await request("run", prior);
  });
  useEffect(() => {
    let mounted = true;
    // Strict Mode's initial probe is cleaned up before any request starts.
    queueMicrotask(() => { if (mounted) resume(); });
    return () => { mounted = false; };
  }, [deskHash]);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
    setResearchBusy(false);
  }, [deskHash, setResearchBusy]);

  const disabled = !ready || deskBusy || operation !== null;
  const report = result?.report;
  const priorDecision = report != null && report.deskHash !== deskHash;
  const restoreFailed = error && lastOperation === "restore" && !result;
  return <section className="section-card sources" aria-labelledby="research-title">
    <div className="section-heading"><div className="eyebrow">On-demand research</div>
      <h2 id="research-title">Market &amp; issuer research</h2>
      <p>Desk opened <Time value={openedAt} />. Accepted-fact cutoff: <strong>{reviewDate} (India time)</strong>.</p>
      {archived ? <p>This is an archived research checkpoint; its signed report can be restored. Open a fresh current desk to acquire new evidence or run the council.</p> : <p>Run research to capture quotes and issuer publications and ask the model council to review them.
        After a completed analysis, a newly accepted fact triggers a review using the same captured sources.
        Refresh explicitly to request new source data.</p>}
    </div>
    <div className="record-detail">
      <div className="form-actions">
        {!archived && (!report || priorDecision || report.council.status !== "complete") && <button className="primary" disabled={disabled}
          onClick={() => void request("run", restoreFailed ? null : saved.current)}>
          {restoreFailed ? "Start a new analysis" : hasSaved ? "Run council on pinned sources" : "Run research"}
        </button>}
        {restoreFailed && <button className="text-link" disabled={disabled} onClick={() => void request("restore", saved.current)}>Retry saved report</button>}
        {!archived && hasSaved && !restoreFailed && <button className={report?.council.status === "complete" ? "primary" : "text-link"} disabled={disabled}
          onClick={() => void request("refresh", saved.current)}>Refresh market &amp; issuer data</button>}
        {forecast && <a className="text-link" href="#priced-forecast">View issued price forecast ↓</a>}
        {operation && <button className="text-link" onClick={cancel}>Cancel request</button>}
      </div>
      <p>Issued 20-session chance of a higher close: <strong>{forecast?.probability != null ? percent.format(forecast.probability) : "Not estimated"}</strong>
        {forecast && <> · cutoff {forecast.asOf}</>}. Model findings cannot change this forecast.</p>
      {operation && !progress.length && <p className="notice" role="status">{operation === "restore" ? "Restoring signed report…" : "Waiting for the first research event…"}</p>}
      {progress.length > 0 && <details className="fold" open={Boolean(operation)}>
        <summary>Research activity · {progress.length} server events</summary>
        <ol role="log" aria-label="Research progress">{progress.map((entry, index) => <li key={index}>
          <Time value={entry.at} /> · {entry.message}
        </li>)}</ol>
      </details>}
      {error && <p className="error-msg" role="alert">{error} {report
        ? "The prior report is shown below with its original timestamps." : "No report for this decision is shown."}</p>}
      {hasSaved && !operation && !result && !error && <p>The saved report belongs to an earlier decision in this run. Run the council to review the current decision with those pinned sources.</p>}
      {storageError && <p className="error-msg" role="alert">{storageError}</p>}
    </div>
    {result && report && <>
      <div className="record-detail">
        <h3>{priorDecision ? "Previous decision’s report" : operation || error ? "Previously returned report" : result.operation === "restore" ? "Restored signed report" : "Research report"}</h3>
        {priorDecision && <p>This report covers the earlier decision <code>{report.deskHash}</code>.</p>}
        <p>Market &amp; issuer cutoff: <Time value={report.capturedAt} /> · report issued <Time value={report.completedAt} />.</p>
        {report.quotaWaitMs > 0 && <p>
          {report.stageWaits ? "Time with a role waiting for its measured Groq quota" : "Prior quota admission wait"}:
          {" "}{(report.quotaWaitMs / 1000).toFixed(1)} s.
          {report.stageWaits?.length ? ` Included in council elapsed time; other model calls can overlap. ${report.stageWaits.map(s => `${s.stage}: ${(s.ms / 1000).toFixed(1)} s`).join(" · ")}.` : ""}
        </p>}
        <p>Last successful research request: {result.operation} · {result.reused ? "council result reused" : "new council review"} · {result.callsThisRequest} model calls this request.
          {" "}Signed council review: {report.council.provider?.kind ?? "no provider"} · {report.council.attempts.length} measured attempts
          {" in "}{(report.council.elapsedMs / 1000).toFixed(1)} s · {report.council.status}.</p>
      </div>
      <ObservedSources report={report} />
      <Council report={report} />
      <StageRecord council={report.council} />
      <CallRecord council={report.council} />
      <details className="fold"><summary>Computed policy context &amp; hypothetical risk</summary>
        <div className="record-detail"><p>{report.risk.policyPath}</p><p>{report.risk.scenario}</p><p>{report.risk.forecastLimit}</p></div>
      </details>
      <References report={report} />
      <details className="fold"><summary>Signed report identifiers</summary>
        <dl className="fields record-detail"><dt>Report ID</dt><dd className="mono">{report.id}</dd>
          <dt>Desk run</dt><dd className="mono">{report.runId}</dd>
          <dt>Decision hash</dt><dd className="mono">{report.deskHash}</dd></dl>
      </details>
    </>}
  </section>;
}
