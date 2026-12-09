import assert from "node:assert/strict";
import test from "node:test";
import history from "../src/lib/public-sources/forecast-history.json" with { type: "json" };
import { computeFilingForecast, getPublicForecast, secRecordFingerprint, type FilingHistory } from "../src/lib/filing-forecast.ts";

const cutoff = "2026-12-09";

test("both original publication and EDGAR acceptance are dated independently of the quarter", () => {
  assert.equal(history.quarters.length, 33);
  const sunday = history.quarters.find(q => q.periodEnd === "2022-06-30")!;
  assert.equal(sunday.issuerReleaseDate, "2022-07-24");
  assert.equal(sunday.secAcceptedAt, "2022-07-25T14:07:31.000Z");
  const latest = history.quarters.at(-1)!;
  assert.deepEqual([latest.revenue, latest.pat, latest.accession], [49244, 7838, "0001067491-26-000042"]);
  assert.ok(!JSON.stringify(history).match(/nseindia|infosys\.com|exchangeFile/i));
  for (const q of history.quarters) assert.equal(q.secRecordSha256, secRecordFingerprint(q));
});

test("December contract uses exact group margins and eight matched historical reconstructions", () => {
  const study = getPublicForecast(cutoff);
  assert.equal(study.status, "available");
  assert.equal(study.originQuarter, "2026-09-30");
  assert.equal(study.originAvailableAt, "2026-10-23T15:45:11.000Z");
  assert.equal(study.targetQuarter, "2026-12-31");
  assert.equal(study.issueNotBefore, "2026-12-09T18:52:08.000Z");
  assert.ok(study.issueNotBefore < study.issueBefore);
  assert.equal(study.settlement, "pending");
  assert.equal(study.downMoves, 15);
  assert.equal(study.probability, 16 / 25);
  assert.equal(study.backtest.kind, "historical-reconstruction");
  assert.equal(study.backtest.sampleSize, 8);
  assert.deepEqual(study.backtest.predictions.map(p => [p.probability, p.outcome]), [
    [.60, 0], [.60, 0], [.56, 1], [.60, 0], [.60, 1], [.60, 0], [.56, 1], [.60, 1],
  ]);
  assert.equal(study.backtest.modelBrier, 671 / 2500);
  assert.equal(study.backtest.neutralBrier, .25);
  assert.equal(study.backtest.persistenceBrier, .75);
  assert.ok(!("issuedAt" in study));
});

test("replay withholds later filings and does not change within one issuance window", () => {
  const july = getPublicForecast("2026-07-31");
  assert.equal(july.status, "available");
  assert.equal(july.probability, .60);
  assert.equal(july.targetQuarter, "2026-09-30");
  assert.equal(july.backtest.predictions[0].originQuarter, "2024-06-30");
  assert.equal(july.backtest.predictions[0].targetQuarter, "2024-09-30");
  assert.ok(Date.parse(july.issueNotBefore) > Date.parse(july.issueBefore), "July contract closed before method freeze");
  assert.equal(getPublicForecast("2026-07-23T16:08:53.999Z").status, "unavailable");
  assert.deepEqual(getPublicForecast("2026-07-23T16:08:54Z"), july);
  const withoutSeptember = { ...history, quarters: history.quarters.slice(0, -1) };
  assert.deepEqual(july, computeFilingForecast(withoutSeptember, "2026-07-31"));
  assert.deepEqual(getPublicForecast("2026-10-31"), getPublicForecast(cutoff));
  assert.equal(getPublicForecast("2026-10-23T11:45:10-04:00").status, "unavailable");
  assert.deepEqual(getPublicForecast("2026-10-23T11:45:11-04:00"), getPublicForecast(cutoff));
  assert.equal(getPublicForecast("2026-12-30T23:59:59.999Z").status, "available");
  assert.equal(getPublicForecast("2026-12-31T00:00:00.000Z").status, "unavailable");
});

