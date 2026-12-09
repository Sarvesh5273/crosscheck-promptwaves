import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { planCouncilRevision, prepareCouncilRevision, runCouncil, type CouncilResult, type ResearchPacket } from "../src/lib/council.ts";

// Artificial packets and mock provider replies for protocol and manipulation tests.
const stages = ["fundamental", "market", "sceptic", "rebuttal", "judge"];
const digest = "9".repeat(64);
const issuerIds = ["collaboration", "capability", "allotment", "meeting"];
const facts: ResearchPacket["evidence"] = [
  { id: "revenue", category: "filing", statement: "Comparable consolidated revenue grew." },
  { id: "profit_margin", category: "filing", statement: "Net margin contracted despite revenue growth." },
  { id: "policy_path", category: "policy", statement: "A single rate observation limits the policy comparison." },
  { id: "price_history", category: "forecast", statement: "Settled price windows give a historical directional frequency." },
  { id: "backtest", category: "forecast", statement: "Matched benchmark error limits forecast confidence." },
  { id: "alignment", category: "risk", statement: "Window alignment changes the forecast estimate." },
  { id: "collaboration", category: "news", statement: "The issuer describes a collaboration without a contract value." },
  { id: "capability", category: "news", statement: "A capability assessment describes the delivery process." },
  { id: "allotment", category: "filing", statement: "The allotment changes the share count; the dilution denominator is unknown." },
  { id: "meeting", category: "filing", administrative: true, statement: "The investor meeting notice is administrative." },
];
const packet: ResearchPacket = {
  company: "Test issuer", asOf: "2026-12-09", reviewObservationIds: issuerIds,
  evidence: facts.map(f => ({ ...f, digest })),
  interpretations: facts.map(f => ({ id: f.id, factIds: [f.id], statement: f.statement, conditionIds: [`check_${f.id}`] })),
  conditions: facts.map(f => ({ id: `check_${f.id}`, statement: `A correction to the source changes the comparison for ${f.id}.` })),
};
const dispositions = { collaboration: "unresolved-issuer-only", capability: "use-limit", allotment: "unresolved-impact", meeting: "exclude-routine" };
type Wire = {
  model: string; messages: { content: string }[];
  response_format: { json_schema: { name: string; schema: { properties: {
    resolution?: { enum: string[] }; issuer?: { properties: Record<string, { enum: string[] }> }; pair?: { enum: string[] }; ground?: { enum: string[] };
    decision?: { enum: string[] }; response?: { enum: string[] }; amendment?: { enum: string[] };
    changes?: { properties: Record<string, { enum?: string[] }> };
  } } } };
};
type Reply = Record<string, unknown>;
type Modify = (stage: string, reply: Reply, w: Wire) => void;
function simulate(t: TestContext, modify?: Modify) {
  const vars = ["CROSSCHECK_MODEL_PROVIDER", "GROQ_API_KEY"];
  const prior = vars.map(v => process.env[v]);
  process.env.CROSSCHECK_MODEL_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "test-only-fake-credential";
  t.after(() => vars.forEach((v, i) => {
    if (prior[i] === undefined) delete process.env[v]; else process.env[v] = prior[i];
  }));
  const calls: Wire[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const w: Wire = JSON.parse(String(init.body));
    calls.push(w);
    const stage = w.response_format.json_schema.name;
    const { context, packet: input } = JSON.parse(w.messages[1].content);
    let answer: Reply;
    const props = w.response_format.json_schema.schema.properties;
    if (props.decision || props.response || props.amendment) {
      answer = { role: stage }; // A test must explicitly supply a fresh valid selection.
    } else if (stage === "judge") {
      const resolution = w.response_format.json_schema.schema.properties.resolution!.enum.find(key => key.split("+").includes("revenue"));
      answer = { role: stage, resolution, leadId: "revenue", reasonId: "revenue",
        rationale: "Revenue supports a business comparison.", reservation: null, dissent: null, issuer: { ...dispositions } };
      if (input.changedEvidenceIds?.length) answer.revision = { evidenceId: "policy_path", assessment: "The rate path qualifies the policy comparison." };
    } else if (stage === "rebuttal") {
      const { analyst, target } = context;
      answer = { role: stage, analyst: analyst.role, targetRole: target.role, targetThesisId: target.thesisId,
        explanationId: analyst.thesisId, relation: "qualifies", answer: "Margin qualifies the revenue comparison." };
    } else {
      const position = { fundamental: "revenue", market: "price_history", sceptic: "profit_margin" }[stage]!;
      const counterId = { fundamental: "profit_margin", market: "backtest", sceptic: "revenue" }[stage]!;
      answer = { role: stage, position, thesis: {
        fundamental: "Revenue supports a business comparison.", market: "Settled price windows describe historical frequency.",
        sceptic: "Margin limits the interpretation of revenue growth.",
      }[stage], counter: { id: counterId, assessment: stage === "fundamental" ? "qualifies" : "no-contradiction",
        reason: { fundamental: "Margin qualifies the revenue comparison.", market: "Benchmark error addresses a different question than historical frequency.",
          sceptic: "Revenue and margin describe distinct aspects of operations." }[stage] } };
    }
    modify?.(stage, answer, w);
    const pairs = w.response_format.json_schema.schema.properties.pair;
    if (pairs && !Object.hasOwn(answer, "pair")) {
      const { counter, position, ...rest } = answer;
      const c = counter as { id: string; assessment: string; reason: string } | null;
      const pair = pairs.enum.find(key => {
        const [p, a] = key.split(":");
        return context.positionAliases[p] === position && (a === "only" || context.counterAliases[a] === c?.id);
      });
      answer = { ...rest, pair, assessment: c?.assessment, reason: c?.reason };
    }
    return Response.json({ model: w.model, usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer), reasoning: "must-never-be-published" } }] });
  });
  return calls;
}
const names = (calls: Wire[]) => calls.map(c => c.response_format.json_schema.name);
const fingerprint = (r: CouncilResult) => r.provider!.fingerprint;

test("financial quant selects a source-rendered comparison; issuer scope cannot turn a meeting into operating evidence", async t => {
  const p = structuredClone(packet);
  p.quantitativeMode = "reported-comparisons";
  p.evidence.find(e => e.id === "revenue")!.trends = [{metric:"revenue",direction:"up"}];
  p.evidence.find(e => e.id === "profit_margin")!.trends = [{metric:"margin",direction:"down"}];
  p.evidence.find(e => e.id === "meeting")!.issuerScope = "investor-meeting";
  let bad = false;
  simulate(t, (stage, answer, wire) => {
    if (stage === "market") {
      const schema = wire.response_format.json_schema.schema.properties;
      assert.ok(schema.ground && schema.pair);
      const {context} = JSON.parse(wire.messages[1].content);
      const pair = schema.pair.enum.find(k => {
        const [a,b] = k.split(":");
        return context.positionAliases[a] === "revenue" && context.counterAliases[b] === "profit_margin";
      });
      for (const k of Object.keys(answer)) delete answer[k];
      Object.assign(answer,{role:"market",pair,ground:"limits-the-inference"});
    } else if (stage === "judge") {
      const options = wire.response_format.json_schema.schema.properties.issuer!.properties.meeting.enum;
      assert.ok(!options.includes("use-direct") && !options.includes("use-commercial-context"));
      if (bad) answer.issuer = {...dispositions,meeting:"use-direct"};
    }
  });
  const accepted = await runCouncil(p);
  assert.equal(accepted.status, "complete");
  assert.equal(accepted.findings.find(f => f.role === "market")?.findingAttribution, "model-selected comparison; source-rendered wording");
  bad = true;
  assert.equal((await runCouncil(p)).issue, "judge-incomplete");
});
function revised() {
  const p = structuredClone(packet);
  p.changedEvidenceIds = ["policy_path"];
  p.evidence.find(e => e.id === "policy_path")!.statement = "Further comparable rate observations establish a policy path.";
  return p;
}

