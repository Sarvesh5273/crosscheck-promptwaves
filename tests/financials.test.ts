import assert from "node:assert/strict";
import test from "node:test";
import { extractFinancialRows, financialObservations, financialPacketObservations, infosysFinancials, parseCrore, ratioPercent, yearOverYearGrowth, type FinancialCapture, type FinancialCell } from "../src/lib/financials.ts";
import { capture, cols } from "./fixtures/financials.ts";
import { reconcileProfitChange } from "../src/lib/profit-bridge.ts";

test("the browser and filing bridge share signed net-tax reconciliation", () => {
  assert.equal(reconcileProfitChange(12, -3, 4, -2, 7), 7);
  assert.throws(() => reconcileProfitChange(12, -3, 4, 2, 7), /does not reconcile/);
  assert.throws(() => reconcileProfitChange(Infinity, 0, 0, 0, Infinity), /does not reconcile/);
});

test("quarter, half-year, signed tax and profit attribution reconcile from the printed cells", () => {
  const { rows, metrics } = infosysFinancials(capture());
  for (const c of cols) {
    assert.equal(rows.owners.cells[c].value + rows.noncontrolling.cells[c].value, rows.profit.cells[c].value);
    assert.ok(rows.deferredTax.cells[c].value < 0);
  }
  for (const [period, multiplier] of [["quarter", 1], ["halfYear", 2]] as const) {
    const q = metrics[period];
    assert.equal(q.bridge.change, 105 * multiplier);
    assert.equal(q.bridge.taxChange, 35 * multiplier);
    assert.equal(q.revenueGrowth.value, (800 / 600 - 1) * 100);
    assert.equal(q.profitGrowth.value, (430 / 325 - 1) * 100);
    assert.equal(q.netMargin.change.value, 430 / 800 * 100 - 325 / 600 * 100);
    assert.equal(q.netMargin.change.unit, "pp");
    assert.deepEqual(q.components.slice(0, 3).map(c => c.id), ["employee", "software", "subcontractors"]);
    assert.equal(q.components[0].share.value, 100 / 300 * 100);
  }
  assert.deepEqual(metrics.quarter.netMargin.change.inputs, ["profit.quarter", "revenue.quarter", "profit.priorQuarter", "revenue.priorQuarter"]);
  assert.deepEqual(metrics.halfYear.profitGrowth.inputs, ["profit.halfYear", "profit.priorHalfYear"]);
});

test("unsupported units, periods, attribution, missing, ambiguous, misaligned and unreconciled cells fail closed", () => {
  const bad = (edit: (r: FinancialCapture) => void, error: RegExp) => assert.throws(() => extractFinancialRows(capture(edit)), error);
  bad(r => { r.scope = "Standalone"; }, /consolidated/);
  bad(r => { r.basis = "IFRS"; }, /Ind AS/);
  bad(r => { r.unit = "USD million"; }, /INR crore/);
  bad(r => { r.printedUnit = "(in millions)"; }, /INR crore/);
  bad(r => { r.columns.quarter = r.columns.halfYear; }, /period/);
  bad(r => { r.columns.priorQuarter.year = "2032"; }, /period/);
  bad(r => { r.columns.priorHalfYear.end = "2025-06-30"; }, /period/);
  bad(r => { r.columns.halfYear.header = r.columns.quarter.header; }, /period/);
  bad(r => { r.rows.shift(); }, /Incomplete/);
  bad(r => { r.rows[1] = r.rows[0]; }, /ambiguous/);
  bad(r => { Reflect.deleteProperty(r.rows[0].cells, "quarter"); }, /Missing/);
  bad(r => { r.rows[0].cells.quarter = r.rows[0].cells.priorQuarter; }, /misaligned/);
  bad(r => { r.rows[0].cells.quarter.printed = ""; }, /Invalid printed/);
  bad(r => { r.rows[0].cells.halfYear.printed = "42"; }, /does not reconcile: halfYear/);
  bad(r => { r.rows.at(-1)!.cells.quarter.printed = "0"; }, /does not reconcile/);
  bad(r => { r.rows.at(-1)!.section = "Other"; }, /attribution section/);
});

test("growth and shares cannot mix periods, units, scope, versions or incomparable rows", () => {
  const rows = extractFinancialRows(capture());
  const { quarter, priorQuarter, halfYear } = rows.profit.cells;
  assert.throws(() => yearOverYearGrowth("growth", quarter, halfYear), /periods/);
  assert.throws(() => yearOverYearGrowth("growth", priorQuarter, quarter), /periods/);
  assert.throws(() => yearOverYearGrowth("growth", quarter, rows.owners.cells.priorQuarter), /line items/);
  assert.throws(() => yearOverYearGrowth("growth", { ...quarter, end: "2026-02-31" }, priorQuarter), /Invalid financial period/);
  assert.throws(() => ratioPercent("margin", { ...quarter, months: 0 }, rows.revenue.cells.quarter), /Invalid financial period/);
  assert.throws(() => ratioPercent("margin", quarter, rows.revenue.cells.halfYear), /periods/);
  assert.throws(() => ratioPercent("margin", quarter, rows.revenue.cells.priorQuarter), /periods/);
  for (const change of [{ unit: "INR lakh" }, { scope: "Standalone" }, { version: "later" }, { value: 0 }]) {
    assert.throws(() => yearOverYearGrowth("growth", quarter, { ...priorQuarter, ...change }), /Incompatible/);
  }
});

