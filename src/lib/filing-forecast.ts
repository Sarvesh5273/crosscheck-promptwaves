import { createHash } from "node:crypto";
import filingHistory from "./public-sources/forecast-history.json" with { type: "json" };

export const filingMethod = {
  version: "infosys-ind-as-net-margin-lower-v1",
  frozenAt: "2026-12-09T18:52:08Z",
  basis: "Infosys consolidated Ind-AS; INR crore; original quarterly results",
  event: "Group profit after tax divided by revenue from operations is strictly lower than in the immediately previous quarter.",
  settlementRule: "Use the first comparable published INR consolidated Ind-AS results for each quarter. Use group PAT including non-controlling interests and exclude other income from revenue. Compare unrounded ratios; a tie is No. Later restatements are reported separately and do not resettle the original event.",
  model: "(down moves + 1) / 25 over the 23 adjacent moves in the last 24 consecutive verified quarters",
  persistence: "Probability 1 if the immediately previous margin move was strictly down, otherwise 0",
  trainingQuarters: 24,
  matchedTargets: 8,
} as const;

export type FilingQuarter = {
  periodEnd: string; revenue: number; pat: number;
  issuerReleaseDate: string; accession: string; secAcceptedAt: string; exhibitUrl: string;
  secRecordSha256: string;
};

// These are separately dated notices, never additional original observations.
export type FilingRestatement = {
  periodEnd: string; publishedAt: string; exhibitUrl: string; revenue: number; pat: number;
};

export type FilingHistory = {
  basis: string; quarters: readonly FilingQuarter[]; restatements: readonly FilingRestatement[];
};

function calendarDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function cutoffTime(value: string) {
  if (typeof value !== "string") return NaN;
  if (calendarDate(value)) return Date.parse(`${value}T23:59:59.999Z`);
  const iso = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
  return iso.test(value) && calendarDate(value.slice(0, 10)) ? Date.parse(value) : NaN;
}

function nextQuarter(periodEnd: string) {
  const year = Number(periodEnd.slice(0, 4)), month = Number(periodEnd.slice(5, 7));
  return new Date(Date.UTC(year, month + 3, 0)).toISOString().slice(0, 10);
}

export function secRecordFingerprint(row: Omit<FilingQuarter, "secRecordSha256">) {
  const fields = [filingMethod.basis, row.accession, row.exhibitUrl, row.periodEnd,
    row.issuerReleaseDate, row.secAcceptedAt, row.revenue, row.pat];
  return createHash("sha256").update(fields.join("\n")).digest("hex");
}

function originalIsConsistent(row: FilingQuarter) {
  if (!row || typeof row.accession !== "string" ||
      typeof row.secAcceptedAt !== "string" || typeof row.exhibitUrl !== "string") return false;
  const accepted = cutoffTime(row.secAcceptedAt);
  const filingFolder = `https://www.sec.gov/Archives/edgar/data/1067491/${row.accession.replaceAll("-", "")}/`;
  return calendarDate(row.periodEnd) && /-(03-31|06-30|09-30|12-31)$/.test(row.periodEnd) &&
    calendarDate(row.issuerReleaseDate) && row.issuerReleaseDate > row.periodEnd &&
    row.secAcceptedAt.endsWith("Z") && Number.isFinite(accepted) &&
    Date.parse(`${row.issuerReleaseDate}T00:00:00+05:30`) <= accepted &&
    Number.isSafeInteger(row.revenue) && row.revenue > 0 && Number.isSafeInteger(row.pat) &&
    /^0001067491-\d{2}-\d{6}$/.test(row.accession) && row.exhibitUrl.startsWith(filingFolder) &&
    /^exv99w\d+\.htm$/.test(row.exhibitUrl.slice(filingFolder.length)) &&
    row.secRecordSha256 === secRecordFingerprint(row);
}

function lower(current: FilingQuarter, prior: FilingQuarter): 0 | 1 {
  return BigInt(current.pat) * BigInt(prior.revenue) < BigInt(prior.pat) * BigInt(current.revenue) ? 1 : 0;
}

function predict(training: FilingQuarter[]) {
  const moves = training.slice(1).map((row, i) => lower(row, training[i]));
  const downMoves = moves.filter(move => move === 1).length;
  return {
    trainingFrom: training[0].periodEnd, downMoves,
    probability: (downMoves + 1) / (moves.length + 2),
    persistenceProbability: moves[moves.length - 1],
  };
}

function unavailable(reason: string, summary: string, consecutiveVerifiedQuarters = 0) {
  return { status: "unavailable" as const, summary, reason, consecutiveVerifiedQuarters, probability: null, backtest: null };
}

