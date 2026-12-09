"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { view } from "../src/lib/desk";
import type { researchView } from "../src/lib/research";
import ForecastDetail from "./forecast-detail";
import SensitivityDetail from "./sensitivity-detail";
import PortfolioDetail from "./portfolio-detail";
import FinancialDetail from "./financial-detail";
import AutonomousResearch, { reportStorageKey, type SavedReport } from "./autonomous-research";

type Desk = ReturnType<typeof view> & { token: string } &
  Partial<Pick<ReturnType<typeof researchView>, "edition" | "card" | "versions" | "availableSources" | "runId" | "openedAt" |
    "sensitivity" | "portfolioEdition" | "portfolio" | "financials" | "observedStress">>;
type Mode = Desk["mode"];
type Evidence = Desk["evidence"][number];

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const percent = new Intl.NumberFormat("en-IN", {
  style: "percent", maximumFractionDigits: 2,
});
const calendar = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
});

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : calendar.format(date);
}

const indiaDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
});

async function postDesk(body: object, signal: AbortSignal) {
  return fetch("/api/desk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
    cache: "no-store",
  });
}

function Arrow({ diagonal = false }: { diagonal?: boolean }) {
  return <svg className="arrow" viewBox="0 0 20 20" aria-hidden="true">
    <g transform={diagonal ? "rotate(-45 10 10)" : undefined}>
      <path d="M3.5 10h12m-5-5 5 5-5 5" />
    </g>
  </svg>;
}

function Brand() {
  return <div className="brand">
    <svg width="31" height="31" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#d8efae" />
      <path d="m5.5 16 5 5L22 9.5M13 22l4 4L27 16" stroke="#173b31" strokeWidth="3.4" />
    </svg>
    Crosscheck
  </div>;
}

const citationLabels: Record<string, string> = {
  "infy-q2": "Infosys filing",
};

function bankStress(desk: Desk, decision: Desk["current"]) {
  if (!desk.portfolioEdition) return currency.format(decision.stressLossRupees);
  const scenario = desk.portfolio?.stress.find(s => s.id === `bank-${decision.bankDeclinePct}`);
  return scenario ? currency.format(scenario.lossRupees) : "Unavailable";
}

function DecisionBrief({ desk, onRead }: { desk: Desk; onRead: (e: Evidence) => void }) {
  const { current, previous, history } = desk;
  const citations = desk.evidence.filter(e => current.evidenceIds.includes(e.id));
  const state = !history.length ? "Opening decision"
    : current.hash === previous.hash ? "Decision unchanged" : "Decision updated";
  return <section className="brief" aria-labelledby="brief-heading">
    <div className="brief-top"><h2 className="eyebrow" id="brief-heading">Decision brief</h2>
      <span className="state-tag">{state}</span></div>
    <p className="thesis">{current.thesis}</p>
    {citations.length > 0 && <div className="citations" aria-label="Cited source passages">
      <span>Read:</span>{citations.map(e => <button key={e.id} onClick={() => onRead(e)} aria-label={`Read passage: ${e.title}`}>
        {citationLabels[e.id] ?? e.title}
      </button>)}
    </div>}
    <div className="brief-foot">
      <div className="brief-stats">
        <div><span>Accepted facts</span><strong>{current.factIds.length}</strong></div>
        <div><span>Bank stress loss</span><strong>{bankStress(desk, current)}</strong></div>
      </div>
      {desk.portfolioEdition ? <p>{desk.portfolio ? <>Hypothetical loss on the {dateLabel(desk.portfolio.observationDate)} paper portfolio,
        marked at {currency.format(desk.portfolio.nav)} NAV, assuming banks fall {current.bankDeclinePct}% and other positions stay flat.</>
        : "No eligible marked paper book is pinned to this decision."}</p>
        : <p>Checkpoint fixture: hypothetical loss on {currency.format(current.capital)} of paper capital, assuming banks fall {current.bankDeclinePct}%.</p>}
    </div>
  </section>;
}

