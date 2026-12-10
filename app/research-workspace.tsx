"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { CouncilReview } from "./public-workspace-council";
import { EarningsBridge, EvidenceLibrary, SourceReader } from "./public-workspace-evidence";
import { ForecastNotes } from "./public-workspace-forecasts";
import BasisComparison from "./public-basis-comparison";
import { DecisionHistory, ShockForm } from "./public-workspace-shock";
import { CitationList, displayDate, displayInstant } from "./public-workspace-types";
import type { Desk, Inspect, Mode, PublicFact, ShockInput } from "./public-workspace-types";

const RiskLab = lazy(() => import("./risk-lab"));
const desks = {
  desk: { title: "Research Desk", section: "Equity research", intro: "Follow the operating story, then trace each conclusion back to its source." },
  "market-shock": { title: "Market Shock", section: "Claim verification", intro: "Bring a claim to the desk. See what the evidence changes, what holds, and why." },
  council: { title: "Analyst Council", section: "Independent review", intro: "Review the analysts’ readings, their objections, and the judge’s decision." },
  risk: { title: "Risk Lab", section: "Scenario analysis", intro: "Apply the same hypothetical shock to two fictional portfolios and compare the outcomes." },
  evidence: { title: "Evidence Library", section: "Primary sources", intro: "Inspect the passage, period and publication behind each observation in this edition." },
} as const;
type Section = keyof typeof desks;
type Operation = "shock" | "advance" | "council";
const sections = Object.keys(desks) as Section[];
const modeLabel = { current: "Current research", july: "July replay", october: "October replay" };

function sectionFromLocation(): Section {
  const id = window.location.hash.slice(1);
  if (id === "shock-results") return "market-shock";
  return sections.find(s => s === id) ?? "desk";
}

