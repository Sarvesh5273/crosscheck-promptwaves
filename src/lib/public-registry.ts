import { filingTables } from "./public-filings.ts";
import { annualEuroPassage, publicSources } from "./public-source-data.ts";
import type { TrustedRelease } from "./ingestion.ts";
import { pinnedBisFacts } from "./public-bis.ts";

export interface PublicFact {
  id: string; eventKey: string; sourceId: string; entity: string; metric: string; label: string;
  periodEnd: string; months: number | null; scope: string; basis: string; unit: string;
  value: number | [number, number] | null; statement: string; url: string; locator: string;
  passage: string; publishedAt: string; digest: string;
  kind: "filing" | "news" | "policy" | "question" | "calculation";
  permissions: { storage: boolean; processing: boolean; model: boolean; display: boolean; serialize: boolean; export: boolean };
  supersedes?: string; withdraws?: string;
  speaker?: string; replyTo?: string; // A transcript reply points to the question's fact ID.
  availabilityBasis?: "retrieval"; retrievedAt?: string; termsUrl?: string;
}

type Source = (typeof publicSources)[keyof typeof publicSources];
type Observation = Pick<PublicFact, "metric" | "label" | "periodEnd" | "months" | "basis" | "unit" | "value" | "statement" | "locator" | "passage">
  & Partial<Pick<PublicFact, "id" | "eventKey" | "entity" | "scope" | "kind" | "supersedes" | "speaker" | "replyTo">>;

function observation(source: Source, row: Observation): PublicFact {
  const { entity = "Infosys", scope = "consolidated", kind = "filing" } = row;
  const eventKey = [entity.toLowerCase(), row.metric, row.periodEnd, row.months, scope, row.basis].join(":");
  return {
    id: `${source.id}-${row.metric}-${row.periodEnd}-${row.months ?? "day"}-${row.basis}`,
    eventKey, entity, scope, kind, sourceId: source.id, url: source.url, publishedAt: source.publishedAt,
    digest: source.digest,
    // Permissions apply to the selected fact and short attributed excerpt, not the whole filing.
    // The model projection uses the normalized statement only. An analyst's question isn't an input.
    permissions: { storage: true, processing: true, model: kind !== "question", display: true, serialize: true, export: true },
    ...row,
  };
}

