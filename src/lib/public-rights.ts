import type { PublicFact } from "./public-registry.ts";

// Portable desk receipts can be decoded and copied by their recipient. An item
// licensed only for internal computation must never enter a portable session.
export function portableFact(fact: PublicFact): boolean {
  const p = fact.permissions;
  return p.storage && p.processing && p.display && p.serialize && p.export;
}

export function portableLibrary(facts: readonly PublicFact[]): PublicFact[] {
  // A notice that cannot itself be serialized can still retire the older row.
  const retired = new Set(facts.filter(f => !portableFact(f)).flatMap(f => [f.supersedes, f.withdraws]));
  return facts.filter(f => portableFact(f) && !retired.has(f.id));
}
