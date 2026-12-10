import type { Metadata } from "next";
import ClaimCheck from "./claim-check";
import "../public-workspace.css";

export const metadata: Metadata = {
  title: "Check a claim · Crosscheck",
  description: "Check your claim against Crosscheck’s public evidence without opening a research session.",
};

export default function Page() {
  return <div className="pw">
    <header className="pw-mast"><div className="pw-wrap pw-mast-inner">
      <a className="pw-brand" href="/">Crosscheck</a>
      <a className="pw-reader-link" href="/filings">Filing reader <span aria-hidden="true">↗</span></a>
    </div></header>
    <main className="pw-wrap">
      <div className="pw-title-row"><div>
        <p className="pw-kicker"><span className="pw-rule" aria-hidden="true" />Claim verification / Public evidence</p>
        <h1>Check a claim</h1>
        <p className="pw-deck">Paste a claim to see what the registered evidence says. No research session is required.</p>
      </div></div>
      <ClaimCheck />
    </main>
    <footer className="pw-wrap pw-footer"><a href="/">Back to the public research desk</a></footer>
  </div>;
}
