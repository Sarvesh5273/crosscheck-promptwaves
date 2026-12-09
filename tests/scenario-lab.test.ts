import assert from "node:assert/strict";
import test from "node:test";
import { portfolioPolicy } from "../src/lib/portfolio.ts";
import { fictionalNames, runScenario, scenarioPolicy, type ScenarioShock } from "../src/lib/scenario-lab.ts";

const requests = (...weights: number[]) => weights.map((weightPct, i) => ({ id: fictionalNames[i].id, weightPct }));
const move = (target: string, changePct: number) => ({ target, changePct });
const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
const starting = requests(...fictionalNames.map(p => p.initialPct));
const capital = 10_000_000; // paise

test("uses the same capital, exposure limits and hysteresis as the canonical portfolio policy", () => {
  for (const key of Object.keys(scenarioPolicy) as (keyof typeof scenarioPolicy)[]) {
    assert.equal(scenarioPolicy[key], portfolioPolicy[key], key);
  }
});

test("both books share a funded request; name, sector and gross caps leave cash", () => {
  const [seed] = runScenario(starting);
  assert.deepEqual(seed.baseline.open, [3400000, 2600000, 1600000, 1200000, 800000, 400000]);
  assert.deepEqual(seed.managed.open, [1500000, 1500000, 1600000, 1200000, 800000, 400000]);
  assert.deepEqual(seed.managed.reasons[0], ["name cap", "sector cap"]);
  assert.equal(seed.managed.cash, 3000000);
  assert.equal(seed.baseline.cash, 0);
  assert.equal(seed.managed.nav, seed.baseline.nav);

  const [diversified] = runScenario(requests(15, 15, 20, 20, 15, 15));
  assert.equal(total(diversified.managed.open), capital * 0.9);
  assert.ok(diversified.managed.reasons.every(r => r.includes("gross cap")));

  const [oversubscribed] = runScenario(requests(100, 100, 100));
  assert.deepEqual(oversubscribed.baseline.open.slice(0, 3), [3333334, 3333333, 3333333]);
  assert.equal(oversubscribed.baseline.cash, 0);
  assert.deepEqual(oversubscribed.managed.funded, oversubscribed.baseline.open);
});

test("8% including equality locks the next allocation; 6% stays locked, 4% including equality releases", () => {
  // With 16% in one issuer, losing half costs 8% of the book. While locked
  // the other half cannot be topped up, even though gross is below 30%.
  const [seed, trip, hold, release, resumed] = runScenario(requests(16),
    [-50, 25, 20, 0].map(change => move("name:kite", change)));
  assert.equal(seed.managed.locked, false);
  assert.equal(trip.managed.open[0], 1600000);
  assert.equal(trip.managed.drawdown, 0.08);
  assert.equal(trip.managed.lockedAtOpen, false);
  assert.equal(trip.managed.locked, true);
  assert.equal(hold.managed.open[0], 800000);
  assert.deepEqual(hold.managed.reasons[0], ["no-buy lock"]);
  assert.equal(hold.managed.drawdown, 0.06);
  assert.equal(hold.managed.locked, true);
  assert.equal(release.managed.drawdown, 0.04);
  assert.equal(release.managed.lockedAtOpen, true);
  assert.equal(release.managed.locked, false);
  assert.equal(resumed.managed.open[0], 1536000);
  assert.equal(resumed.managed.drawdown, 0.04);
});

test("drawdown is measured from the running peak even when NAV is above starting capital", () => {
  const [, high, drop] = runScenario(requests(20), [move("all", 100), move("all", -40)]);
  assert.equal(high.managed.peak, 12000000);
  assert.equal(drop.managed.peak, high.managed.nav);
  assert.equal(drop.managed.nav, 11040000);
  assert.equal(drop.managed.drawdown, 0.08);
  assert.equal(drop.managed.locked, true);
});

test("common sequential sector and name shocks: smaller loss, then a forgone gain; rebalance only before the move", () => {
  const path = [move("sector:Banking", -30), move("name:loom", 50)];
  const [seed, trip, next] = runScenario(starting, path);
  assert.deepEqual([seed, trip], runScenario(starting, path.slice(0, 1)));
  assert.deepEqual(trip.managed.contribution, [-450000, -450000, 0, 0, 0, 0]);
  assert.deepEqual(trip.baseline.contribution, [-1020000, -780000, 0, 0, 0, 0]);
  assert.deepEqual([trip.managed.nav, trip.baseline.nav], [9100000, 8200000]);
  assert.ok(total(trip.managed.close) > trip.managed.nav * 0.30);
  assert.equal(next.managed.openingNav, trip.managed.nav);
  assert.equal(next.baseline.openingNav, trip.baseline.nav);
  assert.equal(next.managed.lockedAtOpen, true);
  assert.equal(total(next.managed.open), 2730000);
  assert.ok(next.managed.open.every((v, i) => v <= trip.managed.close[i]));
  assert.ok(next.managed.change < next.baseline.change);
  assert.ok(next.managed.change > 0);
  assert.equal(next.baseline.change, 656000);
  assert.ok(next.managed.contribution.every((v, i) => i === 2 || v === 0));
  const reversed = runScenario(starting, [...path].reverse()).at(-1)!;
  assert.notEqual(reversed.managed.nav, next.managed.nav);
});

