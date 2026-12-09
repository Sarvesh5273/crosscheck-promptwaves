import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { reconcileProfitChange } from "./profit-bridge.ts";
import type { ApprovedObservation } from "./research-packet.ts";

const labels = {
  revenue: "Revenue from operations",
  otherIncome: "Other income, net",
  totalIncome: "Total income",
  employee: "Employee benefit expenses",
  subcontractors: "Cost of technical sub-contractors",
  travel: "Travel expenses",
  software: "Cost of software packages and others",
  communication: "Communication expenses",
  consultancy: "Consultancy and professional charges",
  depreciation: "Depreciation and amortization expenses",
  finance: "Finance cost",
  otherExpenses: "Other expenses",
  expenses: "Total expenses",
  pretax: "Profit before tax",
  currentTax: "Current tax",
  deferredTax: "Deferred tax",
  profit: "Profit for the period",
  owners: "Owners of the Company",
  noncontrolling: "Non-controlling interests",
} as const;
const componentIds = ["employee", "subcontractors", "travel", "software", "communication", "consultancy", "depreciation", "finance", "otherExpenses"] as const;
const columns = ["quarter", "priorQuarter", "halfYear", "priorHalfYear"] as const;
// Private operator capture; only the row/column contract belongs in this release.
const capturePath = "data/financials/infosys-fy27-q2-v1.json";
const pdfSource = z.looseObject({
  url: z.url({ protocol: /^https$/ }), pdfPage: z.number().int().positive(),
  retrievedAt: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const box = z.array(z.number()).length(4);
const captureSchema = z.looseObject({
  version: z.string().min(1), issuer: z.string().min(1), scope: z.string(), basis: z.string(),
  unit: z.string(), printedUnit: z.string(), published: z.iso.date(), heading: z.string(),
  printedPage: z.number().int().positive(), source: pdfSource, exchangeCopy: pdfSource,
  columns: z.record(z.enum(columns), z.looseObject({
    header: z.string(), months: z.number().int(), end: z.iso.date(), year: z.string(), yearBox: box,
  })),
  rows: z.array(z.looseObject({
    label: z.string(), note: z.string().nullable(), section: z.string().nullable(),
    cells: z.record(z.enum(columns), z.looseObject({ printed: z.string(), box })),
  })),
});
export type FinancialCapture = z.infer<typeof captureSchema>;

function operatorCapture(): FinancialCapture {
  try {
    return captureSchema.parse(JSON.parse(readFileSync(/* turbopackIgnore: true */ capturePath, "utf8")));
  } catch (cause) {
    throw new Error(`Detailed financials unavailable: supply a valid reviewed operator capture at ${capturePath}.`, { cause });
  }
}
export type FinancialRowId = keyof typeof labels;
export type FinancialColumn = typeof columns[number];
type CellId = `${FinancialRowId}.${FinancialColumn}`;
export type FinancialCell = {
  id: CellId; row: FinancialRowId; column: FinancialColumn; printed: string; value: number;
  unit: string; scope: string; version: string; months: number; end: string; box: number[];
};
export type FinancialRow = {
  label: string; note: string | null; section: string | null; cells: Record<FinancialColumn, FinancialCell>;
};
type FinancialRows = Record<FinancialRowId, FinancialRow>;

const reviewedBasis = {
  scope: "INFOSYS LIMITED AND SUBSIDIARIES", unit: "INR crore", basis: "Ind AS",
  printedUnit: "(In ₹ crore, except equity share and per equity share data)",
};
type MonetaryBasis = Pick<FinancialCell, "scope" | "unit">;
function sameMonetaryBasis(a: MonetaryBasis, b: MonetaryBasis) {
  return a.scope === b.scope && a.unit === b.unit;
}

function validDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}
function priorYearEnd(end: string) {
  return `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
}

function keyed<K extends string, V>(keys: readonly K[], getValue: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map(key => [key, getValue(key)])) as Record<K, V>;
}

/** Blank cells and dashes are not zeroes. Parentheses in these monetary rows denote negatives. */
export function parseCrore(printed: string): number {
  const match = typeof printed === "string" && /^(\()?((?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*))(\))?$/.exec(printed);
  if (!match || Boolean(match[1]) !== Boolean(match[3])) throw new Error(`Invalid printed amount: ${printed}`);
  const amount = Number(match[2].replaceAll(",", "")) * (match[1] ? -1 : 1);
  if (!Number.isSafeInteger(amount)) throw new Error(`Unsafe printed amount: ${printed}`);
  return amount;
}

function checkPeriodHeaders(capture: FinancialCapture, periodEnd: string) {
  const monthDay = new Date(`${periodEnd}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long", day: "numeric", timeZone: "UTC",
  });
  for (const column of columns) {
    const c = capture.columns[column];
    const months = column === "quarter" || column === "priorQuarter" ? 3 : 6;
    const end = column.startsWith("prior") ? priorYearEnd(periodEnd) : periodEnd;
    if (!c || c.months !== months || c.year !== end.slice(0, 4) || c.end !== end ||
        c.header !== `${months === 3 ? "Three" : "Six"} months ended ${monthDay},`) {
      throw new Error(`Incorrect period for ${periodEnd}: ${column}`);
    }
  }
}

