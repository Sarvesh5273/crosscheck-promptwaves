"use client";

import { useState, type FormEvent } from "react";
import { fictionalNames, runScenario, scenarioPolicy as limits, shockTargets,
  type ScenarioRequest, type ScenarioShock, type ScenarioStep } from "../src/lib/scenario-lab.ts";
import "./risk-lab.css";

const initialWeights = fictionalNames.map(p => ({ id: p.id, weightPct: p.initialPct }));
const amount = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 2 });
const money = (paise: number) => `${paise < 0 ? "−" : ""}₹${amount.format(Math.abs(paise) / 100)}`;
const signed = (paise: number) => `${paise > 0 ? "+" : ""}${money(paise)}`;
const pct = (ratio: number) => percent.format(ratio);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function bookComparison(managed: number, other: number) {
  const gap = managed - other;
  if (!gap) return "Both books had the same change in value.";
  const difference = money(Math.abs(gap));
  if (managed <= 0 && other <= 0) return `The managed book lost ${difference} ${gap > 0 ? "less" : "more"} on this step.`;
  if (managed >= 0 && other >= 0) return `The managed book gained ${difference} ${gap > 0 ? "more" : "less"} on this step.`;
  return `The managed book changed by ${signed(managed)}; the uncapped book changed by ${signed(other)}.`;
}

function BookSummary({ title, book }: { title: string; book: ScenarioStep["managed"] }) {
  const equity = book.nav - book.cash;
  const closeWeight = book.nav ? equity / book.nav : 0;
  const openWeight = book.openingNav ? (book.openingNav - book.cash) / book.openingNav : 0;
  return <article className="rl-book">
    <h4>{title}</h4>
    <div className="rl-value">{money(book.nav)}</div>
    <p>Portfolio value <span>· {signed(book.change)} this step</span></p>
    <div className="rl-bar" aria-hidden="true"><i style={{ width: pct(closeWeight) }} /></div>
    <dl>
      <dt>Invested before move</dt><dd>{pct(openWeight)}</dd>
      <dt>Equities after move</dt><dd>{money(equity)} · {pct(closeWeight)}</dd>
      <dt>Cash</dt><dd>{money(book.cash)}</dd>
      <dt>Peak value</dt><dd>{money(book.peak)}</dd>
      <dt>Drawdown from peak</dt><dd>{pct(book.drawdown)}</dd>
    </dl>
  </article>;
}

function Positions({ step }: { step: ScenarioStep }) {
  const { managed, baseline } = step;
  return <div className="rl-scroll" role="region" aria-label="Position contributions, scroll horizontally if needed" tabIndex={0}>
    <table>
      <caption>{step.shock ? "Position contributions to this step" : "Positions before the first shock"}</caption>
      <thead><tr><th scope="col">Fictional issuer</th><th scope="col">Uncapped open</th><th scope="col">Managed open</th>
        <th scope="col">Managed amount withheld¹</th><th scope="col">Uncapped change</th><th scope="col">Managed change</th></tr></thead>
      <tbody>{fictionalNames.map((p, i) => <tr key={p.id}>
        <th scope="row">{p.name}<small>{p.sector}</small></th>
        <td>{money(baseline.open[i])}</td><td>{money(managed.open[i])}</td>
        <td>{money(managed.funded[i] - managed.open[i])}<small>{managed.reasons[i].join(" + ")}</small></td>
        <td>{signed(baseline.contribution[i])}</td><td>{signed(managed.contribution[i])}</td>
      </tr>)}
        <tr><th scope="row">Cash</th><td>{money(baseline.cash)}</td><td>{money(managed.cash)}</td><td>—</td>
          <td>{money(0)}</td><td>{money(0)}</td></tr>
      </tbody>
      <tfoot><tr><th scope="row">Total</th><td>{money(baseline.openingNav)}</td><td>{money(managed.openingNav)}</td>
        <td>{money(sum(managed.funded) - sum(managed.open))}</td>
        <td>{signed(baseline.change)}</td><td>{signed(managed.change)}</td></tr></tfoot>
    </table>
  </div>;
}

