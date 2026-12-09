import { createHash } from "node:crypto";
import type { FinancialCapture, FinancialColumn } from "../../src/lib/financials.ts";

// Artificial statement for unit tests only. Column names/units exercise the
// supported parser schema; all monetary values, coordinates and sources are invented.
export const cols: FinancialColumn[] = ["quarter", "priorQuarter", "halfYear", "priorHalfYear"];
function byColumn<T>(map: (column: FinancialColumn, index: number) => T) {
  return Object.fromEntries(cols.map((c, i) => [c, map(c, i)])) as Record<FinancialColumn, T>;
}
export function capture(edit?: (r: FinancialCapture) => void): FinancialCapture {
  const box = (i: number) => [i * 10, 10, i * 10 + 5, 15];
  const fields: [string, number, number][] = [
    ["Revenue from operations", 800, 600], ["Other income, net", 20, 20], ["Total income", 820, 620],
    ["Employee benefit expenses", 100, 80], ["Cost of technical sub-contractors", 50, 40],
    ["Travel expenses", 10, 10], ["Cost of software packages and others", 80, 60],
    ["Communication expenses", 10, 10], ["Consultancy and professional charges", 15, 10],
    ["Depreciation and amortization expenses", 20, 15], ["Finance cost", 5, 5], ["Other expenses", 10, 10],
    ["Total expenses", 300, 240], ["Profit before tax", 520, 380], ["Current tax", 100, 60],
    ["Deferred tax", -10, -5], ["Profit for the period", 430, 325], ["Owners of the Company", 427, 322],
    ["Non-controlling interests", 3, 3],
  ];
  const source = { url: "https://example.invalid/test.pdf", sha256: "", retrievedAt: "2030-01-02", pdfPage: 1 };
  const r: FinancialCapture = {
    version: "artificial-financials-unit-test", issuer: "Unit-test issuer", published: "2030-01-01",
    source, exchangeCopy: { ...source, url: "https://example.invalid/test-copy.pdf" },
    scope: "INFOSYS LIMITED AND SUBSIDIARIES", basis: "Ind AS", unit: "INR crore",
    printedUnit: "(In ₹ crore, except equity share and per equity share data)", heading: "Test statement",
    printedPage: 1, pageSizePt: [500, 800],
    columns: byColumn((c, i) => {
      const year = c.startsWith("prior") ? "2025" : "2026";
      return { year, end: `${year}-09-30`, months: i < 2 ? 3 : 6,
        header: `${i < 2 ? "Three" : "Six"} months ended September 30,`, headerBox: box(i), yearBox: box(i) };
    }),
    rows: fields.map(([label, now, prior], index) => ({
      label, note: null, section: index >= fields.length - 2 ? "Profit attributable to:" : null,
      cells: byColumn((_, i) => {
        const value = (i % 2 ? prior : now) * (i < 2 ? 1 : 2);
        return { printed: value < 0 ? `(${-value})` : String(value), box: box(i) };
      }),
    })),
  };
  edit?.(r);
  r.source.sha256 = createHash("sha256").update(JSON.stringify(r.rows)).digest("hex");
  r.exchangeCopy.sha256 = r.source.sha256;
  return r;
}