function Comparison({ desk }: { desk: Desk }) {
  const decisions = [desk.baseline, desk.previous, desk.current];
  const labels = ["Pinned baseline", "Previous", "Current"];
  const holdings = desk.portfolioEdition ? [] : [...new Set(decisions.flatMap(d => d.weights.map(w => w.name)))];
  return <section className="section-card comparison" aria-labelledby="compare-title">
    <div className="section-heading">
      <div className="eyebrow">Decision record</div>
      <h2 id="compare-title">Before &amp; after</h2>
      <p>The baseline stays pinned. Previous is the decision just before the last re-run.</p>
    </div>
    <table className="compare-table">
      <caption className="sr-only">Compare the opening decision, prior decision and latest decision</caption>
      <thead><tr><th scope="col">Measure</th>{labels.map(l => <th key={l} scope="col">{l}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">Decision date</th>{decisions.map((d, i) => <td key={i}>{dateLabel(d.asOf)}</td>)}</tr>
        <tr><th scope="row">Accepted facts</th>{decisions.map((d, i) => <td key={i}>{d.factIds.length}</td>)}</tr>
        <tr><th scope="row">Forecast probability</th>{decisions.map((d, i) =>
          <td key={i}>{d.forecast.probability === null ? "Not estimated" : percent.format(d.forecast.probability)}</td>)}</tr>
        <tr><th scope="row">Assumed bank decline</th>{decisions.map((d, i) => <td key={i}>{d.bankDeclinePct}%</td>)}</tr>
        <tr><th scope="row">Hypothetical bank loss</th>{decisions.map((d, i) => <td key={i}>{bankStress(desk, d)}</td>)}</tr>
      </tbody>
    </table>
    {desk.portfolioEdition ? <div className="record-detail"><p>{desk.portfolio
      ? <>The same <a href="#portfolio-detail">marked paper book</a> is pinned across these decisions. Changing the stress assumption does not execute a trade.</>
      : "No eligible paper portfolio is pinned to this run."}</p></div> : <details className="fold">
      <summary>Paper allocation</summary>
      <div className="fold-content">
        <p>Scenario fixture. Positions are capped at 20% per company and 30% per sector; unallocated capital stays in cash.</p>
        <table className="compare-table">
          <caption className="sr-only">Hypothetical paper portfolio weights by decision</caption>
          <thead><tr><th scope="col">Holding</th>{labels.map(l => <th key={l} scope="col">{l}</th>)}</tr></thead>
          <tbody>{holdings.map(name => <tr key={name}><th scope="row">{name}</th>{decisions.map((d, i) => {
            const holding = d.weights.find(w => w.name === name);
            return <td key={i}>{holding ? percent.format(holding.weight) : "—"}</td>;
          })}</tr>)}</tbody>
        </table>
      </div>
    </details>}
    <details className="fold">
      <summary>Theses, forecast &amp; decision IDs</summary>
      <div className="fold-content">{decisions.map((d, i) => <article key={labels[i]} className="record-detail">
        <h3>{labels[i]}</h3><p>{d.thesis}</p>
        <dl className="fields">
          <dt>Forecast target</dt><dd>{d.forecast.target}</dd>
          <dt>Forecast basis</dt><dd>{d.forecast.reason}</dd>
          <dt>Accepted fact IDs</dt><dd className="mono">{d.factIds.join(", ") || "None"}</dd>
          <dt>Decision ID</dt><dd className="mono">{d.hash}</dd>
        </dl>
      </article>)}</div>
    </details>
  </section>;
}

function FilingTable({ table, unit, note }: { table: NonNullable<Evidence["table"]>; unit: string; note: string }) {
  const years = ["2026", "2025"] as const;
  return <>
    <h3 className="eyebrow">Filing table · excerpt</h3>
    <div className="filing-scroll" role="region" aria-label="Revenue table with reporting periods and years" tabIndex={0}>
      <table className="filing-table">
        <caption>{table.heading}</caption>
        <colgroup><col className="line-item-col" /><col className="note-col" /></colgroup>
        {table.columns.map(col => <colgroup key={col.header} span={years.length} />)}
        <thead>
          <tr><th scope="col" rowSpan={2}>Line item</th><th scope="col" rowSpan={2}>{table.noteHeader}</th>
            {table.columns.map(col => <th key={col.header} scope="colgroup" colSpan={years.length}>{col.header}</th>)}
          </tr>
          <tr>{table.columns.flatMap(col => years.map(year => <th key={col.header + year} scope="col">{year}</th>))}</tr>
        </thead>
        <tbody><tr><th scope="row">{table.label}</th><td>{table.note}</td>
          {table.columns.flatMap(col => years.map(year => <td key={col.header + year}>{col.cells[year]}</td>))}
        </tr></tbody>
      </table>
    </div>
    <p className="filing-note"><strong>Units:</strong> {unit}</p>
    <p className="filing-note"><strong>Source note:</strong> {note}</p>
  </>;
}

function EvidenceDrawer({ record, onClose }: { record: Evidence | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (record && dialog && !dialog.open) dialog.showModal();
    if (!record && dialog?.open) dialog.close();
  }, [record]);
  return <dialog ref={ref} className="drawer" aria-labelledby="drawer-title" onClose={onClose}
    onClick={e => { if (e.target === ref.current) ref.current?.close(); }}>
    {record && <div className="drawer-inner">
      <div className="drawer-top"><span className="eyebrow">Source reader</span>
        <button className="close-button" aria-label="Close source reader" onClick={() => ref.current?.close()}>×</button>
      </div>
      <div className="issuer">{record.issuer}</div>
      <h2 id="drawer-title">{record.title}</h2>
      <p className="drawer-locator">{record.locator}</p>
      {record.table
        ? <FilingTable table={record.table} unit={record.unit} note={record.sourceNote} />
        : <><h3 className="eyebrow">Exact passage</h3><blockquote>{record.passage}</blockquote></>}
      <dl className="fields source-fields">
        <dt>Period</dt><dd>{record.period}</dd>
        {!record.table && <><dt>Units</dt><dd>{record.unit}</dd></>}
        <dt>Calculation</dt><dd>{record.calculation || "None; the passage is reported directly."}</dd>
        <dt>Published</dt><dd>{dateLabel(record.published)}</dd>
        <dt>Retrieved</dt><dd>{record.retrieved ? dateLabel(record.retrieved) : "No retrieval timestamp recorded"}</dd>
        {!record.table && <><dt>Source note</dt><dd>{record.sourceNote}</dd></>}
        <dt>Record ID</dt><dd className="mono">{record.id}</dd>
      </dl>
      <details className="fold"><summary>Record digest</summary><p>Passage SHA-256</p><p className="mono digest">{record.digest}</p>
        {record.sourceSha256 && <><p>Retrieved document SHA-256</p><p className="mono digest">{record.sourceSha256}</p></>}
      </details>
      <a className="source-link" href={record.url} target="_blank" rel="noopener noreferrer">
        Open original source <Arrow diagonal />
      </a>
      <div className="source-url">{record.url}</div>
    </div>}
  </dialog>;
}

function AuditTrail({ desk, onRead }: { desk: Desk; onRead: (e: Evidence) => void }) {
  const total = desk.attempts ?? desk.history.length;
  return <section className="section-card audit" aria-labelledby="audit-title">
    <div className="section-heading">
      <div className="eyebrow">Verification history</div>
      <h2 id="audit-title">Audit trail <span className="count">{total}</span></h2>
      {total > desk.history.length && <p>Showing the latest {desk.history.length} of {total} reviews.</p>}
    </div>
    {desk.history.length === 0
      ? <div className="empty-audit"><div className="ledger-icon" aria-hidden="true"><i /><i /><i /></div>
        <div><strong>No items reviewed yet</strong><p>Add a feed item to see the verdict, the reason and its source.</p></div>
      </div>
      : <ol className="audit-list" reversed>{desk.history.slice().reverse().map((entry, index) => {
        const docs = desk.evidence.filter(e => entry.evidenceIds.includes(e.id));
        return <li key={total - index}>
          <div className="audit-line"><span className="item-id">Item {String(total - index).padStart(2, "0")}</span>
            <strong className="verdict">{entry.status.replace(/[_-]/g, " ")}</strong></div>
          <p>{entry.reason}</p>
          {docs.map(e => <button className="text-link" key={e.id} onClick={() => onRead(e)}>Read passage: {e.title} <Arrow /></button>)}
          {!docs.length && <a className="text-link" href="#sources-title">Browse available sources ↓</a>}
        </li>;
      })}</ol>}
  </section>;
}

function FeedForm({ desk, reviewing, researchBusy, error, onSubmit }: {
  desk: Desk; reviewing: boolean; researchBusy: boolean; error: string; onSubmit: (text: string, source: string, date: string) => void;
}) {
  const { mode } = desk;
  const busy = reviewing || researchBusy;
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [date, setDate] = useState("");
  const [limitError, setLimitError] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim() || limitError) return;
    onSubmit(text.trim(), source.trim(), date);
    setText(""); setSource(""); setDate("");
  }
  return <section className="section-card feed" aria-labelledby="feed-title">
    <div className="eyebrow">Bounded verifier</div>
    <h2 id="feed-title"><label htmlFor="feed-text">Add feed item</label></h2>
    <p>Check a claim against the dated source register.</p>
    <form onSubmit={submit} onChange={() => setLimitError("")} onPaste={event => {
      const field = event.target;
      if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) || field.maxLength < 0) return;
      const replaced = (field.selectionEnd ?? 0) - (field.selectionStart ?? 0);
      if (field.value.length - replaced + event.clipboardData.getData("text/plain").length > field.maxLength) {
        // Do not submit a clipped prefix as if it were the complete claim.
        event.preventDefault();
        setLimitError(`Paste a shorter ${field.id === "feed-text" ? "claim" : "reference"} (${field.maxLength.toLocaleString("en-IN")} characters maximum).`);
      }
    }}>
      <textarea id="feed-text" placeholder="Paste a claim or news excerpt…" required maxLength={4000} value={text}
        disabled={reviewing} onChange={e => setText(e.target.value)} />
      <div className="optional-fields">
        <label htmlFor="feed-source">Source reference <small>optional</small>
          <input type="text" id="feed-source" value={source} maxLength={1500} placeholder="Source ID or URL"
            disabled={reviewing} onChange={e => setSource(e.target.value)} />
        </label>
        <label htmlFor="feed-date">Item date <small>optional</small>
          <input type="date" id="feed-date" value={date} disabled={reviewing} onChange={e => setDate(e.target.value)} />
        </label>
      </div>
      {(error || limitError) && <p className="error-msg" role="alert">{limitError || error}</p>}
      <div className="form-actions">
        <button type="submit" className="primary" disabled={busy || !text.trim() || Boolean(limitError)}>{reviewing ? "Reviewing…" : "Re-run"} <Arrow /></button>
        {researchBusy && <span className="locator">Available after the research request finishes.</span>}
      </div>
    </form>
    <details className="fold verifier-info">
      <summary>What can this verify?</summary>
      <p>One dated claim at a time. A source link alone is not proof. Entity, period, metric, units and numbers must agree with an independent document.</p>
      {desk.edition ? <>
        <p>The desk can check an additional RBI repo-rate decision from an official MPC resolution. Only a supported RBI release ID can trigger a bounded publisher lookup. Other URLs are not fetched.</p>
        {desk.availableSources?.map(d => <p key={d.id}><a href={d.url} target="_blank" rel="noopener noreferrer">{d.title}</a><br />Source reference: <code>{d.id}</code>. A cached document only affects a decision after a matching claim is accepted.</p>)}
      </> : <p>The frozen checkpoint uses only its original evidence. No network lookups.</p>}
    </details>
  </section>;
}

