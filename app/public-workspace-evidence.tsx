import { useEffect, useRef, useState } from "react";
import { reconcileProfitChange } from "../src/lib/profit-bridge.ts";
import { amount, displayDate, displayInstant, sourceLink } from "./public-workspace-types";
import type { Inspect, PublicFact } from "./public-workspace-types";

export function SourceReader({ fact, close }: { fact: PublicFact; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => trigger?.focus({ preventScroll: true });
  }, []);
  const link = sourceLink(fact.url);
  return <dialog ref={ref} className="pw-reader" aria-labelledby="pw-reader-title" onClose={close}
    onClick={e => { if (e.target === e.currentTarget) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) ref.current?.close();
    } }}>
    <header><span className="pw-kicker">Evidence Library / Source reader</span>
      <button className="pw-soft" type="button" onClick={() => ref.current?.close()}>Close <span aria-hidden="true">×</span></button></header>
    <p className="pw-kicker">{fact.entity} · {fact.kind}</p>
    <h2 id="pw-reader-title">{fact.label}</h2>
    <p className="pw-reader-statement">{fact.statement}</p>
    <h3>Source passage</h3>
    <blockquote>{fact.passage || "No excerpt supplied."}</blockquote>
    <dl className="pw-provenance">
      <dt>{fact.availabilityBasis === "retrieval" ? "Retrieved (not first publication)" : "Published"}</dt>
      <dd><time dateTime={fact.publishedAt}>{displayInstant(fact.publishedAt)}</time></dd>
      <dt>Locator</dt><dd>{fact.locator}</dd>
      <dt>Source ID</dt><dd>{fact.sourceId}</dd>
      <dt>Fact ID</dt><dd>{fact.id}</dd>
      {fact.supersedes && <><dt>Supersedes</dt><dd>{fact.supersedes}</dd></>}
      {fact.withdraws && <><dt>Withdraws</dt><dd>{fact.withdraws}</dd></>}
      <dt>Reporting period</dt><dd>{fact.months ? `${fact.months} months · ` : ""}{displayDate(fact.periodEnd)}</dd>
      <dt>Scope / basis</dt><dd>{[fact.scope, fact.basis].filter(Boolean).join(" · ")}</dd>
      <dt>Unit</dt><dd>{fact.unit}</dd>
    </dl>
    {link && <a href={link} target="_blank" rel="noopener noreferrer" className="pw-primary">Open original source<span className="sr-only"> (new tab)</span><span aria-hidden="true">↗</span></a>}
    <details className="pw-fold"><summary>Source fingerprint</summary><code>{fact.digest}</code></details>
  </dialog>;
}

export function EvidenceLibrary({ facts, activeIds, inspect }: { facts: PublicFact[]; activeIds: string[]; inspect: Inspect }) {
  const [query, setQuery] = useState("");
  const filter = query.trim().toLocaleLowerCase();
  const visible = facts.filter(f => [f.label, f.statement, f.sourceId, f.id, f.entity, f.periodEnd, f.metric]
    .join(" ").toLocaleLowerCase().includes(filter));
  const superseded = new Set(facts.map(f => f.supersedes));
  const withdrawn = new Set(facts.map(f => f.withdraws));
  function status(fact: PublicFact) {
    if (withdrawn.has(fact.id)) return "Withdrawn record";
    if (superseded.has(fact.id)) return "Superseded record";
    return activeIds.includes(fact.id) ? "Admitted to desk" : "Library record";
  }
  return <section className="pw-panel" aria-labelledby="pw-ledger-title">
    <div className="pw-panel-head">
      <div><p className="pw-kicker">Source index</p><h2 id="pw-ledger-title">The evidence ledger</h2></div>
      <label className="pw-search">Find evidence<input type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="Metric, filing or period" /></label>
    </div>
    <p className="pw-muted" role="status">{visible.length} of {facts.length} records in this edition</p>
    <ul className="pw-source-list">
      {visible.map(fact => <li key={fact.id}><button type="button" onClick={() => inspect(fact)}>
        <span className="pw-source-mark" aria-hidden="true">§</span>
        <span><span className="pw-kicker">{fact.entity} · {displayDate(fact.publishedAt)} · {status(fact)}</span>
          <strong>{fact.label}</strong><span className="pw-statement">{fact.statement}</span></span>
        <span className="pw-open-mark" aria-hidden="true">↗</span>
      </button></li>)}
    </ul>
    {!visible.length && <p className="pw-empty">{facts.length ? "No matching records. Try another metric or period." : "No source records were returned for this edition."}</p>}
  </section>;
}

