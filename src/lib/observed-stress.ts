import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPortfolioUniverse, portfolioDigest, type PortfolioBook, type PortfolioMarket } from "./portfolio.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const method = "adjacent-verified-closes-marked-book-v1";

function checkBook(book: PortfolioBook) {
  if (book.kind !== "SIMULATED_PAPER_PORTFOLIO" || book.id !== book.digest || portfolioDigest(book) !== book.id ||
      !book.marketReview || book.sources.length !== 4 || book.positions.length !== 4 ||
      new Set(book.positions.map(p => p.symbol)).size !== 4 || book.observationDate > book.asOf ||
      book.observationDate !== book.backtest.observationDate) throw new Error("Invalid or unreviewed portfolio book");
}
function isoDay(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s) {
    throw new Error("Invalid session date");
  }
  return s;
}
function captureDay(stamp: string) {
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) throw new Error("Invalid source timestamp");
  return new Date(Date.parse(stamp) + 330 * 60_000).toISOString().slice(0, 10);
}
function paise(rupees: number) {
  const n = Math.round(rupees * 100);
  if (!Number.isSafeInteger(n) || rupees < 0 || Math.abs(rupees * 100 - n) > 1e-6) throw new Error("Invalid INR amount");
  return n;
}

// Compare exact ratios of integer paise. Two mathematically identical moves
// must tie even when the original close levels differed. No prices are exported.
type Ratio = { n: bigint; d: bigint };
const less = (a: Ratio, b: Ratio) => a.n * b.d < b.n * a.d;
const equal = (a: Ratio, b: Ratio) => a.n * b.d === b.n * a.d;
const add = (a: Ratio, b: Ratio): Ratio => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const scale = (r: Ratio, units: number): Ratio => ({ n: r.n * BigInt(units), d: r.d });
const fraction = (r: Ratio) => Number(r.n) / Number(r.d);
function roundedPaise({ n, d }: Ratio) {
  const magnitude = n < 0n ? -n : n;
  const rounded = Number((2n * magnitude + d) / (2n * d));
  if (!Number.isSafeInteger(rounded)) throw new Error("Stress impact exceeds safe monetary range");
  return n < 0n && rounded !== 0 ? -rounded : rounded;
}
type Minimum = { move: Ratio; end: number; ties: number };
function minimum(previous: Minimum | null, move: Ratio, end: number): Minimum {
  if (!previous || less(move, previous.move)) return { move, end, ties: 1 };
  if (equal(move, previous.move)) previous.ties++;
  return previous;
}

