import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type MarketCompany = {
  symbol: string; name: string; sector: string; isin: string; basis: string;
  verifiedFrom: string; verifiedThrough: string;
  prices: { date: string; open: number; close: number }[];
};
export type PortfolioMarket = {
  exchange: "NSE"; currency: "INR"; sourceUrl: string; retrievedAt: string;
  companies: MarketCompany[]; sessions?: string[];
};
type IssuerResearch = {
  asOf: string;
  classification: { url: string; sourceSha256: string; bankSourceUrl: string; bankSourceSha256: string };
  companies: {
    symbol: string; isin: string; sector: string; bank: boolean;
    fact: { text: string; published: string; url: string; locator: string; sourceSha256: string };
  }[];
};
type MarketReview = {
  sourceRevision: string; sourceUrl: string; terms: string; basis: string; verifiedFrom: string; verifiedThrough: string;
  sessionCount: number; calendarSha256: string; companyPricesSha256: Record<string, string>;
  actionReview: { reviewedActionsSha256: string; inWindowOrdinaryDividends: Record<string, number>; inWindowOtherActions: number };
};

/** Fixed model parameters, in fractions rather than percent points. The dated
 * training origin is supplied by the input's review rather than the software. */
export const portfolioPolicy = Object.freeze({
  version: "nse-aligned-beta11-paper-v1", capital: 100_000,
  trainingStart: null, horizonSessions: 20, minWindows: 6, warmupSessions: 121,
  volatilitySessions: 20, fullEdge: 0.10, dailyVolBudget: 0.015,
  nameCap: 0.20, sectorCap: 0.30, normalGrossCap: 0.90,
  lockAt: 0.08, releaseAt: 0.04, lockedGrossCap: 0.30,
  feeBpsPerSide: 10,
});
const policy = portfolioPolicy;
const reviewedSecurities = {
  HDFCBANK: "INE040A01034", ICICIBANK: "INE090A01021", INFY: "INE009A01021", ITC: "INE154A01025",
} as const;
const basis = "raw-close-verified-no-splits-or-bonuses";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const rupees = (paise: number) => paise / 100;
const fee = (notional: number) => Math.ceil(notional * policy.feeBpsPerSide / 10_000);
const pct = (n: number) => `${(100 * n).toFixed(2)}%`;
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const hashPattern = /^[0-9a-f]{64}$/;
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function day(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new Error("Invalid exchange date");
  return value;
}
function retrievalDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error("Source retrieval requires an ISO timestamp and timezone");
  }
  day(value.slice(0, 10));
  return new Date(Date.parse(value) + 330 * 60_000).toISOString().slice(0, 10);
}
function money(n: number) {
  const paise = Math.round(n * 100);
  if (!Number.isSafeInteger(paise) || paise <= 0 || Math.abs(paise - n * 100) > 1e-6) {
    throw new Error("Invalid price: expected positive whole paise");
  }
  return paise;
}