/** Pure as-of study. Issuance time, signing, and immutable issue storage belong to the caller. */
export function computeFilingForecast(history: FilingHistory, cutoff: string) {
  const at = cutoffTime(cutoff);
  if (!Number.isFinite(at)) return unavailable("invalid-cutoff", "Use a valid UTC calendar date or a timestamp with an explicit offset.");
  if (history?.basis !== filingMethod.basis) return unavailable("unsupported-basis", "Expected original Infosys consolidated Ind-AS quarterly results in INR crore.");
  if (!Array.isArray(history.quarters) || !Array.isArray(history.restatements)) {
    return unavailable("unverified-original", "Expected original filings and a separate list of later restatement notices.");
  }

  let consecutive: FilingQuarter[] = [];
  for (const row of history.quarters) {
    const accepted = cutoffTime(row?.secAcceptedAt);
    if (accepted > at) continue;
    if (!originalIsConsistent(row)) return unavailable("unverified-original", "An original filing, publication date, source fingerprint, or quarterly amount is unverified.");
    const prior = consecutive.at(-1);
    if (prior) {
      // Only day precision is claimed for the first issuer release. Require even
      // the start of that Indian day to follow the preceding SEC-based origin.
      if (row.periodEnd <= prior.periodEnd || Date.parse(`${row.issuerReleaseDate}T00:00:00+05:30`) <= Date.parse(prior.secAcceptedAt)) {
        return unavailable("ambiguous-chronology", "The two original releases do not establish a unique, chronological forecast origin.");
      }
      if (nextQuarter(prior.periodEnd) !== row.periodEnd) consecutive = [];
    }
    consecutive.push(row);
  }

  const { trainingQuarters, matchedTargets } = filingMethod;
  if (consecutive.length < trainingQuarters + matchedTargets) {
    return unavailable("insufficient-history",
      `At this cutoff, ${consecutive.length} consecutive verified quarters are available. Each origin needs 24; eight matched rolling targets require 32.`,
      consecutive.length);
  }
  const latest = consecutive.at(-1)!;
  const targetQuarter = nextQuarter(latest.periodEnd);
  const issueBefore = `${targetQuarter}T00:00:00.000Z`;
  if (at >= Date.parse(issueBefore)) {
    return unavailable("window-closed", `The prospective issue window for ${targetQuarter} has closed. A newer verified original is required.`, consecutive.length);
  }

  const window = consecutive.slice(-(trainingQuarters + matchedTargets));
  if (window.slice(trainingQuarters).some((target, i) =>
    Date.parse(window[i + trainingQuarters - 1].secAcceptedAt) >= Date.parse(target.periodEnd))) {
    return unavailable("ineligible-history", "A matched historical origin fell after its prospective issue window had closed.", consecutive.length);
  }
  const restatements: FilingRestatement[] = [];
  for (const notice of history.restatements) {
    const observed = cutoffTime(notice.publishedAt);
    if (observed > at) continue;
    const original = window.find(q => q.periodEnd === notice.periodEnd);
    if (!original) continue;
    if (!Number.isFinite(observed) || observed <= Date.parse(original.secAcceptedAt) ||
        !/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1067491\/\d{18}\/[\w.-]+\.htm$/.test(notice.exhibitUrl) ||
        notice.exhibitUrl === original.exhibitUrl || !Number.isSafeInteger(notice.pat) ||
        !Number.isSafeInteger(notice.revenue) || notice.revenue <= 0) {
      return unavailable("unverified-restatement", "A correction needs a distinct, later comparable SEC filing.", consecutive.length);
    }
    restatements.push(notice);
  }
  const predictions = window.slice(trainingQuarters).map((target, i) => {
    const training = window.slice(i, i + trainingQuarters);
    const origin = training[training.length - 1];
    return {
      originQuarter: origin.periodEnd, originAvailableAt: origin.secAcceptedAt,
      targetQuarter: target.periodEnd, settledOn: target.issuerReleaseDate, settlementExhibit: target.exhibitUrl,
      ...predict(training), neutralProbability: 0.5, outcome: lower(target, origin),
    };
  });
  const brier = (key: "probability" | "neutralProbability" | "persistenceProbability") =>
    predictions.reduce((sum, row) => sum + (row[key] - row.outcome) ** 2, 0) / predictions.length;
  const backtest = {
    kind: "historical-reconstruction" as const, sampleSize: predictions.length,
    modelBrier: brier("probability"), neutralBrier: brier("neutralProbability"),
    persistenceBrier: brier("persistenceProbability"), predictions,
  };
  const current = predict(window.slice(-trainingQuarters));
  const summary = `The model gives a ${(100 * current.probability).toFixed(0)}% chance that Infosys’s consolidated net margin (group profit after tax divided by operating revenue) for ${targetQuarter} is strictly lower than for ${latest.periodEnd}. ` +
    `On eight reconstructed quarterly targets, Brier scores were ${backtest.modelBrier.toFixed(4)} for the model, ${backtest.neutralBrier.toFixed(4)} for a 50% forecast and ${backtest.persistenceBrier.toFixed(4)} for persistence (lower is better). These are historical reconstructions, not issued predictions.`;
  return {
    status: "available" as const, summary, method: filingMethod,
    issueKey: `INFY:consolidated-ind-as:net-margin-lower:${latest.periodEnd}:${targetQuarter}`, issueBefore,
    issueNotBefore: new Date(Math.max(Date.parse(filingMethod.frozenAt), Date.parse(latest.secAcceptedAt))).toISOString(),
    originQuarter: latest.periodEnd, originAvailableAt: latest.secAcceptedAt, targetQuarter, settlement: "pending" as const,
    ...current, originSource: {
      periodEnd: latest.periodEnd, revenue: latest.revenue, pat: latest.pat, issuerReleaseDate: latest.issuerReleaseDate,
      accession: latest.accession, secAcceptedAt: latest.secAcceptedAt, exhibitUrl: latest.exhibitUrl, secRecordSha256: latest.secRecordSha256,
      indexUrl: new URL(`${latest.accession}-index.html`, latest.exhibitUrl).href,
    },
    consecutiveVerifiedQuarters: consecutive.length, backtest,
    historySha256: createHash("sha256").update(window.map(q => q.secRecordSha256).join("\n")).digest("hex"),
    restatements,
  };
}

export function getPublicForecast(cutoff: string) {
  return computeFilingForecast(filingHistory, cutoff);
}

export type PublicFilingForecast = ReturnType<typeof getPublicForecast>;
