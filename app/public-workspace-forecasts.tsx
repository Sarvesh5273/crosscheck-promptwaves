import type { ReactNode } from "react";
import type { PublicFxForecast } from "../src/lib/public-fx.ts";
import type { PublicFilingForecast } from "../src/lib/filing-forecast.ts";
import { displayDate, sourceLink } from "./public-workspace-types";
import type { Desk, ForecastStudy } from "./public-workspace-types";

function Source({ url, children }: { url: string; children: ReactNode }) {
  const link = sourceLink(url);
  return link ? <a href={link} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (new tab)</span> ↗</a> : <>{children}</>;
}

function LossTable({ caption, methods }: { caption: string; methods: [string, number][] }) {
  return <table className="pw-study-table"><caption>{caption} · lower is better</caption>
    <thead><tr><th scope="col">Method</th><th scope="col">Mean Brier loss</th></tr></thead><tbody>
      {methods.map(([name, loss]) => <tr key={name}><th scope="row">{name}</th><td>{loss.toFixed(4)}</td></tr>)}
    </tbody></table>;
}

function CompanyMethod({ study }: { study?: PublicFilingForecast }) {
  if (study?.status !== "available" || !study.backtest || !study.originSource) return null;
  const { backtest, originSource, method } = study;
  return <details className="pw-fold"><summary>Company sample, baselines and filings</summary>
    <p><strong>Target:</strong> {method.event} Target quarter ends {displayDate(study.targetQuarter)}.</p>
    <p><strong>Sample:</strong> {study.consecutiveVerifiedQuarters} verified quarters at this cutoff. The current training window uses
      {" "}{method.trainingQuarters} quarters from {displayDate(study.trainingFrom)} to {displayDate(study.originQuarter)}.</p>
    <p><strong>Model:</strong> {method.model}.</p>
    <LossTable caption={`${backtest.sampleSize} matched historical targets`} methods={[
      ["Filing model", backtest.modelBrier], ["Constant 50%", backtest.neutralBrier], ["Prior quarter’s direction", backtest.persistenceBrier],
    ]} />
    <p>{method.settlementRule}</p>
    <p><Source url={originSource.exhibitUrl}>SEC exhibit for the quarter ended {displayDate(study.originQuarter)}</Source>
      {" · "}<Source url={originSource.indexUrl}>Accession and acceptance record</Source></p>
    <details className="pw-fold"><summary>Matched targets and settlement filings</summary>
      <ul className="pw-settlements">{backtest.predictions.map(p => <li key={p.targetQuarter}>
        <Source url={p.settlementExhibit}>{displayDate(p.targetQuarter)}</Source> · Forecast {(p.probability * 100).toFixed(0)}%
        {" · "}{p.outcome ? "Margin fell" : "Margin did not fall"}</li>)}</ul></details>
  </details>;
}

function CurrencyMethod({ fx }: { fx?: PublicFxForecast }) {
  if (fx?.status !== "available" || !fx.study || !fx.source) return null;
  const { primary, coverage, score } = fx.study;
  return <details className="pw-fold"><summary>Currency sample, baselines and sources</summary>
    <p><strong>Target:</strong> {fx.target}</p>
    <p><strong>Sample:</strong> {coverage.observations} reference observations, {displayDate(coverage.first.TIME_PERIOD)} to {displayDate(coverage.last.TIME_PERIOD)}.
      {" "}{primary.higher} of {primary.settled} settled intervals ended higher.</p>
    <LossTable caption={`Historical Brier loss · ${score.n} scored windows`} methods={[
      ["Empirical probability", score.empiricalBrier], [`Constant ${(fx.benchmarks.constantProbability * 100).toFixed(0)}%`, score.constantBrier],
      ["Prior direction", score.priorDirectionBrier],
    ]} />
    <p>{fx.method}</p><p>{fx.study.timing}</p><p>{fx.study.sensitivity}</p>
    <p><Source url={fx.source.seriesUrl}>{fx.source.citation} {fx.source.seriesKey}</Source></p>
    <p>{fx.source.reuse}</p>
    <p><strong>Company exposure:</strong> {fx.exposure.summary} <Source url={fx.exposure.url}>{fx.exposure.locator}</Source></p>
  </details>;
}

function ForecastPanel({ study, currency, fallback, children }: { study?: ForecastStudy; currency?: boolean; fallback?: string; children?: ReactNode }) {
  return <section className="pw-panel pw-study">
    <p className="pw-kicker">{currency ? "Exchange rate / Separate study" : "Company fundamentals / Filing study"}</p>
    <h2>{currency ? "Currency forecast" : "Company forecast"}</h2>
    <p>{study?.summary || fallback || "No currency study was returned for this cutoff."}</p>
    {currency && <p className="pw-footnote">This study concerns the exchange rate. It does not forecast a company’s share price.</p>}
    {study && <dl className="pw-study-meta"><dt>Study status</dt><dd>{study.status}</dd>
      {study.issuance && <><dt>Issuance</dt><dd>{study.issuance.replaceAll("-", " ")}</dd></>}
      {study.issuance === "issued" && study.issuedAt && <><dt>Issued at</dt><dd><time dateTime={study.issuedAt}>{study.issuedAt}</time></dd></>}
      {study.informationCutoff && <><dt>Information cutoff</dt><dd>{displayDate(study.informationCutoff)}</dd></>}
    </dl>}
    {children}
  </section>;
}

export function ForecastNotes({ desk }: { desk: Desk }) {
  return <div className="pw-notes"><ForecastPanel study={desk.forecasts?.company} fallback={desk.forecast}>
    <CompanyMethod study={desk.forecasts?.company} /></ForecastPanel>
    <ForecastPanel study={desk.forecasts?.currency} currency><CurrencyMethod fx={desk.forecasts?.currency} /></ForecastPanel></div>;
}