/** Extract by exact monetary row label, attribution section and both levels of the column header. */
export function extractFinancialRows(capture: FinancialCapture): FinancialRows {
  if (!sameMonetaryBasis(capture, reviewedBasis) || capture.basis !== reviewedBasis.basis ||
      capture.printedUnit !== reviewedBasis.printedUnit) throw new Error("Expected consolidated Ind AS, INR crore");
  checkPeriodHeaders(capture, "2026-09-30");
  const ids = Object.keys(labels) as FinancialRowId[];
  if (capture.rows.length !== ids.length) throw new Error("Incomplete or unexpected statement rows");
  const rows = keyed(ids, row => {
    const matches = capture.rows.filter(r => r.label === labels[row]);
    if (matches.length !== 1) throw new Error(`Missing or ambiguous row: ${labels[row]}`);
    const { label, note, section, cells: raw } = matches[0];
    if ((row === "owners" || row === "noncontrolling") && section !== "Profit attributable to:") {
      throw new Error(`Wrong profit attribution section: ${label}`);
    }
    const cells = keyed(columns, (column): FinancialCell => {
      const cell = raw[column];
      const { months, end, yearBox } = capture.columns[column];
      if (!cell || !cell.box || cell.box.length !== 4 || !cell.box.every(Number.isFinite) ||
          Math.abs(cell.box[2] - yearBox[2]) >= 2) throw new Error(`Missing or misaligned cell: ${label} / ${column}`);
      return { id: `${row}.${column}`, row, column, months, end, printed: cell.printed,
        value: parseCrore(cell.printed), box: [...cell.box], scope: capture.scope, unit: capture.unit, version: capture.version };
    });
    return { label, note, section, cells };
  });
  for (const column of columns) {
    const amount = (row: FinancialRowId) => rows[row].cells[column].value;
    if (componentIds.reduce((sum, id) => sum + amount(id), 0) !== amount("expenses") ||
        amount("revenue") + amount("otherIncome") !== amount("totalIncome") ||
        amount("totalIncome") - amount("expenses") !== amount("pretax") ||
        amount("pretax") - amount("currentTax") - amount("deferredTax") !== amount("profit") ||
        amount("owners") + amount("noncontrolling") !== amount("profit")) {
      throw new Error(`Statement does not reconcile: ${column}`);
    }
  }
  return rows;
}

export type FinancialMetric = {
  label: string; value: number | null; unit: "%" | "pp"; inputs: CellId[]; formula: string;
  unavailableReason: string | null;
};

function comparable(a: FinancialCell, b: FinancialCell, yearOnYear: boolean) {
  if (a.unit !== reviewedBasis.unit || !sameMonetaryBasis(a, b) || b.version !== a.version ||
      a.value !== parseCrore(a.printed) || b.value !== parseCrore(b.printed)) throw new Error("Incompatible financial cells");
  for (const cell of [a, b]) {
    if (![3, 6].includes(cell.months) || !validDay(cell.end)) throw new Error("Invalid financial period");
  }
  const matchedDate = yearOnYear ? a.row === b.row && priorYearEnd(a.end) === b.end : a.end === b.end;
  if (a.months !== b.months || !matchedDate) throw new Error("Incompatible financial periods or line items");
}

// Parentheses are negative in the filing but grouping symbols in a formula.
const operand = (cell: FinancialCell) => cell.printed.replace(/^\((.+)\)$/, "−$1");