test("a correction and a withdrawal are relative to the signed parent; a withdrawn ID is assessed but never cited", async t => {
  const next = structuredClone(packet);
  next.evidence = next.evidence.filter(f => f.id !== "alignment");
  next.interpretations = next.interpretations!.filter(r => r.id !== "alignment");
  next.conditions = next.conditions!.filter(c => c.id !== "check_alignment");
  next.evidence.find(f => f.id === "revenue")!.digest = "3".repeat(64);
  const revised = prepareCouncilRevision(next, packet);
  assert.deepEqual(revised.changedEvidenceIds, ["revenue"]);
  assert.deepEqual(revised.correctedEvidenceIds, ["revenue"]);
  assert.deepEqual(revised.withdrawnEvidenceIds, ["alignment"]);
  assert.deepEqual(prepareCouncilRevision(next, revised), revised);
  const restored = prepareCouncilRevision(packet, revised);
  assert.deepEqual(restored.changedEvidenceIds, ["revenue", "alignment"]);
  assert.deepEqual(restored.correctedEvidenceIds, ["revenue"]);
  assert.equal(restored.withdrawnEvidenceIds, undefined);
  let omit = false;
  simulate(t, (stage, answer, w) => {
    if (stage !== "judge") return;
    const { packet: wire } = JSON.parse(w.messages[1].content);
    assert.deepEqual(wire.withdrawnEvidenceIds, ["alignment"]);
    assert.deepEqual(wire.correctedEvidenceIds, ["revenue"]);
    assert.ok(!wire.evidence.some((f: {id: string}) => f.id === "alignment"));
    answer.revision = { evidenceId: "revenue", assessment: "The revenue observation supports the business comparison." };
    if (!omit) answer.withdrawals = { alignment: "effect-unresolved" };
  });
  const result = await runCouncil(revised);
  assert.equal(result.status, "complete");
  assert.equal(result.verdict!.withdrawals![0].evidenceId, "alignment");
  assert.ok(!result.verdict!.factIds.includes("alignment"));
  assert.deepEqual(result.verdict!.correctedEvidenceIds, ["revenue"]);
  omit = true;
  assert.equal((await runCouncil(revised)).issue, "judge-incomplete");
});

test("independent packets keep competing operating metrics and forecast diagnostics; every issuer observation gets a cited judge decision", async t => {
  const calls = simulate(t);
  const r = await runCouncil(packet);
  assert.equal(r.status, "complete");
  assert.deepEqual(names(calls), stages);
  const scopes = calls.slice(0, 3).map(c => {
    const input = JSON.parse(c.messages[1].content);
    assert.deepEqual(Object.keys(input), ["packet"]);
    assert.ok(input.packet.evidence.length < facts.length);
    assert.ok(input.packet.evidence.every((e: { tests?: object }) => Object.keys(e.tests ?? {}).length));
    const ids = input.packet.evidence.map((e: { id: string }) => e.id);
    assert.ok(ids.includes("revenue") && ids.includes("profit_margin"));
    return ids;
  });
  assert.deepEqual(scopes[0], ["revenue", "profit_margin", "policy_path"]);
  assert.ok(["price_history", "backtest", "alignment"].every(id => scopes[1].includes(id)));
  assert.ok(issuerIds.every(id => scopes[2].includes(id)));
  assert.ok(!JSON.stringify(calls).includes(digest));
  assert.ok(!JSON.stringify(calls).includes("must-never-be-published"));
  const judgeFacts = JSON.parse(calls.at(-1)!.messages[1].content).packet.evidence;
  assert.ok(issuerIds.every(id => judgeFacts.some((e: { id: string }) => e.id === id)));
  assert.deepEqual(r.verdict?.issuerDispositions?.map(d => [d.evidenceId, d.decision, d.materiality]), [
    ["collaboration", "unresolved", "unresolved"], ["capability", "use", "material"],
    ["allotment", "unresolved", "unresolved"], ["meeting", "exclude", "immaterial"],
  ]);
  assert.ok(r.verdict?.issuerDispositions?.every(d => d.reason.length && d.attribution.includes("judge-selected")));
  assert.ok(r.verdict?.factIds.includes("capability"));
  assert.deepEqual(r.findings.map(f => f.counterevidence?.factIds), [["profit_margin"], ["backtest"], ["revenue"]]);
  assert.ok(r.findings.slice(1).every(f => f.strongestObjection === null && f.counterevidence?.reason));
  assert.deepEqual(r.verdict?.dissentIds, []);
});

test("policy revision makes two calls when the actual reply inputs survive; zero-call replay retains original provenance", async t => {
  const calls = simulate(t);
  const opening = await runCouncil(packet);
  const prior: CouncilResult = JSON.parse(JSON.stringify(opening)); // as on another worker after signature verification
  const p = revised();
  assert.deepEqual(planCouncilRevision(p, prior, fingerprint(prior)), ["fundamental", "rebuttal", "judge"]);
  const progress: string[] = [];
  const dispatched: string[] = [];
  const r = await runCouncil(p, prior, (stage, event) => progress.push(`${stage}:${event}`),
    { beforeAttempt(_kind, stage) { dispatched.push(stage); } });
  assert.equal(r.status, "complete");
  assert.deepEqual(names(calls.slice(5)), ["fundamental", "judge"]);
  assert.deepEqual(dispatched, ["fundamental", "judge"]);
  assert.equal(r.attempts.length, 2);
  assert.equal(r.verdict?.revision?.evidenceId, "policy_path");
  assert.notEqual(r.packetHash, prior.packetHash);
  assert.deepEqual(progress.sort(), ["fundamental:started", "fundamental:validated", "judge:started", "judge:validated",
    "market:reused", "rebuttal:reused", "sceptic:reused"].sort());
  for (const receipt of r.stageReceipts!) {
    if (dispatched.includes(receipt.stage)) {
      assert.equal(receipt.mode, "inferred");
      assert.equal(receipt.sourcePacketHash, r.packetHash);
    } else {
      assert.deepEqual(receipt, { ...prior.stageReceipts!.find(s => s.stage === receipt.stage), mode: "reused" });
    }
  }
  assert.deepEqual(planCouncilRevision(p, r, fingerprint(r)), []);
  const replay = await runCouncil(p, r);
  assert.deepEqual(replay.attempts, []);
  assert.deepEqual(replay.findings, r.findings);
  assert.deepEqual(replay.verdict, r.verdict);
  assert.equal(calls.length, 7);
  assert.deepEqual(replay.stageReceipts!.map(s => s.sourcePacketHash), r.stageReceipts!.map(s => s.sourcePacketHash));
  assert.deepEqual(prior, opening);
});

