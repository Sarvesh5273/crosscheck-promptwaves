import record from "./public-sources/ecb-reference.json" with { type: "json" };

// A cutoff needs a clock and an explicit zone. Date.parse alone also accepts
// local times and normalizes impossible dates (e.g. November 31).
function cutoffTime(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match) return NaN;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return NaN;
  const day = new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10);
  return day === match[1] ? time : NaN;
}

/** Return a dated research candidate, never an issuance. The desk owns signing
 * and must check actual issue time, replay mode and the exclusive deadline. */
export function getPublicFxForecast(cutoff: string) {
  const time = cutoffTime(cutoff);
  if (!Number.isFinite(time)) {
    return { status: "unavailable", summary: "FX abstention: the cutoff needs a valid timestamp with an explicit time zone." } as const;
  }
  if (time < Date.parse(record.availableAt)) {
    return { status: "unavailable", summary: "FX abstention: no verified ECB study receipt was available at this cutoff." } as const;
  }

  const { coverage, primary, offsets, receipts, seriesKey, sourceAgency, agencyCode,
    declaredAt, protocolSha256, issueBefore, availableAt } = structuredClone(record);
  const origin = coverage.last;
  const score = offsets[0];
  const probability = (1 + primary.higher) / (2 + primary.settled);
  const issuanceWindowOpen = time < Date.parse(issueBefore);
  const label = issuanceWindowOpen ? "FX research candidate" : "FX research only (issuance window closed)";
  const summary = `${label}: ${(100 * probability).toFixed(2)}% probability that one euro buys more rupees than the ${origin.TIME_PERIOD} ECB reference of ${origin.OBS_VALUE} after 20 further published observations. ` +
    `In ${score.n} reconstructed windows the empirical Brier loss was ${score.empiricalBrier.toFixed(4)}, versus ${score.constantBrier.toFixed(4)} at 50% and ${score.priorDirectionBrier.toFixed(4)} repeating the prior direction (lower is better). This measures currency direction, not an equity return.`;

  return {
    status: "available", summary, availableAt, issueBefore, issuanceWindowOpen,
    issueKey: `ecb:${seriesKey}:higher-after-20-publications:v1:${origin.TIME_PERIOD}`,
    origin, probability, horizonObservations: 20,
    target: "The 20th published INR-per-EUR reference after the origin is strictly higher than the origin rate. Higher means weaker INR relative to EUR. A tie is a non-event.",
    method: "Beta(1,1): (higher + 1) / (settled + 2). Start at the first observation on or after 2015-01-01. Advance 20 observations per interval, sharing endpoints only. At each origin use only intervals already settled on that fixed grid. The current origin is the last published row; the unfinished interval contributes nothing.",
    benchmarks: {
      constantProbability: 0.5, priorDirectionProbability: primary.priorDirection,
      definition: "Repeat the most recently settled primary interval's direction (1 for higher, otherwise 0). All three historical Brier means omit the first interval as warm-up and score exactly the same outcomes.",
    },
    study: {
      coverage, primary, score, offsets, declaredAt, protocolSha256,
      sensitivity: `${offsets.filter(row => row.empiricalBrier < row.constantBrier).length} of 20 offsets beat constant 50% on Brier loss. Offsets share observations; they are neither independent trials nor candidates for selecting the best start.`,
      timing: "Historical scores use the ECB series as retrieved at the recorded receipt, not archived daily vintages or time-stamped historical forecasts. The receipt's HTTP Last-Modified describes the series response, not the time each rate became public.",
      issueRule: "A new issue must precede 10:00 UTC on the next scheduled TARGET day after origin, before the normal reference fixing. Count actual subsequent publications to settle, not calendar days.",
    },
    source: {
      citation: "Source: ECB statistics.", seriesKey, sourceAgency, agencyCode, receipts,
      seriesUrl: `https://data.ecb.europa.eu/data/datasets/EXR/${seriesKey}`,
      apiDocsUrl: "https://data.ecb.europa.eu/help/api/data",
      reuseUrl: "https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html",
      disclaimerUrl: "https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html",
      publicationUrl: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
      scheduleChangeUrl: "https://www.ecb.europa.eu/press/pr/date/2015/html/pr151207.en.html",
      calendarUrl: "https://www.ecb.europa.eu/paym/target/t2/html/index.en.html",
      publication: "Normally around 16:00 CET on ECB working days excluding TARGET closing days; around 14:30 CET before 1 July 2016. This schedule does not timestamp individual observations.",
      reuse: "ECB-owned published statistics are freely reusable with attribution and unmodified statistics and metadata. ECB excludes third-party data from that permission. Quoted endpoints are unchanged API fields. Event labels, counts, probabilities and Brier losses are our calculations, not ECB statistics or endorsements. The underlying rates are available free from the ECB for information purposes.",
    },
    exposure: {
      url: "https://www.sec.gov/Archives/edgar/data/1067491/000119312526270520/infy-20260331.htm",
      locator: "Infosys FY2026 Form 20-F, Item 18, Note 2.3 Financial Instruments, Financial Risk Management.",
      summary: "Infosys discloses euro-denominated financial assets and liabilities and uses foreign exchange forwards and options. A change in EUR/INR alone does not determine earnings, margins or the share price.",
    },
  } as const;
}

export type PublicFxForecast = ReturnType<typeof getPublicFxForecast>;
