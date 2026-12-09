import type { FinancialColumn, FinancialMetric, FinancialRowId, InfosysFinancials } from "../src/lib/financials";

const columns = ["quarter", "priorQuarter", "halfYear", "priorHalfYear"] as const;
const amount = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function result(metric: FinancialMetric) {
  if (metric.value === null) return "Not available";
  return `${amount.format(metric.value)}${metric.unit === "%" ? "%" : " pp"}`;
}

function Calculations({ data, period }: { data: InfosysFinancials; period: "quarter" | "halfYear" }) {
  const { receipt, metrics, rows } = data;
  const m = metrics[period];
  const label = `${receipt.columns[period].header} ${receipt.columns[period].year}`;
  const measures = [
    m.revenueGrowth, m.profitGrowth, m.expenseGrowth,
    m.netMargin.current, m.netMargin.prior, m.netMargin.change,
    m.expenseRatio.current, m.expenseRatio.prior, m.expenseRatio.change,
    ...m.components.flatMap(c => [c.share, c.growth]),
  ];
  return <details className="fold"><summary>{label} · calculations and source cells</summary>
    <div className="record-detail"><p>Growth compares the same period a year earlier. Margin changes are percentage points (pp).
      Each input links to the printed amount in the filing table.</p></div>
    {m.bridge && <div className="record-detail"><strong>Change in consolidated profit (₹ crore)</strong>
      <p>Change in operating revenue + change in other income − change in total expenses − change in net tax:
        {" "}{m.bridge.formula}. Current and signed deferred taxes are combined. This reconciles the amounts; it does not infer a cause.</p>
      <p>Operands: {m.bridge.inputs.map((id, i) => <span key={id}>{i ? " · " : ""}<a href={`#fin-cell-${id}`}>{id}</a></span>)}</p>
    </div>}
    <div className="filing-scroll" role="region" aria-label={`${label}: financial calculations`} tabIndex={0}>
      <table className="filing-table" style={{ minWidth: 640 }}>
        <caption>{label} compared with {period === "quarter" ? receipt.columns.priorQuarter.year : receipt.columns.priorHalfYear.year}</caption>
        <thead><tr><th scope="col">Measure</th><th scope="col">Result</th><th scope="col">Calculation</th><th scope="col">Source cells · INR crore</th></tr></thead>
        <tbody>{measures.map(metric => <tr key={`${metric.label}:${metric.inputs.join(",")}`}>
          <th scope="row">{metric.label}</th><td>{result(metric)}</td>
          <td>{metric.formula}{metric.unavailableReason && ` · ${metric.unavailableReason}`}</td>
          <td>{metric.inputs.map(id => {
            const [row, column] = id.split(".") as [FinancialRowId, FinancialColumn];
            const cell = rows[row].cells[column];
            return <div key={id}><a href={`#fin-cell-${id}`}>{rows[row].label}, {cell.months}m to {cell.end}: {cell.printed}</a></div>;
          })}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export default function FinancialDetail({ data }: { data: InfosysFinancials }) {
  const { receipt, rows, metrics: { quarter } } = data;
  const title = `${receipt.columns.quarter.header} ${receipt.columns.quarter.year}`;
  return <section className="section-card sources" id="financials" aria-labelledby="financial-title">
    <div className="section-heading"><div className="eyebrow">Reported and calculated · {receipt.issuer} · {receipt.basis}</div>
      <h2 id="financial-title">Profit, expenses &amp; margin</h2>
      <p>{title}. Consolidated profit was <strong>₹{rows.profit.cells.quarter.printed} crore</strong> on operating revenue of
        {" "}₹{rows.revenue.cells.quarter.printed} crore. Compared with the same quarter a year earlier, profit changed
        {" "}{result(quarter.profitGrowth)}, revenue {result(quarter.revenueGrowth)} and total expenses {result(quarter.expenseGrowth)}.</p>
    </div>
    <div className="record-detail">
      <p>Net margin (group profit after tax / revenue from operations) moved from <strong>{result(quarter.netMargin.prior)}</strong> to
        {" "}<strong>{result(quarter.netMargin.current)}</strong> ({result(quarter.netMargin.change)}).
        {" "}This includes other income, finance cost, tax and non-controlling interests; it is not an operating margin.</p>
      <p>Total expenses were ₹{rows.expenses.cells.quarter.printed} crore, or {result(quarter.expenseRatio.current)} of operating revenue
        versus {result(quarter.expenseRatio.prior)} a year earlier. Largest expense lines: {quarter.components.slice(0, 3).map(c =>
          `${rows[c.id].label} (${result(c.share)} of total expenses)`).join("; ")}.</p>
      <p><a href={receipt.url} target="_blank" rel="noopener noreferrer">Read the consolidated profit and loss statement</a>
        {" · PDF p. "}{receipt.source.pdfPage}, printed p. {receipt.printedPage} · published {receipt.published}.</p>
    </div>
    <Calculations data={data} period="quarter" />
    <Calculations data={data} period="halfYear" />
    <details className="fold"><summary>Filing table, periods &amp; document provenance</summary>
      <div className="record-detail">
        <p>{receipt.scope} · {receipt.printedUnit}. Parentheses denote negative monetary values.</p>
        <dl className="fields">
          <dt>Issuer PDF</dt><dd><a href={receipt.url} target="_blank" rel="noopener noreferrer">Infosys · PDF p. {receipt.source.pdfPage}</a>
            {" · retrieved "}{receipt.source.retrievedAt}<br /><span className="mono">SHA-256 {receipt.source.sha256}</span></dd>
          <dt>Exchange copy</dt><dd><a href={`${receipt.exchangeCopy.url}#page=${receipt.exchangeCopy.pdfPage}`} target="_blank" rel="noopener noreferrer">
            NSE · PDF p. {receipt.exchangeCopy.pdfPage}</a>{" · retrieved "}{receipt.exchangeCopy.retrievedAt}<br />
            <span className="mono">SHA-256 {receipt.exchangeCopy.sha256}</span></dd>
          <dt>Extraction version</dt><dd className="mono">{receipt.version}</dd>
        </dl>
      </div>
      <div className="filing-scroll" role="region" aria-label="Source cells: consolidated statement in INR crore" tabIndex={0}>
        <table className="filing-table" style={{ minWidth: 580 }}>
          <caption>{receipt.heading} periods shown below · {receipt.unit}</caption>
          <thead><tr><th scope="col">Reported line item</th><th scope="col" style={{ width: "8%" }}>Note</th>
            {columns.map(c => <th key={c} scope="col">{receipt.columns[c].header} {receipt.columns[c].year}</th>)}</tr></thead>
          <tbody>{Object.values(rows).map(row => <tr key={row.label}>
            <th scope="row">{row.section && <small>{row.section} / </small>}{row.label}</th><td>{row.note ?? "—"}</td>
            {columns.map(c => <td key={c} id={`fin-cell-${row.cells[c].id}`}>{row.cells[c].printed}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </section>;
}
