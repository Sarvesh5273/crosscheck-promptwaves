import type { ForecastCard } from "../src/lib/forecast-book";

const percent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 2 });
const score = (value: number | null) => value === null ? "Not scored" : value.toFixed(6);
const estimate = (card: ForecastCard) => card.probability === null ? "Not estimated" : percent.format(card.probability);
const direction = { higher: "Higher", "not-higher": "Not higher", "no-lean": "No directional lean" };

function Receipt({ card }: { card: ForecastCard }) {
  return <article className="record-detail">
    <h3>{card.status === "available" ? `Chance of a higher close: ${estimate(card)} · ${direction[card.direction]}` : "No numerical forecast"}</h3>
    <p>{card.reason}</p>
    <dl className="fields">
      <dt>Target</dt><dd>{card.target}</dd>
      <dt>Forecast cutoff</dt><dd><time dateTime={card.asOf}>{card.asOf}</time></dd>
      <dt>Last observed session</dt><dd>{card.observationDate ?? "No verified close"}</dd>
      <dt>History used</dt><dd>{card.sessionCount === null ? "Coverage not verified"
        : card.sessionCount === 0 ? "No completed sessions through the cutoff"
        : `${card.sessionCount} imported closes, ${card.originDate} through ${card.observationDate}`}</dd>
      <dt>Source</dt><dd><a href={card.sourceUrl} target="_blank" rel="noopener noreferrer">
        {card.exchange} · {card.symbol} · {card.currency}
      </a></dd>
      {card.status === "available" && <>
        <dt>Price basis</dt><dd>{card.basis}</dd>
        <dt>Up / settled</dt><dd>{card.upWindows} / {card.settledWindows} non-overlapping windows</dd>
        <dt>Model</dt><dd>{card.model}</dd>
      </>}
      <dt>Settlement</dt><dd>{card.settlementRule}</dd>
    </dl>
    {card.status === "available" && <>
      <p><strong>Walk-forward evaluation.</strong> {card.backtest.sampleSize} scored windows.
        {" "}{card.backtest.sampleSize === 0 ? "No eligible out-of-sample outcome yet." :
          "Each estimate uses only windows settled by its origin. Lower Brier scores indicate smaller squared errors."}</p>
      <dl className="fields">
        <dt>Model Brier</dt><dd>{score(card.backtest.modelBrier)}</dd>
        <dt>Expanding base Brier</dt><dd>{score(card.backtest.expandingBaseBrier)} (the selected model)</dd>
        <dt>Constant 50% Brier</dt><dd>{score(card.backtest.naiveBrier)}</dd>
      </dl>
      {card.backtest.modelBrier !== null && card.backtest.naiveBrier !== null && <p>
        {card.backtest.modelBrier > card.backtest.naiveBrier ? "The 50% forecast had lower error in this backtest."
          : card.backtest.modelBrier < card.backtest.naiveBrier ? "The expanding base had lower error in this backtest; this does not establish a future advantage."
          : "The forecasts had equal average error in this backtest."}
      </p>}
      {card.backtest.predictions.length > 0 && <details className="fold">
        <summary>Scored dates and outcomes ({card.backtest.sampleSize})</summary>
        <table className="compare-table">
          <caption className="sr-only">Historical walk-forward predictions scored against each settled outcome</caption>
          <thead><tr><th scope="col">Origin</th><th scope="col">Settled</th>
            <th scope="col">P(higher)</th><th scope="col">Higher?</th></tr></thead>
          <tbody>{card.backtest.predictions.map(row => <tr key={row.originDate}>
            <th scope="row">{row.originDate}</th><td>{row.settlementDate}</td>
            <td>{percent.format(row.probability)}</td><td>{row.outcome === 1 ? "Yes" : "No"}</td>
          </tr>)}</tbody>
        </table>
      </details>}
    </>}
    <details className="fold">
      <summary>Version identifiers</summary>
      <dl className="fields">
        <dt>Method</dt><dd className="mono">{card.windowVersion}</dd>
        {card.status === "available" && <><dt>Input version</dt><dd className="mono">{card.version}</dd></>}
        {card.status === "abstained" && card.prefixDigest && <><dt>Input digest</dt><dd className="mono">{card.prefixDigest}</dd></>}
        <dt>Forecast receipt</dt><dd className="mono">{card.id}</dd>
      </dl>
    </details>
  </article>;
}

export default function ForecastDetail({ forecast, versions }: { forecast: ForecastCard; versions: ForecastCard[] }) {
  const others = versions.filter(version => version.id !== forecast.id);
  return <section className="section-card sources" aria-label="Forecast record">
    <div className="section-heading"><div className="eyebrow">Forecast record</div>
      <h2>20-session outlook</h2>
      <p>Walk-forward results reconstruct past predictions from imported history. Session coverage and price adjustments rely on the importer’s verification.</p>
    </div>
    <Receipt card={forecast} />
    {others.length > 0 && <div className="section-heading">
      <h3 className="eyebrow">Other saved versions ({others.length})</h3>
    </div>}
    {others.map(card => <details className="fold" key={card.id}>
      <summary>{card.observationDate ?? "No verified observation"} · {estimate(card)} · {card.id.slice(0, 12)}</summary>
      <Receipt card={card} />
    </details>)}
  </section>;
}