type Bar = { open: number; close: number }; // private simulation units: paise
function prepare(market: PortfolioMarket, through: string, reviewedStart?: string) {
  if (market.exchange !== "NSE" || market.currency !== "INR" || !market.companies.length ||
      !URL.canParse(market.sourceUrl) || new URL(market.sourceUrl).protocol !== "https:") {
    throw new Error("Expected a sourced NSE INR universe");
  }
  const symbols = new Set<string>();
  const isins = new Set<string>();
  const dates = new Set<string>();
  const retrieved = retrievalDay(market.retrievedAt);
  const trainingStart = day(reviewedStart ?? market.sessions?.[0] ??
    market.companies.map(company => company.verifiedFrom).sort()[0]);
  const companies = [...market.companies].sort((a, b) => cmp(a.symbol, b.symbol)).map(c => {
    if (!/^[A-Z0-9&.-]{1,24}$/.test(c.symbol) || !/^IN[A-Z0-9]{10}$/.test(c.isin) ||
        !c.name?.trim() || !c.sector?.trim() || symbols.has(c.symbol) || isins.has(c.isin)) {
      throw new Error("Conflicting or missing security identity");
    }
    symbols.add(c.symbol); isins.add(c.isin);
    if (day(c.verifiedFrom) > day(c.verifiedThrough)) throw new Error("Reversed verification interval");
    const bars = new Map<string, Bar>();
    const prefix = createHash("sha256");
    let prior = "";
    const supported = c.basis === basis;
    for (const row of c.prices) {
      if (day(row.date) > through) continue;
      if (row.date <= prior) throw new Error(`${c.symbol}: duplicate/conflicting or unordered session ${row.date}`);
      prior = row.date;
      if (row.date > retrieved) throw new Error(`${c.symbol}: observation postdates retrieval`);
      if (!supported || row.date < trainingStart || row.date < c.verifiedFrom || row.date > c.verifiedThrough) continue;
      const open = money(row.open), close = money(row.close);
      bars.set(row.date, { open, close });
      dates.add(row.date);
      prefix.update(`${row.date},${rupees(open).toFixed(2)},${rupees(close).toFixed(2)}\n`);
    }
    const verified = [...bars.keys()];
    const source = {
      id: `NSE:${c.symbol}:${c.isin}`, url: market.sourceUrl, symbol: c.symbol, isin: c.isin,
      basis: c.basis, firstSession: verified[0] ?? null, lastSession: verified.at(-1) ?? null,
      sessions: bars.size, pricePrefixSha256: prefix.digest("hex"), retrievedAt: market.retrievedAt,
    };
    return { symbol: c.symbol, name: c.name, sector: c.sector, isin: c.isin, supported, bars, source };
  });
  const calendar = market.sessions ? market.sessions.filter(d => day(d) <= through && d >= trainingStart) : [...dates].sort();
  if (calendar.some((d, i) => d > retrieved || (i > 0 && d <= calendar[i - 1]))) {
    throw new Error("Invalid exchange calendar");
  }
  const calendarSet = new Set(calendar);
  if ([...dates].some(d => !calendarSet.has(d))) throw new Error("Price conflicts with exchange calendar");
  return { companies, calendar, trainingStart };
}
type Company = ReturnType<typeof prepare>["companies"][number];

type Signal = {
  p: number | null; upWindows: number; settledWindows: number; dailyVol: number | null;
  originDate: string | null; lastSettlement: string | null; scored: number; brier: number | null;
  reason: string;
};
function signalState() {
  return { closes: [] as number[], originDate: null as string | null, lastSettlement: null as string | null,
    settled: 0, up: 0, scored: 0, squaredError: 0 };
}
type SignalState = ReturnType<typeof signalState>;
function observe(state: SignalState, company: Company, bar: Bar | undefined, date: string): Signal {
  if (!bar) {
    // A gap cannot be collapsed into a shorter "20-session" period.
    Object.assign(state, signalState());
  } else {
    state.originDate ??= date;
    const i = state.closes.length;
    state.closes.push(bar.close);
    if (i && i % policy.horizonSessions === 0) {
      const up = Number(bar.close > state.closes[i - policy.horizonSessions]);
      if (state.settled >= policy.minWindows) {
        const previousP = (state.up + 1) / (state.settled + 2);
        state.squaredError += (previousP - up) ** 2;
        state.scored++;
      }
      state.settled++; state.up += up; state.lastSettlement = date;
    }
  }
  const returns = state.closes.slice(-1 - policy.volatilitySessions);
  let dailyVol: number | null = null;
  if (returns.length === policy.volatilitySessions + 1) {
    const moves = returns.slice(1).map((price, i) => price / returns[i] - 1);
    const mean = sum(moves) / moves.length;
    dailyVol = Math.sqrt(sum(moves.map(r => (r - mean) ** 2)) / (moves.length - 1));
  }
  const p = state.settled >= policy.minWindows ? (state.up + 1) / (state.settled + 2) : null;
  const reason = !company.supported ? "Unverified share basis." : !bar ? "No verified session bar." :
    p === null ? `Only ${state.settled} of ${policy.minWindows} required settled windows.` :
    `${state.up}/${state.settled} nonoverlapping 20-session windows rose; Beta(1,1) p = (${state.up}+1)/(${state.settled}+2).`;
  return { p, dailyVol, upWindows: state.up, settledWindows: state.settled, originDate: state.originDate,
    lastSettlement: state.lastSettlement, scored: state.scored, brier: state.scored ? state.squaredError / state.scored : null, reason };
}