test("zero change, all cash, and non-binding caps produce no invented advantage", () => {
  const [, flat] = runScenario(starting, [move("sector:Banking", 0)]);
  assert.deepEqual([flat.managed.nav, flat.baseline.nav], [capital, capital]);
  const path = [move("all", -10), move("name:kite", 12.34), move("all", 0)];
  for (const row of runScenario([], path)) {
    for (const book of [row.managed, row.baseline]) {
      assert.deepEqual([book.nav, book.cash, book.peak, book.drawdown, book.change], [capital, capital, capital, 0, 0]);
    }
  }
  for (const row of runScenario(requests(10, 10, 10), path)) {
    assert.deepEqual(row.baseline, row.managed);
  }
});

test("an issuer written down to zero cannot return from a later positive shock or a rebalance", () => {
  const [, wipe, rebound] = runScenario(requests(100), [move("name:kite", -100), move("all", 100)]);
  assert.equal(wipe.baseline.nav, 0);
  assert.equal(rebound.baseline.nav, 0);
  assert.equal(rebound.baseline.drawdown, 1);
  assert.equal(rebound.managed.nav, wipe.managed.nav);
  assert.equal(rebound.managed.cash, rebound.managed.nav);
  assert.ok(rebound.managed.open.every(v => v === 0));
});

test("per-position marks, cash, opening caps and cumulative P&L reconcile to the paisa", () => {
  const targets = ["sector:Banking", "name:reed", "name:loom", "all"];
  const changes = [-17.53, 18.45, 44.48, -7.89, 0];
  const path = Array.from({ length: 60 }, (_, i) => move(targets[i % targets.length], changes[i % changes.length]));
  const steps = runScenario(requests(34.67, 22.22, 20.04, 16.56, 11.11, 23.45), path);
  for (const kind of ["managed", "baseline"] as const) {
    let accumulated = 0;
    for (const [i, step] of steps.entries()) {
      const book = step[kind];
      assert.equal(book.openingNav, steps[i - 1]?.[kind].nav ?? capital);
      assert.equal(book.openingNav, book.cash + total(book.open));
      assert.ok(book.cash >= 0);
      assert.equal(book.nav, book.cash + total(book.close));
      assert.equal(book.change, total(book.contribution));
      assert.deepEqual(book.close, book.open.map((v, j) => v + book.contribution[j]));
      assert.ok([...book.close, ...book.open].every(v => Number.isSafeInteger(v) && v >= 0));
      accumulated += book.change;
      assert.equal(book.nav - capital, accumulated);
      if (kind === "managed") {
        assert.ok(book.open.every(v => 100 * v <= 20 * book.openingNav));
        assert.ok(100 * (book.open[0] + book.open[1]) <= 30 * book.openingNav);
        assert.ok(100 * total(book.open) <= (book.lockedAtOpen ? 30 : 90) * book.openingNav);
        if (book.lockedAtOpen) assert.ok(book.open.every((v, j) => v <= steps[i - 1].managed.close[j]));
      }
    }
  }
});

test("rejects duplicate or invalid requests and unknown or invalid shocks", () => {
  assert.throws(() => runScenario([...requests(5), ...requests(7)]), /Duplicate/);
  assert.throws(() => runScenario([{ id: "other", weightPct: 5 }]), /Unknown fictional issuer/);
  for (const bad of [-1, 101, NaN, Infinity, 1.001, "5" as unknown as number]) {
    assert.throws(() => runScenario(requests(bad)), /enter 0 to 100/);
  }
  for (const bad of [-101, 101, NaN, Infinity, -1.001]) {
    assert.throws(() => runScenario(starting, [move("all", bad)]), /enter -100 to 100/);
  }
  for (const target of ["sector:missing", "name:missing", "", "__proto__"]) {
    assert.throws(() => runScenario(starting, [move(target, 0)]), /Choose a known/);
  }
  assert.throws(() => runScenario(starting, [null as unknown as ScenarioShock]), /Choose a known/);
  assert.throws(() => runScenario(starting, Array.from({ length: 40 }, () => move("all", 100))), /supported rupee range/);
});
