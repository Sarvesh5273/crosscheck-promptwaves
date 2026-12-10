import { Fragment } from "react";
import { publicFiling, publicFilingComparison } from "../src/lib/public-filings.ts";

const formatAmount = new Intl.NumberFormat("en-IN").format;
const percent = (value: number) => `${value.toFixed(2)}%`;
const movement = (value: number) => value === 0 ? "was unchanged" : `${value > 0 ? "grew" : "fell"} ${percent(Math.abs(value))}`;
const labels = [
  ["revenue", "Revenue from operations"],
  ["expenses", "Total expenses"],
  ["profit", "Profit for the period"],
] as const;
type Comparison = ReturnType<typeof publicFilingComparison>;

function PeriodTable({ result }: { result: Comparison }) {
  const { label, current, prior, growth, margin } = result;
  return <>
    <table className="compare-table">
      <caption className="sr-only">{label} ended 30 September: consolidated amounts in ₹ crore and calculated net margin</caption>
      <thead><tr>
        <th scope="col">Line item</th><th scope="col">Sep 2026</th><th scope="col">Sep 2025</th><th scope="col">YoY change</th>
      </tr></thead>
      <tbody>
        {labels.map(([metric, title]) => <tr key={metric}>
          <th scope="row">{title}</th><td>{formatAmount(current[metric])}</td>
          <td>{formatAmount(prior[metric])}</td><td>{percent(growth[metric])}</td>
        </tr>)}
        <tr>
          <th scope="row">Net margin (calculated)</th><td>{percent(margin.current)}</td>
          <td>{percent(margin.prior)}</td><td>{margin.differencePoints.toFixed(2)} pp</td>
        </tr>
      </tbody>
    </table>
    <details className="fold">
      <summary>Check the {label.toLowerCase()} calculations</summary>
      <div className="record-detail">
        <p>For each amount, year-over-year change is (current − prior) ÷ prior × 100.</p>
        <dl className="fields">
          {labels.map(([metric, title]) => <Fragment key={metric}>
            <dt>{title}</dt><dd>({formatAmount(current[metric])} − {formatAmount(prior[metric])}) ÷ {formatAmount(prior[metric])} × 100 = {percent(growth[metric])}</dd>
          </Fragment>)}
          <dt>Net margin</dt><dd>
            2026: {formatAmount(current.profit)} ÷ {formatAmount(current.revenue)} × 100 = {percent(margin.current)}.{" "}
            2025: {formatAmount(prior.profit)} ÷ {formatAmount(prior.revenue)} × 100 = {percent(margin.prior)}.
            Subtracting the unrounded prior margin from the current margin gives {margin.differencePoints.toFixed(2)} percentage points.
          </dd>
          <dt>Profit attribution</dt><dd>
            Owners + non-controlling interests, in ₹ crore: {formatAmount(current.owners)} + {current.nonControlling} = {formatAmount(current.profit)} in 2026;{" "}
            {formatAmount(prior.owners)} + {prior.nonControlling} = {formatAmount(prior.profit)} in 2025.
            The numerator includes both groups.
          </dd>
        </dl>
      </div>
    </details>
  </>;
}

export default function PublicFilings() {
  const quarter = publicFilingComparison("quarter");
  const halfYear = publicFilingComparison("halfYear");
  return <div className="public-filing-review">
    <header className="masthead">
      <div className="shell masthead-inner public-masthead"><strong className="brand">Crosscheck</strong>
        <span className="masthead-label">Public filings</span><span className="offline-label">Historical filing</span></div>
    </header>
    <main className="shell">
      <div className="page-heading"><div>
        <p className="eyebrow">Consolidated financial results · India</p>
        <h1>Infosys filing review</h1>
      </div></div>
      <p className="edition"><strong>{publicFiling.issuer}</strong> · Form 6-K filed <time dateTime={publicFiling.filed}>23 October 2026</time></p>
      <p className="risk-note">A historical comparison for financial education. Amounts are in Indian rupees, crore (₹10 million).</p>
      <section className="brief" aria-labelledby="filing-finding">
        <p className="eyebrow">September quarter · year over year</p>
        <h2 className="thesis" id="filing-finding">Revenue {movement(quarter.growth.revenue)}, while profit {movement(quarter.growth.profit)}.</h2>
        <p>For each ₹100 of operating revenue, Infosys earned ₹{quarter.margin.current.toFixed(2)} in consolidated profit,
          compared with ₹{quarter.margin.prior.toFixed(2)} a year earlier.</p>
      </section>
      <section className="section-card sources" aria-labelledby="quarter-heading">
        <div className="section-heading"><h2 id="quarter-heading">Three months ended 30 September</h2>
          <p>₹ crore, except net margin. The last column is calculated from the two reported periods. “pp” means percentage points.</p></div>
        <PeriodTable result={quarter} />
      </section>
      <section className="section-card sources" aria-labelledby="half-year-heading">
        <div className="section-heading"><h2 id="half-year-heading">Six months ended 30 September</h2>
          <p>₹{formatAmount(halfYear.current.revenue)} crore is the half-year revenue. The September 2026 quarter accounts for ₹{formatAmount(quarter.current.revenue)} crore.</p></div>
        <PeriodTable result={halfYear} />
      </section>
      <section className="section-card sources" aria-labelledby="filing-source">
        <div className="section-heading"><p className="eyebrow">Source and method</p><h2 id="filing-source">Find the numbers in the filing</h2></div>
        <div className="record-detail">
          <p><a href={publicFiling.exhibit}>Infosys Form 6-K, Exhibit 99.3 — Form of Release to Stock Exchanges</a>.{" "}
            <a href={publicFiling.index}>Accession {publicFiling.accession}</a>.</p>
          <p>In the first consolidated audited results table (Ind-AS), locate “Revenue from operations”, “Total expenses”
            and “Profit for the period”. Use numeric columns 1 and 3 for the September quarters, and columns 4 and 5 for the half-years.
            Column 2 is the June 2026 quarter. The two profit shares appear later under “Profit attributable to”.</p>
          <p>The same amounts were checked against the <a href={publicFiling.confirmingExhibit}>28 October 6-K, Exhibit 99.10</a>,
            accession 0001067491-26-000044, “Condensed Consolidated Statement of Profit and Loss”, three- and six-month columns.
            Both exhibits come from the issuer. Crosscheck calculated the changes and ratios before rounding for display.</p>
          <p>Source reviewed <time dateTime={publicFiling.verified}>9 December 2026</time>. This is a pinned filing, not a live restatement check.</p>
        </div>
      </section>
    </main>
  </div>;
}