type Order = {
  signal: Signal; requestedWeight: number; afterLockWeight: number; afterSectorWeight: number;
  sectorDemandWeight: number; targetWeight: number; maxShares: number;
};
function plan(companies: Company[], marks: (Bar | undefined)[], signals: Signal[], shares: number[], nav: number, locked: boolean): Order[] {
  const requests = signals.map(({ p, dailyVol }) => p === null || dailyVol === null ? 0 :
    policy.nameCap * Math.min(1, Math.max(0, (p - 0.5) / policy.fullEdge)) *
    (dailyVol <= policy.dailyVolBudget ? 1 : policy.dailyVolBudget / dailyVol));
  const weights = requests.map((w, i) => locked ? Math.min(w, shares[i] * (marks[i]?.close ?? 0) / nav) : w);
  const sectors = new Map<string, number>();
  companies.forEach(({ sector }, i) => sectors.set(sector, (sectors.get(sector) ?? 0) + weights[i]));
  const capped = weights.map((w, i) => w * Math.min(1, policy.sectorCap / (sectors.get(companies[i].sector) || 1)));
  const gross = sum(capped);
  const scale = gross ? Math.min(1, (locked ? policy.lockedGrossCap : policy.normalGrossCap) / gross) : 1;
  return capped.map((w, i) => {
    const targetWeight = w * scale;
    const qty = marks[i] ? Math.floor(nav * targetWeight / marks[i]!.close) : 0;
    return { signal: signals[i], requestedWeight: requests[i], afterLockWeight: weights[i], afterSectorWeight: capped[i],
      sectorDemandWeight: sectors.get(companies[i].sector)!, targetWeight, maxShares: locked ? Math.min(qty, shares[i]) : qty };
  });
}

/** Open only clips the prior-close maximum order; it can never increase its buying power. */
function fill(orders: Order[], bars: (Bar | undefined)[], before: number[], cash: number) {
  const prices = bars.map(b => b?.open ?? 0);
  const openNav = cash + sum(before.map((q, i) => q * prices[i]));
  // Upper bound on all fees: sell at most old assets, buy at most opening cash.
  const riskNav = Math.max(0, openNav - fee(openNav) - orders.length);
  const desired = orders.map((o, i) => prices[i] ? Math.min(o.maxShares, Math.floor(riskNav * o.targetWeight / prices[i])) : 0);
  const buy = desired.map((q, i) => Math.max(0, q - before[i]));
  const buyCosts = buy.map((q, i) => q * prices[i] + fee(q * prices[i]));
  const totalBuy = sum(buyCosts);
  const scale = totalBuy > cash ? cash / totalBuy : 1;
  let spendable = cash, saleProceeds = 0, costs = 0, turnover = 0;
  const after = desired.map((q, i) => {
    let delta = q - before[i];
    if (delta > 0) {
      // Round the pro-rata cash budget down; never recycle this auction's sale proceeds.
      const maxCost = Math.min(spendable, Math.floor(buyCosts[i] * scale));
      delta = Math.min(delta, Math.floor(maxCost * 10_000 / (prices[i] * (10_000 + policy.feeBpsPerSide))));
    }
    const amount = Math.abs(delta) * prices[i], charge = fee(amount);
    costs += charge; turnover += amount;
    if (delta > 0) spendable -= amount + charge;
    if (delta < 0) saleProceeds += amount - charge;
    return before[i] + delta;
  });
  const openWeights = after.map((q, i) => q * prices[i] / (openNav - costs));
  return { after, cash: spendable + saleProceeds, buySpend: cash - spendable, saleProceeds, costs, turnover, openWeights };
}

