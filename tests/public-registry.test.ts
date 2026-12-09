import assert from "node:assert/strict";
import test from "node:test";
import { acquireBytes, auditSources, verifyTranscriptTurns } from "../scripts/source-public-evidence.ts";
import { factsAt, filingObservations, publicFacts } from "../src/lib/public-registry.ts";
import { publicSources } from "../src/lib/public-source-data.ts";
import { evidence } from "../src/lib/evidence.ts";
import { verify } from "../src/lib/verify.ts";
import { buildPublicCouncilPacket } from "../src/lib/public-council.ts";
import { sourceHtml } from "../src/lib/market-refresh.ts";

test("as-of editions follow EDGAR acceptance, including the separate transcript/fact-sheet accession", () => {
  const before = (stamp: string) => new Date(Date.parse(stamp) - 1).toISOString();
  for (const s of Object.values(publicSources)) {
    const at = factsAt(s.publishedAt).filter(f => f.sourceId === s.id);
    assert.ok(at.length && at.every(f => f.url === s.url && f.digest === s.digest));
    assert.ok(factsAt(before(s.publishedAt)).every(f => f.sourceId !== s.id));
  }
  assert.equal(publicSources.julyRelease.publishedAt, "2026-07-23T16:08:54.000Z");
  assert.equal(publicSources.octoberStatement.publishedAt, "2026-10-23T15:45:11.000Z");
  assert.equal(publicSources.transcript.publishedAt, "2026-10-28T14:04:45.000Z");
  assert.deepEqual(factsAt("2026-10-23T21:15:10+05:30"), factsAt("2026-10-23T15:45:10Z"));
  for (const invalid of ["2026-09-31", "not a date", "2026-10-23T11:45:11"]) assert.deepEqual(factsAt(invalid), []);
  const row = factsAt("2026-10-31")[0];
  row.permissions.export = false;
  assert.equal(publicFacts.find(f => f.id === row.id)!.permissions.export, true);
});

test("guidance changes version, while reported-currency bases, speaker roles and decision direction stay distinct", () => {
  assert.equal(new Set(publicFacts.map(f => f.id)).size, publicFacts.length);
  for (const metric of ["revenue-guidance", "margin-guidance"]) {
    const [july, october] = publicFacts.filter(f => f.metric === metric);
    assert.equal(october.eventKey, july.eventKey);
    assert.equal(october.supersedes, july.id);
    assert.deepEqual([july.months, october.periodEnd, october.unit], [12, "2027-03-31", "%"]);
    assert.deepEqual([july.value, october.value], metric === "revenue-guidance" ? [[1.5, 3], [1, 2]] : [[20, 22], [20, 22]]);
  }
  const latest = factsAt("2026-10-23");
  const rates = latest.filter(f => f.periodEnd === "2026-09-30" && f.months === 3 && f.metric === "revenue-growth");
  assert.deepEqual(rates.map(f => [f.basis, Number((f.value as number).toFixed(2))]).sort(), [["INR", 10.69], ["USD", 1.3], ["constant-currency", 1.5]].sort());
  const question = publicFacts.find(f => f.kind === "question")!;
  assert.equal(question.value, null);
  assert.match(question.locator, /Bryan Bergin/);
  assert.match(question.passage, /\?$/);
  const policy = publicFacts.find(f => f.metric === "repo-rate")!;
  assert.equal(policy.value, 6);
  assert.match(policy.passage, /reduce the policy repo rate by 25 basis points/);
  assert.equal(policy.publishedAt, "2025-04-09T12:44:00.000Z");
  assert.equal(publicFacts.find(f => f.metric === "euro-share")?.value, 17.4);
});

test("both periods of each waterfall reconcile, with signed deferred tax and independently citable H1 facts", () => {
  for (const row of publicFacts.filter(f => f.metric === "net-profit")) {
    const value = (metric: string) => publicFacts.find(f => f.metric === metric && f.periodEnd === row.periodEnd && f.months === row.months && f.sourceId === row.sourceId)!.value as number;
    assert.equal(value("operating-revenue") + value("other-income") - value("total-expenses") - value("net-tax"), row.value);
  }
  for (const release of filingObservations) {
    assert.ok(evidence.some(e => e.id === release.id && e.sourceSha256 === publicSources.octoberStatement.digest));
    if (release.fact.kind !== "filing" || release.fact.months !== 6) continue;
    const label = { "operating-revenue": "operating revenue", "net-profit": "net profit", "total-expenses": "total expenses" }[release.fact.metric];
    const result = verify({ text: `For the six months ended September 30, 2026, Infosys reported consolidated ${label} of INR ${release.fact.amountCrore} crore.` }, release.published, []);
    assert.deepEqual([result.status, result.eventId], ["corroborated", release.eventId]);
  }
});

