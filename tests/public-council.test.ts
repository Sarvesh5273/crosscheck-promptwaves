import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { factsAt, type PublicFact } from "../src/lib/public-registry.ts";
import { buildPublicCouncilPacket } from "../src/lib/public-council.ts";
import { planCouncilRevision, prepareCouncilRevision, runCouncil } from "../src/lib/council.ts";

const cutoff = "2026-10-31T23:59:59.999Z";
const stages = ["fundamental", "market", "sceptic", "rebuttal", "judge"];

test("compact public analyst choices retain the cited filing IDs, conditions and all operands", async t => {
  mockProvider(t);
  const facts = factsAt(cutoff);
  const financials = facts.filter(f => ["operating-revenue", "net-profit", "net-margin", "revenue-growth", "profit-growth"].includes(f.metric) &&
    f.basis === "INR" && f.months === 3 && f.periodEnd.endsWith("09-30"));
  const packet = { ...buildPublicCouncilPacket(financials, cutoff), compactWire: true as const };
  const margin = financials.find(f => f.metric === "net-margin" && f.periodEnd === "2026-09-30")!;
  const seen = new Set<string>();
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    const body = String(init.body), wire = JSON.parse(body), schema = wire.response_format.json_schema;
    if (!["fundamental", "market", "sceptic"].includes(schema.name)) return new Response(null, {status: 403});
    assert.ok(Buffer.byteLength(body) < 12_000);
    assert.ok(!body.includes(margin.id));
    const sent = JSON.parse(wire.messages[1].content).packet;
    const reading = sent.interpretations.find((r: {statement: string}) => r.statement.includes("net profit margin") && r.statement.includes("2026-09-30"));
    assert.ok(reading && reading.id.startsWith("@"));
    const other = sent.interpretations.find((r: {id: string}) => r.id === "infy-q2");
    seen.add(schema.name);
    assert.deepEqual(Object.keys(schema.schema.properties), ["role", "lead", "test", "counter", "ground"]);
    const answer = {role: schema.name, lead: other.id, test: other.conditionIds[0], counter: reading.id, ground: "limits-the-inference"};
    return Response.json({model: wire.model, choices:[{finish_reason:"stop", message:{content:JSON.stringify(answer)}}]});
  });
  const r = await runCouncil(packet);
  assert.equal(seen.size, 3);
  assert.equal(r.findings.length, 3, JSON.stringify(r.attempts.map(a => a.outputIssue)));
  for (const f of r.findings) {
    assert.equal(f.counterevidence?.readingId, margin.id);
    assert.ok(f.objectionFactIds.includes(margin.id));
    assert.ok(packet.conditions?.some(c => c.id === f.conditionId));
  }
});

