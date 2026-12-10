import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { CitationList, displayDate, sourceLink } from "./public-workspace-types";
import type { Desk, Entry, Inspect, ShockInput } from "./public-workspace-types";

const byteLimit = 32 * 1024;
const inputLimit = `${byteLimit / 1024} KiB`;
const binaryControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function validateText(text: string) {
  if (!text.trim()) return "Enter a claim, choose a text file, or provide an official source URL.";
  if (new TextEncoder().encode(text).byteLength > byteLimit) return `The submission exceeds ${inputLimit} of UTF-8 text.`;
  if (binaryControls.test(text)) return "The submission contains binary control characters. Choose a UTF-8 text or HTML document.";
  return null;
}

export function ShockForm({ desk, busy, submit }: {
  desk: Desk; busy: boolean; submit: (input: ShockInput) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [format, setFormat] = useState<"text" | "html">("text");
  const [url, setUrl] = useState("");
  const exampleSource = useRef(false);
  function clearExampleSource() {
    if (exampleSource.current) setUrl("");
    exampleSource.current = false;
  }
  const [scenario, setScenario] = useState(false);
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const receipt = useRef<HTMLDivElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const expenses = desk.facts.filter(f => f.metric === "total-expenses" && f.months === 3 && typeof f.value === "number" &&
    f.unit.toLowerCase() === "inr crore" && ["group", "consolidated"].includes(f.scope.toLowerCase()) && !f.withdraws &&
    !desk.facts.some(other => other.supersedes === f.id || other.withdraws === f.id))
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const example = expenses.find(f => !desk.acceptedIds.includes(f.id)) ?? expenses[0] ?? desk.facts.find(f => f.kind === "filing");
  const exampleText = example?.metric === "total-expenses" && expenses.includes(example) ?
    `For the quarter ended ${example.periodEnd}, ${example.entity} reported ${example.scope} total expenses of INR ${example.value} crore.` : example?.statement;

  async function readFile(file?: File) {
    if (!file) return;
    clearExampleSource();
    setError(""); setSubmitted(false); setReading(true); setFileName(""); setText("");
    try {
      if (file.size > byteLimit) throw Error(`The selected file is over ${inputLimit}. Choose a smaller document.`);
      const mime = file.type.toLowerCase().split(";")[0];
      if (mime ? !["text/plain", "text/html"].includes(mime) : !/\.(txt|html?)$/i.test(file.name)) {
        throw Error("Choose a plain-text (.txt) or HTML (.html, .htm) file.");
      }
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw Error("This file could not be read as UTF-8."); }
      const issue = validateText(content);
      if (issue) throw Error(issue);
      setText(content); setFormat(mime === "text/html" || /\.html?$/i.test(file.name) ? "html" : "text");
      setFileName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the selected file.");
      if (fileInput.current) fileInput.current.value = "";
    } finally { setReading(false); }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const sourceOnly = !text.trim() && !!url.trim();
    const issue = sourceOnly ? null : validateText(text);
    if (issue) { setError(issue); return; }
    if (url.trim() && !sourceLink(url.trim())) { setError("Enter a full HTTP or HTTPS source URL without embedded credentials."); return; }
    if (sourceOnly && !sourceLink(url.trim())?.startsWith("https:")) { setError("Provide a full HTTPS URL for a source-only review."); return; }
    if (sourceOnly && scenario) { setError("Enter a scenario assumption, or clear Hypothetical scenario to review this document."); return; }
    setError(""); setSubmitted(false);
    if (await submit({ text, format: sourceOnly ? "text" : format, sourceUrl: url.trim() || undefined, hypothetical: scenario })) {
      setSubmitted(true);
      requestAnimationFrame(() => receipt.current?.focus());
    }
  }

  return <section className="pw-panel" aria-labelledby="pw-shock-form-title">
    <p className="pw-kicker">Market Shock / Intake</p><h2 id="pw-shock-form-title">Submit a claim</h2>
    <p className="pw-muted">Submit public material only: paste a claim, upload a document, or give the desk a full HTTPS URL to an official publication. A URL alone requests a source review.</p>
    <form className="pw-form" onSubmit={onSubmit}><fieldset disabled={busy || reading}>
       {example && exampleText && <button className="pw-inline" type="button" onClick={() => {
         exampleSource.current = true;
        setText(exampleText); setUrl(sourceLink(example.url) ?? ""); setFormat("text"); setScenario(false);
        setFileName(""); setSubmitted(false); setError(""); if (fileInput.current) fileInput.current.value = "";
      }}>Use a claim from this edition <span aria-hidden="true">↙</span></button>}
      <label>Claim or document text<textarea rows={6} value={text} onChange={e => {
        clearExampleSource();
        setText(e.target.value); setError(""); setSubmitted(false); setFileName(""); if (fileInput.current) fileInput.current.value = "";
      }} placeholder="Paste a claim or an official document URL…" /></label>
      <div className="pw-form-row"><label>Load a UTF-8 file<input type="file" ref={fileInput}
        accept=".txt,.htm,.html,text/plain,text/html" onChange={e => void readFile(e.target.files?.[0])} /></label>
        <label>Input format<select value={format} onChange={e => setFormat(e.target.value === "html" ? "html" : "text")}>
          <option value="text">Plain text</option><option value="html">HTML source</option>
        </select></label></div>
      <p className="pw-footnote">{reading ? "Reading file… " : fileName ? `Loaded ${fileName}. ` : ""}Maximum {inputLimit}. HTML is handled as untrusted text.
        {" "}Bounded claim excerpts remain in the signed session. The council receives eligible source facts only; pasted and uploaded documents are never sent to it.</p>
      <label>Source URL <span className="pw-optional">optional</span><input type="url" maxLength={640} value={url} onChange={e => { exampleSource.current = false; setUrl(e.target.value); }}
        placeholder="https://…" /></label>
      <label className="pw-check"><input type="checkbox" checked={scenario} onChange={e => setScenario(e.target.checked)} />
        <span><strong>Hypothetical scenario</strong><small>Test an assumption separately from reported facts.</small></span></label>
      {error && <p className="pw-error" role="alert">{error}</p>}
      <button className="pw-action" type="submit">{busy ? "Processing…" : "Check Market Shock"} <span aria-hidden="true">→</span></button>
    </fieldset></form>
    {submitted && <div tabIndex={-1} className="pw-success" ref={receipt} role="status">Check recorded. <a href="#shock-results">Read the decision and changes ↓</a></div>}
  </section>;
}