const tableRows = {
  revenue: ["operating-revenue", "Revenue from operations"],
  profit: ["net-profit", "Profit for the period"],
  expenses: ["total-expenses", "Total expenses"],
  otherIncome: ["other-income", "Other income, net"],
  currentTax: ["current-tax", "Current tax"],
  deferredTax: ["deferred-tax", "Deferred tax"],
} as const;
const legacy = {
  revenue: ["infy-q2", "infy-revenue-2026q2"],
  profit: ["infy-sec-profit", "infy-profit-2026-09-30"],
  expenses: ["infy-sec-expenses", "infy-expenses-2026-09-30"],
} as const;
type TableKey = keyof typeof tableRows;
const printed = (n: number) => n < 0 ? `(${(-n).toLocaleString("en-US")})` : n.toLocaleString("en-US");
function statementFacts(table: keyof typeof filingTables, months: 3 | 6, current: number, prior: number) {
  const rows = filingTables[table];
  const source = table === "june" ? publicSources.julyStatement : publicSources.octoberStatement;
  const suffix = table === "june" ? "06-30" : "09-30";
  const passage = (key: TableKey) => `${tableRows[key][1]} | ${rows[key].map(printed).join(" | ")}`;
  const result: PublicFact[] = [];
  for (const col of [current, prior]) {
    const periodEnd = `${col === current ? 2026 : 2025}-${suffix}`;
    const period = `${months} months ended ${periodEnd}`;
    const location = `Ex. 99.3, first consolidated audited Ind-AS table, numeric column ${col + 1} (${period})`;
    const base = { periodEnd, months, basis: "INR", unit: "INR crore" };
    for (const key of ["revenue", "profit", "expenses", "otherIncome"] as const) {
      const [metric, label] = tableRows[key], value = rows[key][col];
      const compat = table === "september" && months === 3 && col === current && key !== "otherIncome"
        ? { id: legacy[key][0], eventKey: legacy[key][1] } : {};
      result.push(observation(source, {
        ...base, ...compat, metric, label, value, passage: passage(key), locator: `${location}, row “${label}”.`,
        statement: `Infosys consolidated ${label.toLowerCase()} was INR ${printed(value)} crore for the ${period}.`,
      }));
    }
    const incomeTax = rows.currentTax[col] + rows.deferredTax[col];
    result.push(observation(source, {
      ...base, kind: "calculation", metric: "net-tax", label: "Net income tax expense", value: incomeTax,
      locator: `${location}, “Tax expense”: current tax plus signed deferred tax.`,
      passage: `${passage("currentTax")}\n${passage("deferredTax")}`,
      statement: `Infosys consolidated net tax for the ${period} was INR ${printed(incomeTax)} crore: ${rows.currentTax[col]} + (${rows.deferredTax[col]}).`,
    }));
    const margin = rows.profit[col] / rows.revenue[col] * 100;
    result.push(observation(source, {
      ...base, kind: "calculation", metric: "net-margin", label: "Group net profit margin", unit: "%", value: margin,
      locator: `${location}, profit for the period / revenue from operations × 100.`,
      passage: `${passage("profit")}\n${passage("revenue")}`,
      statement: `Infosys consolidated net margin was ${margin.toFixed(2)}% for the ${period} (${rows.profit[col]} / ${rows.revenue[col]} × 100).`,
    }));
  }
  for (const key of ["revenue", "profit"] as const) {
    const [a, b] = [rows[key][current], rows[key][prior]];
    const growth = (a - b) / b * 100, periodEnd = `2026-${suffix}`;
    result.push(observation(source, {
      periodEnd, months, kind: "calculation", metric: `${key}-growth`, label: `${key === "revenue" ? "Operating revenue" : "Group profit"} growth (YoY)`,
      basis: "INR", unit: "%", value: growth, passage: passage(key),
      locator: `Ex. 99.3, consolidated Ind-AS table, “${tableRows[key][1]}”, numeric columns ${current + 1} and ${prior + 1}; (${a} − ${b}) / ${b} × 100.`,
      statement: `Infosys consolidated ${key} grew ${growth.toFixed(2)}% year over year in INR for the ${months} months ended ${periodEnd}.`,
    }));
  }
  return result;
}