test("compact fundamental repairs an unsupported measure with a distinct source-backed pair even for reported levels alone", async t => {
  mockProvider(t);
  const levels = factsAt(cutoff).filter(f => ["operating-revenue", "net-profit"].includes(f.metric) &&
    f.basis === "INR" && f.months === 3 && f.periodEnd === "2026-09-30");
  const packet = { ...buildPublicCouncilPacket(levels, cutoff), compactWire: true as const };
  const [revenue, profit] = packet.interpretations!;
  assert.equal(revenue.id, "infy-q2");
  assert.equal(profit.id, "infy-sec-profit");
  let returnSelfPair = false;
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const wire = JSON.parse(String(init.body));
    const { name: role, schema } = wire.response_format.json_schema;
    if (role !== "fundamental") return new Response(null, { status: 403 });
    const { packet: sent, context } = JSON.parse(wire.messages[1].content);
    const lead = sent.evidence.find((e: { id: string }) => e.id === revenue.id);
    const counter = sent.evidence.find((e: { id: string }) => e.id !== lead.id);
    const testId = Object.keys(lead.tests).find(id => lead.tests[id].includes("later filing"));
    let answer;
    if (schema.properties.lead) {
      answer = { role, lead: lead.id, test: testId, counter: counter.id, ground: "limits-the-inference",
        thesis: "Operating income supports the revenue comparison." };
    } else {
      assert.deepEqual(Object.keys(schema.properties), ["role", "pair", "ground"]);
      const position = Object.keys(context.positionAliases).find(k => context.positionAliases[k] === [lead.id, lead.id, testId].join("|"));
      const counterAlias = (id: string) => Object.keys(context.counterAliases).find(k => context.counterAliases[k] === id);
      const pair = `${position}:${counterAlias(counter.id)}`;
      const self = `${position}:${counterAlias(lead.id)}`;
      assert.ok(schema.properties.pair.enum.includes(pair));
      assert.ok(!schema.properties.pair.enum.includes(self));
      answer = { role, pair: returnSelfPair ? self : pair, ground: "limits-the-inference" };
    }
    return Response.json({ model: wire.model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  const result = await runCouncil(packet);
  const attempts = result.attempts.filter(a => a.stage === "fundamental");
  assert.deepEqual(attempts.map(a => [a.status, a.outputIssue]), [["invalid-output", "schema"], ["ok", null]]);
  const finding = result.findings.find(f => f.role === "fundamental")!;
  assert.equal(finding.thesis, revenue.statement);
  assert.equal(finding.conditionId, "comparable_quarter");
  assert.equal(finding.counterevidence?.readingId, profit.id);
  assert.deepEqual(finding.objectionFactIds, profit.factIds);
  assert.equal(finding.counterevidence?.ground, "limits-the-inference");

  returnSelfPair = true;
  const invalid = await runCouncil(packet);
  assert.deepEqual(invalid.attempts.filter(a => a.stage === "fundamental").map(a => a.outputIssue), ["schema", "references"]);
  assert.ok(!invalid.findings.some(f => f.role === "fundamental"));
});

function mockProvider(t: TestContext) {
  const old = [process.env.CROSSCHECK_MODEL_PROVIDER, process.env.GROQ_API_KEY];
  Object.assign(process.env, { CROSSCHECK_MODEL_PROVIDER: "groq", GROQ_API_KEY: "mock-only-public-routing-test" });
  t.after(() => ["CROSSCHECK_MODEL_PROVIDER", "GROQ_API_KEY"].forEach((k, i) => {
    if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i];
  }));
}

test("the compact public hearing uses five source selections on its first pass and keeps real dissent and citations", async t => {
  mockProvider(t);
  const packet = { ...buildPublicCouncilPacket(factsAt(cutoff), cutoff), compactWire: true as const };
  const sentStages: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const wire = JSON.parse(String(init.body));
    const { name: role, schema: { properties } } = wire.response_format.json_schema;
    const { packet: sent, context } = JSON.parse(wire.messages[1].content);
    sentStages.push(role);
    let answer;
    if (role === "rebuttal") {
      assert.deepEqual(Object.keys(properties), ["role", "response"]);
      const selected = context.choices.find((row: { relation: string }) => row.relation === "challenges");
      assert.ok(selected);
      answer = { role, response: selected.key };
    } else if (role === "judge") {
      assert.equal(context.rebuttal.relation, "challenges");
      assert.ok(context.findings.every((f: { attribution: string }) => f.attribution.includes("source-rendered")));
      assert.ok(!properties.rationale);
      const items = Object.entries(properties.issuer.properties) as [string, { enum: string[] }][];
      answer = { role, decision: properties.decision.enum[0], basisUse: "limits", critique: "fundamental",
        issuer: Object.fromEntries(items.map(([key, options]) => [key, options.enum[0]])) };
    } else {
      const lead = properties.lead.enum[role === "fundamental" ? 0 : 1];
      const testId = sent.interpretations?.find((row: { id: string }) => row.id === lead)?.conditionIds[0] ??
        Object.keys(sent.evidence.find((row: { id: string }) => row.id === lead).tests)[0];
      answer = { role, lead, test: testId, counter: properties.counter.enum.find((id: string) => id !== lead), ground: "limits-the-inference" };
    }
    return Response.json({ model: wire.model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  const result = await runCouncil(packet);
  assert.equal(result.status, "complete", JSON.stringify(result.attempts.map(a => [a.stage, a.outputIssue])));
  assert.deepEqual(sentStages.toSorted(), stages.toSorted());
  assert.ok(result.attempts.every(attempt => attempt.attempt === 1 && attempt.status === "ok"));
  assert.equal(result.rebuttal?.relation, "challenges");
  assert.ok(result.verdict?.synthesisSelection?.dissentOrigin);
  assert.equal(result.verdict?.reservation?.role, "fundamental");
  assert.equal(result.verdict?.issuerDispositions?.length, packet.reviewObservationIds?.length);
  assert.ok(result.verdict?.factIds.length && result.verdict.factIds.every(id => packet.evidence.some(e => e.id === id)));
  assert.deepEqual(planCouncilRevision(packet, result, result.provider?.fingerprint), []);
});

test("the production public packet and financial remits are invariant to registry order, including when all filings require review", async t => {
  const facts = factsAt(cutoff);
  const full = buildPublicCouncilPacket(facts, cutoff);
  assert.deepEqual(planCouncilRevision(full), stages);
  for (const order of [[...facts].reverse(), [...facts.slice(3), ...facts.slice(0, 3)]]) {
    assert.deepEqual(buildPublicCouncilPacket(order, cutoff), full);
  }
  const filingRows = facts.filter(f => f.url === facts.find(f => f.id === "infy-q2")!.url);
  const filing = buildPublicCouncilPacket(filingRows, cutoff);
  assert.deepEqual(buildPublicCouncilPacket([...filingRows].reverse(), cutoff), filing);
  const measured = filingRows.filter(f => f.kind === "calculation" && f.basis === "INR" && f.months === 3 &&
    f.periodEnd === "2026-09-30" && (f.metric.endsWith("-growth") || f.metric === "net-margin")).map(f => f.id);
  assert.equal(measured.length, 3);
  assert.deepEqual(filing.reviewObservationIds, []);
  assert.ok(full.reviewObservationIds?.length && full.reviewObservationIds.includes("infy-fy27-revenue-guidance-october"));
  assert.ok(full.reviewObservationIds.every(id => !measured.includes(id)));
  const seen = new Map<string, { ids: string[]; selection: boolean }>();
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const wire = JSON.parse(String(init.body));
    const schema = wire.response_format.json_schema;
    const input = JSON.parse(wire.messages[1].content);
    seen.set(schema.name, { ids: input.packet.evidence.map((e: {id: string}) => e.id), selection: !!schema.schema.properties.ground });
    return new Response(null, { status: 403 });
  });
  mockProvider(t);
  // The real filing projection also stays financial if a caller explicitly
  // requests materiality dispositions for all measured rows in a new review.
  const result = await runCouncil({ ...filing, reviewObservationIds: filing.evidence.map(e => e.id) });
  assert.equal(result.findings.length, 0);
  assert.deepEqual([...seen.keys()].sort(), ["fundamental", "market", "sceptic"]);
  assert.equal(seen.get("market")?.selection, true);
  assert.ok(measured.every(id => seen.get("market")!.ids.includes(id)));
  assert.ok(filing.evidence.every(e => seen.get("fundamental")!.ids.includes(e.id)));
  assert.ok(seen.get("fundamental")!.ids.length > 2);
});

test("the public judge receives the actual hearing and issuer items without a disposition for every numeric cell", async t => {
  mockProvider(t);
  const facts = factsAt(cutoff);
  const packet = buildPublicCouncilPacket(facts, cutoff);
  const margin = facts.find(f => f.metric === "net-margin" && f.months === 3 && f.periodEnd === "2026-09-30")!.id;
  const revenue = "infy-q2", thesis = "Revenue supports a historical business comparison.";
  let judgeBytes = 0, items = 0;
  const issuedChecks = new Map<string, string[]>();
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    const body = String(init.body), wire = JSON.parse(body), schema = wire.response_format.json_schema;
    const stage = schema.name, props = schema.schema.properties, { context, packet: sent } = JSON.parse(wire.messages[1].content);
    if (stage === "fundamental" || stage === "sceptic") {
      const checks = new Map<string, string>(sent.conditions.map((c: {id: string; statement: string}) => [c.id, c.statement]));
      for (const r of sent.interpretations) {
        issuedChecks.set(r.id, r.conditionIds);
        assert.ok(r.conditionIds.length >= 2 && r.conditionIds.every((id: string) => checks.get(id)?.startsWith("If ")));
      }
    }
    let answer;
    if (stage === "judge") {
      judgeBytes = Buffer.byteLength(body);
      const reasons: Record<string, { enum: string[] }> = props.issuer.properties;
      items = Object.keys(reasons).length;
      answer = { role: stage, resolution: props.resolution.enum[0], leadId: revenue, reasonId: revenue, rationale: thesis,
        reservation: null, dissent: null, issuer: Object.fromEntries(Object.entries(reasons).map(([key, options]) => [key, options.enum[0]])) };
    } else if (stage === "rebuttal") {
      answer = { role: stage, analyst: context.analyst.role, targetRole: context.target.role, targetThesisId: revenue,
        relation: "agrees", explanationId: revenue, answer: thesis };
    } else if (props.pair) {
      const pair = props.pair.enum.find((key: string) => {
        const [p, c] = key.split(":");
        return context.positionAliases[p].split("|")[0] === revenue && context.counterAliases[c] === margin;
      });
      answer = { role: stage, pair, ground: "limits-the-inference" };
    } else {
      answer = { role: stage, position: props.position.enum.find((key: string) => key.split("|")[0] === revenue), thesis,
        counter: { id: margin, assessment: "qualifies", reason: "Net margin qualifies the comparison of operating revenue." } };
    }
    return Response.json({ model: wire.model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  const result = await runCouncil(packet);
  assert.equal(result.status, "complete", JSON.stringify(result.attempts.map(a => [a.stage, a.outputIssue])));
  assert.equal(result.attempts.length, 5);
  assert.ok(issuedChecks.get(revenue)?.includes("comparable_quarter"));
  for (const metric of ["revenue-guidance", "large-deals", "repo-rate"]) {
    const id = packet.evidence.find(e => facts.some(f => f.id === e.id && f.metric === metric))!.id;
    assert.ok(issuedChecks.get(id)?.includes({ "revenue-guidance": "formal_guidance", "large-deals": "deal_conversion", "repo-rate": "policy_endpoint" }[metric]!));
    if (metric === "revenue-guidance") assert.ok(issuedChecks.get(id)!.includes("call_attribution"));
  }
  for (const finding of result.findings) {
    assert.equal(finding.invalidationAttribution, "model-selected, source-approved wording");
    assert.equal(finding.invalidation, packet.conditions!.find(c => c.id === finding.conditionId)!.statement);
  }
  assert.equal(items, packet.reviewObservationIds!.length);
  assert.ok(items > 0 && items < packet.evidence.length);
  assert.ok(judgeBytes < 16_384, `${judgeBytes} judge request bytes`);
  t.diagnostic(`October public registry with mocked selections: ${items} issuer decisions, ${judgeBytes} serialized judge request bytes.`);
  const limited = await runCouncil({ ...packet, judgeRequestByteLimit: judgeBytes - 1 });
  assert.equal(limited.issue, "judge-incomplete");
  assert.deepEqual(limited.inputLimit, { stage: "judge", requestBytes: judgeBytes, maxBytes: judgeBytes - 1 });
  assert.equal(limited.verdict, null);
  assert.ok(!limited.attempts.some(a => a.stage === "judge"));
});

test("public projection drops disallowed, future and retired evidence before selecting bounded readings", () => {
  const seed = factsAt(cutoff).find(f => f.metric === "operating-revenue")!;
  const copy = (id: string, changes: Partial<PublicFact> = {}): PublicFact => ({
    ...seed, id, eventKey: `event-${id}`, passage: "RAW DOCUMENT EXCERPT", ...changes,
  });
  const prior = copy("prior"), corrected = copy("corrected", { supersedes: prior.id });
  const redacted = copy("redacted"), withdrawal = copy("withdrawal", { withdraws: redacted.id, permissions: { ...seed.permissions, model: false } });
  const facts = [corrected, prior, withdrawal, redacted, copy("future", { publishedAt: "2026-11-01T00:00:00Z" }),
    copy("invalid-date", { publishedAt: "2026-02-30" }), copy("question", { kind: "question" }),
    ...Object.keys(seed.permissions).map(k => copy(`denied-${k}`, { permissions: { ...seed.permissions, [k]: false } }))];
  const child = buildPublicCouncilPacket(facts, cutoff);
  assert.deepEqual(child.evidence.map(e => e.id), ["corrected"]);
  assert.doesNotMatch(JSON.stringify(child), /RAW DOCUMENT EXCERPT|https:\/\//);
  const revision = prepareCouncilRevision(child, buildPublicCouncilPacket([prior, redacted], cutoff));
  assert.deepEqual(revision.correctedEvidenceIds, ["corrected"]);
  assert.deepEqual(revision.withdrawnEvidenceIds?.sort(), ["prior", "redacted"]);
  const many = Array.from({ length: 75 }, (_, i) => copy(`fact-${i}`));
  const bounded = buildPublicCouncilPacket(many, cutoff);
  assert.equal(bounded.interpretations?.length, 24);
  assert.ok(bounded.evidence.length <= 48);
  assert.deepEqual(buildPublicCouncilPacket(many.reverse(), cutoff), bounded);
  assert.deepEqual(planCouncilRevision(bounded), stages);
});

test("declines, growth ordering and percentage-point margin changes follow comparable source operands", () => {
  const base = factsAt(cutoff).find(f => f.metric === "operating-revenue" && f.months === 3)!;
  const row = (metric: string, year: number, value: number, unit = "INR crore"): PublicFact => ({
    ...base, metric, id: `${metric}-${year}`, eventKey: `${metric}-${year}`, label: metric, basis: "INR",
    unit, periodEnd: `${year}-09-30`, value, kind: unit === "%" ? "calculation" : "filing",
    statement: `${metric} for the quarter ended in ${year}: ${value} ${unit}.`,
  });
  const facts = [
    row("operating-revenue", 2026, 75), row("operating-revenue", 2025, 100),
    row("net-profit", 2026, 9), row("net-profit", 2025, 10),
    row("revenue-growth", 2026, -25, "%"), row("profit-growth", 2026, -10, "%"),
    row("net-margin", 2026, 12, "%"), row("net-margin", 2025, 10, "%"),
  ];
  const packet = buildPublicCouncilPacket(facts, cutoff);
  const profit = packet.evidence.find(f => f.id === "profit-growth-2026")!;
  assert.deepEqual(profit.trends, [{ metric: "profit", direction: "down" }]);
  assert.equal(profit.growthComparison?.relation, "higher");
  assert.match(profit.statement, /fell by 10\.00%/);
  const margin = packet.interpretations!.find(r => r.id === "net-margin-2026")!;
  assert.match(margin.statement, /2\.00 percentage points/);
  assert.ok(["net-profit-2025", "net-profit-2026", "operating-revenue-2025", "operating-revenue-2026"].every(id => margin.factIds.includes(id)));
  facts[5].value = 10;
  assert.throws(() => buildPublicCouncilPacket(facts, cutoff), /does not match its reported operands/);
});

test("October analysts can compare admitted TCV, AI share and guidance with cited July operands, without admitting the library", async t => {
  const library = factsAt(cutoff);
  const metrics = ["revenue-guidance", "large-deals", "ai-share"];
  const edition = (month: string) => metrics.map(metric => library.find(f => f.metric === metric && f.publishedAt.startsWith(month))!);
  const current = edition("2026-10"), earlier = edition("2026-07");
  const packet = buildPublicCouncilPacket(current, cutoff, library);
  const ids = [...current, ...earlier].map(f => f.id).sort();
  assert.deepEqual(packet.evidence.map(f => f.id).sort(), ids);
  assert.deepEqual(packet.reviewObservationIds!.toSorted(), current.map(f => f.id).sort());
  assert.deepEqual(packet.interpretations!.map(r => r.id).sort(), current.map(f => f.id).sort());
  const combined = packet.interpretations!.find(r => r.id === current[0].id)!;
  assert.deepEqual(combined.factIds.toSorted(), ids);
  assert.match(combined.statement, /lowered both endpoints.*1\.5–3%.*superseded.*1–2%.*current/);
  assert.match(combined.statement, /TCV\) rose: 3\.6 USD billion.*5\.2 USD billion/);
  assert.match(combined.statement, /AI share.*rose: 8\.2%.*10\.5%/);
  for (const f of earlier) assert.match(packet.evidence.find(e => e.id === f.id)!.statement, /^Historical comparison only/);
  assert.deepEqual(buildPublicCouncilPacket([...current].reverse(), cutoff, [...library].reverse()), packet);
  const july = buildPublicCouncilPacket(earlier, "2026-07-31", library);
  assert.deepEqual(july.evidence.map(e => e.id).sort(), earlier.map(f => f.id).sort());
  assert.ok(!JSON.stringify(july).includes("2026-10"));

  mockProvider(t);
  const heard: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: URL, init: RequestInit) => {
    const wire = JSON.parse(String(init.body)), { packet: sent } = JSON.parse(wire.messages[1].content);
    if (sent.interpretations?.some((r: { id: string; factIds: string[] }) => r.id === combined.id && r.factIds.length === 6)) {
      heard.push(wire.response_format.json_schema.name);
    }
    return new Response(null, { status: 403 });
  });
  await runCouncil(packet);
  assert.ok(heard.includes("fundamental") && heard.includes("sceptic"));

  const restricted = [
    { ...earlier[0], permissions: { ...earlier[0].permissions, model: false } },
    { ...earlier[1], kind: "question" as const },
    earlier[2], { ...earlier[2], id: "issuer-withdrawal", withdraws: earlier[2].id },
  ];
  const safe = buildPublicCouncilPacket(current, cutoff, restricted);
  assert.deepEqual(safe.evidence.map(f => f.id).sort(), current.map(f => f.id).sort());
  assert.ok(safe.interpretations!.every(r => r.factIds.length === 1));
  const incompatible = buildPublicCouncilPacket(current, cutoff, [{ ...earlier[0], periodEnd: "2028-03-31" },
    { ...earlier[1], periodEnd: "2026-03-31" }, { ...earlier[2], basis: "different denominator" }]);
  assert.ok(incompatible.interpretations!.every(r => r.factIds.length === 1));
});
