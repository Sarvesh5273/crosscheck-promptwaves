import assert from "node:assert/strict";
import test from "node:test";
import { getPublicFxForecast } from "../src/lib/public-fx.ts";

const receiptTime = "2026-12-09T19:00:33.133Z";
const deadline = "2026-12-10T10:00:00.000Z";

function available(at = receiptTime) {
  const result = getPublicFxForecast(at);
  assert.equal(result.status, "available");
  return result;
}

test("abstains before receipt completion, even after publication or partial acquisition", () => {
  for (const cutoff of ["2026-07-31T23:59:59Z", "2026-12-09T18:59:57.086Z",
    "2026-12-09T19:00:33.132Z", "2026-12-09", "2026-12-09T20:00:00",
    "2026-11-31T20:00:00Z", "invalid"]) {
    const result = getPublicFxForecast(cutoff);
    assert.equal(result.status, "unavailable");
    assert.deepEqual(Object.keys(result).sort(), ["status", "summary"]);
  }
  assert.equal(available("2026-12-10T00:30:33.133+05:30").availableAt, receiptTime);
});

test("signed-desk candidate has a stable origin-only identity and exclusive pre-fixing deadline", () => {
  const result = available();
  assert.equal(result.issueBefore, deadline);
  assert.equal(result.issueKey, "ecb:EXR.D.INR.EUR.SP00.A:higher-after-20-publications:v1:2026-12-09");
  assert.equal(result.issuanceWindowOpen, true);
  assert.equal(available("2026-12-10T09:59:59.999Z").issuanceWindowOpen, true);
  const later = available(deadline);
  assert.equal(later.issuanceWindowOpen, false);
  assert.equal(later.issueKey, result.issueKey);
  assert.equal(later.probability, result.probability);
  assert.match(later.summary, /research only/i);
  assert.ok(!("issuedAt" in result));
});

test("attributed, bounded ECB input matches the independently fetched endpoints", () => {
  const { source, origin, study } = available();
  assert.deepEqual(study.coverage, {
    requestedFrom: "2015-01-01", requestedThrough: "2026-12-09", observations: 3057,
    weekdayClosures: 58, missingScheduledDates: [],
    first: { TIME_PERIOD: "2015-01-02", OBS_VALUE: "76.3" },
    last: { TIME_PERIOD: "2026-12-09", OBS_VALUE: "100.6385" },
  });
  assert.deepEqual(origin, study.coverage.last);
  assert.equal(source.agencyCode, "4F0");
  assert.equal(source.sourceAgency, "European Central Bank (ECB)");
  assert.equal(source.receipts.series.sha256, "0f3a7a50180f5c626408384821737482b8bf77fc69b3ab33398ea9cf646984f9");
  for (const [key, receipt] of Object.entries(source.receipts)) {
    assert.equal(new URL(receipt.url).hostname, "data-api.ecb.europa.eu");
    assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Date.parse(study.declaredAt) < Date.parse(receipt.receivedAt));
    assert.ok(Date.parse(receipt.receivedAt) <= Date.parse(receiptTime));
    if (key === "first" || key === "last") {
      assert.equal(new URL(receipt.url).searchParams.get(`${key}NObservations`), "1");
    }
  }
});

test("reconstructs the matched Brier scores from settled directions, never the in-progress window", () => {
  const { study, probability, benchmarks, horizonObservations } = available();
  const outcomes = [...study.primary.settledDirections].map(Number);
  assert.equal(outcomes.length, 152);
  assert.equal(study.primary.lastSettledDate, "2026-11-17");
  assert.equal(horizonObservations * outcomes.length + 1 + study.primary.observationsSinceSettlement, 3057);
  let positives = outcomes[0];
  let empiricalLoss = 0, repeatLoss = 0;
  for (let i = 1; i < outcomes.length; i++) {
    const p = (positives + 1) / (i + 2);
    empiricalLoss += (outcomes[i] - p) ** 2;
    repeatLoss += (outcomes[i] - outcomes[i - 1]) ** 2;
    positives += outcomes[i];
  }
  assert.equal(positives, study.primary.higher);
  assert.equal(probability, 83 / 154);
  assert.equal(benchmarks.priorDirectionProbability, outcomes.at(-1));
  const n = outcomes.length - 1;
  assert.equal(study.score.n, n);
  assert.equal(study.score.empiricalBrier, Number((empiricalLoss / n).toFixed(10)));
  assert.equal(study.score.priorDirectionBrier, Number((repeatLoss / n).toFixed(10)));
  assert.equal(study.score.constantBrier, 0.25);
  assert.equal(study.offsets.length, 20);
  study.offsets.forEach((row, offset) => {
    assert.equal(row.offset, offset);
    assert.equal(row.n, Math.floor((study.coverage.observations - 1 - offset) / horizonObservations) - 1);
    assert.ok(row.constantBrier < row.empiricalBrier);
  });
});