type AmountFact = PublicFact & { value: number };
const components = [
  { metric: "operating-revenue", label: "Operating revenue", sign: 1 },
  { metric: "other-income", label: "Other income", sign: 1 },
  { metric: "total-expenses", label: "Total expenses", sign: -1 },
  { metric: "net-tax", label: "Net tax", sign: -1 },
  { metric: "net-profit", label: "Group profit", sign: 1 },
] as const;
type BridgeRow = { label: string; metric: string; current: AmountFact; prior: AmountFact; contribution: number; start: number; end: number };
type Bridge = { anchor: AmountFact; rows: BridgeRow[]; issue?: string };

function bridges(facts: PublicFact[]): Bridge[] {
  const amounts = facts.filter((f): f is AmountFact => typeof f.value === "number" && Number.isFinite(f.value) &&
    !!f.locator && !!f.passage && !!f.digest && !!sourceLink(f.url) && (f.kind === "filing" || f.kind === "calculation"))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  const result: Bridge[] = [];
  for (const anchor of amounts.filter(f => f.metric === "net-profit" && f.months && /^\d{4}-\d{2}-\d{2}$/.test(f.periodEnd))) {
    const priorEnd = `${Number(anchor.periodEnd.slice(0, 4)) - 1}${anchor.periodEnd.slice(4)}`;
    const same = amounts.filter(f => f.entity === anchor.entity && f.months === anchor.months && f.unit === anchor.unit &&
      f.scope === anchor.scope && f.basis === anchor.basis);
    function cell(metric: string, period: string) {
      const matches = same.filter(f => f.metric === metric && f.periodEnd === period);
      return matches.length && matches.every(f => f.value === matches[0].value) ? matches[0] : null;
    }
    if (cell("net-profit", anchor.periodEnd)?.id !== anchor.id) continue;
    if (!cell("net-profit", priorEnd)) continue;
    const rows: BridgeRow[] = [];
    let subtotal = 0;
    for (const { label, metric, sign } of components) {
      const current = cell(metric, anchor.periodEnd), prior = cell(metric, priorEnd);
      if (!current || !prior) break;
      const contribution = (current.value - prior.value) * sign;
      const start = metric === "net-profit" ? 0 : subtotal;
      rows.push({ label, metric, current, prior, contribution, start, end: start + contribution });
      if (metric !== "net-profit") subtotal += contribution;
    }
    if (rows.length !== components.length) {
      result.push({ anchor, rows: [], issue: "At least one component is missing or has conflicting source values for these two periods." });
      continue;
    }
    try {
      const [revenue, otherIncome, expenses, tax, profit] = rows;
      reconcileProfitChange(revenue.contribution, otherIncome.contribution, -expenses.contribution, -tax.contribution, profit.contribution);
      result.push({ anchor, rows });
    } catch {
      result.push({ anchor, rows: [], issue: "The signed source changes do not reconcile to reported group profit for these periods." });
    }
  }
  return result.sort((a, b) => b.anchor.periodEnd.localeCompare(a.anchor.periodEnd) || (a.anchor.months ?? 0) - (b.anchor.months ?? 0));
}

