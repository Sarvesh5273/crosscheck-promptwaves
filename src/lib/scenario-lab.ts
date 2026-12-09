import type { portfolioPolicy } from "./portfolio.ts";

// Keep server-side archive readers out of the browser. The literal types and
// the policy parity test bind this public subset to the historical book's limits.
type RiskLimits = Pick<typeof portfolioPolicy, "capital" | "nameCap" | "sectorCap" |
  "normalGrossCap" | "lockAt" | "releaseAt" | "lockedGrossCap">;
export const scenarioPolicy = Object.freeze({
  capital: 100_000, nameCap: 0.20, sectorCap: 0.30, normalGrossCap: 0.90,
  lockAt: 0.08, releaseAt: 0.04, lockedGrossCap: 0.30,
} as const satisfies RiskLimits);

export const fictionalNames = [
  { id: "kite", name: "Kite Bank", sector: "Banking", initialPct: 34 },
  { id: "reed", name: "Reed Bank", sector: "Banking", initialPct: 26 },
  { id: "loom", name: "Loom Logic", sector: "Software", initialPct: 16 },
  { id: "kiln", name: "River Kiln", sector: "Materials", initialPct: 12 },
  { id: "cedar", name: "Cedar Grid", sector: "Energy", initialPct: 8 },
  { id: "copper", name: "Copper Basket", sector: "Consumer", initialPct: 4 },
] as const;
const sectors = [...new Set(fictionalNames.map(p => p.sector))];
export const shockTargets = [
  { key: "all", label: "All equities" },
  ...sectors.map(sector => ({ key: `sector:${sector}`, label: `${sector} sector` })),
  ...fictionalNames.map(p => ({ key: `name:${p.id}`, label: p.name })),
];
export type ScenarioRequest = { id: string; weightPct: number };
export type ScenarioShock = { target: string; changePct: number };
const BPS = 10_000;
const capitalPaise = scenarioPolicy.capital * 100;
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const zeros = () => fictionalNames.map(() => 0);

function percentToBps(percent: number, minimum: number, label: string) {
  const bps = Math.round(percent * 100);
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < minimum || percent > 100 ||
      bps / 100 !== percent) {
    throw new Error(`${label}: enter ${minimum} to 100 percent, with at most two decimal places.`);
  }
  return bps;
}

function wholePaise(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("This path exceeds the lab’s supported rupee range. Undo a step or try a smaller move.");
  }
  return Number(value);
}
function capAmount(nav: number, fraction: number) {
  return wholePaise(BigInt(nav) * BigInt(Math.round(fraction * BPS)) / BigInt(BPS));
}

// Apportion indivisible paise by largest remainder; ties follow the displayed
// issuer order. The assigned amounts add up to the exact funded/capped budget.
function apportion(budget: number, weights: number[]) {
  const total = BigInt(sum(weights));
  if (!total) return weights.map(() => 0);
  const products = weights.map(w => BigInt(budget) * BigInt(w));
  const amounts = products.map(n => wholePaise(n / total));
  const remainder = products.map((n, i) => ({ i, value: n % total }))
    .sort((a, b) => a.value > b.value ? -1 : a.value < b.value ? 1 : a.i - b.i);
  for (const { i } of remainder.slice(0, budget - sum(amounts))) amounts[i]++;
  return amounts;
}

type Book = {
  openingNav: number; cash: number; nav: number; peak: number; drawdown: number;
  funded: number[]; open: number[]; close: number[]; contribution: number[];
  change: number; reasons: string[][]; lockedAtOpen: boolean; locked: boolean;
};
export type ScenarioStep = {
  shock: ScenarioShock | null; label: string; managed: Book; baseline: Book;
};