type AllocationChange = {
  date: string; signalDate: string; priorShares: number; shares: number; priorWeight: number;
  openWeight: number; targetWeight: number; p: number | null; dailyVol: number | null; lockedAtSignal: boolean;
};
type LedgerPosition = {
  symbol: string; shares: number; value: number; weight: number; p: number | null; targetWeight: number;
  openWeight: number; nextTargetWeight: number; precommittedMaxShares: number;
};
type Mark = {
  date: string; signalDate: string; nav: number; cash: number; peakNav: number; drawdown: number;
  grossWeight: number; lockedAtOpen: boolean; locked: boolean; openingCash: number;
  buySpend: number; saleProceeds: number; costs: number; turnover: number; positions: LedgerPosition[];
};

type StressHolding = { symbol: string; isin: string; sector: string; value: number };
function stresses(positions: StressHolding[], nav: number) {
  // The identified bank equities share Financial Services with non-bank companies.
  const bank = (p: StressHolding) => (p.symbol === "HDFCBANK" || p.symbol === "ICICIBANK") && p.isin === reviewedSecurities[p.symbol];
  const tech = (sector: string) => /^(it|technology|information technology|it services)$/i.test(sector);
  const scenarios = [
    { id: "bank-4", label: "Banks −4%; others flat", shock: (p: StressHolding) => bank(p) ? 4 : 0 },
    { id: "bank-8", label: "Banks −8%; others flat", shock: (p: StressHolding) => bank(p) ? 8 : 0 },
    { id: "market-10", label: "All equities −10%", shock: () => 10 },
    { id: "combined", label: "Banks −15%, IT −10%, other equities −5%", shock: (p: StressHolding) => bank(p) ? 15 : tech(p.sector) ? 10 : 5 },
  ];
  return scenarios.map(({ id, label, shock }) => {
    const impacts = positions.map(p => {
      const { symbol, value } = p;
      const shockPct = shock(p);
      return { symbol, shockPct: -shockPct || 0, lossRupees: rupees(Math.round(Math.round(value * 100) * shockPct / 100)) };
    });
    const loss = sum(impacts.map(p => Math.round(p.lossRupees * 100)));
    return { id, label, lossRupees: rupees(loss), navAfterShock: rupees(Math.round(nav * 100) - loss), positions: impacts };
  });
}

/** Do not silently substitute a better-performing or more convenient name in a published book. */
export function checkPortfolioUniverse(market: PortfolioMarket) {
  if (market.companies.length !== Object.keys(reviewedSecurities).length) throw new Error("Incomplete reviewed four-company universe");
  for (const [symbol, isin] of Object.entries(reviewedSecurities)) {
    const c = market.companies.find(row => row.symbol === symbol && row.isin === isin);
    if (!c || ((symbol === "HDFCBANK" || symbol === "ICICIBANK") && c.sector !== "Financial Services")) {
      throw new Error(`Missing or changed reviewed identity/sector: ${symbol}`);
    }
  }
}