test("coverage, provenance and chronology fail closed before any model or scores are returned", () => {
  const last = history.quarters.at(-1)!;
  const cases: FilingHistory[] = [
    { ...history, quarters: history.quarters.slice(-24) },
    { ...history, quarters: history.quarters.filter(q => q.periodEnd !== "2023-09-30") },
    { ...history, quarters: [...history.quarters, last] },
    { ...history, quarters: [...history.quarters.slice(0, -1), { ...last, revenue: 0 }] },
    { ...history, quarters: [...history.quarters.slice(0, -1), { ...last, secRecordSha256: "" }] },
    { ...history, quarters: [...history.quarters.slice(0, -1), { ...last, revenue: last.revenue + 1 }] },
    { ...history, quarters: history.quarters.map(q => q.periodEnd === "2026-06-30" ? { ...q, secAcceptedAt: last.secAcceptedAt } : q) },
    { ...history, basis: "standalone" },
  ];
  for (const study of [
    ...cases.map(h => computeFilingForecast(h, cutoff)),
    getPublicForecast("2026-04-30"), getPublicForecast("2026-02-30"), getPublicForecast("2026-12-01T10:00:00"),
  ]) {
    assert.equal(study.status, "unavailable");
    assert.equal(study.probability, null);
    assert.equal(study.backtest, null);
    assert.ok(!("issueKey" in study));
  }
});

test("settlement uses cross-products: rounding a tiny down move to a tie would misclassify it", () => {
  const quarters = structuredClone(history.quarters);
  const prev = quarters.at(-2)!, latest = quarters.at(-1)!;
  const n = Number.MAX_SAFE_INTEGER - 3;
  Object.assign(prev, { pat: n - 1, revenue: n });
  Object.assign(latest, { pat: n - 2, revenue: n - 1 });
  prev.secRecordSha256 = secRecordFingerprint(prev);
  latest.secRecordSha256 = secRecordFingerprint(latest);
  assert.equal(prev.pat / prev.revenue, latest.pat / latest.revenue);
  const down = computeFilingForecast({ ...history, quarters }, cutoff);
  assert.equal(down.status, "available");
  assert.equal(down.backtest.predictions.at(-1)!.outcome, 1);
  Object.assign(latest, { pat: prev.pat, revenue: prev.revenue });
  latest.secRecordSha256 = secRecordFingerprint(latest);
  const tie = computeFilingForecast({ ...history, quarters }, cutoff);
  assert.equal(tie.status, "available");
  assert.equal(tie.backtest.predictions.at(-1)!.outcome, 0);
  assert.equal(tie.issueKey, down.issueKey);
  assert.notEqual(tie.historySha256, down.historySha256);
});

test("optional annotations do not enter forecast results or the origin fingerprint", () => {
  const annotated = history.quarters.map(row => ({ ...row, witness: "optional corroboration" }));
  assert.deepEqual(computeFilingForecast({ ...history, quarters: annotated }, cutoff), getPublicForecast(cutoff));
});

test("a late filing cannot count as a historical origin after its prospective window closed", () => {
  const quarters = structuredClone(history.quarters);
  const late = quarters.find(row => row.periodEnd === "2025-06-30")!;
  late.secAcceptedAt = "2025-09-30T00:00:00.000Z";
  late.secRecordSha256 = secRecordFingerprint(late);
  const study = computeFilingForecast({ ...history, quarters }, cutoff);
  assert.equal(study.status, "unavailable");
  assert.equal(study.reason, "ineligible-history");
});

test("later correction notices neither change original settlements nor mint another issue key", () => {
  const origin = history.quarters.at(-1)!;
  // Hypothetical changed PAT in a later filing; the real follow-up agreed.
  const notice = { periodEnd: origin.periodEnd, publishedAt: "2026-10-28T14:04:45Z", revenue: origin.revenue,
    pat: origin.pat - 1, exhibitUrl: history.followupExhibits["2026-09-30"] };
  const changed = { ...history, restatements: [notice] };
  assert.deepEqual(computeFilingForecast(changed, "2026-10-27"), getPublicForecast(cutoff));
  const study = computeFilingForecast(changed, cutoff);
  assert.equal(study.status, "available");
  assert.deepEqual(study.restatements, [notice]);
  assert.deepEqual({ ...study, restatements: [] }, getPublicForecast(cutoff));
  const revisedOriginal = { ...history, restatements: [{ ...notice, exhibitUrl: origin.exhibitUrl }] };
  assert.equal(computeFilingForecast(revisedOriginal, cutoff).status, "unavailable");
});