function releaseFacts(edition: "july" | "october") {
  const july = edition === "july";
  const source = july ? publicSources.julyRelease : publicSources.octoberRelease;
  const periodEnd = july ? "2026-06-30" : "2026-09-30";
  const revenue: [number, number] = july ? [1.5, 3.0] : [1, 2];
  const result: PublicFact[] = [];
  for (const metric of ["revenue-guidance", "margin-guidance"] as const) {
    const isRevenue = metric === "revenue-guidance";
    const value: [number, number] = isRevenue ? revenue : [20, 22];
    const passage = isRevenue ? `Revenue growth of ${july ? "1.5%-3.0%" : "1%-2%"} in constant currency` : "Operating margin of 20%-22%";
    result.push(observation(source, {
      id: `infy-fy27-${metric}-${edition}`, eventKey: `infy-fy27-${metric}`, ...(!july && { supersedes: `infy-fy27-${metric}-july` }),
      metric, label: isRevenue ? "FY27 revenue growth guidance" : "FY27 operating margin guidance",
      periodEnd: "2027-03-31", months: 12, basis: isRevenue ? "constant-currency" : "operating-margin", unit: "%", value,
      statement: `Infosys ${isRevenue ? "revised" : "retained"} FY27 ${isRevenue ? "constant-currency revenue growth" : "operating margin"} guidance at ${value[0]}–${value[1]}%.`,
      locator: `Ex. 99.2, “Guidance for FY27”, ${isRevenue ? "revenue growth" : "operating margin"} bullet.`, passage,
    }));
  }
  const deals = july ? 3.6 : 5.2;
  const share = july ? 8.2 : 10.5;
  result.push(observation(source, {
    metric: "large-deals", label: "Large deal wins (TCV)", periodEnd, months: 3, kind: "news",
    basis: "tcv", unit: "USD billion", value: deals, locator: "Ex. 99.2, opening results paragraph, TCV of large deal wins.",
    passage: `TCV of large deal wins was $${deals} billion, with ${july ? 61 : 62}% net new.`,
    statement: `Infosys reported USD ${deals} billion in large deal wins (total contract value) for the quarter ended ${periodEnd}.`,
  }), observation(source, {
    metric: "ai-share", label: "AI share of total revenue", periodEnd, months: 3, kind: "news",
    basis: "revenue-share", unit: "%", value: share, locator: july ? "Ex. 99.2, first headline." : "Ex. 99.2, Salil Parekh's opening comment.",
    passage: july ? "AI Revenues at 8.2% in Q1" : "Our AI revenue was at 10.5% and grew 29% quarter-on-quarter.",
    statement: `Infosys reported AI revenue share of ${share}% for the quarter ended ${periodEnd}.`,
  }));
  const growth = (basis: string, value: number, passage: string, months = 3) => observation(source, {
    metric: "revenue-growth", label: `${basis} revenue growth (YoY)`, months, periodEnd, basis, unit: "%", value,
    locator: `Ex. 99.2, key highlights for the ${months === 3 ? "quarter" : "six months"}, ${basis === "USD" ? "reported revenues" : "CC terms"} bullet.`, passage,
    statement: `Infosys ${basis} revenue grew ${value}% year over year for the ${months} months ended ${periodEnd}.`,
  });
  result.push(growth("USD", july ? 2.8 : 1.3, july ? "Reported revenues at $5,082 million, growth of 2.8% YoY" : "Reported revenues at $5,145 million, growth of 1.3% YoY"),
    growth("constant-currency", july ? 2.4 : 1.5, `Revenues in CC terms grew by ${july ? "2.4" : "1.5"}% YoY`));
  if (!july) result.push(growth("USD", 2.1, "Reported revenues at $10,227 million, growth of 2.1% YoY", 6),
    growth("constant-currency", 1.9, "Revenues in CC terms grew by 1.9% YoY", 6));
  return result;
}

const q2 = { periodEnd: "2026-09-30", months: 3 };
const followUpFacts = [
  ...(["USD", "constant-currency"] as const).map((basis, i) => observation(publicSources.factSheet, {
    ...q2, metric: "revenue-growth", label: `${basis} revenue growth (fact sheet)`, basis, unit: "%", value: i === 0 ? 1.3 : 1.5,
    passage: "YoY growth (%) | 1.3% | 1.5%",
    locator: `Ex. 99.4, “Revenue Growth- Q2 27”, YoY growth (%) row, ${i === 0 ? "Reported" : "CC"} column.`,
    statement: `The Infosys fact sheet reports ${i === 0 ? "1.3% USD" : "1.5% constant-currency"} revenue growth year over year in Q2 FY27.`,
  })),
  observation(publicSources.transcript, {
    ...q2, metric: "guidance-question", label: "Analyst question about guidance", kind: "question",
    basis: "analyst-question", unit: "question", value: null, locator: "Ex. 99.5, earnings call Q&A, Bryan Bergin (TD Cowen), first question.",
    passage: "I was hoping to isolate what changed most in the growth guidance revision versus last quarter?",
    statement: "Bryan Bergin asked what changed most in the growth guidance revision versus the prior quarter.",
  }),
  observation(publicSources.transcript, {
    ...q2, metric: "guidance-commentary", label: "CFO's explanation of the guidance revision", kind: "news", speaker: "Jayesh Sanghrajka",
    basis: "management-commentary", unit: "statement", value: null,
    locator: "Ex. 99.5, Jayesh Sanghrajka's prepared remarks, full-year guidance paragraph.",
    passage: "reflecting softer-than-expected H1 performance and our updated assessment for the rest of the year.",
    statement: "Infosys CFO Jayesh Sanghrajka attributed the guidance revision to a softer first half than expected and a revised assessment of the rest of the year.",
  }),
];