test("a changed actual finding recomputes the rebuttal and judge, with the original dissent traceable", async t => {
  let revision = false;
  const calls = simulate(t, (stage, answer, w) => {
    if (stage === "fundamental" && revision) answer.thesis = "Revenue provides a narrower business comparison.";
    if (stage === "rebuttal") answer.relation = "challenges";
    if (stage === "judge") {
      answer.resolution = w.response_format.json_schema.schema.properties.resolution!.enum.find(key => key.split("+").includes("revenue"));
      answer.dissent = "Margin limits the interpretation of growth.";
    }
  });
  const opening = await runCouncil(packet);
  assert.equal(opening.verdict?.relation, "disagreement");
  revision = true;
  const r = await runCouncil(revised(), opening);
  assert.equal(r.status, "complete");
  assert.deepEqual(names(calls.slice(5)), ["fundamental", "rebuttal", "judge"]);
  assert.deepEqual(r.verdict?.dissentOrigins, [{ role: "sceptic", interpretationId: "profit_margin", factIds: ["profit_margin"] }]);
});

test("reuse binds evidence digests, conditions, reading text, prompt, validated output, provider and returned model; legacy records are never inferred caches", async t => {
  const calls = simulate(t);
  const prior = await runCouncil(packet);
  assert.equal(prior.status, "complete");
  for (const change of ["digest", "condition", "reading", "trends"] as const) {
    const p = structuredClone(packet);
    if (change === "digest") p.evidence.find(e => e.id === "profit_margin")!.digest = "7".repeat(64);
    if (change === "condition") p.conditions!.find(c => c.id === "check_profit_margin")!.statement = "A corrected margin changes the comparison.";
    if (change === "reading") p.interpretations!.find(r => r.id === "profit_margin")!.statement = "Margin limits conclusions about durable growth.";
    if (change === "trends") p.evidence.find(e => e.id === "profit_margin")!.trends = [{ metric: "margin", direction: "down" }];
    assert.deepEqual(planCouncilRevision(p, prior, fingerprint(prior)), stages);
  }
  for (const change of ["prompt", "source", "output", "mismatch"] as const) {
    const edited = structuredClone(prior);
    const receipt = edited.stageReceipts!.find(r => r.stage === "market")!;
    if (change === "prompt") receipt.promptVersion += "-old";
    if (change === "source") receipt.sourceInputHash = "0".repeat(64);
    if (change === "output") edited.findings[1].thesis = "An unvalidated market finding.";
    if (change === "mismatch") receipt.sourceAttempt.model = "different-version";
    assert.deepEqual(planCouncilRevision(packet, edited, fingerprint(prior)), ["market", "rebuttal", "judge"]);
  }
  assert.deepEqual(planCouncilRevision(packet, prior, "0".repeat(64)), stages);
  const legacy = structuredClone(prior);
  delete legacy.stageReceipts;
  assert.deepEqual(planCouncilRevision(packet, legacy, fingerprint(prior)), stages);
  assert.equal((await runCouncil(packet, legacy)).attempts.length, 5);
  assert.equal(calls.length, 10);
});

test("receipt of a repaired stage hashes the actual repair and retains the successful call metrics on reuse", async t => {
  let bad = true;
  const calls = simulate(t, (stage, answer) => {
    if (bad && stage === "fundamental") { bad = false; answer.position = "unknown-reading"; }
  });
  const opening = await runCouncil(packet);
  const receipt = opening.stageReceipts!.find(r => r.stage === "fundamental")!;
  assert.equal(receipt.sourceAttempt.attempt, 2);
  assert.notEqual(receipt.inputHash, receipt.sourceInputHash);
  assert.equal(receipt.sourceAttempt.usage?.totalTokens, 160);
  const replay = await runCouncil(packet, opening);
  assert.equal(replay.attempts.length, 0);
  assert.deepEqual(replay.stageReceipts![0], { ...receipt, mode: "reused" });
  assert.equal(calls.length, 6);
});

test("a null/foreign/self counter or a missing/foreign/unrecognized issuer decision cannot produce a complete council", async t => {
  let override: Reply = {};
  let target = "fundamental";
  simulate(t, (stage, answer) => { if (stage === target) Object.assign(answer, override); });
  for (const counter of [null, { id: "backtest", assessment: "qualifies", reason: "Benchmark error limits confidence." },
    { id: "revenue", assessment: "no-contradiction", reason: "Revenue agrees with revenue." }]) {
    override = { counter };
    assert.equal((await runCouncil(packet)).issue, "analyst-incomplete");
  }
  target = "judge";
  for (const issuer of [{ meeting: "exclude-routine" }, { ...dispositions, other: "use-direct" }, { ...dispositions, meeting: "unsupported" }]) {
    override = { issuer };
    const r = await runCouncil(packet);
    assert.equal(r.issue, "judge-incomplete");
    assert.equal(r.verdict, null);
    assert.equal(r.findings.length, 3);
  }
  for (const reviewObservationIds of [["missing"], ["meeting", "meeting"], ["policy_path"]]) {
    const r = await runCouncil({ ...packet, reviewObservationIds });
    assert.equal(r.issue, "invalid-packet");
    assert.equal(r.attempts.length, 0);
  }
});