/** `through` is the bar cutoff; `asOf` is the date this reconstruction can first be used. */
export function buildPortfolio(market: PortfolioMarket, asOf: string, through = asOf, research?: IssuerResearch, review?: MarketReview) {
  if (day(through) > day(asOf) || retrievalDay(market.retrievedAt) > asOf) throw new Error("Input postdates book cutoff");
  const { companies, calendar, trainingStart } = prepare(market, through, review?.verifiedFrom);
  if (calendar.length <= policy.warmupSessions) throw new Error("Insufficient common calendar: need 121 warm-up sessions and a following open");
  if (calendar[0] !== trainingStart) throw new Error(`Missing preregistered first exchange session ${trainingStart}`);
  if (review && (market.sourceUrl !== review.sourceUrl || calendar[0] !== review.verifiedFrom ||
      calendar.at(-1) !== review.verifiedThrough || calendar.length !== review.sessionCount ||
      sha256(calendar.join("\n") + "\n") !== review.calendarSha256 || review.basis !== basis ||
      review.actionReview.inWindowOtherActions !== 0 || !hashPattern.test(review.actionReview.reviewedActionsSha256) ||
      companies.some(c => c.source.basis !== basis || c.source.sessions !== calendar.length ||
        c.source.pricePrefixSha256 !== review.companyPricesSha256[c.symbol]))) {
    throw new Error("Private market input does not match the reviewed price, action and calendar receipt");
  }
  const states = companies.map(signalState);
  let shares = companies.map(() => 0);
  let cash = policy.capital * 100, peak = cash, locked = false;
  let priorOrders: Order[] = [];
  const ledger: Mark[] = [];
  const changes: (AllocationChange | null)[] = companies.map(() => null);
  let openingOrders: Order[] = [];
  let latestSignals: Signal[] = [];
  let executedOrders: Order[] = [];
  for (const [t, date] of calendar.entries()) {
    const bars = companies.map(c => c.bars.get(date));
    const live = t >= policy.warmupSessions;
    const before = shares, openingCash = cash, lockedAtOpen = locked;
    if (bars.some((b, i) => before[i] > 0 && !b)) {
      throw new Error(`Held security lacks verified mark or executable open on ${date}; reconstruction stopped`);
    }
    const trades = live ? fill(priorOrders, bars, shares, cash) : null;
    if (trades) { shares = trades.after; cash = trades.cash; }
    const values = shares.map((q, i) => q * (bars[i]?.close ?? 0));
    const nav = cash + sum(values);
    if (!Number.isSafeInteger(nav) || nav <= 0 || cash < 0) throw new Error("Invalid NAV or funding");
    peak = Math.max(peak, nav);
    const drawdown = (peak - nav) / peak;
    locked = locked ? drawdown > policy.releaseAt : drawdown >= policy.lockAt;
    latestSignals = companies.map((c, i) => observe(states[i], c, bars[i], date));
    const nextOrders = plan(companies, bars, latestSignals, shares, nav, locked);
    if (trades) {
      executedOrders = priorOrders;
      if (!ledger.length) openingOrders = priorOrders;
      const prior = ledger.at(-1);
      const positions = companies.map(({ symbol }, i) => {
        if (shares[i] !== before[i]) {
          changes[i] = { date, signalDate: calendar[t - 1], priorShares: before[i], shares: shares[i],
            priorWeight: prior?.positions[i].weight ?? 0, openWeight: trades.openWeights[i],
            targetWeight: priorOrders[i].targetWeight, p: priorOrders[i].signal.p,
            dailyVol: priorOrders[i].signal.dailyVol, lockedAtSignal: lockedAtOpen };
        }
        return { symbol, shares: shares[i], value: rupees(values[i]), weight: values[i] / nav,
          p: latestSignals[i].p, targetWeight: priorOrders[i].targetWeight, openWeight: trades.openWeights[i],
          nextTargetWeight: nextOrders[i].targetWeight, precommittedMaxShares: priorOrders[i].maxShares };
      });
      ledger.push({ date, signalDate: calendar[t - 1], nav: rupees(nav), peakNav: rupees(peak), cash: rupees(cash),
        drawdown, grossWeight: sum(values) / nav, lockedAtOpen, locked, openingCash: rupees(openingCash),
        buySpend: rupees(trades.buySpend), saleProceeds: rupees(trades.saleProceeds), costs: rupees(trades.costs),
        turnover: rupees(trades.turnover), positions });
    }
    priorOrders = nextOrders;
  }
  const last = ledger.at(-1)!;
  const previous = ledger.at(-2);
  const observationDate = last.date;
  if (research && day(research.asOf) > asOf) throw new Error("Universe review postdates book");
  const positions = companies.map((c, i) => {
    const current = last.positions[i], next = priorOrders[i], signal = latestSignals[i], filled = executedOrders[i];
    const previousWeight = previous?.positions[i].weight ?? 0;
    const first = ledger[0], firstPlan = openingOrders[i];
    const openingAllocation = { signalDate: first.signalDate, fillDate: first.date, p: firstPlan.signal.p,
      upWindows: firstPlan.signal.upWindows, settledWindows: firstPlan.signal.settledWindows,
      targetWeight: firstPlan.targetWeight, openWeight: first.positions[i].openWeight, shares: first.positions[i].shares };
    const reviewed = research?.companies.find(r => r.symbol === c.symbol && r.isin === c.isin && r.sector === c.sector);
    if (research && !reviewed) throw new Error(`Price and reviewed security classifications conflict: ${c.symbol}`);
    const fact = reviewed?.fact;
    // Attach context only after the entire simulation. It cannot influence any historical fill or estimate.
    const companyEvidence = fact && day(fact.published) <= observationDate ? {
      id: `${c.symbol}:${fact.published}:${fact.sourceSha256.slice(0, 12)}`,
      text: fact.text, published: fact.published, url: fact.url, locator: fact.locator, sourceSha256: fact.sourceSha256,
    } : null;
    const sizing = signal.p === null ? "Abstain; zero new allocation." : signal.p <= 0.5 ? "No positive long edge." :
      `20-return daily volatility ${pct(signal.dailyVol!)}; edge/volatility rule requests ${pct(next.requestedWeight)}.`;
    const limitNotes = [
      next.afterLockWeight < next.requestedWeight ? `No-buy lock limits the request to ${pct(next.afterLockWeight)}.` : "",
      next.afterSectorWeight < next.afterLockWeight
        ? `${c.sector} requests ${pct(next.sectorDemandWeight)} against a ${pct(policy.sectorCap)} cap, reducing this target to ${pct(next.afterSectorWeight)}.` : "",
      next.targetWeight < next.afterSectorWeight
        ? `The ${pct(locked ? policy.lockedGrossCap : policy.normalGrossCap)} gross cap scales it to ${pct(next.targetWeight)}.` : "",
    ].filter(Boolean).join(" ");
    const explanation = `${signal.reason} ${sizing}${limitNotes ? " " + limitNotes : ""} ${last.signalDate} close held ${pct(previousWeight)}; ` +
      `its ${pct(current.targetWeight)} target filled to ${pct(current.openWeight)} at the ${last.date} open, ` +
      `then marked at ${pct(current.weight)} at close. Next-open target ${pct(current.nextTargetWeight)} after caps` +
      `${locked ? " and the no-buy drawdown lock" : ""}.` +
      ` At the first signal (${first.signalDate}), p was ${firstPlan.signal.p === null ? "unavailable" : pct(firstPlan.signal.p)} ` +
      `and the ${first.date} open held ${first.positions[i].shares} shares (${pct(first.positions[i].openWeight)}).` +
      (companyEvidence ? ` Issuer context (${companyEvidence.published}): ${companyEvidence.text} This disclosure is not a price-window outcome or an allocation input.` : "");
    return { ...current, name: c.name, sector: c.sector, isin: c.isin, sourceId: c.source.id,
      signal, companyEvidence, requestedWeight: next.requestedWeight, targetSignalDate: last.signalDate, targetProbability: filled.signal.p,
      nextSignalDate: observationDate, drift: current.weight - current.targetWeight, priorDate: last.signalDate,
      priorWeight: previousWeight, priorShares: previous?.positions[i].shares ?? 0,
      nextMaxShares: next.maxShares, openingAllocation, lastShareChange: changes[i], explanation };
  });
  const worst = ledger.reduce((a, b) => a.drawdown >= b.drawdown ? a : b);
  const maxDrift = Math.max(...ledger.map(m => Math.max(...m.positions.map(p => Math.abs(p.weight - p.targetWeight)))));
  const lockEvents = ledger.filter(m => m.locked !== m.lockedAtOpen);
  const checkpoints = ledger.filter((m, i) => !i || m.date.slice(0, 4) !== ledger[i + 1]?.date.slice(0, 4))
    .map(({ date, nav, peakNav, drawdown, grossWeight, locked }) => ({ date, nav, peakNav, drawdown, grossWeight, locked }));
  const payload = {
    status: "available" as const, kind: "SIMULATED_PAPER_PORTFOLIO" as const, asOf, observationDate,
    exchange: market.exchange, currency: market.currency, sources: companies.map(c => c.source), policy: { ...policy, trainingStart },
    classification: research ? { reviewedAsOf: research.asOf, sectorUrl: research.classification.url,
      sectorSha256: research.classification.sourceSha256, bankUrl: research.classification.bankSourceUrl,
      bankSha256: research.classification.bankSourceSha256 } : null,
    marketReview: review ? { sourceRevision: review.sourceRevision, terms: review.terms, calendarSha256: review.calendarSha256,
      actionSha256: review.actionReview.reviewedActionsSha256, uncreditedDividends: review.actionReview.inWindowOrdinaryDividends } : null,
    capital: policy.capital, nav: last.nav, peakNav: last.peakNav, cash: last.cash, drawdown: last.drawdown,
    grossWeight: last.grossWeight, locked, lockedAtOpen: last.lockedAtOpen, positions, stress: stresses(positions, last.nav),
    backtest: {
      trainingStart: calendar[0], trainingEnd: calendar[policy.warmupSessions - 1], simulationStart: ledger[0].date,
      observationDate, sessions: ledger.length, netChangeRupees: rupees(Math.round(last.nav * 100) - policy.capital * 100),
      netChangeFraction: (last.nav - policy.capital) / policy.capital,
      maxDrawdown: worst.drawdown, maxDrawdownDate: worst.date, maxAbsoluteNameDrift: maxDrift,
      feesRupees: rupees(sum(ledger.map(m => Math.round(m.costs * 100)))),
      turnoverRupees: rupees(sum(ledger.map(m => Math.round(m.turnover * 100)))),
      tradedSessions: ledger.filter(m => m.turnover > 0).length, investedCloses: ledger.filter(m => m.grossWeight > 0).length,
      lockEntries: lockEvents.filter(m => m.locked).length, lockedCloses: ledger.filter(m => m.locked).length,
      latestLockEvent: lockEvents.length ? { date: lockEvents.at(-1)!.date, locked: lockEvents.at(-1)!.locked,
        drawdown: lockEvents.at(-1)!.drawdown } : null,
      checkpoints, ledgerSha256: sha256(JSON.stringify(ledger)),
    },
    disclosure: "Historical paper reconstruction from later-retrieved NSE prices; no real trades or investment performance. " +
      "Price-only; no dividends, cash interest, buyback tender or reinvestment. Simulated 10 bp each side; no separate taxes, spread, impact or liquidity model.",
  };
  const digest = portfolioDigest(payload);
  return { book: { ...payload, id: digest, digest }, ledger };
}