type CallTurn = { speaker: string; locator: string; passage: string; statement: string };
function callTurn(topic: string, label: string, turn: CallTurn, question?: PublicFact): PublicFact {
  const role = question ? "answer" : "question";
  const key = `${turn.speaker.toLowerCase().replaceAll(" ", "-")}-${topic}-${role}`;
  const surname = turn.speaker.split(" ").at(-1)!.toLowerCase();
  return observation(publicSources.transcript, {
    ...q2, ...turn, id: `infy-q2fy27-${surname}-${topic}-${role}`, eventKey: `infy:2026-09-30:qa:${key}`,
    kind: question ? "news" : "question", value: null, metric: `${topic}-${role}`,
    label: `${label} — ${turn.speaker}'s ${role}`, basis: question ? "management-commentary" : "analyst-question",
    unit: question ? "statement" : "question", locator: `Ex. 99.5, earnings call Q&A, ${turn.locator}.`,
    ...(question && { replyTo: question.id }),
  });
}

const callExchanges = [
  {
    topic: "wages-margins", label: "Wage costs and margins",
    question: {
      speaker: "Jonathan Lee", locator: "Jonathan Lee (Guggenheim), first question to Jayesh Sanghrajka",
      passage: "With the October and January wage hikes, acquisition amortization and continued pricing pressure hitting the back half, what would keep fiscal '27 margins above the 21% midpoint?",
      statement: "Jonathan Lee asked what could keep FY27 margins above or push them below the midpoint given wage increases, acquisition amortization and pricing pressure.",
    },
    answer: {
      speaker: "Jayesh Sanghrajka", locator: "Jayesh Sanghrajka, reply to Jonathan Lee's first question, Project Maximus paragraph",
      passage: "So yes, we will be able to partially offset that through Project Maximus.",
      statement: "CFO Jayesh Sanghrajka expected Project Maximus to partly offset compensation and acquisition cost pressures.",
    },
  },
  {
    topic: "pricing-pressure", label: "Pricing across clients",
    question: {
      speaker: "Ankur Rudra", locator: "Ankur Rudra (JPMorgan), opening pricing question",
      passage: "The pricing pressure you mentioned, is this broad-based across clients? Or is this very client-specific or sector-specific?",
      statement: "Ankur Rudra asked whether pricing pressure was widespread or concentrated in particular clients or sectors.",
    },
    answer: {
      speaker: "Salil Parekh", locator: "Salil Parekh, reply to Ankur Rudra's opening pricing question, before the CFO adds his outlook",
      passage: "because of that productivity push, the pricing pressure coming through across in different clients across the industries.",
      statement: "CEO Salil Parekh said demand for AI productivity gains put pressure on pricing across industries.",
    },
  },
  {
    topic: "ai-margins", label: "Margins on AI revenue",
    question: {
      speaker: "Ankur Rudra", locator: "Ankur Rudra (JPMorgan), final follow-up after the discussion of mega-deal margins",
      passage: "And sorry, if you could comment about the AI revenue. Is the margin similar? Higher?",
      statement: "Ankur Rudra asked how the margin on AI revenue compared with the rest of the portfolio.",
    },
    answer: {
      speaker: "Salil Parekh", locator: "Salil Parekh, reply to Ankur Rudra's final AI-margin follow-up",
      passage: "On the AI revenue, we do not share externally the margin.",
      statement: "CEO Salil Parekh declined to disclose a separate margin for AI revenue.",
    },
  },
];
const additionalCallFacts = callExchanges.flatMap(exchange => {
  const question = callTurn(exchange.topic, exchange.label, exchange.question);
  return [question, callTurn(exchange.topic, exchange.label, exchange.answer, question)];
});
const guidanceQuestion = followUpFacts.find(f => f.kind === "question")!;
additionalCallFacts.push(callTurn("guidance-pricing", "Pricing and the guidance revision", {
  speaker: "Jayesh Sanghrajka", locator: "Jayesh Sanghrajka, first reply to Bryan Bergin (TD Cowen), pricing paragraph",
  passage: "that pricing expansion that we are expecting at the beginning of the year has not materialized.",
  statement: "CFO Jayesh Sanghrajka cited competition when explaining why expected price gains had not materialized.",
}, guidanceQuestion));

