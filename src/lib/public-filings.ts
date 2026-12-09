// Reviewed directly against the SEC-hosted exhibits. Only the issuer's consolidated
// INR-crore amounts are transcribed; no research-desk data is needed to reproduce them.
export const publicFiling = {
  issuer: "Infosys Limited and subsidiaries",
  filed: "2026-10-23",
  accession: "0001067491-26-000042",
  index: "https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/0001067491-26-000042-index.html",
  exhibit: "https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/exv99w03.htm",
  confirmingExhibit: "https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w10.htm",
  verified: "2026-12-09",
} as const;

// In Exhibit 99.3 the June 2026 quarter intervenes between the September quarters.
// The amounts below are from numeric columns 1, 3, 4 and 5, in that order.
const periods = {
  quarter: {
    label: "Quarter",
    current: { revenue: 49244, expenses: 39029, profit: 7838, owners: 7823, nonControlling: 15 },
    prior: { revenue: 44490, expenses: 35243, profit: 7375, owners: 7364, nonControlling: 11 },
  },
  halfYear: {
    label: "Half-year",
    current: { revenue: 97454, expenses: 77195, profit: 15613, owners: 15592, nonControlling: 21 },
    prior: { revenue: 86769, expenses: 68823, profit: 14300, owners: 14285, nonControlling: 15 },
  },
} as const;

export function publicFilingComparison(period: keyof typeof periods) {
  const { label, current, prior } = periods[period];
  const changePercent = (metric: "revenue" | "expenses" | "profit") =>
    100 * (current[metric] - prior[metric]) / prior[metric];
  const currentMargin = 100 * current.profit / current.revenue;
  const priorMargin = 100 * prior.profit / prior.revenue;

  return {
    label, current, prior,
    growth: {
      revenue: changePercent("revenue"),
      expenses: changePercent("expenses"),
      profit: changePercent("profit"),
    },
    margin: { current: currentMargin, prior: priorMargin, differencePoints: currentMargin - priorMargin },
  };
}
