import type { SensitivityReport } from "../src/lib/sensitivity";

const percent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 2 });
const score = (value: number) => value.toFixed(6);
const range = ({ min, max }: { min: number; max: number }) => `${percent.format(min)}–${percent.format(max)}`;

export default function SensitivityDetail({ report }: { report: SensitivityReport }) {
  const { allOffsets: all, offsets, observationDate, asOf } = report;
  const issued = offsets[0];
  return <section className="section-card sources" aria-label="Forecast sensitivity research">
    <div className="section-heading">
      <div className="eyebrow">Exploratory research · {asOf}</div>
      <h2>How much does the starting session matter?</h2>
      <p>All 20 starting offsets estimate the chance that the close rises over the 20 sessions after {observationDate}.
        The issued forecast remains {percent.format(issued.expandingProbability)} from offset zero’s expanding base.</p>
    </div>
    <table className="compare-table">
      <caption className="sr-only">Equal-weight summary of the 20 starting offsets</caption>
      <thead><tr><th scope="col">Method</th><th scope="col">Mean estimate</th><th scope="col">Offset range</th><th scope="col">Mean Brier ↓</th></tr></thead>
      <tbody>
        <tr><th scope="row">Expanding base</th><td>{percent.format(all.expandingProbability.mean)}</td>
          <td>{range(all.expandingProbability)}</td><td>{score(all.expandingBrier.mean)}</td></tr>
        <tr><th scope="row">Prior-direction challenger</th><td>{percent.format(all.conditionalProbability.mean)}</td>
          <td>{range(all.conditionalProbability)}</td><td>{score(all.conditionalBrier.mean)}</td></tr>
        <tr><th scope="row">Constant 50%</th><td>50%</td><td>50% throughout</td><td>{score(all.constantBrier.mean)}</td></tr>
      </tbody>
    </table>
    <div className="record-detail">
      <p>Each offset gets 1/20 of the weight. Brier is the mean squared error on settled outcomes (lower is better);
        the table averages the 20 offset scores. Returns overlap across offsets, so the {all.totalScored.toLocaleString("en-IN")} scored
        origins are not independent trials. The ranges describe alignment sensitivity, not confidence intervals.</p>
    </div>
    <details className="fold">
      <summary>Compare all 20 offsets</summary>
      <div style={{ overflowX: "auto" }} role="region" aria-label="Forecast comparison across starting offsets" tabIndex={0}>
        <table className="compare-table" style={{ minWidth: 550 }}>
          <caption className="sr-only">Offset-level estimates and matched scores. Constant 50% Brier is 0.25 for every offset.</caption>
          <thead><tr><th scope="col" style={{ width: "11%" }}>Offset</th><th scope="col">Up / settled</th><th scope="col">Scored</th>
            <th scope="col">Base estimate</th><th scope="col">Challenger estimate</th>
            <th scope="col">Base Brier</th><th scope="col">Challenger Brier</th></tr></thead>
          <tbody>{offsets.map(row => <tr key={row.offset}>
            <th scope="row">{row.offset}</th><td>{row.up} / {row.settled}</td><td>{row.scored}</td>
            <td>{percent.format(row.expandingProbability)}</td><td>{percent.format(row.conditionalProbability)}</td>
            <td>{score(row.expandingBrier)}</td><td>{score(row.conditionalBrier)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="record-detail"><p>The constant 50% benchmark scores 0.25 on each offset’s matched origins.</p></div>
    </details>
    <details className="fold">
      <summary>Target, cutoff and counting rules</summary>
      <div className="record-detail">
        <p>{report.sessions.toLocaleString("en-IN")} verified {report.exchange}:{report.symbol} closes, {report.firstSession} through {observationDate},
          inclusive; cutoff {asOf}. A window is up only if its ending INR close is strictly higher on the same share basis.
          Ties count as no; cash dividends are excluded.</p>
        <p>Offset k starts at session index k, then steps by 20. A label enters training at its settlement close.
          The first complete window on each offset trains the base only; its origin has no preceding 20-session direction.
          All three methods score the remaining settled windows on identical origins. Open windows are excluded.
          Across offsets: {all.totalSettled.toLocaleString("en-IN")} complete windows − 20 warm-ups = {all.totalScored.toLocaleString("en-IN")} scored.</p>
        <p>The expanding base is (up + 1) / (settled + 2). The challenger uses one feature: was the origin close strictly
          higher than 20 sessions earlier? Using past windows with that feature value, its estimate is
          {" "}(group up + 10 × expanding base) / (group settled + 10). The weight of 10 was fixed before evaluation.
          At {observationDate} the feature was “{report.observationFeature}”; offset zero had {issued.currentGroup.up} up
          of {issued.currentGroup.settled} matching windows. No offset was selected by its score.</p>
        <dl className="fields">
          <dt>Research method</dt><dd className="mono">{report.method.version}</dd>
          <dt>Normalized price prefix · SHA-256</dt><dd className="mono">{report.pricePrefixSha256}</dd>
          <dt>Issued receipt · SHA-256</dt><dd className="mono">{report.forecastReceiptId}</dd>
        </dl>
      </div>
    </details>
  </section>;
}