function Glyph({ name }: { name: Section | "brand" }) {
  const paths = {
    brand: "M4 5h9v3H7v9h6v3H4z M11 4h9v15h-6v-3h3V7h-6z",
    desk: "M3 5h18v14H3z M7 9h4v6H7z M14 9h4 M14 12h4 M14 15h3",
    "market-shock": "M14 2 5 14h6l-1 8 9-13h-6z",
    council: "M3 4h13v10H8l-4 3v-3H3z M18 8h3v11h-3v2l-4-2h-4v-2",
    risk: "M9 3h6 M10 3v6L4 19q-1 2 2 2h12q3 0 2-2l-6-10V3 M8 15h8",
    evidence: "M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h7",
  };
  return <svg className="pw-icon" viewBox="0 0 24 24" aria-hidden="true" fill={name === "brand" ? "currentColor" : "none"}>
    <path d={paths[name]} stroke={name === "brand" ? "none" : "currentColor"} strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

class DeskRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const storageKey = (mode: Mode) => `crosscheck:public-research:v1:${mode}`;

function saveToken(mode: Mode, token?: string) {
  try {
    if (token) sessionStorage.setItem(storageKey(mode), token);
    else sessionStorage.removeItem(storageKey(mode));
  } catch {
    // Storage can be disabled or full. The in-memory session remains usable.
    try { sessionStorage.removeItem(storageKey(mode)); } catch { /* Storage unavailable. */ }
  }
}

async function requestDesk(url: string, init: RequestInit, expectedMode: Mode) {
  const response = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new DeskRequestError(response.status,
    typeof payload?.error === "string" ? payload.error : "The public research service could not return this edition.");
  if (payload.mode !== expectedMode || typeof payload.token !== "string" || !Array.isArray(payload.facts) ||
      !Array.isArray(payload.history) || !Array.isArray(payload.acceptedIds) || !payload.council) {
    throw Error("The service returned an incomplete or mismatched edition. Please reopen the desk.");
  }
  return payload as Desk;
}

function MainBrief({ desk, inspect }: { desk: Desk; inspect: Inspect }) {
  const headlineFacts = desk.facts.filter(f => desk.summaryFactIds?.includes(f.id));
  const guidance = desk.facts.filter(f => desk.qualificationFactIds?.includes(f.id));
  const obsolete = new Set(desk.facts.flatMap(f => [f.supersedes, f.withdraws]));
  const eligible = desk.facts.filter(f => !f.withdraws && !obsolete.has(f.id));
  const policy = eligible.filter(f => f.metric === "repo-rate" && (desk.activeIds ?? desk.acceptedIds).includes(f.id))
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || b.publishedAt.localeCompare(a.publishedAt)).slice(0, 1);
  const questions = eligible.filter(f => f.kind === "question");
  return <>
    <div className="pw-lead-grid">
      <section className="pw-lead" aria-labelledby="pw-lead-title">
        <div className="pw-lead-top"><span className="pw-kicker">{headlineFacts[0]?.entity && `${headlineFacts[0].entity} / `}The operating view</span><span className="pw-tag">{modeLabel[desk.mode]}</span></div>
        <h2 id="pw-lead-title">{desk.summary}</h2>
        <CitationList facts={headlineFacts} inspect={inspect} label="Read the evidence" />
        <div className="pw-outlook"><h3>What qualifies this view</h3><p>{desk.qualification}</p><CitationList facts={guidance} inspect={inspect} /></div>
        {desk.council.status === "complete" && desk.council.result?.verdict && <div className="pw-outlook">
          <h3>Judge’s interpretation</h3><p>{desk.council.result.verdict.rationale}</p>
          <CitationList facts={desk.facts.filter(f => desk.council.result?.verdict?.factIds.includes(f.id))} inspect={inspect} />
          <a href="#council">Inspect the hearing and attribution →</a></div>}
      </section>
      <EarningsBridge facts={eligible} inspect={inspect} />
    </div>
    <BasisComparison facts={eligible} inspect={inspect} />
    <ForecastNotes desk={desk} />
    <div className="pw-notes"><section className="pw-panel"><p className="pw-kicker">Earnings call / Analyst questions</p><h2>What analysts are questioning</h2>
      {questions.length ? questions.map(f => <article className="pw-question" key={f.id}>
        <h3>{f.label}</h3><p>{f.locator} · {displayDate(f.publishedAt)}</p>
        {f.statement !== f.passage && <p>{f.statement}</p>}<blockquote>{f.passage}</blockquote>
        <button className="pw-inline" type="button" onClick={() => inspect(f)}>Inspect attributed call passage ↗</button>
         {eligible.filter(reply => reply.replyTo === f.id).map(reply => <div key={reply.id}>
           <h4>Management’s answer · {reply.speaker}</h4><p>{reply.statement}</p>
           <button className="pw-inline" type="button" onClick={() => inspect(reply)}>Read the response in context ↗</button></div>)}
       </article>) : <p>No attributed analyst questions are available in this edition.</p>}
       <p className="pw-footnote">These are earnings-call participants’ questions and statements, not a survey of retail investors.</p></section>
      <section className="pw-panel"><p className="pw-kicker">Exposure / Interpretation</p><h2>Risk note</h2><p>{desk.risk}</p>
        <CitationList facts={policy} inspect={inspect} /><a className="pw-inline" href="#risk">Open Risk Lab →</a></section></div>
    {desk.history.length > 0 && <DecisionHistory desk={desk} inspect={inspect} />}
  </>;
}

