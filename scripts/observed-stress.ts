import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { researchClock } from "../src/lib/clock.ts";
import { computeObservedStress, observedStressFor } from "../src/lib/observed-stress.ts";
import { portfolioFor, type PortfolioMarket } from "../src/lib/portfolio.ts";

const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && args[0] !== "--check")) throw new Error("Usage: node scripts/observed-stress.ts [--check]");
const book = portfolioFor(researchClock().reviewDate);
if (!book) throw new Error("No eligible private portfolio book");
const market: PortfolioMarket = JSON.parse(readFileSync(join(".local", "portfolio", "market.json"), "utf8"));
if (Date.parse(market.retrievedAt) > Date.now()) throw new Error("Future-dated market capture");
const report = computeObservedStress(market, book);
const dir = join("data", "portfolio-risk");
if (args[0] !== "--check") {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  try {
    try { linkSync(tmp, join(dir, `${book.id}.json`)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  } finally { unlinkSync(tmp); }
}
if (observedStressFor(book)?.id !== report.id) throw new Error("Missing or conflicting immutable observed-stress receipt");
console.log(JSON.stringify({ bookId: book.id, id: report.id, asOf: report.asOf, pairs: report.pairs, simultaneous: report.simultaneous }));