test("Q&A pairs are attributed separately, visible only at transcript acceptance and never reported as measured outcomes", () => {
  const acceptedAt = publicSources.transcript.publishedAt;
  const call = factsAt(acceptedAt).filter(f => f.sourceId === publicSources.transcript.id);
  assert.ok(factsAt("2026-10-28T14:04:44.999Z").every(f => f.sourceId !== publicSources.transcript.id));
  const answers = call.filter(f => f.replyTo);
  const expected = [
    ["guidance-pricing", "Bryan Bergin", "Jayesh Sanghrajka"],
    ["wages-margins", "Jonathan Lee", "Jayesh Sanghrajka"],
    ["pricing-pressure", "Ankur Rudra", "Salil Parekh"],
    ["ai-margins", "Ankur Rudra", "Salil Parekh"],
  ];
  for (const [topic, analyst, manager] of expected) {
    const answer = answers.find(f => f.metric === `${topic}-answer`)!;
    const question = call.find(f => f.id === answer.replyTo)!;
    assert.deepEqual([question.kind, question.permissions.model, question.value], ["question", false, null]);
    assert.ok(question.locator.includes(analyst));
    assert.deepEqual([answer.kind, answer.speaker, answer.basis, answer.permissions.model, answer.value],
      ["news", manager, "management-commentary", true, null]);
    assert.ok(answer.locator.includes(analyst) && answer.locator.includes(manager));
  }
  assert.equal(new Set(call.map(f => f.eventKey)).size, call.length);
  assert.match(answers.find(f => f.metric === "ai-margins-answer")!.statement, /declined to disclose/);
  const packet = buildPublicCouncilPacket(call, acceptedAt);
  const projection = JSON.stringify(packet);
  for (const f of call) {
    assert.ok(!projection.includes(f.passage), f.id);
    if (f.kind === "question") assert.ok(!packet.evidence.some(e => e.id === f.id));
    if (f.replyTo) assert.equal(packet.evidence.find(e => e.id === f.id)?.statement, f.statement);
  }
});

test("source audit rejects a genuine passage under the wrong speaker or paired with a different turn", () => {
  const answer = publicFacts.find(f => f.metric === "wages-margins-answer")!;
  const question = publicFacts.find(f => f.id === answer.replyTo)!;
  const speaker = (name: string) => `<p><b>${name}</b></p>`;
  const html = (otherTurn: string) => sourceHtml(Buffer.from(
    `${speaker(question.speaker!)}<p>${question.passage}</p>${otherTurn}${speaker(answer.speaker!)}<p>${answer.passage}</p>`));
  verifyTranscriptTurns(html(""), [answer, question]);
  assert.throws(() => verifyTranscriptTurns(html(""), [{ ...answer, speaker: "Salil Parekh" }, question]), /attributed speaker/);
  assert.throws(() => verifyTranscriptTurns(html(`${speaker("Moderator")}<p>Next question.</p>`), [answer, question]), /immediately follow/);
});

test("offline receipts identify the bytes actually fingerprinted and never perform a network call", async t => {
  const mocked = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected call"); });
  const result = await auditSources("offline");
  assert.equal(result.length, Object.keys(publicSources).length);
  assert.ok(result.every(r => r.status === "offline-pin"));
  assert.equal(mocked.mock.callCount(), 0);
  assert.equal(publicSources.annual.digest, publicSources.annual.rawSha256);
  assert.equal(publicSources.annual.rawBytes, 9700124);
  assert.match(publicSources.annual.digestKind, /NSE PDF/);
  assert.equal(publicSources.octoberStatement.end - publicSources.octoberStatement.start, 167624);
});

test("acquisition uses exact URLs, rejects redirects, and enforces byte bounds on the stream", async () => {
  const url = publicSources.octoberStatement.rawUrl;
  const response = (body: BodyInit, mime = "text/plain", actualUrl = url) => {
    const r = new Response(body, { headers: { "Content-Type": mime } });
    Object.defineProperty(r, "url", { value: actualUrl });
    return r;
  };
  await assert.rejects(acquireBytes(url + "?url=https://other.invalid", async () => { assert.fail("not allowed"); }), /not in the public-source manifest/);
  const unchanged = Buffer.from([0x0d, 0x0a, 0x20, 0xfe, 0xff]);
  assert.deepEqual(await acquireBytes(url, async (_input, options) => {
    assert.equal(options!.redirect, "error"); assert.equal(options!.credentials, "omit");
    assert.ok(options!.signal); return response(unchanged);
  }), unchanged);
  await assert.rejects(acquireBytes(url, async () => response("", "text/plain", url + "/")), /redirected/);
  await assert.rejects(acquireBytes(url, async () => response("", "text/html")), /content type/);
  const big = new Uint8Array(publicSources.octoberStatement.rawBytes + 1025);
  await assert.rejects(acquireBytes(url, async () => response(big)), /streaming limit/);
});