export default function ResearchWorkspace({ initialMode }: { initialMode: Mode }) {
  const [section, setSection] = useState<Section>("desk");
  const [riskVisited, setRiskVisited] = useState(false);
  const [shockVisited, setShockVisited] = useState(false);
  const [desk, setDesk] = useState<Desk | null>(null);
  const [source, inspect] = useState<PublicFact | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, reload] = useState(0);
  const [busy, setBusy] = useState<Operation | "load" | null>("load");
  const pending = useRef(false);
  const activeMode = useRef(initialMode);
  const heading = useRef<HTMLHeadingElement>(null);
  const edition = desk?.mode ?? initialMode;
  const page = desks[section];
  const latestPublication = desk?.facts.reduce((latest, f) => f.publishedAt > latest ? f.publishedAt : latest, "");

  useEffect(() => {
    function navigate(focus: boolean) {
      const query = new URLSearchParams(location.search).get("mode");
      const requestedMode = query === "july" || query === "october" ? query : "current";
      if (requestedMode !== activeMode.current) {
        setDesk(null); inspect(null); window.location.reload(); return;
      }
      const next = sectionFromLocation();
      setSection(next);
      inspect(null);
      if (next === "risk") setRiskVisited(true);
      if (next === "market-shock") setShockVisited(true);
      if (focus) requestAnimationFrame(() => {
        if (location.hash === "#shock-results") {
          const target = document.getElementById("shock-results");
          target?.focus(); target?.scrollIntoView({ block: "start" });
        } else {
          heading.current?.focus({ preventScroll: true }); window.scrollTo(0, 0);
        }
      });
    }
    navigate(false);
    const change = () => navigate(true);
    window.addEventListener("hashchange", change);
    window.addEventListener("popstate", change);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("popstate", change);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setBusy("load"); setDesk(null); setError(""); setNotice(""); inspect(null);
    async function openDesk() {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      let saved: string | null = null;
      try { saved = sessionStorage.getItem(storageKey(initialMode)); } catch { /* Storage unavailable. */ }
      let result: Desk | undefined;
      if (saved) {
        try {
          result = await requestDesk("/api/public/research", { method: "POST", signal: controller.signal,
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "restore", token: saved }) }, initialMode);
        } catch (e) {
          if (controller.signal.aborted || !(e instanceof DeskRequestError) || ![400, 401, 409, 410].includes(e.status)) throw e;
          saveToken(initialMode);
          setNotice("The previous session could not be restored. Opening a fresh edition.");
        }
      }
      result ??= await requestDesk(`/api/public/research?mode=${initialMode}`, { signal: controller.signal }, initialMode);
      if (!controller.signal.aborted) {
        setDesk(result); saveToken(initialMode, result.token);
      }
    }
    openDesk()
      .catch(e => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "Could not open the research desk.");
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(null); });
    return () => controller.abort();
  }, [initialMode, attempt]);

  async function operate(op: Operation, input?: ShockInput) {
    if (!desk || pending.current) return false;
    pending.current = true; setBusy(op); setError(""); setNotice("");
    try {
      const next = await requestDesk("/api/public/research", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op, token: desk.token, ...input }) }, op === "advance" ? "october" : desk.mode);
      if (next.sessionId !== desk.sessionId || next.revision <= desk.revision) throw Error("The response did not match the active research revision.");
      setDesk(next); saveToken(next.mode, next.token);
      if (op === "advance") {
        saveToken("july");
        activeMode.current = next.mode;
        inspect(null);
        const url = new URL(location.href); url.searchParams.set("mode", "october"); url.hash = "desk";
        history.replaceState(history.state, "", url); setSection("desk"); window.scrollTo(0, 0);
        setNotice("October evidence loaded. The decision history records the July view alongside the revised view.");
        requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
      }
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "The operation could not be completed."); return false; }
    finally { pending.current = false; setBusy(null); }
  }

  return <div className="pw pw-workspace">
    <a className="pw-skip" href="#pw-main" onClick={e => { e.preventDefault(); document.getElementById("pw-main")?.focus(); }}>Skip to workspace</a>
    <aside className="pw-sidebar">
      <header className="pw-sidebar-header">
        <a className="pw-brand" href="#desk"><Glyph name="brand" /><span>Crosscheck<small>Public research workspace</small></span></a>
        <a href="/filings" className="pw-reader-link pw-mobile-filings">Filing reader <span aria-hidden="true">↗</span></a>
      </header>
      <nav className="pw-nav" aria-label="Research workspace"><div>
        <p className="pw-nav-label">Workspace</p>
        {sections.map(s => <a href={`#${s}`} key={s} aria-current={section === s ? "page" : undefined}><Glyph name={s} />{desks[s].title}</a>)}
      </div></nav>
      <div className="pw-sidebar-footer"><a href="/filings" className="pw-reader-link">Filing reader{edition !== "current" && " (outside replay)"} <span aria-hidden="true">↗</span></a></div>
    </aside>
    <div className="pw-workspace-content">
    <main id="pw-main" tabIndex={-1} className="pw-wrap">
      <div className="pw-title-row"><div><p className="pw-kicker"><span className="pw-rule" aria-hidden="true" />{page.section} / Public edition</p>
        <h1 ref={heading} tabIndex={-1}>{page.title}</h1><p className="pw-deck">{page.intro}</p></div>
        <div className="pw-title-actions">
          <a className="pw-soft" href="/demo">Watch demo</a>
          <a className="pw-action" href="/check"><Glyph name="market-shock" />Check a claim <span aria-hidden="true">→</span></a>
        </div>
      </div>
      <div className={`pw-edition ${edition === "current" ? "" : "is-replay"}`}>
        <div><span className="pw-edition-name">{modeLabel[edition]}</span>
          {desk && <span className="pw-date">{edition === "current" ? "Decision cutoff" : "Evidence cutoff"} <time dateTime={desk.cutoff} title={desk.cutoff}>{displayInstant(desk.cutoff)}</time></span>}</div>
        <div>{edition === "current" ? <a href="/?mode=july#desk">Start July → October replay</a> : <>
          {desk?.mode === "july" && <button type="button" disabled={!!busy} onClick={() => void operate("advance")}>{busy === "advance" ? "Advancing…" : "Advance to October →"}</button>}
          {edition === "october" && <a href="/?mode=july#desk">Restart July replay</a>}
          <a href="/#desk">Open current research</a></>}</div>
      </div>
      <p className="pw-replay-note">{edition === "current" ?
        "Pinned source library · Official document checks are available on demand in Market Shock." :
        "Historical reconstruction · The replay uses only evidence public by this edition’s cutoff."}
        {latestPublication && <> Latest dated source or verified capture: <time dateTime={latestPublication}>{displayDate(latestPublication)}</time>.</>}</p>
      <noscript><p className="pw-empty">JavaScript is required for the interactive desk. <a href="/filings">Read the independent filing review.</a></p></noscript>
      {error && <div className="pw-alert"><p role="alert">{error}</p>
        {!desk && <a href="/check">Check a claim <span aria-hidden="true">→</span></a>}
        {!desk && <button className="pw-soft" type="button" onClick={() => reload(n => n + 1)}>Retry loading</button>}
        {desk && <a href={`/?mode=${edition}`} onClick={() => saveToken(edition)}>Open a fresh session</a>}
        <a href="/filings">Read the filing independently →</a></div>}
      {notice && <p className="pw-replay-note" role="status">{notice} {desk && desk.history.length > 0 && <a href="#shock-results">Inspect before and after ↓</a>}</p>}
      <div className="pw-live" role="status" aria-live="polite">{busy === "load" ? "Opening the evidence for this edition…" :
        busy === "advance" ? "Loading the October cutoff…" : busy === "council" ? "Council requested. Waiting for the review record…" :
        busy === "shock" ? "Checking the submitted document…" : ""}</div>
      {riskVisited && <div hidden={section !== "risk"}><Suspense fallback={<p>Opening Risk Lab…</p>}><RiskLab /></Suspense></div>}
      {desk && <>
        {section === "desk" && <MainBrief desk={desk} inspect={inspect} />}
        {shockVisited && <div hidden={section !== "market-shock"} key={`${desk.sessionId}-${desk.mode}`} className="pw-shock-grid">
          <ShockForm desk={desk} busy={!!busy} submit={input => operate("shock", input)} />
          {section === "market-shock" && <DecisionHistory desk={desk} inspect={inspect} />}
        </div>}
        {section === "council" && <CouncilReview desk={desk} busy={!!busy} run={() => void operate("council")} inspect={inspect} />}
        {section === "evidence" && <EvidenceLibrary facts={desk.facts} activeIds={desk.activeIds ?? desk.acceptedIds} inspect={inspect} />}
      </>}
    </main>
    <footer className="pw-wrap pw-footer"><span><strong>Crosscheck</strong> · Financial education. No investment advice or trades. Risk Lab holdings are fictional.</span><a href="/filings">Standalone filing review →</a></footer>
    </div>
    {source && <SourceReader fact={source} close={() => inspect(null)} />}
  </div>;
}