function HistoryEntry({ entry, desk, inspect }: { entry: Entry; desk: Desk; inspect: Inspect }) {
  return <article className="pw-entry">
    <header><p className="pw-kicker"><time dateTime={entry.at}>{displayDate(entry.at)}</time> · Decision record</p>
      {entry.assessment && <h3>{entry.assessment}</h3>}</header>
    {entry.sourceCheck && <p className="pw-footnote"><strong>Source check:</strong> {entry.sourceCheck.message}</p>}
    {entry.claims.map((claim, i) => {
      const sources = desk.facts.filter(f => (claim.citationIds ?? claim.factIds).includes(f.id));
      const supported = ["supported", "duplicate"].includes(claim.status);
      return <div className="pw-claim" key={i}>
        <span className="pw-tag" data-disposition={claim.status}>{claim.status === "duplicate" ? "Supported · already admitted" : claim.status}</span>
        <p className="pw-claim-text">{desk.mode === "current" || (supported && sources.length > 0) ? claim.text :
          `Submitted claim ${i + 1} · not established by this replay’s evidence`}</p>
        <p>{claim.reason}</p><CitationList facts={sources} inspect={inspect} />
      </div>;
    })}
    <div className="pw-diff"><div><h3>Before</h3><p>{entry.before}</p></div><div><h3>After</h3><p>{entry.after}</p></div></div>
    <CitationList facts={desk.facts.filter(f => entry.factIds?.includes(f.id))} inspect={inspect} label="Decision sources" />
    {entry.changes.map((change, i) => <details className="pw-fold" key={i}>
      <summary>{change.label} · {change.before === change.after ? "unchanged" : "changed"}</summary>
      <div className="pw-change"><p><strong>Before:</strong> {change.before}</p><p><strong>After:</strong> {change.after}</p><p>{change.reason}</p>
        <CitationList facts={desk.facts.filter(f => change.factIds?.includes(f.id))} inspect={inspect} /></div>
    </details>)}
    <details className="pw-fold"><summary>Decision receipts</summary>
      <p className="pw-receipt">Receipt · <code>{entry.receiptId}</code></p>
      {entry.parentReceiptId && <p className="pw-receipt">Parent receipt · <code>{entry.parentReceiptId}</code></p>}</details>
  </article>;
}

export function DecisionHistory({ desk, inspect }: { desk: Desk; inspect: Inspect }) {
  const newestFirst = [...desk.history].reverse().sort((a, b) => b.at.localeCompare(a.at));
  return <section className="pw-panel" id="shock-results" tabIndex={-1} aria-labelledby="pw-changes-title">
    <p className="pw-kicker">Audit trail / This session</p><h2 id="pw-changes-title">Decision history</h2>
    {!newestFirst.length && <p className="pw-empty">No decisions recorded yet. Submit a claim to see its disposition and the research view before and after the check.</p>}
    {newestFirst.map((entry, i) => i === 0 ? <HistoryEntry key={entry.receiptId} entry={entry} desk={desk} inspect={inspect} /> :
      <details className="pw-fold" key={entry.receiptId}><summary>{displayDate(entry.at)} · Earlier decision</summary>
        <HistoryEntry entry={entry} desk={desk} inspect={inspect} /></details>)}
  </section>;
}
