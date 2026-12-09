import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { forecastVersions } from "../src/lib/forecast-book.ts";
import { computeSensitivity } from "../src/lib/sensitivity.ts";

// Print derived aggregates to stdout. This command neither issues nor saves a forecast.
const [file, asOf, ...extra] = process.argv.slice(2);
if (!file || !asOf || extra.length) {
  console.error("Usage: node scripts/forecast-sensitivity.ts <verified-series.json> <asOf>");
  process.exitCode = 2;
} else {
  try {
    const bytes = readFileSync(file);
    const summary = computeSensitivity(JSON.parse(bytes.toString("utf8")), asOf);
    const receipt = forecastVersions(asOf).find(card => card.status === "available" &&
      card.asOf === asOf && card.version === summary.forecastVersion);
    console.log(JSON.stringify({
      ...summary, forecastReceiptId: receipt?.id ?? null,
      sourceFileSha256: createHash("sha256").update(bytes).digest("hex"),
    }, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
