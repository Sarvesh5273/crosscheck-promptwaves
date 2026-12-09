import type { PortfolioBook } from "../src/lib/portfolio";
import type { ObservedStress } from "../src/lib/observed-stress";

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const fraction = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 2 });
const pct = (n: number | null) => n === null ? "Not estimated" : fraction.format(n);

function Holdings({ book }: { book: PortfolioBook }) {
  return <>
    <div className="filing-scroll" role="region" aria-label="Paper holdings and targets" tabIndex={0}>
      <table className="filing-table" style={{ minWidth: 800 }}>
        <caption>From prior close to next order · weights as a share of NAV</caption>
        <thead><tr><th scope="col">Company</th><th scope="col">Prior close</th><th scope="col">Target for open</th>
          <th scope="col">Filled at open</th><th scope="col">Current close</th><th scope="col">Shares held</th>
          <th scope="col">Current P(higher)</th><th scope="col">Requested next</th><th scope="col">Queued target</th></tr></thead>
        <tbody>{book.positions.map(p => <tr key={p.symbol}>
          <th scope="row">{p.symbol}</th><td>{pct(p.priorWeight)}</td><td>{pct(p.targetWeight)}</td>
          <td>{pct(p.openWeight)}</td><td>{pct(p.weight)}</td><td>{p.shares}</td>
          <td>{pct(p.signal.p)}</td><td>{pct(p.requestedWeight)}</td><td>{pct(p.nextTargetWeight)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="record-detail"><p>Prior-close signals set maximum orders for the following open.
      Whole shares, funding, fees and opening prices determine the fill; closing prices determine the current weights.
      Queued targets have not traded. P(higher) estimates whether the close will be strictly higher in {book.policy.horizonSessions} exchange sessions.
      The portfolio uses its own price windows, separate from the issued Infosys forecast.</p></div>
    <details className="fold"><summary>Company observations, signals, allocation changes &amp; sources</summary>
      {book.positions.map(p => {
        const source = book.sources.find(s => s.id === p.sourceId);
        const change = p.lastShareChange;
        return <article className="record-detail" key={p.symbol}>
          <h3>{p.name} · {p.symbol} · {p.sector}</h3><p>{p.explanation}</p>
          <dl className="fields">
            <dt>Marked holding</dt><dd>{p.shares} shares · {inr.format(p.value)} · {pct(p.weight)} of NAV.
              {" "}Close minus target: {(p.drift * 100).toFixed(2)} percentage points.</dd>
            <dt>Prior signal · {p.targetSignalDate}</dt><dd>P(higher) {pct(p.targetProbability)} · prior shares {p.priorShares}
              {" · maximum shares for the open "}{p.precommittedMaxShares}</dd>
            <dt>New signal · {p.nextSignalDate}</dt><dd>P(higher) {pct(p.signal.p)} · daily volatility {pct(p.signal.dailyVol)}
              {" · queued maximum "}{p.nextMaxShares} shares</dd>
            <dt>Signal history</dt><dd>{p.signal.upWindows} up / {p.signal.settledWindows} settled windows
              {p.signal.originDate && ` from ${p.signal.originDate}`}{p.signal.lastSettlement && `; last settled ${p.signal.lastSettlement}`}.
              {" "}Walk-forward Brier: {p.signal.brier?.toFixed(6) ?? "not scored"} ({p.signal.scored} scored).</dd>
            <dt>Last share rebalance</dt><dd>{change
              ? `${change.date} open: ${change.priorShares} → ${change.shares} shares; ${change.signalDate} prior weight ${pct(change.priorWeight)}, target ${pct(change.targetWeight)}, filled ${pct(change.openWeight)}.`
              : "No share change in the recorded simulation."}</dd>
            {p.companyEvidence && <>
              <dt>Issuer observation</dt><dd><a href={p.companyEvidence.url} target="_blank" rel="noopener noreferrer">
                Source document · {p.companyEvidence.published}</a>. {p.companyEvidence.locator}</dd>
              <dt>Document SHA-256</dt><dd className="mono">{p.companyEvidence.sourceSha256}</dd>
            </>}
            {source && <>
              <dt>Price observations</dt><dd><a href={source.url} target="_blank" rel="noopener noreferrer">{source.id}</a>
                {" · "}{source.sessions} verified sessions{source.firstSession && `, ${source.firstSession} to ${source.lastSession}`}.
                {" "}Retrieved <time dateTime={source.retrievedAt}>{source.retrievedAt}</time>. Basis: {source.basis}.</dd>
              <dt>Price prefix SHA-256</dt><dd className="mono">{source.pricePrefixSha256}</dd>
            </>}
          </dl>
        </article>;
      })}
    </details>
  </>;
}

function Limits({ book }: { book: PortfolioBook }) {
  const { policy, backtest } = book;
  const sectors = Array.from(new Set(book.positions.map(p => p.sector)));
  return <details className="fold"><summary>Sector caps, cash and drawdown controls</summary>
    <div className="record-detail">
      <p>At the close, a signal at or below 50% requests zero. The request increases proportionally to {pct(policy.nameCap)} at
        an edge of {policy.fullEdge * 100} percentage points above 50%, then scales down for daily volatility above {pct(policy.dailyVolBudget)}.
        Targets are capped at {pct(policy.nameCap)} per company, {pct(policy.sectorCap)} per sector and {pct(policy.normalGrossCap)} gross.
        Here “edge” means the estimated probability minus 50%, not an expected excess return.
        Marks can drift after the fill; unused capital remains in cash.</p>
      <p>At a drawdown of {pct(policy.lockAt)} or more, the next orders cannot add shares and target gross is capped at {pct(policy.lockedGrossCap)}.
        The lock releases at {pct(policy.releaseAt)} or less. At the last open: <strong>{book.lockedAtOpen ? "locked" : "unlocked"}</strong>;
        at the close: <strong>{book.locked ? "locked" : "unlocked"}</strong>. {backtest.lockEntries} entries across {backtest.lockedCloses} locked closes.
        {backtest.latestLockEvent && ` Latest ${backtest.latestLockEvent.locked ? "entry" : "release"}: ${backtest.latestLockEvent.date}, drawdown ${pct(backtest.latestLockEvent.drawdown)}.`}</p>
    </div>
    <table className="compare-table">
      <caption className="sr-only">Current sector exposure and next-open targets versus the cap</caption>
      <thead><tr><th scope="col">Sector</th><th scope="col">Current</th><th scope="col">Requested</th><th scope="col">Queued</th><th scope="col">Cap</th></tr></thead>
      <tbody>{sectors.map(sector => {
        const names = book.positions.filter(p => p.sector === sector);
        return <tr key={sector}><th scope="row">{sector}</th>
          <td>{pct(names.reduce((n, p) => n + p.weight, 0))}</td>
          <td>{pct(names.reduce((n, p) => n + p.requestedWeight, 0))}</td>
          <td>{pct(names.reduce((n, p) => n + p.nextTargetWeight, 0))}</td><td>{pct(policy.sectorCap)}</td></tr>;
      })}</tbody>
    </table>
    {book.classification && <div className="record-detail"><p>Reviewed {book.classification.reviewedAsOf}:
      {" "}<a href={book.classification.sectorUrl} target="_blank" rel="noopener noreferrer">NSE sector classification</a> and
      {" "}<a href={book.classification.bankUrl} target="_blank" rel="noopener noreferrer">Private Bank constituents</a>.
      Bank-specific shocks apply only to identified bank equities.</p></div>}
  </details>;
}

export default function PortfolioDetail({ book, observed }: { book: PortfolioBook; observed?: ObservedStress | null }) {
  const { backtest } = book;
  return <section className="section-card sources" id="portfolio-detail" aria-labelledby="portfolio-title">
    <div className="section-heading"><div className="eyebrow">Historical paper account · receipt {book.asOf}</div>
      <h2 id="portfolio-title">Paper portfolio</h2>
      <p>At the {book.observationDate} close: <strong>{inr.format(book.nav)} NAV</strong> from {inr.format(book.capital)} starting capital,
        {" "}{inr.format(book.cash)} cash and {pct(book.grossWeight)} invested.
        {" "}Peak NAV {inr.format(book.peakNav)} · current drawdown {pct(book.drawdown)}.</p>
      <p>{backtest.tradedSessions} of {backtest.sessions} sessions included a share trade; equities were held at {backtest.investedCloses} closes.
        {book.positions.every(p => p.signal.p !== null && p.signal.p <= 0.5) &&
          " No current signal clears the strategy’s 50% threshold, so the queued equity targets are zero."}</p>
    </div>
    <Holdings book={book} />
    <Limits book={book} />
    {observed && observed.bookId === book.id && <details className="fold"><summary>Observed one-session shocks · {observed.pairs} verified return dates</summary>
      <div className="record-detail">
        <p>Each name’s worst observed close-to-close move below is applied to the current exposure. Those minima occurred on different dates and are not added together.</p>
        <table className="compare-table"><caption className="sr-only">Position-level observed shocks and losses on the marked exposure</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Session pair</th><th scope="col">Price move</th><th scope="col">Loss / ₹1,000</th><th scope="col">Marked loss</th></tr></thead>
          <tbody>{observed.positions.map(p => <tr key={p.symbol}><th scope="row">{p.symbol}</th><td>{p.fromDate} → {p.toDate}</td>
            <td>{pct(p.returnFraction)}</td><td>{inr.format(p.lossPer1000Rupees)}</td><td>{inr.format(p.lossRupees)}</td></tr>)}</tbody></table>
        <p>Worst loss using one <strong>simultaneous</strong> observed vector: {inr.format(observed.simultaneous.lossRupees)}.
          {" "}{observed.simultaneous.status === "all-cash" ? `Cash was the only exposure: all ${observed.simultaneous.tieCount} session pairs tie and there is no unique worst date.`
            : `${observed.simultaneous.fromDate} to ${observed.simultaneous.toDate}.`}</p>
        <p>Fixed exposures, cash unchanged. This retrospective stress is not a guaranteed bound on losses.</p>
      </div>
    </details>}
    <details className="fold"><summary>Position &amp; portfolio stress tests · {book.stress.length} scenarios</summary>
      <div className="record-detail"><p>Each shock is applied once to the portfolio marked on {book.observationDate}; cash is held flat.
        The bank scenarios stress both bank holdings together. The combined scenario also tests losses across sectors.
        These are hypothetical losses, not forecasts or maximum losses.</p></div>
      {book.stress.map(s => <article className="record-detail" key={s.id}>
        <h3>{s.label}</h3><p>Portfolio loss: <strong>{inr.format(s.lossRupees)}</strong> · NAV after shock {inr.format(s.navAfterShock)}.</p>
        <table className="compare-table"><caption className="sr-only">{s.label}: contribution by holding</caption>
          <thead><tr><th scope="col">Company</th><th scope="col">Assumed shock</th><th scope="col">Actual book loss</th><th scope="col">Loss per ₹1,000 exposed</th></tr></thead>
          <tbody>{s.positions.map(p => <tr key={p.symbol}><th scope="row">{p.symbol}</th><td>{p.shockPct}%</td>
            <td>{inr.format(p.lossRupees)}</td><td>{inr.format(Math.max(0, -p.shockPct) * 10)}</td></tr>)}</tbody>
        </table>
      </article>)}
    </details>
    <details className="fold"><summary>Marked NAV history &amp; reconstruction assumptions</summary>
      <div className="record-detail"><p>Training {backtest.trainingStart} to {backtest.trainingEnd};
        {" "}{backtest.sessions} paper sessions from {backtest.simulationStart} through {backtest.observationDate}.
        {" "}Net change {inr.format(backtest.netChangeRupees)} ({pct(backtest.netChangeFraction)}).
        {" "}Worst close-to-peak drawdown {pct(backtest.maxDrawdown)} on {backtest.maxDrawdownDate}.</p>
        <p>Turnover {inr.format(backtest.turnoverRupees)} · modelled fees {inr.format(backtest.feesRupees)}.
          {" "}{book.disclosure}</p></div>
      <table className="compare-table">
        <caption className="sr-only">Paper NAV checkpoints</caption>
        <thead><tr><th scope="col">Checkpoint</th><th scope="col">NAV</th><th scope="col">Peak</th><th scope="col">Drawdown</th></tr></thead>
        <tbody>{backtest.checkpoints.map(m => <tr key={m.date}><th scope="row">{m.date}</th><td>{inr.format(m.nav)}</td>
          <td>{inr.format(m.peakNav)}</td><td>{pct(m.drawdown)}</td></tr>)}</tbody>
      </table>
      <dl className="fields record-detail"><dt>Method</dt><dd>{book.policy.version}</dd>
        <dt>Ledger SHA-256</dt><dd className="mono">{backtest.ledgerSha256}</dd>
        <dt>Paper book ID</dt><dd className="mono">{book.id}</dd></dl>
    </details>
  </section>;
}