export function yearOverYearGrowth(label: string, current: FinancialCell, prior: FinancialCell): FinancialMetric {
  comparable(current, prior, true);
  return {
    label, unit: "%", inputs: [current.id, prior.id], formula: `(${operand(current)} / ${operand(prior)} − 1) × 100`,
    value: prior.value > 0 ? (current.value / prior.value - 1) * 100 : null,
    unavailableReason: prior.value > 0 ? null : "Year-over-year growth requires a positive comparison base.",
  };
}

export function ratioPercent(label: string, numerator: FinancialCell, denominator: FinancialCell): FinancialMetric {
  comparable(numerator, denominator, false);
  return {
    label, unit: "%", inputs: [numerator.id, denominator.id], formula: `${operand(numerator)} / ${operand(denominator)} × 100`,
    value: denominator.value > 0 ? numerator.value / denominator.value * 100 : null,
    unavailableReason: denominator.value > 0 ? null : "Share or margin requires a positive denominator.",
  };
}

function ratioComparison(label: string, top: FinancialRow, bottom: FinancialRow, now: FinancialColumn, then: FinancialColumn) {
  comparable(top.cells[now], top.cells[then], true);
  comparable(bottom.cells[now], bottom.cells[then], true);
  const current = ratioPercent(label, top.cells[now], bottom.cells[now]);
  const prior = ratioPercent(label, top.cells[then], bottom.cells[then]);
  const change: FinancialMetric = {
    label: `${label}: YoY change`, unit: "pp", inputs: [...current.inputs, ...prior.inputs],
    formula: `(${current.formula}) − (${prior.formula})`,
    value: current.value !== null && prior.value !== null ? current.value - prior.value : null,
    unavailableReason: current.unavailableReason ?? prior.unavailableReason,
  };
  return { current, prior, change };
}

function periodMetrics(rows: FinancialRows, now: FinancialColumn, then: FinancialColumn) {
  const growth = (id: FinancialRowId) => yearOverYearGrowth(`${labels[id]}: YoY growth`, rows[id].cells[now], rows[id].cells[then]);
  const bridge = earningsBridge({ rows }, now === "quarter" ? "quarter" : "halfYear");
  return {
    bridge: { change: bridge.change, taxChange: bridge.taxChange, formula: bridge.formula,
      inputs: bridge.terms.flatMap(t => [t.current.id, t.prior.id]) },
    revenueGrowth: growth("revenue"), profitGrowth: growth("profit"), expenseGrowth: growth("expenses"),
    netMargin: ratioComparison("Profit for the period / revenue from operations", rows.profit, rows.revenue, now, then),
    expenseRatio: ratioComparison("Total expenses / revenue from operations", rows.expenses, rows.revenue, now, then),
    components: componentIds.map(id => ({
      id, growth: growth(id),
      share: ratioPercent(`${labels[id]} / total expenses`, rows[id].cells[now], rows.expenses.cells[now]),
    })).sort((a, b) => rows[b.id].cells[now].value - rows[a.id].cells[now].value),
  };
}

export function infosysFinancials(input: FinancialCapture = operatorCapture()) {
  const capture = structuredClone(input);
  const { rows: _raw, ...receipt } = capture;
  const rows = extractFinancialRows(capture);
  return {
    receipt: { ...receipt, url: `${receipt.source.url}#page=${receipt.source.pdfPage}` }, rows,
    metrics: { quarter: periodMetrics(rows, "quarter", "priorQuarter"), halfYear: periodMetrics(rows, "halfYear", "priorHalfYear") },
  };
}
export type InfosysFinancials = ReturnType<typeof infosysFinancials>;

/** Reconcile the *change* in group profit, not a causal model of operating efficiency.
 * Deferred tax is signed in the filing. No percentage growth is needed for a negative component. */
export function earningsBridge(financials: { rows: FinancialRows }, period: "quarter" | "halfYear" = "quarter") {
  const prior = period === "quarter" ? "priorQuarter" : "priorHalfYear";
  const terms = (["revenue", "otherIncome", "expenses", "currentTax", "deferredTax", "profit"] as const).map(row => {
    const { label, cells } = financials.rows[row];
    const a = cells[period], b = cells[prior];
    comparable(a, b, true);
    return { row, label, current: a, prior: b, change: a.value - b.value };
  });
  const [revenue, other, expense, currentTax, deferredTax, profit] = terms;
  const taxChange = currentTax.change + deferredTax.change;
  const change = reconcileProfitChange(revenue.change, other.change, expense.change, taxChange, profit.change);
  return { terms, taxChange, change, formula: `${revenue.change} + (${other.change}) − (${expense.change}) − (${taxChange}) = ${change}` };
}