test("a sparse packet can produce unanimous no-contradiction findings with an explicit source and reason", async t => {
  const p: ResearchPacket = { company: packet.company, asOf: packet.asOf, evidence: [packet.evidence[0]], reviewObservationIds: [] };
  simulate(t, (stage, answer) => {
    if (stage === "rebuttal") Object.assign(answer, { relation: "agrees", answer: "Revenue supports the business comparison." });
    else if (stage === "judge") delete answer.issuer;
    else Object.assign(answer, { position: "revenue", thesis: "Revenue supports a business comparison.",
      counter: { id: "revenue", assessment: "no-contradiction", reason: "The revenue observation has no competing reading here." } });
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  assert.equal(r.verdict?.relation, "agreement");
  assert.equal(r.verdict?.dissent, null);
  assert.ok(r.findings.every(f => f.strongestObjection === null && f.counterevidence?.factIds[0] === "revenue"));
});

test("only a flagged administrative observation can be excluded as routine, on the wire and in the judge validator", async t => {
  let inject = false;
  const p = structuredClone(packet);
  const longId = "workshop-collaboration-unit-sample-abc";
  p.reviewObservationIds![0] = longId;
  p.evidence.find(e => e.id === "collaboration")!.id = longId;
  const reading = p.interpretations!.find(r => r.id === "collaboration")!;
  reading.id = longId;
  reading.factIds = [longId];
  const calls = simulate(t, (stage, answer, w) => {
    if (stage !== "judge") return;
    const schema = w.response_format.json_schema.schema.properties.issuer!.properties;
    const item = JSON.parse(w.messages[1].content).packet.evidence.find((e: {id: string}) => e.id === longId);
    for (const key of [item.issuerKey, "capability", "allotment"]) {
      assert.ok(!schema[key].enum.includes("exclude-routine"));
      assert.ok(["use-direct", "exclude-scope", "unresolved-impact"].every(code => schema[key].enum.includes(code)));
    }
    assert.ok(schema.meeting.enum.includes("exclude-routine"));
    const { collaboration: _oldKey, ...others } = dispositions;
    answer.issuer = { ...others, [item.issuerKey]: inject ? "exclude-routine" : "unresolved-impact" };
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  const row = r.verdict!.issuerDispositions![0];
  assert.equal(row.evidenceId, longId);
  assert.match(row.reason, /collaboration/);
  assert.doesNotMatch(row.reason, /administrative/);
  const changed = structuredClone(p);
  changed.evidence.find(e => e.id === "meeting")!.administrative = false;
  assert.ok(planCouncilRevision(changed, r, fingerprint(r)).includes("judge"));
  inject = true;
  assert.equal((await runCouncil(p)).issue, "judge-incomplete");
  assert.equal(names(calls).filter(stage => stage === "judge").length, 3);
});

test("only the cited, measured historical direction is publishable; comparing a margin with revenue does not reverse their signs", async t => {
  let rationale = "Revenue rose while the net margin fell.";
  let revision = "The historical repo rate increase adds policy risk context.";
  const p = revised();
  p.evidence.find(e => e.id === "policy_path")!.trends = [{ metric: "repo-rate", direction: "up" }];
  p.evidence.find(e => e.id === "revenue")!.trends = [{ metric: "revenue", direction: "up" }];
  p.evidence.find(e => e.id === "profit_margin")!.trends = [{ metric: "margin", direction: "down" }];
  simulate(t, (stage, answer) => {
    if (stage === "judge") Object.assign(answer, { rationale, revision: { evidenceId: "policy_path", assessment: revision } });
  });
  for (rationale of [
    "Revenue rose while the net margin fell.",
     "The net profit margin fell in the example comparison.",
    "Profitability per rupee of operating revenue has weakened even as revenue rose.",
    "Profitability as a share of revenue from operations was lower in the comparison.",
     "In this comparison the profit margin was lower.",
    "Historical policy tightening adds context to the observed margin decline.",
  ]) assert.equal((await runCouncil(p)).status, "complete", rationale);
  for (rationale of [
    "Revenue rose, but the margin increased.", "Revenue declined while the margin fell.",
    "Revenue and margin rose.", "Revenue will rise.", "Projected higher revenue supports the margin comparison.",
    "Profitability per rupee of operating revenue has strengthened.",
    "Gross profit per rupee of operating revenue has weakened.",
    "Revenue fell sharply.", "Revenue rose and share prices rose.", "Revenue growth will boost prices.",
  ]) assert.equal((await runCouncil(p)).issue, "judge-incomplete", rationale);
  rationale = "Revenue supports a business comparison.";
  for (revision of ["The repo rate fell.", "The repo rate will rise.", "The measured policy easing qualifies the rate reading."]) {
    assert.equal((await runCouncil(p)).issue, "judge-incomplete", revision);
  }
  const noTrend = structuredClone(p);
  delete noTrend.evidence.find(e => e.id === "revenue")!.trends;
  rationale = "Revenue rose.";
  revision = "The measured policy path qualifies the rate reading.";
  assert.equal((await runCouncil(noTrend)).issue, "judge-incomplete");
});

test("expense counter must discuss expenses, not a copied or paraphrased margin falsifier", async t => {
  const p = structuredClone(packet);
  p.evidence.push({ id: "expense_growth", category: "filing", statement: "Consolidated expenses rose as a share of operating revenue.",
    trends: [{ metric: "expenses", direction: "up" }] });
  p.interpretations!.push({ id: "expense_growth", factIds: ["expense_growth"], statement: "Expenses consumed a larger share of revenue.", conditionIds: ["check_revenue"] });
  let reason = "";
  simulate(t, (stage, answer) => {
    if (stage === "market") answer.counter = { id: "expense_growth", assessment: "no-contradiction", reason };
  });
  for (reason of [
     "A correction to the example profit series would change the comparison of margins.",
    "Consolidated operating revenue provides a different comparison.",
    "The expense growth test does not alter the calculated margin comparison.",
  ]) {
    const r = await runCouncil(p);
    assert.equal(r.issue, "analyst-incomplete", reason);
    assert.equal(r.attempts.find(a => a.stage === "market")!.outputIssue, "public-anchor");
  }
  reason = "The increase in expenses qualifies the operating comparison without contradicting the historical frequency.";
  assert.equal((await runCouncil(p)).status, "complete");
});

test("a reported increase in profit supports neither a rising profit margin nor a counter about the margin alone", async t => {
  const p = structuredClone(packet);
  p.evidence.push({ id: "profit_growth", category: "filing", statement: "Reported profit rose year over year.",
    trends: [{ metric: "profit", direction: "up" }] });
  p.interpretations!.push({ id: "profit_growth", factIds: ["profit_growth"], statement: "Profit grew more slowly than sales.", conditionIds: ["check_revenue"] });
  let reason = "Higher profit can coexist with a lower profit margin.";
  p.evidence.find(e => e.id === "profit_margin")!.trends = [{ metric: "margin", direction: "down" }];
  simulate(t, (stage, answer) => {
    if (stage === "sceptic") answer.counter = { id: "profit_growth", assessment: "qualifies", reason };
  });
  assert.equal((await runCouncil(p)).status, "complete");
  for (reason of ["The reported profit margin qualifies the interpretation.", "Profit rose and the profit margin rose."]) {
    assert.equal((await runCouncil(p)).issue, "analyst-incomplete", reason);
  }
});

test("a per-model fresh-stage gate leaves siblings independent, and is skipped on retries and reuse", async t => {
  let bad = true;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const events: string[] = [];
  simulate(t, (stage, answer) => {
    if (stage === "market") {
      release();
      if (bad) { bad = false; answer.position = "outside"; }
    }
  });
  async function gate(stage: string) {
    events.push(`gate:${stage}`);
    if (stage === "fundamental") await wait;
  }
  const r = await runCouncil(packet, undefined, (stage, event) => events.push(`${event}:${stage}`), undefined, gate);
  assert.equal(r.status, "complete");
  assert.equal(events.filter(e => e.startsWith("gate:")).length, 5);
  assert.ok(events.indexOf("started:market") < events.indexOf("started:fundamental"));
  assert.ok(events.includes("retry:market"));
  const same = await runCouncil(packet, r, undefined, undefined, () => { throw new Error("reused output reached the gate"); });
  assert.deepEqual(same.attempts, []);
});

test("qualitative repairs preserve source IDs and the original evidence dependency without exposing figures in observations, readings or tests", async t => {
  const p = structuredClone(packet);
  const fact = p.evidence.find(e => e.id === "revenue")!;
  fact.statement = "Operating revenue was INR 1054 crore against INR 800 crore in the comparison period.";
  fact.trends = [{ metric: "revenue", direction: "up" }];
  const reading = p.interpretations!.find(r => r.id === "revenue")!;
  reading.statement = "A 31.75% comparison can inform a business reading.";
  const condition = p.conditions!.find(c => c.id === "check_revenue")!;
  condition.statement = "A revised comparison below 8.50% weakens the operating reading.";
  let bad = true;
  const calls = simulate(t, (stage, answer, w) => {
    if (stage !== "fundamental") return;
    const schema = w.response_format.json_schema.schema.properties;
    if (schema.ground) {
      const {context} = JSON.parse(w.messages[1].content);
      const pair = schema.pair!.enum.find(k => {
        const [p, c] = k.split(":");
        return context.positionAliases[p] === "revenue" && context.counterAliases[c] === "profit_margin";
      });
      for (const k of Object.keys(answer)) delete answer[k];
      Object.assign(answer, { role: stage, pair, ground: "limits-the-inference" });
    } else if (bad) { bad = false; answer.thesis = "Revenue supports a 31.75% comparison."; }
  });
  const first = await runCouncil(p);
  assert.equal(first.status, "complete");
  const [initial, retry] = calls.filter(c => c.response_format.json_schema.name === "fundamental");
  const inputs = [initial, retry].map(w => JSON.parse(w.messages[1].content).packet.evidence);
  assert.deepEqual(inputs[0].map((e: { id: string }) => e.id), inputs[1].map((e: { id: string }) => e.id));
  assert.match(initial.messages[1].content, /1054/);
  assert.doesNotMatch(initial.messages[1].content, /revenue:up/);
  assert.doesNotMatch(retry.messages[1].content, /1054|800 crore|31\.75|8\.50|revenue:up/);
  const repairedFact = inputs[1].find((e: { id: string }) => e.id === "revenue");
  assert.match(repairedFact.statement, /revenue increased/);
  assert.deepEqual(Object.keys(repairedFact.tests), ["check_revenue"]);
  assert.equal(first.findings[0].invalidation, condition.statement);
  const receipt = first.stageReceipts!.find(s => s.stage === "fundamental")!;
  assert.equal(receipt.sourceAttempt.attempt, 2);
  assert.equal((await runCouncil(p, first)).attempts.length, 0);

  // Same qualitative retry body, different literal source amount and source
  // digest: neither the base dependency nor the accepted repair hashes coincide.
  fact.statement = fact.statement.replace("1054", "1055");
  fact.digest = "6".repeat(64);
  bad = true;
  const second = await runCouncil(p);
  const next = second.stageReceipts!.find(s => s.stage === "fundamental")!;
  assert.equal(calls.filter(c => c.response_format.json_schema.name === "fundamental").at(-1)!.messages[1].content, retry.messages[1].content);
  assert.notEqual(next.inputHash, receipt.inputHash);
  assert.notEqual(next.sourceInputHash, receipt.sourceInputHash);
});

test("public findings cannot consist of a copied movement label even for a verified trend", async t => {
  const p = structuredClone(packet);
  p.evidence[0].trends = [{ metric: "revenue", direction: "up" }];
  let thesis = "";
  simulate(t, (stage, answer) => { if (stage === "fundamental") answer.thesis = thesis; });
  for (thesis of ["Revenue up.", "Revenue:up.", "The filing says revenue:up."]) {
    const r = await runCouncil(p);
    assert.equal(r.issue, "analyst-incomplete");
    assert.equal(r.attempts.find(a => a.stage === "fundamental")!.outputIssue, "public-anchor");
  }
});

test("a bad same-reading selection repairs using only valid position/counter pairs and preserves the exact selected hypothetical condition", async t => {
  const p = structuredClone(packet);
  p.conditions!.push({ id: "later", statement: "A later comparable filing reverses the operating comparison." });
  p.interpretations![0].conditionIds.push("later");
  let invalidPair = false;
  const calls = simulate(t, (stage, answer, w) => {
    if (stage === "rebuttal") answer.answer = "Revenue and historical frequency address different questions.";
    if (stage !== "fundamental") return;
    const selection = "revenue|revenue|later";
    const pairSchema = w.response_format.json_schema.schema.properties.pair;
    if (!pairSchema) {
      answer.position = selection;
      answer.counter = { id: "revenue", assessment: "qualifies", reason: "Revenue supports this comparison." };
      return;
    }
    const { context, packet } = JSON.parse(w.messages[1].content);
    assert.ok(Object.keys(context.counterAliases).length <= 4);
    const pAlias = Object.keys(context.positionAliases).find(k => context.positionAliases[k] === selection)!;
    const cAlias = Object.keys(context.counterAliases).find(k => context.counterAliases[k] === "profit_margin")!;
    const self = Object.keys(context.counterAliases).find(k => context.counterAliases[k] === "revenue")!;
    for (const key of pairSchema.enum) {
      const [pos, counter] = key.split(":");
      assert.notEqual(context.positionAliases[pos].split("|")[0], context.counterAliases[counter]);
    }
    assert.ok(pairSchema.enum.includes(`${pAlias}:${cAlias}`));
    assert.ok(!pairSchema.enum.includes(`${pAlias}:${self}`));
    assert.match(packet.evidence.find((e: { id: string }) => e.id === "revenue").tests.later, /^Hypothetical only:/);
    delete answer.position;
    delete answer.counter;
    Object.assign(answer, { pair: `${pAlias}:${invalidPair ? self : cAlias}`, assessment: "no-contradiction", reason: "The margin comparison addresses profitability rather than sales." });
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  assert.equal(r.findings[0].conditionId, "later");
  assert.equal(r.findings[0].invalidation, p.conditions!.at(-1)!.statement);
  assert.equal(r.findings[0].counterevidence!.readingId, "profit_margin");
  assert.equal(r.findings[0].strongestObjection, null);
  assert.deepEqual(calls.filter(c => c.response_format.json_schema.name === "fundamental")
    .map(w => !!w.response_format.json_schema.schema.properties.pair), [false, true]);
  assert.deepEqual((await runCouncil(p, r)).attempts, []);
  invalidPair = true;
  assert.equal((await runCouncil(p)).issue, "analyst-incomplete");
});

test("a cross-measure growth comparison validates its own units and both orientations without licensing an absolute decline", async t => {
  const p = structuredClone(packet);
  const fact: ResearchPacket["evidence"][number] = { id: "profit_growth", category: "filing",
    statement: "Group profit and revenue from operations both increased compared to the prior period.",
    trends: [{ metric: "profit", direction: "up" }, { metric: "revenue", direction: "up" }],
    growthComparison: { left: "profit", right: "revenue", relation: "lower" } };
  p.evidence.push(fact);
  p.interpretations!.push({ id: fact.id, factIds: [fact.id], conditionIds: ["check_revenue"], statement: "Profit grew more slowly than sales." });
  let reason = "";
  simulate(t, (stage, answer) => { if (stage === "sceptic") answer.counter = { id: fact.id, assessment: "qualifies", reason }; });
  for (reason of [
     "In this example profit growth was below revenue growth.",
    "Profit grew more slowly than revenue from operations.",
    "Revenue growth exceeded the growth rate of profit.",
    "Profit growth lagged revenue growth, so the measures qualify the operating comparison.",
  ]) assert.equal((await runCouncil(p)).status, "complete", reason);
  for (reason of [
    "The year-over-year percentage change in group profit was higher than the change in revenue from operations.",
    "Revenue growth lagged profit growth.",
    "Profit grew faster than revenue from operations.",
    "Profit grew faster relative to revenue from operations.",
    "Group profit was higher than revenue from operations.",
    "Profit growth was lower than revenue growth, but group profit declined.",
  ]) assert.equal((await runCouncil(p)).issue, "analyst-incomplete", reason);
  reason = "Profit grew more slowly than revenue.";
  delete fact.growthComparison;
  assert.equal((await runCouncil(p)).issue, "analyst-incomplete");
});

test("hypothetical filing corrections do not authorize factual restatements or explanations of financial causes", async t => {
  const p = structuredClone(packet);
  p.conditions![0].statement = "A restated filing changes the revenue comparison.";
  let thesis = "";
  simulate(t, (stage, answer) => { if (stage === "fundamental") answer.thesis = thesis; });
  for (thesis of ["A revenue restatement occurred during the quarter.", "Revenue was restated in the reporting period.",
    "The margin was lower due to rising expenses."]) {
    const r = await runCouncil(p);
    assert.equal(r.issue, "analyst-incomplete", thesis);
    assert.equal(r.attempts.find(a => a.stage === "fundamental")!.outputIssue, "public-claim");
  }
});

test("a measured repair needs an actual accepted choice and publishes source-rendered wording with its provenance", async t => {
  const p = structuredClone(packet);
  p.evidence[0].trends = [{ metric: "revenue", direction: "up" }];
  let accepted = true;
  const calls = simulate(t, (stage, answer, w) => {
    if (stage !== "fundamental") return;
    const props = w.response_format.json_schema.schema.properties;
    const { context } = JSON.parse(w.messages[1].content);
    if (!props.ground) {
      answer.position = "unregistered";
      return;
    }
    // Independent protocol fixture: an actual second HTTP reply must match
    // the pair-and-ground schema. No valid reply, no rendered comparison.
    assert.deepEqual(Object.keys(props), ["role", "pair", "ground"]);
    assert.deepEqual(props.ground.enum, ["competing-interpretation", "limits-the-inference", "does-not-refute"]);
    const pair = props.pair!.enum.find(key => {
      const [pos, counter] = key.split(":");
      return context.positionAliases[pos] === "revenue" && context.counterAliases[counter] === "profit_margin";
    });
    delete answer.position;
    delete answer.thesis;
    delete answer.counter;
    Object.assign(answer, { pair, ground: accepted ? "limits-the-inference" : "not-offered" });
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  const finding = r.findings[0];
  assert.equal(finding.findingAttribution, "model-selected comparison; source-rendered wording");
  assert.equal(finding.thesis, p.interpretations![0].statement);
  assert.equal(finding.invalidation, p.conditions![0].statement);
  assert.equal(finding.counterevidence?.ground, "limits-the-inference");
  assert.ok(finding.counterevidence?.reason.startsWith(p.interpretations![1].statement));
  assert.equal(finding.counterevidence?.assessment, "qualifies");
  assert.match(calls.find(w => w.response_format.json_schema.name === "judge")!.messages[1].content, /source-rendered wording/);
  assert.equal(r.stageReceipts![0].sourceAttempt.attempt, 2);
  assert.deepEqual((await runCouncil(p, r)).attempts, []);
  accepted = false;
  const bad = await runCouncil(p);
  assert.equal(bad.issue, "analyst-incomplete");
  assert.equal(bad.findings.some(f => f.role === "fundamental"), false);
});

test("a dated context-only comparison is always in the judge packet; only its judge reruns, while changing a current level reruns the dependent analyst", async t => {
  const p = structuredClone(packet);
  const path = p.evidence.find(f => f.id === "policy_path")!;
  path.contextOnly = true;
  const newId = "latest_rate_observation";
  p.evidence.push({ id: newId, category: "policy", statement: "The latest dated repo rate anchors the current rate observation." });
  p.interpretations!.push({ id: newId, statement: "The current rate informs the policy scenario.", factIds: [newId], conditionIds: ["check_level"] });
  p.conditions!.push({ id: "check_level", statement: "A corrected latest rate changes the level." });
  const calls = simulate(t, (stage, answer, w) => {
    const input = JSON.parse(w.messages[1].content).packet;
    if (stage === "judge" && input.changedEvidenceIds?.includes(newId)) {
      answer.revision = { evidenceId: newId, assessment: "The current rate qualifies the policy comparison." };
    }
  });
  const opening = await runCouncil(p);
  assert.equal(opening.status, "complete");
  for (const w of calls) {
    const sent = w.messages[1].content;
    if (w.response_format.json_schema.name === "judge") {
      assert.equal(JSON.parse(sent).packet.evidence.find((e: {id: string}) => e.id === path.id).contextOnly, true);
    } else assert.ok(!sent.includes(path.id) && !sent.includes(path.statement));
  }
  const historical = structuredClone(p);
  historical.changedEvidenceIds = [path.id];
  historical.evidence.find(f => f.id === path.id)!.statement = "The historical endpoints refine the policy comparison.";
  assert.deepEqual(planCouncilRevision(historical, opening, fingerprint(opening)), ["judge"]);
  const updated = await runCouncil(historical, opening);
  assert.equal(updated.status, "complete");
  assert.deepEqual(names(calls.slice(5)), ["judge"]);
  assert.deepEqual(updated.verdict!.contextAssessments, [updated.verdict!.revision]);
  assert.deepEqual(updated.findings, opening.findings);
  const current = structuredClone(p);
  current.changedEvidenceIds = [newId];
  current.evidence.at(-1)!.statement = "A subsequent dated decision changes the current policy rate.";
  assert.deepEqual(planCouncilRevision(current, opening, fingerprint(opening)), ["fundamental", "rebuttal", "judge"]);
  const newer = await runCouncil(current, opening);
  assert.equal(newer.status, "complete");
  assert.deepEqual(newer.attempts.map(a => a.stage), ["fundamental", "judge"]);
});

test("sparse fallback cannot leak a context-only reading, joined facts, conditions or opposition links; context-only alone makes zero calls", async t => {
  const p: ResearchPacket = {
    company: "Test issuer", asOf: packet.asOf,
    evidence: [packet.evidence[0], { ...packet.evidence[2], contextOnly: true }], reviewObservationIds: [],
    interpretations: [
      { id: "now", statement: "Revenue supports a comparison.", factIds: ["revenue"], conditionIds: ["check_now"], opposes: ["history"] },
      { id: "history", statement: "Dated policy view.", factIds: ["policy_path"], conditionIds: ["check_history"] },
      { id: "joined", statement: "Dated macro and business comparison.", factIds: ["revenue", "policy_path"], conditionIds: ["check_history"] },
    ],
    conditions: [{ id: "check_now", statement: "A revised revenue comparison would alter the observation." },
      { id: "check_history", statement: "A changed historical endpoint invalidates the comparison." }],
  };
  const calls = simulate(t);
  await runCouncil(p);
  for (const w of calls) {
    assert.doesNotMatch(JSON.stringify(w), /policy_path|check_history|Dated macro|"joined"|"history"/);
  }
  const only = { ...p, evidence: p.evidence.map(e => ({ ...e, contextOnly: true })) };
  assert.deepEqual(planCouncilRevision(only), []);
  const blocked = await runCouncil(only);
  assert.equal(blocked.issue, "invalid-packet");
  assert.equal(blocked.attempts.length, 0);
});

test("each changed historical comparison requires a judge assessment when there are multiple changes", async t => {
  const p = structuredClone(packet);
  p.evidence.find(f => f.id === "policy_path")!.contextOnly = true;
  p.evidence.push({ id: "earlier_window", category: "risk", contextOnly: true, statement: "The historical window provides context." });
  p.changedEvidenceIds = ["policy_path", "earlier_window", "revenue"];
  let all = true;
  simulate(t, (stage, answer) => {
    if (stage === "judge") answer.contextEffects = all
      ? { policy_path: "qualifies-risk", earlier_window: "unresolved-impact" } : { policy_path: "qualifies-risk" };
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  assert.deepEqual(r.verdict!.contextAssessments?.map(row => row.evidenceId), ["policy_path", "earlier_window"]);
  all = false;
  assert.equal((await runCouncil(p)).issue, "judge-incomplete");
});

test("measured dependent stages repair with independent selections preserving actual dissent, issuer decisions and revision provenance", async t => {
  const p = revised();
  p.evidence[0].trends = [{ metric: "revenue", direction: "up" }];
  let invalid = "";
  const calls = simulate(t, (stage, answer, w) => {
    const props = w.response_format.json_schema.schema.properties;
    if (stage === "rebuttal") {
      if (props.response) answer.response = invalid === "rebuttal" ? "agrees|not-admitted" : "challenges|revenue";
      else answer.answer = "Operating income supports the revenue comparison.";
    }
    if (stage !== "judge") return;
    if (!props.decision) {
      answer.rationale = "Operating profit supports the business comparison.";
      answer.dissent = "Margin limits the interpretation of growth.";
      return;
    }
    const { decisions } = JSON.parse(w.messages[1].content).context;
    const chosen = props.decision.enum.find(key => {
      const [resolution, lead, basis, origin] = key.split(":");
      return decisions.resolutions[resolution].includes("revenue") && decisions.leads[lead] === "revenue" &&
        decisions.bases[basis] === "revenue" && decisions.dissentOrigins[origin]?.role === "sceptic";
    });
    Object.assign(answer, { decision: invalid === "judge" ? "r0:l0:b0:none" : chosen, basisUse: "supports", critique: "fundamental",
      issuer: { ...dispositions }, revision: { evidenceId: "policy_path", effect: "qualifies-risk" } });
  });
  const r = await runCouncil(p);
  assert.equal(r.status, "complete");
  assert.deepEqual(names(calls), ["fundamental", "market", "sceptic", "rebuttal", "rebuttal", "judge", "judge"]);
  assert.deepEqual(r.attempts.filter(a => a.status === "invalid-output").map(a => a.outputIssue), ["public-measure", "public-measure"]);
  assert.equal(r.rebuttal?.synthesisAttribution, "model-selected synthesis; source-rendered wording");
  assert.equal(r.rebuttal?.relation, "challenges");
  assert.equal(r.verdict?.synthesisAttribution, r.rebuttal?.synthesisAttribution);
  assert.equal(r.verdict?.relation, "disagreement");
  assert.deepEqual(r.verdict?.synthesisSelection, { basisUse: "supports", revisionEffect: "qualifies-risk",
    dissentOrigin: { role: "sceptic", interpretationId: "profit_margin" } });
  assert.equal(r.verdict?.reservation?.role, "fundamental");
  assert.deepEqual(r.verdict?.issuerDispositions?.map(d => d.evidenceId), issuerIds);
  assert.ok(r.verdict!.revision!.assessment.includes("risk interpretation"));
  assert.deepEqual(planCouncilRevision(p, r, fingerprint(r)), []);
  assert.equal((await runCouncil(p, r)).attempts.length, 0);
  invalid = "judge";
  assert.equal((await runCouncil(p)).issue, "judge-incomplete");
  invalid = "rebuttal";
  assert.equal((await runCouncil(p)).issue, "rebuttal-incomplete");
});

function datedComparison() {
  const p = structuredClone(packet);
  p.evidence.find(f => f.id === "policy_path")!.contextOnly = true;
  // This is a real dependency even when no analyst happens to select or cite it.
  p.evidence.push({ id: "balance_reference", category: "filing", statement: "The balance reference is available.", digest });
  const changed = structuredClone(p);
  const f = changed.evidence.find(e => e.id === "policy_path")!;
  f.digest = "e".repeat(64);
  f.statement = "An earlier verified policy endpoint extends the measured rate path.";
  changed.interpretations!.find(r => r.id === f.id)!.statement = "The longer rate comparison adds historical policy context.";
  changed.changedEvidenceIds = [f.id];
  return { p, changed };
}

test("converging context revisions retain the verdict and source hashes of their own branch", async t => {
  const { p, changed } = datedComparison();
  let rationale = "Revenue supports a business comparison.";
  const calls = simulate(t, (stage, answer, wire) => {
    if (stage !== "judge") return;
    if (wire.response_format.json_schema.schema.properties.amendment) {
      Object.assign(answer, { amendment: "maintain", changes: { policy_path: { scope: "historical-comparison",
        assessment: "The policy comparison provides historical risk context." } } });
    } else answer.rationale = rationale;
  });
  const left = await runCouncil(p);
  rationale = "Revenue gives a narrower business comparison.";
  const right = await runCouncil(p);
  assert.notEqual(left.verdict!.rationale, right.verdict!.rationale);
  const children = await Promise.all([runCouncil(changed, left), runCouncil(changed, right)]);
  assert.equal(children[0].packetHash, children[1].packetHash);
  for (const [i, parent] of [left, right].entries()) {
    const judge = parent.stageReceipts!.find(r => r.stage === "judge")!;
    assert.equal(children[i].amendment!.priorVerdictHash, judge.outputHash);
    assert.equal(children[i].verdict!.rationale, parent.verdict!.rationale);
    assert.deepEqual(children[i].attempts.map(a => a.stage), ["judge"]);
  }
  assert.notEqual(children[0].stageReceipts!.at(-1)!.inputHash, children[1].stageReceipts!.at(-1)!.inputHash);
  assert.equal(calls.length, 12);
});

test("a fresh concise amendment presents prior disagreement, compares old/new observations, and explicitly retains the actual prior decisions", async t => {
  const { p, changed } = datedComparison();
  const calls = simulate(t, (stage, answer, w) => {
    if (stage === "rebuttal") answer.relation = "challenges";
    if (stage !== "judge") return;
    if (w.response_format.json_schema.schema.properties.amendment) {
      Object.assign(answer, { amendment: "maintain", changes: { policy_path: { scope: "risk-qualification",
        assessment: "The longer policy comparison adds historical risk context without establishing a change to the current rate." } } });
    } else {
      answer.reservation = { role: "fundamental", text: "Margin qualifies the revenue comparison." };
      answer.dissent = "Margin limits the interpretation of growth.";
    }
  });
  const opening = await runCouncil(p);
  assert.equal(opening.status, "complete");
  const admission: { stage: string; kind: string; requestBytes: number }[] = [];
  const r = await runCouncil(changed, JSON.parse(JSON.stringify(opening)), undefined, undefined,
    async (stage, info) => { admission.push({ stage, ...info }); });
  assert.equal(r.status, "complete");
  assert.deepEqual(names(calls.slice(5)), ["judge"]);
  const wire = calls.at(-1)!;
  const sent = JSON.parse(wire.messages[1].content).context;
  assert.equal(wire.model, "openai/gpt-oss-120b");
  assert.equal(sent.prior.rationale, opening.verdict!.rationale);
  assert.equal(sent.prior.dissent, opening.verdict!.dissent);
  assert.deepEqual(sent.prior.reservation, opening.verdict!.reservation);
  assert.deepEqual(sent.prior.dissentOrigins, opening.verdict!.dissentOrigins);
  assert.equal(sent.prior.unchangedIssuerCount, 4);
  assert.deepEqual(sent.prior.issuerPointers.exclude, ["meeting"]);
  assert.equal(sent.findings, undefined);
  assert.equal(sent.changes[0].before.observation, p.evidence[2].statement);
  assert.equal(sent.changes[0].now.observation, changed.evidence[2].statement);
  assert.ok(!wire.messages[1].content.includes(p.evidence.find(f => f.id === "collaboration")!.statement));
  const receipt = r.stageReceipts!.find(s => s.stage === "judge")!;
  const origin = opening.stageReceipts!.find(s => s.stage === "judge")!;
  assert.deepEqual(admission, [{ stage: "judge", kind: "amendment", requestBytes: Buffer.byteLength(JSON.stringify(wire)) }]);
  assert.equal(receipt.sourceRequestBytes, admission[0].requestBytes);
  assert.ok(receipt.sourceRequestBytes! < origin.sourceRequestBytes!);
  t.diagnostic(`Protocol fixture, serialized body bytes: full judge ${origin.sourceRequestBytes}; context amendment ${receipt.sourceRequestBytes}.`);
  assert.equal(r.amendment!.priorVerdictHash, origin.outputHash);
  assert.equal(r.amendment!.originInputHash, origin.sourceInputHash);
  assert.equal(r.verdict!.amendment!.decision, "maintain");
  assert.equal(r.verdict!.revision!.evidenceId, "policy_path");
  for (const field of ["rationale", "relation", "dissent", "dissentOrigins", "reservation", "issuerDispositions"] as const) {
    assert.deepEqual(r.verdict![field], opening.verdict![field]);
  }
  assert.deepEqual(planCouncilRevision(changed, r, fingerprint(r)), []);
  const replay = await runCouncil(changed, r);
  assert.equal(replay.attempts.length, 0);
  assert.deepEqual(replay.verdict, r.verdict);
  assert.deepEqual(replay.stageReceipts!.at(-1), { ...receipt, mode: "reused" });
  const next = structuredClone(changed);
  next.evidence[2].statement = "A further verified historical endpoint expands the policy comparison.";
  const later = await runCouncil(next, replay);
  assert.equal(later.amendment?.priorVerdictHash, receipt.outputHash);
  assert.equal(later.amendment?.originVerdictHash, origin.outputHash);
});

test("reopening is costed but does not publish inherited materiality; a signed partial resume requires a full judge", async t => {
  const { p, changed } = datedComparison();
  const calls = simulate(t, (stage, answer, w) => {
    if (stage === "judge" && w.response_format.json_schema.schema.properties.amendment) {
      Object.assign(answer, { amendment: "reopen", changes: { policy_path: { scope: "effect-unresolved",
        assessment: "The policy comparison leaves the wider risk implications unresolved." } } });
    }
  });
  const opening = await runCouncil(p);
  const reopened = await runCouncil(changed, opening);
  assert.equal(reopened.status, "partial");
  assert.equal(reopened.amendment?.decision, "reopen");
  assert.equal(reopened.verdict, null);
  assert.deepEqual(reopened.attempts.map(a => [a.stage, a.status]), [["judge", "ok"]]);
  assert.deepEqual(planCouncilRevision(changed, reopened, fingerprint(reopened)), ["judge"]);
  const full = await runCouncil(changed, reopened);
  assert.equal(full.status, "complete");
  assert.deepEqual(full.attempts.map(a => a.stage), ["judge"]);
  assert.equal(full.stageReceipts!.at(-1)!.kind, "full");
  assert.equal(full.amendment, undefined);
  assert.equal(calls.length, 7);
});

test("amendments fail closed on missing agreement and repair only with a validated new judge selection", async t => {
  const { p, changed } = datedComparison();
  let fix = false;
  const calls = simulate(t, (stage, answer, w) => {
    const props = w.response_format.json_schema.schema.properties;
    if (stage !== "judge" || !props.amendment) return;
    const repair = !!props.changes?.properties.policy_path.enum;
    Object.assign(answer, { amendment: "maintain", changes: fix && repair ? { policy_path: "historical-comparison" } : {} });
  });
  const opening = await runCouncil(p);
  const failed = await runCouncil(changed, opening);
  assert.equal(failed.status, "partial");
  assert.equal(failed.amendment, undefined);
  assert.equal(failed.verdict, null);
  assert.deepEqual(failed.attempts.map(a => a.status), ["invalid-output", "invalid-output"]);
  fix = true;
  const repaired = await runCouncil(changed, opening);
  assert.equal(repaired.status, "complete");
  assert.equal(repaired.amendment?.assessments[0].attribution, "model-selected scope; source-rendered wording");
  const receipt = repaired.stageReceipts!.at(-1)!;
  assert.equal(receipt.sourceAttempt.attempt, 2);
  assert.equal(receipt.sourceRequestBytes, Buffer.byteLength(JSON.stringify(calls.at(-1)!)));
  assert.notEqual(receipt.sourceInputHash, receipt.inputHash);
  assert.equal((await runCouncil(changed, repaired)).attempts.length, 0);
});

test("full judgment is required for changed or removed business/issuer evidence, source-only changes, and a missing or damaged prior binding", async t => {
  const { p, changed } = datedComparison();
  const calls = simulate(t);
  const opening = await runCouncil(p);
  for (const edge of ["financial-value", "financial-digest", "issuer", "deletion", "context-deleted", "context-digest-only",
    "old-receipt", "incomplete", "verdict", "judge-hash", "prior-projection"]) {
    const next = structuredClone(changed);
    const prior = structuredClone(opening);
    const financial = next.evidence.find(f => f.id === "balance_reference")!;
    if (edge === "financial-value") financial.statement = "The balance reference was revised.";
    if (edge === "financial-digest") financial.digest = "4".repeat(64);
    if (edge === "issuer") next.evidence.find(f => f.id === "meeting")!.digest = "4".repeat(64);
    if (edge === "deletion") next.evidence = next.evidence.filter(f => f.id !== "balance_reference");
    if (edge === "context-deleted") {
      next.evidence = next.evidence.filter(f => f.id !== "policy_path");
      next.interpretations = next.interpretations!.filter(r => !r.factIds.includes("policy_path"));
      next.conditions = next.conditions!.filter(c => c.id !== "check_policy_path");
      delete next.changedEvidenceIds;
    }
    if (edge === "context-digest-only") {
      next.evidence[2].statement = p.evidence[2].statement;
      next.interpretations![2] = p.interpretations![2];
    }
    if (edge === "old-receipt") delete prior.revisionBasis;
    if (edge === "incomplete") prior.status = "partial";
    if (edge === "verdict") prior.verdict!.rationale = "Altered prior verdict.";
    if (edge === "judge-hash") prior.stageReceipts!.at(-1)!.sourceInputHash = "7".repeat(64);
    if (edge === "prior-projection") prior.revisionBasis!.context[0].statement = "Different historical source.";
    const r = await runCouncil(next, prior);
    assert.equal(r.status, "complete", edge);
    assert.equal(r.amendment, undefined, edge);
    assert.equal(r.stageReceipts!.at(-1)!.mode, "inferred", edge);
    assert.ok(calls.at(-1)!.response_format.json_schema.schema.properties.resolution, edge);
    assert.equal(calls.at(-1)!.response_format.json_schema.schema.properties.amendment, undefined, edge);
  }
});
