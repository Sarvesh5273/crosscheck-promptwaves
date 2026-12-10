import type { Metadata } from "next";
import "../public-workspace.css";

export const metadata: Metadata = {
  title: "Watch the demo · Crosscheck",
  description: "A 1:51 walkthrough of claim checking, filing replay, Analyst Council, forecasts, and Risk Lab.",
};

export default function Page() {
  return <div className="pw">
    <header className="pw-mast"><div className="pw-wrap pw-mast-inner">
      <a className="pw-brand" href="/">Crosscheck</a>
      <a className="pw-reader-link" href="/">Research Desk <span aria-hidden="true">↗</span></a>
    </div></header>
    <main className="pw-wrap">
      <div className="pw-title-row"><div>
        <p className="pw-kicker"><span className="pw-rule" aria-hidden="true" />PromptWaves / 1 minute, 51 seconds</p>
        <h1>Watch the Crosscheck demo</h1>
        <p className="pw-deck">Follow a financial claim from the headline to the filing. Then see the Council, forecast benchmark, and Risk Lab in action.</p>
      </div><a className="pw-action" href="/check">Check your own claim <span aria-hidden="true">→</span></a></div>
      <video className="pw-demo-player" controls playsInline preload="metadata" width={1920} height={1080} aria-label="Crosscheck walkthrough">
        <source src="/crosscheck-demo.mp4" type="video/mp4" />
        <a href="/crosscheck-demo.mp4">Open the demo video</a>
      </video>
    </main>
    <footer className="pw-wrap pw-footer"><a href="/crosscheck-demo.mp4" download>Download MP4</a><a href="/">Back to the Research Desk</a></footer>
  </div>;
}