test("nonpositive bases withhold growth; zero and losses as numerators remain meaningful", () => {
  const rows = extractFinancialRows(capture());
  const substitute = (c: FinancialCell, printed: string) => ({ ...c, printed, value: parseCrore(printed) });
  const { quarter, priorQuarter } = rows.profit.cells;
  const revenue = rows.revenue.cells.quarter;
  for (const base of ["0", "(100)"]) {
    const growth = yearOverYearGrowth("growth", quarter, substitute(priorQuarter, base));
    assert.equal(growth.value, null);
    assert.match(growth.unavailableReason!, /positive comparison base/);
    assert.equal(ratioPercent("margin", quarter, substitute(revenue, base)).value, null);
  }
  assert.equal(yearOverYearGrowth("growth", substitute(quarter, "0"), priorQuarter).value, -100);
  assert.equal(yearOverYearGrowth("growth", substitute(quarter, "(100)"), substitute(priorQuarter, "100")).value, -200);
  assert.equal(ratioPercent("margin", substitute(quarter, "(100)"), substitute(revenue, "500")).value, -20);
  assert.equal(parseCrore("(1,234)"), -1234);
  for (const invalid of ["", "—", "N/A", "1,23", "(100", "100)", "1 000", "₹100", "9,007,199,254,740,992"]) {
    assert.throws(() => parseCrore(invalid));
  }
});

test("published observations use pinned operands, citation and cutoff even after display metrics change", () => {
  const pinned = infosysFinancials(capture(r => {
    for (const { cells } of r.rows) [cells.quarter.printed, cells.priorQuarter.printed] = [cells.priorQuarter.printed, cells.quarter.printed];
  }));
  const verified = financialPacketObservations("2030-01-01", pinned);
  assert.match(verified[0].statement, /profit fell.*revenue from operations fell/i);
  assert.deepEqual(verified[0].trends, [{ metric: "profit", direction: "down" }, { metric: "revenue", direction: "down" }]);
  assert.equal(verified[0].growthComparison?.relation, "higher");
  assert.deepEqual(verified[1].trends, [{ metric: "margin", direction: "up" }]);
  assert.match(verified[1].statement, /change of [0-9.]+ pp/);
  pinned.metrics.quarter = infosysFinancials(capture()).metrics.quarter;
  assert.throws(() => financialPacketObservations("2030-01-01", pinned), /do not match the printed cells/);
  assert.deepEqual(financialObservations("2029-12-31", pinned), []);
  const observations = financialObservations("2030-01-01", pinned);
  assert.deepEqual(observations.map(o => o.id), ["profit_growth", "profit_margin", "expense_growth", "expense_mix"]);
  assert.match(observations[0].statement, /profit fell.*revenue from operations fell/i);
  assert.match(observations[2].statement, /expenses fell/i);
  for (const o of observations) {
    assert.equal(o.sourceDigest, pinned.receipt.source.sha256);
    assert.ok(o.sources.every(s => s.url === pinned.receipt.url && s.locator.includes(pinned.receipt.version)));
  }
});

test("identical quarters and tied expense leaders do not imply growth or an exclusive leader", () => {
  const pinned = infosysFinancials(capture(r => {
    for (const row of r.rows) row.cells.quarter.printed = row.cells.priorQuarter.printed;
    r.rows.find(row => row.label === "Employee benefit expenses")!.cells.quarter.printed = "70";
    r.rows.find(row => row.label === "Cost of software packages and others")!.cells.quarter.printed = "70";
  }));
  const [profit, margin, expenses, mix] = financialObservations(undefined, pinned);
  for (const o of [profit, margin, expenses]) assert.match(o.reading!, /equal to/);
  assert.match(mix.reading!, /tied for the largest/);
});

test("an unavailable profit growth base withholds only its dependent observation", () => {
  const pinned = infosysFinancials(capture(r => {
    for (const [label, amount] of [["Profit for the period", "0"], ["Owners of the Company", "(3)"], ["Current tax", "385"]]) {
      r.rows.find(row => row.label === label)!.cells.priorQuarter.printed = amount;
    }
  }));
  assert.deepEqual(financialObservations(undefined, pinned).map(o => o.id), ["profit_margin", "expense_growth", "expense_mix"]);
});