export default function PrivateDesk() {
  const [mode, setMode] = useState<Mode>("current");
  const [desk, setDesk] = useState<Desk | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [storageError, setStorageError] = useState("");
  const [researchBusy, setResearchBusy] = useState(false);
  const [record, setRecord] = useState<Evidence | null>(null);
  const active = useRef<AbortController | null>(null);
  const tokens = useRef<Partial<Record<Mode, string>>>({});
  const reportSlot = useRef<SavedReport | null>(null);
  const evidenceDate = desk && (desk.history.length ? desk.reviewDate : desk.baseline.asOf);
  const olderDesk = desk?.mode === "current" && desk.reviewDate < indiaDay.format(new Date());

  function recall(key: string) {
    try { return window.sessionStorage.getItem(`crosscheck:${key}`); }
    catch {
      setStorageError("This tab cannot read its saved desk. Reload recovery may be unavailable.");
      return null;
    }
  }
  function remember(key: string, value: string) {
    try { window.sessionStorage.setItem(`crosscheck:${key}`, value); }
    catch { setStorageError("The latest desk could not be saved in this tab. Reloading may lose this run or reopen an earlier decision."); }
  }

  function begin() {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setPending(true); setError(""); setNotice("");
    return request.signal;
  }

  async function openMode(next: Mode, fresh = false) {
    const signal = begin();
    setMode(next); setDesk(null); setRecord(null);
    setResearchBusy(false);
    remember("mode", next);
    const storageKey = next === "current" ? "current:v2" : next;
    const token = fresh ? null : tokens.current[next] ?? recall(storageKey);
    try {
      let response = token ? await postDesk({ token }, signal) : null;
      let expired = false;
      if (response && [400, 401, 403, 404, 409, 410, 422].includes(response.status)) {
        expired = true;
        response = null;
      }
      response ??= await fetch(`/api/desk?mode=${next}`, { cache: "no-store", signal });
      if (!response.ok) throw new Error();
      const result: Desk = await response.json();
      if (signal.aborted) return;
      if (result.mode !== next) throw new Error();
      if (next === "current" && (fresh || expired || !token)) {
        reportSlot.current = null;
        try { window.sessionStorage.removeItem(reportStorageKey); }
        catch { setStorageError("The previous report could not be removed from tab storage. It cannot be used for a different run."); }
      }
      tokens.current[next] = result.token;
      remember(storageKey, result.token);
      setDesk(result);
      if (expired) setNotice("The saved run could not be restored. A fresh baseline is open.");
    } catch {
      if (!signal.aborted) setError("Could not open this desk. Check your connection to the app and try again.");
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  useEffect(() => {
    void openMode(recall("mode") === "replay" ? "replay" : "current");
    return () => active.current?.abort();
  }, []);

  async function rerun(text: string, source: string, date: string) {
    if (!desk || pending || researchBusy) return;
    const signal = begin();
    try {
      const response = await postDesk({ token: desk.token, text, source: source || undefined, date: date || undefined }, signal);
      if (!response.ok) {
        if (signal.aborted) return;
        setError(response.status === 400 || response.status === 413 || response.status === 422
          ? "The desk could not accept this item. Check its length, source reference and date, then try again."
          : "The review could not be completed. Your last decision is still shown. Try again or start a fresh run.");
        return;
      }
      const result: Desk = await response.json();
      if (signal.aborted) return;
      if (result.mode !== desk.mode) throw new Error();
      tokens.current[result.mode] = result.token;
      remember(result.mode === "current" ? "current:v2" : result.mode, result.token);
      setDesk(result);
      const unchanged = result.current.hash === desk.current.hash;
      const modelNote = unchanged && desk.mode === "current" ? " No model calls for this feed review." : "";
      setNotice((unchanged ? "Review complete. Decision unchanged." : "Review complete. Decision updated.") + modelNote);
    } catch {
      if (!signal.aborted) setError("Connection interrupted. Your last decision is still shown. Re-enter the item to try again.");
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  function startFresh() {
    if (!desk) return;
    const message = mode === "current"
      ? "Start a new current desk? This replaces the saved desk and research report in this tab."
      : "Start the replay again? This replaces the replay’s review history in this tab.";
    if ((mode === "replay" && !desk.history.length) || window.confirm(message)) void openMode(mode, true);
  }

  return <>
    <header className="masthead"><div className="shell masthead-inner"><Brand />
      <span className="masthead-label">Research desk</span>
      <span className="offline-label"><span aria-hidden="true">◧</span> Dated evidence</span>
    </div></header>
    <main className="shell">
      <div className="page-heading">
        <div><div className="eyebrow issue-label">Equity research <span>/</span> India</div>
          <h1>Infosys <span>INFY</span></h1></div>
        <div className="mode-switch" role="group" aria-label="Research mode">
          <button aria-pressed={mode === "current"} onClick={() => { if (mode !== "current") void openMode("current"); }}>Current snapshot</button>
          <button aria-pressed={mode === "replay"} onClick={() => { if (mode !== "replay") void openMode("replay"); }}>Historical replay</button>
        </div>
      </div>
      <div className="edition">
        <span className="edition-tag">{mode === "current" ? "Current" : "Replay"}</span>
        <span>{mode === "current" ? "Dated research snapshot · on-demand market data" : "Historical offline replay"}
          {desk && evidenceDate && <> · {mode === "current" ? "Desk facts through" : "Evidence through"} <strong>{dateLabel(evidenceDate)}</strong>
            {mode === "replay" && !desk.history.length && <> · The first re-run advances the evidence cutoff to {dateLabel(desk.reviewDate)}.</>}</>}</span>
      </div>
      {olderDesk && <p className="notice">This desk is pinned to {dateLabel(desk.reviewDate)} (India time).
        {" "}<button className="text-link" disabled={pending} onClick={startFresh}>Start a fresh current run for today</button></p>}
      <p className="risk-note"><strong>Paper only.</strong> Educational simulation. Losses are possible. No trading or investment advice.
        {desk?.portfolioEdition && <>{" · "}<a href="#research-title">Research</a>
          {desk.portfolio && <>{" · "}<a href="#portfolio-detail">Paper portfolio</a></>}
          {desk.financials && <>{" · "}<a href="#financials">Financial statement</a></>}</>}</p>
      {storageError && <p className="error-msg" role="alert">{storageError}</p>}
      {!desk ? <div className="load-card" aria-live="polite">
        <h2>{pending ? "Opening research desk…" : "Desk unavailable"}</h2>
        {error && <><p>{error}</p><button className="primary" onClick={() => void openMode(mode)}>Try again <Arrow /></button></>}
      </div> : <>
        <div className="lead-grid">
          <DecisionBrief desk={desk} onRead={setRecord} />
          <FeedForm key={mode} desk={desk} reviewing={pending} researchBusy={researchBusy} error={error} onSubmit={rerun} />
        </div>
        <div role="status" className={notice ? "notice" : "sr-only"}>{notice}
          {notice.startsWith("Review complete") && <a href="#audit-title">{desk.history.at(-1)?.status} · See reason ↓</a>}
        </div>
        {mode === "current" && !desk.portfolioEdition && <p className="notice">This previous checkpoint uses the original paper allocation fixture.
          {" "}<button className="text-link" disabled={pending} onClick={startFresh}>Open a fresh current snapshot</button></p>}
        {mode === "current" && (desk.runId && desk.openedAt
          ? <AutonomousResearch key={desk.runId} runId={desk.runId} openedAt={desk.openedAt}
              deskHash={desk.current.hash} deskToken={desk.token} reviewDate={desk.reviewDate} forecast={desk.card}
               saved={reportSlot} deskBusy={pending} setResearchBusy={setResearchBusy} archived={!desk.portfolioEdition} />
           : <p className="notice">This saved desk predates signed research reports.
               {" "}<button className="text-link" disabled={pending} onClick={startFresh}>Open a fresh current desk</button></p>)}
        {mode === "current" && desk.portfolioEdition && <>
           {desk.portfolio ? <PortfolioDetail book={desk.portfolio} observed={desk.observedStress} /> : <p className="notice">No verified portfolio book was available at this cutoff.</p>}
          {desk.financials ? <FinancialDetail data={desk.financials} /> : <p className="notice">No verified financial statement receipt is pinned to this run.</p>}
        </>}
        {desk.card && mode === "current" && <div id="priced-forecast">
          <ForecastDetail forecast={desk.card} versions={desk.versions ?? []} />
          {desk.sensitivity?.forecastReceiptId === desk.card.id && <SensitivityDetail report={desk.sensitivity} />}
        </div>}
        <div className="record-grid">
          <Comparison desk={desk} />
          <AuditTrail desk={desk} onRead={setRecord} />
        </div>
        <section className="section-card sources" aria-labelledby="sources-title">
          <div className="section-heading"><div className="eyebrow">Primary documents</div>
            <h2 id="sources-title">Evidence register <span className="count">{desk.evidence.length}</span></h2>
            <p>Source passages available by {dateLabel(evidenceDate ?? desk.current.asOf)}. Select a document to inspect the evidence.</p></div>
          {desk.evidence.map((e, i) => <button className="source-row" key={e.id} onClick={() => setRecord(e)}>
            <span className="doc-index">{String(i + 1).padStart(2, "0")}</span>
            <span className="doc-text"><span className="issuer">{e.issuer} · {dateLabel(e.published)}</span>
              <strong>{e.title}</strong><span className="locator">{e.locator}</span></span>
            <span className="doc-action">Read passage <Arrow /></span>
          </button>)}
        </section>
        <div className="desk-footer"><span>Crosscheck <span>/</span> Paper research desk</span>
          <button className="text-link" disabled={pending} onClick={startFresh}>Start fresh {mode === "replay" ? "replay" : "snapshot"}</button>
        </div>
      </>}
    </main>
    <EvidenceDrawer record={record} onClose={() => setRecord(null)} />
  </>;
}
