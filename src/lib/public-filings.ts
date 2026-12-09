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

// First consolidated Ind-AS table of the respective 6-K Exhibit 99.3.
// Preserve every numeric column of these rows, including the intervening quarter.
export const filingTables = {
  june: {
    // June 2026, March 2026, June 2025 (quarters); FY ended March 2026.
    revenue: [48211, 46402, 42279, 178650], expenses: [38167, 36764, 33581, 141688],
    profit: [7775, 8509, 6924, 29474], owners: [7769, 8501, 6921, 29440],
    nonControlling: [6, 8, 3, 34], otherIncome: [984, 1159, 1042, 4322],
    currentTax: [3356, 2664, 3053, 11767], deferredTax: [-103, -376, -237, -1246],
  },
  september: {
    // Sep 2026, June 2026, Sep 2025 (quarters); Sep 2026, Sep 2025 (H1); FY ended March 2026.
    revenue: [49244, 48211, 44490, 97454, 86769, 178650],
    expenses: [39029, 38167, 35243, 77195, 68823, 141688],
    profit: [7838, 7775, 7375, 15613, 14300, 29474],
    owners: [7823, 7769, 7364, 15592, 14285, 29440],
    nonControlling: [15, 6, 11, 21, 15, 34],
    otherIncome: [848, 984, 982, 1832, 2024, 4322],
    currentTax: [3398, 3356, 3178, 6754, 6232, 11767],
    deferredTax: [-173, -103, -324, -276, -562, -1246],
  },
} as const;

export function publicFilingComparison(period: "quarter" | "halfYear") {
  const rows = filingTables.september;
  const column = (i: number) => ({
    revenue: rows.revenue[i], expenses: rows.expenses[i], profit: rows.profit[i],
    owners: rows.owners[i], nonControlling: rows.nonControlling[i],
  });
  const label = period === "quarter" ? "Quarter" : "Half-year";
  const current = column(period === "quarter" ? 0 : 3), prior = column(period === "quarter" ? 2 : 4);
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
