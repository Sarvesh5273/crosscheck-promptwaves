import type { PublicFact } from "../src/lib/public-registry.ts";
import type { CouncilResult } from "../src/lib/council.ts";
import type { PublicFxForecast } from "../src/lib/public-fx.ts";
import type { PublicFilingForecast } from "../src/lib/filing-forecast.ts";
export type { PublicFact } from "../src/lib/public-registry.ts";

export type Mode = "current" | "july" | "october";

export type Entry = {
  assessment?: string;
  sourceCheck?: { at: string; status: string; message: string };
  at: string;
  claims: { text: string; status: string; reason: string; factIds: string[]; citationIds?: string[] }[];
  before: string;
  after: string;
  changes: { label: string; before: string; after: string; reason: string; factIds?: string[] }[];
  receiptId: string;
  parentReceiptId?: string;
  factIds?: string[];
};

export type Council = {
  status: string;
  message: string;
  result?: Pick<CouncilResult, "findings" | "rebuttal" | "verdict" | "stageReceipts" | "attempts"> | null;
};

export type Desk = {
  token: string;
  mode: Mode;
  cutoff: string;
  sessionId: string;
  revision: number;
  facts: PublicFact[];
  acceptedIds: string[];
  activeIds?: string[];
  summary: string;
  summaryFactIds?: string[];
  qualification: string;
  qualificationFactIds?: string[];
  forecast: string;
  forecasts?: { company: PublicFilingForecast & ForecastStudy; currency: PublicFxForecast & ForecastStudy };
  risk: string;
  history: Entry[];
  council: Council;
  receiptId: string;
};

export type ForecastStudy = {
  status: string;
  summary: string;
  issuance?: string;
  issuedAt?: string | null;
  informationCutoff?: string;
};

export type ShockInput = {
  text: string;
  format: "text" | "html";
  sourceUrl?: string;
  hypothetical: boolean;
};

export type Inspect = (fact: PublicFact) => void;

const dates = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
const quantities = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

export function displayDate(input: string) {
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? input : dates.format(date);
}

export function displayInstant(input: string) {
  const instant = new Date(input);
  if (!Number.isFinite(instant.getTime())) return input;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "short",
    day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(instant) + " IST";
}

export function amount(value: number) {
  return quantities.format(value);
}

export function sourceLink(input: string) {
  try {
    const url = new URL(input);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function CitationList({ facts, inspect, label = "Sources" }: {
  facts: PublicFact[]; inspect: Inspect; label?: string;
}) {
  if (!facts.length) return null;
  return <div className="pw-cites"><span>{label}</span>{facts.map(fact =>
    <button key={fact.id} type="button" onClick={() => inspect(fact)} aria-label={`Inspect ${fact.label}, published ${displayDate(fact.publishedAt)}: ${fact.statement}`}>
      {fact.label}{facts.some(f => f.id !== fact.id && f.label === fact.label) && ` · ${displayDate(fact.publishedAt)}`}<span aria-hidden="true"> ↗</span>
    </button>)}</div>;
}