function formatted(metric: FinancialMetric) {
  if (metric.value === null) throw new Error(`Unavailable observation: ${metric.label}`);
  return `${metric.value.toFixed(2)}${metric.unit === "%" ? "%" : " pp"}`;
}

function growthDescription(value: number) {
  if (value === 0) return "did not change";
  return `${value > 0 ? "rose" : "fell"} by ${Math.abs(value).toFixed(2)}%`;
}

function relativeTo(change: number) {
  if (change === 0) return "equal to";
  return change > 0 ? "higher than" : "lower than";
}

/** Only dated, reviewed quarter facts enter the council. Each citation joins inputs to the original cells. */
function pinnedObservations(asOf: string | undefined, financials: InfosysFinancials, forPacket: boolean): ApprovedObservation[] {
  const { receipt } = financials;
  if (!validDay(receipt.published) || (asOf !== undefined && (!validDay(asOf) || asOf < receipt.published))) return [];
  if (!/^[a-f0-9]{64}$/.test(receipt.source.sha256)) throw new Error("Invalid financial source digest");
  // Reconcile and recalculate from the pinned printed cells, including their original
  // coordinates and period headers. Cached metrics are unnecessary for reproducing an atom.
  const rows = extractFinancialRows({ ...receipt, rows: Object.values(financials.rows) });
  const quarter = periodMetrics(rows, "quarter", "priorQuarter");
  if (forPacket && !isDeepStrictEqual(financials.metrics, { quarter, halfYear: periodMetrics(rows, "halfYear", "priorHalfYear") })) {
    throw new Error("Cached financial metrics do not match the printed cells.");
  }
  const direction = (n: number) => n > 0 ? "up" as const : n < 0 ? "down" as const : "flat" as const;
  const origin = { category: "filing" as const, sourceDigest: receipt.source.sha256 };
  const period = `${receipt.columns.quarter.header} ${receipt.columns.quarter.year}`;
  const comparison = `${period} versus the same quarter in ${receipt.columns.priorQuarter.year}`;
  const cite = (metric: FinancialMetric) => {
    const inputs = metric.inputs.map(id => {
      const [row, column] = id.split(".") as [FinancialRowId, FinancialColumn];
      const { label, section, note, cells } = rows[row];
      const c = receipt.columns[column];
      return `“${section ? section + " / " : ""}${label}”${note ? ` (note ${note})` : ""}, ${c.header} ${c.year}: ${cells[column].printed}`;
    });
    return {
      label: `${receipt.issuer} consolidated ${receipt.basis} · ${metric.label}`, url: receipt.url,
      locator: `PDF p. ${receipt.source.pdfPage} (printed p. ${receipt.printedPage}), ${receipt.unit}. ${inputs.join("; ")}. ${metric.formula} = ${formatted(metric)} (rounded). Receipt ${receipt.version}.`,
    };
  };
  const amounts = (row: FinancialRow) => `INR ${row.cells.quarter.printed} crore versus INR ${row.cells.priorQuarter.printed} crore`;
  const margin = quarter.netMargin;
  const { profitGrowth, revenueGrowth, expenseGrowth, expenseRatio, components } = quarter;
  const observations: ApprovedObservation[] = [];
  if (profitGrowth.value !== null && revenueGrowth.value !== null) {
    observations.push({
      ...origin, id: "profit_growth",
      trends: [{ metric: "profit", direction: direction(profitGrowth.value) }, { metric: "revenue", direction: direction(revenueGrowth.value) }],
      growthComparison: { left: "profit", right: "revenue", relation: profitGrowth.value > revenueGrowth.value ? "higher" :
        profitGrowth.value < revenueGrowth.value ? "lower" : "equal" },
      statement: `${comparison}: consolidated profit for the period was ${amounts(rows.profit)}. Profit ${growthDescription(profitGrowth.value)}; revenue from operations ${growthDescription(revenueGrowth.value)}.`,
      reading: `The year-over-year percentage change in group profit was ${relativeTo(profitGrowth.value - revenueGrowth.value)} the change in revenue from operations.`,
      limitation: "Profit includes non-controlling interests and tax; it is not profit solely attributable to owners or a cash-flow measure.",
      invalidatedBy: "A restatement changes consolidated profit for the period or comparable operating revenue.",
      sources: [cite(profitGrowth), cite(revenueGrowth)],
    });
  }
  if (margin.change.value !== null) {
    observations.push({
      ...origin, id: "profit_margin",
      trends: [{ metric: "margin", direction: direction(margin.change.value) }],
      statement: `${comparison}: profit for the period divided by revenue from operations was ${formatted(margin.current)} versus ${formatted(margin.prior)}, a change of ${formatted(margin.change)}.`,
      reading: `After-tax group profit per rupee of operating revenue was ${relativeTo(margin.change.value)} its year-earlier level.`,
      limitation: "This net margin includes other income, finance cost and tax. The ratio does not isolate operating efficiency or identify a cause.",
      invalidatedBy: "A restatement of either quarter’s consolidated profit or revenue changes the calculated margin comparison.",
      sources: [cite(margin.change)],
    });
  }
  if (expenseGrowth.value !== null && expenseRatio.change.value !== null) {
    observations.push({
      ...origin, id: "expense_growth",
      trends: [{ metric: "expenses", direction: direction(expenseGrowth.value) }],
      statement: `${comparison}: consolidated total expenses were ${amounts(rows.expenses)}. Expenses ${growthDescription(expenseGrowth.value)}. Total expenses / revenue from operations was ${formatted(expenseRatio.current)} versus ${formatted(expenseRatio.prior)}.`,
      reading: `Total expenses as a share of operating revenue were ${relativeTo(expenseRatio.change.value)} their year-earlier level.`,
      limitation: "Total expenses include finance cost. Their ratio to operating revenue is not the complement of the after-tax profit margin.",
      invalidatedBy: "Revised comparable expenses or revenue from operations change the expense ratio.",
      sources: [cite(expenseGrowth), cite(expenseRatio.change)],
    });
  }
  if (rows.expenses.cells.quarter.value > 0) {
    const amount = (rank: number) => rows[components[rank].id].cells.quarter.value;
    const top = components.slice(0, 3);
    const leader = rows[top[0].id].label;
    const ranked = amount(2) === amount(3) ? "three of the largest" : "the three largest";
    observations.push({
      ...origin, id: "expense_mix",
      statement: `${period}: ${ranked} consolidated expense rows were ${top.map(({ id, share }) => `${rows[id].label.toLowerCase()} (INR ${rows[id].cells.quarter.printed} crore, ${formatted(share)} of total expenses)`).join("; ")}.`,
      reading: amount(0) === amount(1) ? `“${leader}” tied for the largest expense amount this quarter.` : `The largest expense row this quarter was “${leader}”.`,
      limitation: "A component’s share of total expenses measures its size. It does not measure its causal impact on profitability or predict future costs.",
      invalidatedBy: "A reclassification or restatement changes the component amounts, ranking or total expense denominator.",
      sources: top.map(({ share }) => cite(share)),
    });
  }
  if (forPacket) {
    const bridge = earningsBridge({ rows });
    observations.push({
      ...origin, id: "profit_bridge",
      statement: `September-quarter year-over-year group profit change, INR crore: change in revenue + other income change − expense change − net tax change: ${bridge.formula}.`,
      reading: "Other income and tax also enter after-tax profit. Net margin does not isolate operating efficiency.",
      limitation: "This is an accounting reconciliation, not evidence of why customers, employees or tax authorities acted.",
      invalidatedBy: "A correction to a comparable income, expense or signed tax cell changes the reconciled profit difference.",
      sources: [{ label: "Infosys consolidated Ind AS · profit change reconciliation", url: receipt.url,
        locator: `Three months ended ${receipt.columns.quarter.end} / ${receipt.columns.priorQuarter.end} (₹ crore): ${bridge.terms.map(t =>
          `${t.label}: ${t.current.printed} / ${t.prior.printed}`).join("; ")}. Signed current + deferred tax. ${bridge.formula}.` }],
    });
  }
  return observations;
}

export function financialObservations(asOf?: string, financials: InfosysFinancials = infosysFinancials()) {
  return pinnedObservations(asOf, financials, false);
}

export function financialPacketObservations(asOf: string, financials: InfosysFinancials) {
  return pinnedObservations(asOf, financials, true);
}