function openBook(nav: number, requests: number[], writtenOff: boolean[], managed: boolean, prior?: Book) {
  const demand = sum(requests);
  const budget = wholePaise(BigInt(nav) * BigInt(Math.min(demand, BPS)) / BigInt(BPS));
  const funded = apportion(budget, requests).map((v, i) => writtenOff[i] ? 0 : v);
  const reasons = fictionalNames.map(() => [] as string[]);
  const lockedAtOpen = managed && Boolean(prior?.locked);
  const open = [...funded];
  if (managed) {
    const clip = (i: number, limit: number, reason: string) => {
      if (limit < open[i]) {
        open[i] = limit;
        reasons[i].push(reason);
      }
    };
    const clipGroup = (indices: number[], fraction: number, reason: string) => {
      const values = indices.map(i => open[i]);
      const limit = capAmount(nav, fraction);
      if (sum(values) <= limit) return;
      const scaled = apportion(limit, values);
      indices.forEach((i, j) => clip(i, scaled[j], reason));
    };
    const nameLimit = capAmount(nav, scenarioPolicy.nameCap);
    for (let i = 0; i < open.length; i++) {
      clip(i, nameLimit, "name cap");
      if (lockedAtOpen) clip(i, prior!.close[i], "no-buy lock");
    }
    const indices = fictionalNames.map((_, i) => i);
    for (const sector of sectors) {
      clipGroup(indices.filter(i => fictionalNames[i].sector === sector), scenarioPolicy.sectorCap, "sector cap");
    }
    clipGroup(indices, lockedAtOpen ? scenarioPolicy.lockedGrossCap : scenarioPolicy.normalGrossCap,
      lockedAtOpen ? "locked gross cap" : "gross cap");
  }
  return { openingNav: nav, funded, open, reasons, cash: nav - sum(open), lockedAtOpen };
}

function markBook(opening: ReturnType<typeof openBook>, moves: number[], priorPeak: number, managed: boolean): Book {
  const close = opening.open.map((value, i) =>
    wholePaise((BigInt(value) * BigInt(BPS + moves[i]) + 5_000n) / 10_000n));
  const contribution = close.map((value, i) => value - opening.open[i]);
  const nav = wholePaise(close.reduce((n, value) => n + BigInt(value), BigInt(opening.cash)));
  const peak = Math.max(priorPeak, nav);
  const drawdown = (peak - nav) / peak;
  const threshold = opening.lockedAtOpen ? scenarioPolicy.releaseAt : scenarioPolicy.lockAt;
  const difference = BigInt(peak - nav) * BigInt(BPS) - BigInt(peak) * BigInt(Math.round(threshold * BPS));
  const locked = managed && (opening.lockedAtOpen ? difference > 0n : difference >= 0n);
  return { ...opening, close, contribution, change: nav - opening.openingNav, nav, peak, drawdown, locked };
}

/** Replay user-authored assumptions only. All money fields are integer paise.
 * Both books receive the same moves, in order, after that step's allocations. */
export function runScenario(requests: readonly ScenarioRequest[], path: readonly ScenarioShock[] = []): ScenarioStep[] {
  if (!Array.isArray(requests) || !Array.isArray(path)) throw new Error("Expected a request list and a shock path.");
  const weights = zeros();
  const seen = new Set<string>();
  for (const row of requests) {
    const i = fictionalNames.findIndex(p => p.id === row?.id);
    if (i < 0) throw new Error("Unknown fictional issuer.");
    if (seen.has(row.id)) throw new Error(`Duplicate request for ${fictionalNames[i].name}.`);
    seen.add(row.id);
    weights[i] = percentToBps(row.weightPct, 0, fictionalNames[i].name);
  }
  const writtenOff = fictionalNames.map(() => false);
  const steps: ScenarioStep[] = [];
  for (const [index, shock] of [null, ...path].entries()) {
    let label = "Starting allocation";
    let moves = zeros();
    if (index > 0) {
      const target = shockTargets.find(t => t.key === shock?.target);
      if (!target || !shock) throw new Error("Choose a known sector, issuer or all equities.");
      const bps = percentToBps(shock.changePct, -100, "Shock");
      moves = fictionalNames.map(p => target.key === "all" || target.key === `sector:${p.sector}` ||
        target.key === `name:${p.id}` ? bps : 0);
      label = `${target.label} ${bps > 0 ? "+" : ""}${shock.changePct}%`;
    }
    const prior = steps.at(-1);
    function stepBook(managed: boolean) {
      const last = managed ? prior?.managed : prior?.baseline;
      const opening = openBook(last?.nav ?? capitalPaise, weights, writtenOff, managed, last);
      return markBook(opening, moves, last?.peak ?? capitalPaise, managed);
    }
    steps.push({ shock: shock ? { ...shock } : null, label, managed: stepBook(true), baseline: stepBook(false) });
    moves.forEach((move, i) => { if (move === -BPS) writtenOff[i] = true; });
  }
  return steps;
}
