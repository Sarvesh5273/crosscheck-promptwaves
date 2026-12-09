export type Weight = { name: string; sector: string; weight: number };
type Request = { name: string; sector: string; requested: number };

// Scenario holdings, not a strategy derived from a quote or a forecast.
export const scenarioRequests: Request[] = [
  { name: "Bank A", sector: "Bank", requested: 0.25 },
  { name: "Bank B", sector: "Bank", requested: 0.20 },
  { name: "IT basket", sector: "IT", requested: 0.20 },
  { name: "Consumer basket", sector: "Consumer", requested: 0.15 },
];
export const riskPolicy = { capital: 100_000, companyCap: 0.20, sectorCap: 0.30 };

export function allocate(requests: readonly Request[]): Weight[] {
  const capped = requests.map(({ name, sector, requested }) => ({
    name, sector, weight: Math.min(requested, riskPolicy.companyCap),
  }));
  const sectorTotals = new Map<string, number>();
  for (const { sector, weight } of capped) {
    sectorTotals.set(sector, (sectorTotals.get(sector) ?? 0) + weight);
  }
  const sectorCapped = capped.map(holding => {
    const sectorTotal = sectorTotals.get(holding.sector)!;
    const scale = sectorTotal > riskPolicy.sectorCap ? riskPolicy.sectorCap / sectorTotal : 1;
    return { ...holding, weight: holding.weight * scale };
  });
  const gross = sectorCapped.reduce((sum, holding) => sum + holding.weight, 0);
  const invested = sectorCapped.map(holding => ({
    ...holding, weight: Number((holding.weight / Math.max(1, gross)).toFixed(10)),
  }));
  const cash = 1 - invested.reduce((sum, holding) => sum + holding.weight, 0);
  return [...invested, { name: "Cash", sector: "Cash", weight: Number(cash.toFixed(10)) }];
}

export function stressLoss(weights: readonly Weight[], capital: number, sector: string, declinePct: number) {
  const exposure = weights.filter(w => w.sector === sector).reduce((sum, w) => sum + w.weight, 0);
  return Math.round(capital * exposure * declinePct / 100);
}
