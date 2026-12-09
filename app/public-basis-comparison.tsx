import type { PublicFact, Inspect } from "./public-workspace-types";
import { CitationList, displayDate } from "./public-workspace-types";

const bases = [
  ["INR", "Reported in rupees", "Compare the rupee sales totals in the two consolidated quarters."],
  ["USD", "Reported in US dollars", "Compare sales as reported in dollars for each quarter."],
  ["constant-currency", "Constant currency", "Hold exchange rates constant for the company's growth comparison."],
] as const;

export default function BasisComparison({ facts, inspect }: { facts: PublicFact[]; inspect: Inspect }) {
  const rows = facts.filter(f => f.metric === "revenue-growth" && f.months === 3 && f.scope === "consolidated" &&
    !f.withdraws && f.unit === "%" && typeof f.value === "number");
  const latest = rows.map(f => f.periodEnd).sort().at(-1);
  const comparable = rows.filter(f => f.periodEnd === latest);
  if (!latest || comparable.length < 2) return null;
  return <section className="pw-panel" aria-labelledby="basis-comparison-title">
    <p className="pw-kicker">Measurement basis · Same quarter</p>
    <h2 id="basis-comparison-title">How can three growth rates all be right?</h2>
    <p>Revenue growth changes with the currency used to measure it. Compare like with like before calling one of these figures wrong.</p>
    <table className="pw-study-table">
      <caption>Infosys year-on-year revenue growth · quarter ended {displayDate(latest)}</caption>
      <thead><tr><th scope="col">Basis</th><th scope="col">Growth</th><th scope="col">Evidence</th></tr></thead>
      <tbody>{bases.map(([basis, label, explanation]) => {
        const group = comparable.filter(f => f.basis === basis);
        const values = [...new Set(group.map(f => Number(f.value).toFixed(2)))];
        return <tr key={basis}><th scope="row">{label}</th>
          <td>{values.length === 1 ? `${values[0]}%` : values.length ? "Conflicting figures" : "No matching figure"}</td>
          <td>{explanation}<CitationList facts={group} inspect={inspect} /></td></tr>;
      })}</tbody>
    </table>
    <p className="pw-footnote">These are different measurements of the same business period, not three independent endorsements or a share-price forecast.</p>
  </section>;
}