export type PortfolioBook = ReturnType<typeof buildPortfolio>["book"];
export function portfolioDigest(payload: object) {
  const { id: _id, digest: _digest, ...fields } = payload as { id?: string; digest?: string };
  return sha256(JSON.stringify(fields));
}

/** Read an immutable published checkpoint. Date-only cutoffs denote end of the exchange day. */
export function portfolioFor(asOf: string, directory = join("data", "portfolios")): PortfolioBook | null {
  day(asOf);
  let names: string[];
  try { names = readdirSync(/* turbopackIgnore: true */ directory); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  const name = names.filter(n => /^\d{4}-\d{2}-\d{2}\.json$/.test(n) && n.slice(0, 10) <= asOf).sort().at(-1);
  if (!name) return null;
  const id = JSON.parse(readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ directory, name), "utf8")).id;
  if (typeof id !== "string" || !hashPattern.test(id)) throw new Error("Invalid portfolio archive reference");
  const book = JSON.parse(readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ directory, `${id}.json`), "utf8")) as PortfolioBook;
  if (book.kind !== "SIMULATED_PAPER_PORTFOLIO" || book.status !== "available" || book.id !== id ||
      book.digest !== id || portfolioDigest(book) !== id || day(book.asOf) !== name.slice(0, 10) ||
      day(book.observationDate) > book.asOf || book.sources.some(s => retrievalDay(s.retrievedAt) > book.asOf ||
        (s.lastSession !== null && day(s.lastSession) > book.observationDate)) ||
      (book.classification && day(book.classification.reviewedAsOf) > book.asOf) ||
      book.positions.some(p => p.companyEvidence && day(p.companyEvidence.published) > book.observationDate)) {
    throw new Error("Portfolio archive failed content or cutoff verification");
  }
  return book;
}