export const publicFacts: PublicFact[] = [
  observation(publicSources.policy, {
    metric: "repo-rate", entity: "RBI", label: "Policy repo rate (PIB)", kind: "policy", scope: "India",
    periodEnd: "2025-04-09", months: null, basis: "level", unit: "%", value: 6,
    statement: "RBI cut the policy repo rate by 25 basis points to 6% on April 9, 2025.",
    passage: "reduce the policy repo rate by 25 basis points, bringing it down to 6 per cent with immediate effect.",
    locator: "Press Information Bureau, Release 2120509, “Key Policy Decisions”, first bullet. Fingerprint: PIB's linked PDF.",
  }),
  observation(publicSources.annual, {
    metric: "euro-share", label: "Euro-denominated share of revenue", periodEnd: "2026-03-31", months: 12,
    basis: "revenue-share", unit: "%", value: 17.4,
    passage: annualEuroPassage, locator: "FY2026 Form 20-F, Item 11, Components of Market Risk → Exchange rate risk; 2026 then 2025. Fingerprint: issuer's NSE-filed Form 20-F PDF, pp. 82 (Euro row) and 93 (text).",
    statement: "Euro-denominated revenue accounted for 17.4% of Infosys total revenue in FY2026.",
  }),
  ...releaseFacts("july"), ...statementFacts("june", 3, 0, 2),
  ...releaseFacts("october"), ...statementFacts("september", 3, 0, 2), ...statementFacts("september", 6, 3, 4), ...followUpFacts,
  ...additionalCallFacts,
];

/** Visible publication history, including a predecessor for as-of comparisons.
 * Date-only cutoffs mean end of that UTC date; unzoned/invalid times fail closed. */
export function factsAt(cutoff: string): PublicFact[] {
  const date = /^(\d{4}-\d\d-\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(cutoff);
  if (!date) return [];
  const midnight = Date.parse(`${date[1]}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date[1]) return [];
  const instant = cutoff.length === 10 ? midnight + 86_399_999 : Date.parse(cutoff);
  return [...structuredClone(publicFacts.filter(f => Date.parse(f.publishedAt) <= instant)), ...pinnedBisFacts(cutoff)];
}

// The private verifier accepts day cutoffs and three audited metrics. Keep its
// primary revenue observation first (legacy source alias) and distinguish H1 by identity.
export const filingObservations: TrustedRelease[] = [];
for (const months of [3, 6] as const) {
  for (const name of ["revenue", "profit", "expenses"] as const) {
    const metric = tableRows[name][0];
    const fact = publicFacts.find(f => f.metric === metric && f.periodEnd === "2026-09-30" && f.months === months)!;
    const other = months === 3 ? 3 : 0;
    filingObservations.push({
      id: fact.id, eventId: fact.eventKey, url: fact.url, published: fact.publishedAt.slice(0, 10),
      fact: { kind: "filing", entity: "infosys", metric, scope: "consolidated", months,
        periodEnd: fact.periodEnd, amountCrore: fact.value as number },
      relatedCells: [
        { amountCrore: filingTables.september[name][other], label: `the ${months === 3 ? "six-month" : "three-month"} column for ${fact.label.toLowerCase()}` },
        ...(name === "profit" ? [{ amountCrore: filingTables.september.owners[months === 3 ? 0 : 3], label: "profit attributable to owners rather than total group profit" }] : []),
      ],
    });
  }
}