/** Read only the original book's content-verified observation prefix, even on a repeat download. */
export function computeObservedStress(market: PortfolioMarket, book: PortfolioBook) {
  checkBook(book);
  checkPortfolioUniverse(market);
  const first = isoDay(book.backtest.trainingStart), last = isoDay(book.observationDate);
  if (market.exchange !== book.exchange || market.currency !== book.currency || captureDay(market.retrievedAt) < last) {
    throw new Error("Wrong exchange, currency or market capture");
  }
  const calendarSha256 = book.marketReview!.calendarSha256;
  const within = (d: string) => isoDay(d) >= first && d <= last;
  const calendarDigest = (days: string[]) => sha(days.join("\n") + "\n");
  if (market.sessions && calendarDigest(market.sessions.filter(within)) !== calendarSha256) {
    throw new Error("Explicit exchange calendar conflicts with the book");
  }
  const names = book.positions.map(p => {
    const c = market.companies.find(row => row.symbol === p.symbol);
    const s = book.sources.find(row => row.id === p.sourceId && row.symbol === p.symbol && row.isin === p.isin);
    if (!c || !s || c.isin !== p.isin || c.sector !== p.sector || c.name !== p.name || s.url !== market.sourceUrl ||
        c.basis !== "raw-close-verified-no-splits-or-bonuses" || s.basis !== c.basis ||
        isoDay(c.verifiedFrom) > first || isoDay(c.verifiedThrough) < last || s.firstSession !== first || s.lastSession !== last ||
        captureDay(s.retrievedAt) < last || captureDay(s.retrievedAt) > isoDay(book.asOf)) {
      throw new Error(`Unverified identity, source or cutoff: ${p.symbol}`);
    }
    const rows = c.prices.filter(row => within(row.date));
    const days = rows.map(row => row.date);
    if (days.length < 2 || days.length !== s.sessions || days[0] !== first || days.at(-1) !== last ||
        days.some((d, i) => i > 0 && d <= days[i - 1]) || calendarDigest(days) !== calendarSha256) {
      throw new Error(`Missing or conflicting common session: ${p.symbol}`);
    }
    const prefix = createHash("sha256");
    const closes = rows.map(row => {
      const open = paise(row.open), close = paise(row.close);
      if (!open || !close) throw new Error(`Nonpositive price: ${p.symbol}`);
      prefix.update(`${row.date},${(open / 100).toFixed(2)},${(close / 100).toFixed(2)}\n`);
      return close;
    });
    if (prefix.digest("hex") !== s.pricePrefixSha256) throw new Error(`Price prefix digest mismatch: ${p.symbol}`);
    const value = paise(p.value);
    if (!Number.isSafeInteger(p.shares) || p.shares < 0 || p.shares * closes.at(-1)! !== value) {
      throw new Error(`Marked position disagrees with final close: ${p.symbol}`);
    }
    return { symbol: p.symbol, sourceId: s.id, value, days, closes };
  });
  const gross = names.reduce((n, x) => n + x.value, 0);
  if (gross + paise(book.cash) !== paise(book.nav)) throw new Error("Marked holdings and cash do not reconcile to NAV");
  const days = names[0].days, pairs = days.length - 1;
  const moveAt = (closes: number[], end: number): Ratio => ({
    n: BigInt(closes[end] - closes[end - 1]), d: BigInt(closes[end - 1]),
  });
  const minima: (Minimum | null)[] = names.map(() => null);
  let joint: Minimum | null = null;
  for (let end = 1; end <= pairs; end++) {
    let net: Ratio = { n: 0n, d: 1n };
    for (const [i, name] of names.entries()) {
      const move = moveAt(name.closes, end);
      minima[i] = minimum(minima[i], move, end);
      net = add(net, scale(move, name.value));
    }
    joint = minimum(joint, net, end);
  }
  const positions = names.map(({ symbol, sourceId, value }, i) => {
    const { end, move, ties } = minima[i]!;
    const change = roundedPaise(scale(move, value)) / 100;
    const per1000 = roundedPaise(scale(move, 100_000)) / 100;
    return { symbol, sourceId, fromDate: days[end - 1], toDate: days[end], returnFraction: fraction(move),
      tieCount: ties, changePer1000Rupees: per1000, lossPer1000Rupees: Math.max(0, -per1000),
      markedValue: value / 100, changeRupees: change, lossRupees: Math.max(0, -change) };
  });
  const { end, move: net, ties } = joint!;
  const vector = gross === 0 ? null : names.map(({ symbol, value, closes }) => {
    const r = moveAt(closes, end);
    return { symbol, returnFraction: fraction(r), changeRupees: roundedPaise(scale(r, value)) / 100 };
  });
  const netPaise = roundedPaise(net);
  const contributionSum = vector?.reduce((n, x) => n + Math.round(x.changeRupees * 100), 0) ?? 0;
  const payload = {
    kind: "OBSERVED_PORTFOLIO_STRESS" as const, method, bookId: book.id, asOf: book.asOf, observationDate: last,
    windowStart: first, sessions: days.length, pairs, calendarSha256, currency: book.currency, positions,
    simultaneous: { status: gross === 0 ? "all-cash" as const : "observed" as const,
      fromDate: gross === 0 ? null : days[end - 1], toDate: gross === 0 ? null : days[end],
      tieCount: ties, vector, changeRupees: netPaise / 100, lossRupees: Math.max(0, -netPaise) / 100,
      roundingAdjustmentRupees: (netPaise - contributionSum) / 100, navAfterShock: (paise(book.nav) + netPaise) / 100 },
    limits: "Retrospective, one-session close-to-close price moves on fixed current exposures; cash unchanged. Independent name minima cannot be added. The joint test uses one observed date pair, retaining gains as offsets. Earliest exact tie for invested holdings; all cash has no worst date. No dividends, trading, intraday moves, forecast probability or bound on future losses.",
  };
  const digest = sha(JSON.stringify(payload));
  return { ...payload, id: digest, digest };
}

export type ObservedStress = ReturnType<typeof computeObservedStress>;

/** Restore the derived receipt for this exact book; never touch raw data at desk runtime. */
export function observedStressFor(book: PortfolioBook | null, directory = join("data", "portfolio-risk")): ObservedStress | null {
  if (!book) return null;
  if (!/^[a-f0-9]{64}$/.test(book.id)) throw new Error("Invalid portfolio book ID");
  let bytes: Buffer;
  try { bytes = readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ directory, `${book.id}.json`)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  checkBook(book);
  const report: ObservedStress = JSON.parse(bytes.toString("utf8"));
  const { id, digest, ...payload } = report;
  if (payload.kind !== "OBSERVED_PORTFOLIO_STRESS" || payload.method !== method || id !== digest || sha(JSON.stringify(payload)) !== digest ||
      payload.bookId !== book.id || payload.asOf !== book.asOf || payload.observationDate !== book.observationDate ||
      payload.windowStart !== book.backtest.trainingStart || payload.calendarSha256 !== book.marketReview!.calendarSha256) {
    throw new Error("Observed stress receipt failed content or book binding verification");
  }
  return report;
}
