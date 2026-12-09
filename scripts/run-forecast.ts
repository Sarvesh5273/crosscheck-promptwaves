import { readFileSync } from "node:fs";
import { saveForecast } from "../src/lib/forecast-book.ts";

const [file, asOf, option, ...extra] = process.argv.slice(2);
if (!file || !asOf || (option !== undefined && option !== "--checkpoint") || extra.length) {
  console.error("Usage: node scripts/run-forecast.ts <verified-series.json> <asOf> [--checkpoint]");
  process.exitCode = 2;
} else {
  try {
    const series = JSON.parse(readFileSync(file, "utf8"));
    const card = saveForecast(series, asOf, { checkpoint: option === "--checkpoint" });
    console.log(JSON.stringify(card, null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