export function EarningsBridge({ facts, inspect }: { facts: PublicFact[]; inspect: Inspect }) {
  const options = bridges(facts);
  const [period, setPeriod] = useState("");
  const bridge = options.find(b => b.anchor.id === period) ?? options[0];
  const anchor = bridge?.anchor;
  const unit = anchor?.unit === "INR crore" ? "₹ crore" : anchor?.unit ?? "";
  return <section className="pw-panel pw-bridge" aria-labelledby="pw-bridge-title">
    <div className="pw-panel-head">
      <div><p className="pw-kicker">Financials / Reconciliation</p><h2 id="pw-bridge-title">Earnings bridge</h2></div>
      {options.length > 1 && <label className="pw-select-label">Period
        <select value={anchor?.id} onChange={e => setPeriod(e.target.value)}>
          {options.map(b => <option key={b.anchor.id} value={b.anchor.id}>{b.anchor.months} months to {displayDate(b.anchor.periodEnd)}</option>)}
        </select></label>}
    </div>
    {anchor && <p className="pw-muted">Year-on-year group profit · {anchor.months} months ended {displayDate(anchor.periodEnd)}</p>}
    {bridge && bridge.rows.length > 0 ? <BridgeChart rows={bridge.rows} unit={unit} inspect={inspect} /> : <>
      <p className="pw-empty">Bridge unavailable. {bridge?.issue ??
        "Both periods need comparable source cells for operating revenue, other income, total expenses, net tax and group profit."}</p>
      <a className="pw-inline" href="#evidence">Inspect the available evidence →</a></>}
  </section>;
}

function BridgeChart({ rows, unit, inspect }: { rows: BridgeRow[]; unit: string; inspect: Inspect }) {
  const endpoints = rows.flatMap(row => [row.start, row.end]);
  const min = Math.min(0, ...endpoints), max = Math.max(0, ...endpoints);
  const span = max - min || 1;
  const point = (value: number) => `${(value - min) * 100 / span}%`;
  const signed = (n: number) => `${n < 0 ? "−" : n > 0 ? "+" : ""}${amount(Math.abs(n))}`;
  const calculation = [amount(rows[0].contribution), ...rows.slice(1, -1).map(row =>
    `${row.contribution < 0 ? "−" : "+"} ${amount(Math.abs(row.contribution))}`)].join(" ");
  return <>
    <figure className="pw-waterfall">
      <figcaption className="pw-water-caption"><strong>Running change in group profit</strong><span>{unit}</span></figcaption>
      <div className="pw-water-scale" aria-hidden="true"><div><span>{amount(min)}</span>{max !== min && <span>{amount(max)}</span>}</div></div>
      {rows.map((row, index) => {
        const total = row.metric === "net-profit";
        return <div className={`pw-water-row${total ? " is-total" : ""}`} key={row.metric}>
          <button className="pw-water-label" type="button" onClick={() => inspect(row.current)}
            aria-label={`Inspect ${row.label} for ${displayDate(row.current.periodEnd)}`}>{row.label}{total ? " change" : ""} <span aria-hidden="true">↗</span></button>
          <div className="pw-water-track" aria-hidden="true">
            <span className="pw-water-zero" style={{ left: point(0) }} />
            {index > 0 && <span className="pw-water-connector incoming" style={{ left: point(total ? row.end : row.start) }} />}
            {!total && <span className="pw-water-connector" style={{ left: point(row.end) }} />}
            <span className={`pw-water-bar ${total ? "net" : row.contribution < 0 ? "expense" : ""}`} style={{
              left: point(Math.min(row.start, row.end)), width: `${Math.abs(row.end - row.start) * 100 / span}%`,
            }} />
          </div>
          <strong className="pw-water-value">{signed(row.contribution)}</strong>
        </div>;
      })}
    </figure>
    <p className="pw-footnote">Each line starts where the previous line ended. The last bar shows the total change from zero. Net tax includes current tax and signed deferred tax.</p>
    <details className="pw-fold"><summary>Check the accounting and both source cells</summary>
      <p>{calculation} = {amount(rows[4].contribution)} {unit}.</p>
      {rows.map(r => <div className="pw-bridge-proof" key={r.metric}><strong>{r.label}</strong>
        <div>{[r.prior, r.current].map(f => <button type="button" className="pw-inline" key={f.id} onClick={() => inspect(f)}
          aria-label={`Inspect ${r.label}, ${displayDate(f.periodEnd)}: ${amount(f.value)} ${unit}`}>
          {displayDate(f.periodEnd)}: {amount(f.value)} ↗</button>)}</div></div>)}
    </details>
  </>;
}