export default function RiskLab() {
  const [weights, setWeights] = useState<ScenarioRequest[]>(initialWeights);
  const [draft, setDraft] = useState(() => initialWeights.map(p => String(p.weightPct)));
  const [target, setTarget] = useState("sector:Banking");
  const [move, setMove] = useState("-30");
  const [steps, setSteps] = useState(() => runScenario(initialWeights));
  const [error, setError] = useState("");
  const step = steps.at(-1)!;
  const count = steps.length - 1;
  const { managed, baseline } = step;
  const gap = managed.nav - baseline.nav;
  const dirty = draft.some((value, i) => value.trim() === "" || Number(value) !== weights[i].weightPct);
  const requested = weights.reduce((n, p) => n + Math.round(p.weightPct * 100), 0) / 100;
  const withheld = sum(managed.funded) - sum(managed.open);
  const capText = `${pct(limits.nameCap)} per issuer, ${pct(limits.sectorCap)} per sector and ${pct(limits.normalGrossCap)} in equities overall`;

  function applyWeights(event: FormEvent) {
    event.preventDefault();
    const next = fictionalNames.map((p, i) => ({ id: p.id, weightPct: draft[i].trim() ? Number(draft[i]) : NaN }));
    try {
      const startingBook = runScenario(next);
      setWeights(next);
      setSteps(startingBook);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check your requested weights.");
    }
  }
  function applyShock(event: FormEvent) {
    event.preventDefault();
    const shock: ScenarioShock = { target, changePct: move.trim() ? Number(move) : NaN };
    try {
      const path = steps.flatMap(s => s.shock ? [s.shock] : []);
      setSteps(runScenario(weights, [...path, shock]));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the shock and try again.");
    }
  }

  return <section className="risk-lab" id="risk-lab" aria-labelledby="risk-lab-heading">
    <header className="rl-header">
      <p className="rl-kicker">What-if experiment · fictional holdings</p>
      <h2 id="risk-lab-heading">Portfolio risk lab</h2>
      <p>Start two books with {money(limits.capital * 100)} each. Give them the same requests and price moves
        to see how much difference the limits make. Your inputs are separate from historical evidence and performance.</p>
    </header>

    <details className="rl-weights"><summary>Edit requested weights <span>{amount.format(requested)}% requested</span></summary>
      <form onSubmit={applyWeights}>
        <p>Each percentage requests a share of starting capital. Requests above 100% in total are funded proportionally
          in both books; requests below 100% leave the rest in cash.</p>
        <div className="rl-input-grid">{fictionalNames.map((p, i) => <label key={p.id}>
          {p.name} (%)<input type="number" min="0" max="100" step="0.01" required value={draft[i]}
            onChange={e => { const value = e.target.value; setDraft(old => old.map((v, j) => j === i ? value : v)); }} />
          <small>{p.sector}</small>
        </label>)}</div>
        <button className="rl-secondary" type="submit" disabled={!dirty}>{count ? "Apply weights & restart path" : "Apply requested weights"}</button>
      </form>
    </details>

    <div className="rl-shocks">
      <h3>Choose the next shock</h3>
      <p>Only the selected equities move. Negative values model a fall; positive values model a rebound.
        Each step starts from the last portfolio value.</p>
      <form onSubmit={applyShock}>
        <label>Shock target<select value={target} onChange={e => setTarget(e.target.value)}>
          {shockTargets.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select></label>
        <label>Price change (%)<input type="number" min="-100" max="100" step="0.01" required value={move}
          onChange={e => setMove(e.target.value)} /></label>
        <button type="submit" className="rl-primary" disabled={dirty}>Apply shock</button>
        <button type="button" className="rl-secondary" disabled={!count} onClick={() => {
          setSteps(old => old.length > 1 ? old.slice(0, -1) : old);
          setError("");
        }}>Undo last shock</button>
      </form>
      {dirty && <p>Apply your edited weights to start a new path, or restore the previous inputs to continue this one.</p>}
      {error && <p role="alert">{error}</p>}
    </div>

    <div className="rl-results">
      <p className="rl-kicker">Same path · step {count}</p>
      <h3>{step.label}</h3>
      <div className="rl-comparison">
        <BookSummary title="Managed · policy limits" book={managed} />
        <BookSummary title="Uncapped · funded requests" book={baseline} />
      </div>
      <div className="rl-report" role="status" aria-atomic="true">
        <strong>{count ? `Step ${count}: ${step.label}. ${bookComparison(managed.change, baseline.change)}` :
          `Both books start at ${money(managed.nav)}. The managed book holds ${money(withheld)} of funded requests back in cash.`}</strong>
        {count > 0 && <p>{gap ? `Across your path, the managed book is worth ${money(Math.abs(gap))} ${gap > 0 ? "more" : "less"} than the uncapped book.` :
          "Across your path, the two books are worth exactly the same."} At this step’s open the limits held back {money(withheld)}.</p>}
        <p>{managed.locked
          ? `${managed.lockedAtOpen ? "Lock stays on" : "Drawdown lock triggered"} at ${pct(managed.drawdown)} below peak. Before the next shock, no position can be increased and total equity is capped at ${pct(limits.lockedGrossCap)}.`
          : `${managed.lockedAtOpen ? "Lock released" : "Lock off"} at ${pct(managed.drawdown)} below peak. Normal allocation limits apply before the next shock.`}</p>
      </div>
      <Positions step={step} />
      <p className="rl-note">¹ Funded request minus actual allocation, measured on the managed book’s own opening value.
        A position’s closing value is its opening value plus its change.</p>
    </div>

    {count > 0 && <details className="rl-ledger"><summary>Shock path <span>{count} {count === 1 ? "step" : "steps"}</span></summary>
      <div className="rl-scroll" role="region" aria-label="Sequential shock path, scroll horizontally if needed" tabIndex={0}>
        <table><caption>Portfolio values after each move</caption>
          <thead><tr><th scope="col">Step</th><th scope="col">Price move</th><th scope="col">Managed value</th>
            <th scope="col">Uncapped value</th><th scope="col">Managed drawdown</th><th scope="col">Next step</th></tr></thead>
          <tbody>{steps.map((s, i) => <tr key={i}><th scope="row">{i}</th><td>{s.label}</td><td>{money(s.managed.nav)}</td>
            <td>{money(s.baseline.nav)}</td><td>{pct(s.managed.drawdown)}</td><td>{s.managed.locked ? "Locked" : "Normal limits"}</td></tr>)}</tbody>
        </table>
      </div>
    </details>}
    <details className="rl-method"><summary>Allocation and drawdown rules</summary>
      <p>Before every shock each book reapplies the funded requests to its own current value. The managed book then limits
        exposure to {capText}. Sector and total limits scale affected positions proportionally. Unused capital stays in cash.</p>
      <p>Drawdown is the drop from the highest closing value, including the starting capital. A drop of {pct(limits.lockAt)} or more
        locks the <em>following</em> allocation: no buys and at most {pct(limits.lockedGrossCap)} in equities. The lock releases
        after a close within {pct(limits.releaseAt)} of peak. Holdings may drift beyond an opening limit during a shock.</p>
      <p>These are fictional rupee exposures, marked to the nearest paisa without fees, interest or share-lot restrictions.
        Percentages are rounded for display; the lock uses exact marked values.
        A name that falls 100% stays written off; its future allocation remains in cash in both books.
        Less exposure can mean smaller losses or smaller gains. The limits do not guarantee protection.</p>
    </details>
  </section>;
}
