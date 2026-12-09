import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { buildPortfolio, type PortfolioMarket } from "../../src/lib/portfolio.ts";
import { capture } from "./financials.ts";

// Inputs for private-library unit tests only. They are written exclusively to
// disposable worker directories. The production source tree never reads these fixtures.
export function operatorUnit(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2030-02-02T05:00:00.000Z") });
  const cwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "research-unit-"));
  process.chdir(root);
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  function put(dir: string, name: string, value: unknown) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), JSON.stringify(value));
  }
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  for (const [id, year, before] of [["90321001", "2026", 9], ["90321002", "2002", 11]] as const) {
    const published = `${year}-12-04`, changeBps = 37, afterPct = before + .37;
    const passage = `The MPC decided to raise its repo rate by ${changeBps} bps to ${afterPct} per cent.`;
    put("data/policy-releases", `${id}.json`, {
      id: `rbi-pr-${id}`, url: `https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=${id}`,
      title: `Resolution of the MPC: December 3 to 4, ${year}`,
      published, retrieved: `${year}-12-05T00:00:00.000Z`, passage, locator: "Resolution body: first decision sentence in numbered paragraph 2.",
      beforePct: before, afterPct, changeBps, digest: hash(passage), sourceSha256: hash(`artificial bytes ${id}`),
      termsUrl: "https://www.rbi.org.in/Scripts/Disclaimer.aspx",
    });
  }
  put("data/financials", "infosys-fy27-q2-v1.json", capture());
  const sessions = Array.from({ length: 162 }, (_, i) => new Date(Date.UTC(2001, 0, i + 1)).toISOString().slice(0, 10));
  const market: PortfolioMarket = {
    exchange: "NSE", currency: "INR", sourceUrl: "https://example.invalid/unit-bars",
    retrievedAt: "2002-01-01T00:00:00Z", sessions,
    companies: [
      ["HDFCBANK", "INE040A01034", "Financial Services"], ["ICICIBANK", "INE090A01021", "Financial Services"],
      ["INFY", "INE009A01021", "Information Technology"], ["ITC", "INE154A01025", "Fast Moving Consumer Goods"],
    ].map(([symbol, isin, sector]) => ({ symbol, isin, sector, name: `Artificial ${symbol}`,
      basis: "raw-close-verified-no-splits-or-bonuses", verifiedFrom: sessions[0], verifiedThrough: sessions.at(-1)!,
      prices: sessions.map((date, i) => ({ date, open: i + 100, close: i + 101 })),
    })),
  };
  const { book } = buildPortfolio(market, "2002-01-02");
  put("data/portfolios", `${book.asOf}.json`, { id: book.id });
  put("data/portfolios", `${book.id}.json`, book);
  return root;
}
