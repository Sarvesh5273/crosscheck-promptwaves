import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { researchClock } from "../src/lib/clock.ts";
import { buildPortfolio, checkPortfolioUniverse, portfolioFor, type PortfolioMarket } from "../src/lib/portfolio.ts";

const privateDir = join(".local", "portfolio");
const archive = join("data", "portfolios");
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
  throw new Error("Usage: node scripts/build-portfolio.ts [--check]");
}
const check = args[0] === "--check";
const market: PortfolioMarket = JSON.parse(readFileSync(join(privateDir, "market.json"), "utf8"));
const research = JSON.parse(readFileSync(join("data", "universe", "research.json"), "utf8"));
const review = JSON.parse(readFileSync(join("data", "universe", "provenance.json"), "utf8"));
checkPortfolioUniverse(market);
const { reviewDate } = researchClock();
const retrievedMs = Date.parse(market.retrievedAt);
if (!Number.isFinite(retrievedMs) || retrievedMs > Date.now()) throw new Error("Invalid or future-dated market retrieval");
const existing = portfolioFor(reviewDate, archive);
if (check && !existing) throw new Error("No published portfolio to verify");
const asOf = check ? existing!.asOf : reviewDate;
// An exact reconstruction uses the original receipt clock, even when the same
// pinned vendor bytes are downloaded again. The old book must match in full;
// the frozen clock is never used to publish a new or corrected observation.
const pinned = existing?.asOf === asOf ? existing : null;
const input = pinned ? { ...market, retrievedAt: pinned.sources[0].retrievedAt } : market;
const { book, ledger } = buildPortfolio(input, asOf, check ? existing!.observationDate : asOf, research, review);

/** Install complete bytes atomically. Never replace a receipt, even in two concurrent builds. */
function install(directory: string, name: string, bytes: string, mode: number) {
  const file = join(directory, name);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  mkdirSync(directory, { recursive: true, mode: mode === 0o600 ? 0o700 : 0o755 });
  writeFileSync(temporary, bytes, { mode, flag: "wx" });
  try {
    try { linkSync(temporary, file); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (readFileSync(file, "utf8") !== bytes) throw new Error(`Immutable ${name} conflicts with this reconstruction`);
  } finally { unlinkSync(temporary); }
}

if (check) {
  if (book.id !== existing!.id) throw new Error("Derived portfolio differs from the published reconstruction");
  const ledgerFile = join(privateDir, `ledger-${book.backtest.ledgerSha256}.json`);
  if (existsSync(ledgerFile) && createHash("sha256").update(readFileSync(ledgerFile)).digest("hex") !== book.backtest.ledgerSha256) {
    throw new Error("Private ledger does not match the published digest");
  }
} else {
  if (existing?.asOf === asOf && existing.id !== book.id) throw new Error(`Immutable book already exists for ${asOf}`);
  install(privateDir, `ledger-${book.backtest.ledgerSha256}.json`, JSON.stringify(ledger), 0o600);
  install(archive, `${book.id}.json`, JSON.stringify(book, null, 2) + "\n", 0o644);
  install(archive, `${asOf}.json`, JSON.stringify({ id: book.id }) + "\n", 0o644);
  if (portfolioFor(asOf, archive)?.id !== book.id) throw new Error("Archive readback failed");
}
console.log(JSON.stringify({
  status: check ? "verified" : "published", id: book.id, asOf, observationDate: book.observationDate,
  trainingStart: book.backtest.trainingStart, simulationStart: book.backtest.simulationStart,
  simulatedSessions: book.backtest.sessions, nav: book.nav, sources: book.sources.length,
  ledgerSha256: book.backtest.ledgerSha256,
}, null, 2));
