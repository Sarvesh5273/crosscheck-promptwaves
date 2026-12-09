# Crosscheck — an evidence-first AI research desk

**Hack2Skill challenge: Signal in the noise.** Crosscheck is a financial research assistant for an investor reviewing Indian companies. When two reports cite the same filing but tell different stories, the investor needs to know which claim the filing supports and whether it changes the research decision.

**Approach and assumptions.** The desk checks the issuer, reporting period, units and evidence available as of the review date. A verified new fact can trigger reconsideration; a duplicate is recorded without giving it a second vote. A claim with the wrong period is contradicted, and one without sufficient evidence stays unverified. Independent analysts interpret accepted evidence; code calculates probabilities and paper exposure. The account is hypothetical, and the assistant abstains from forecasting without authorized price history.

**Try the checkpoint without an account, API key, or market-data download:**

```sh
npm ci
npm run check:evidence
npm run dev
```

Open **http://127.0.0.1:3000**. Requires **Node.js 22.18 or later** and npm. Installation uses the public npm registry. The filing page, deterministic evidence check and core tests then run offline. `npm run build && npm start` runs the production build; `npm run export:public` produces the filing view as local HTML and CSS.

### An error a genuine citation can hide

Infosys reported **₹49,244 crore** of consolidated operating revenue for the September 2026 quarter and **₹97,454 crore** for the six months. Both amounts come from the same exhibit. `check:evidence` corroborates the first amount as quarterly revenue and contradicts the second when presented as quarterly revenue. The executable check calls the same typed verifier used by the research implementation.

The public view also distinguishes group profit from profit attributable to owners. It shows its operands: net margin is group profit divided by revenue from operations, calculated separately for each period before rounding. See [Infosys Form 6-K, Exhibit 99.3](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/exv99w03.htm) and the [confirming Exhibit 99.10](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w10.htm). Both are issuer filings, not independent votes for a claim.

## What is in the submission

The **public interface** is a filing review. The **repository** also contains the implementation of claim extraction and verification, real model orchestration, forecast evaluation, paper portfolio simulation, provenance, signed receipts, and spending controls. The private desk and analysis HTTP endpoints are locked (`403`) in this branch. The optional CLI can exercise the real council on SEC evidence. Private market observations, reconstructions, saved model outputs, portfolio books and secret keys are not included. An absent input is not a zero price, an investment position, or a model conclusion.

| Execution path | What runs | Additional requirements |
|---|---|---|
| Public filing review and `check:evidence` | SEC-reported amounts, period comparison, calculation lineage, positive and wrong-period claim checks | None after `npm ci` |
| `npm test` | Deterministic unit and integration tests, including controlled inputs and provider protocol fixtures | Node; the real Redis integration test also requires `redis-server` and `redis-cli` on `PATH`, and reports a skip without them |
| `npm run check:council` | Actual analyst → rebuttal → judge calls over the **public filing facts**. Missing configuration, rejected output and partial inference are explicit | A supported model runtime; for Groq, put `GROQ_API_KEY` in the server's untracked `.env.local`. The command can incur provider charges |
| Forecast and portfolio engines | Real arithmetic from operator-supplied dated observations. No saved public market forecast, simulated NAV history or claims of investment performance | Authorized input series with verified exchange sessions, price basis, corporate actions, source and cutoff. See [input contracts](docs/operation.md) |

## Eight handbook requirements

| Handbook requirement | Implementation | Evidence / test | Boundary |
|---|---|---|---|
| **1. Researches** | [Filing calculations](src/lib/public-filings.ts), [statement reconciliation](src/lib/financials.ts), [issuer acquisition](src/lib/company-feed.ts) and [quote acquisition](src/lib/market-refresh.ts). | [Filing tests](tests/public-filings.test.ts) check the two exhibits and periods; [acquisition tests](tests/company-feed.test.ts) reject future-dated or mismatched sources. | The public dataset is a pinned filing, not a live market feed. |
| **2. Debates** | The [council](src/lib/council.ts) gives separate contexts to fundamental, quant and sceptic analysts. A rebuttal addresses an actual finding before the judge resolves or retains differences. | [Protocol tests](tests/council.test.ts) cover both consensus and disagreement. `npm run check:council` runs the real five stages on SEC facts. | No invented dissent or fallback transcript. Source-rendered wording is labeled separately from model prose. |
| **3. Commits to a forecast** | The [forecast engine](src/lib/forecast.ts) estimates a higher close in 20 sessions: `(settled up windows + 1)/(settled windows + 2)`. The [sensitivity study](src/lib/sensitivity.ts) checks every starting offset. | [Walk-forward tests](tests/forecast.test.ts) check the cutoff and arithmetic. [Receipt tests](tests/forecast-book.test.ts) check persistence and identity. | Ties count as no; dividends are excluded. No numerical stock forecast is distributed. |
| **4. Cites claims** | The [filing reader](app/public-filings.tsx) shows exhibit links, periods, units and formulas. The [verifier](src/lib/ingestion.ts) binds claims to registered observations. | `npm run check:evidence` contradicts a half-year figure presented as quarterly. [Filing tests](tests/public-filings.test.ts) check which exhibit columns supply the amounts. | A valid source ID alone does not establish a correct interpretation. |
| **5. Rejects manipulation** | The [verification engine](src/lib/verify.ts) distinguishes contradicted, unverified and already accepted facts. | [Ingestion tests](tests/ingestion.test.ts) reject false endpoints, conflicting measurements and caller-supplied receipts. [Analysis tests](tests/analysis.test.ts) keep pasted instructions out of inference. | Unrecognized wording can remain unverified even when true. |
| **6. Manages risk** | The [paper engine](src/lib/portfolio.ts) plans from prior closes, fills at the next verified open, accounts for fees, and enforces cash funding and 20% name / 30% sector target limits on ₹100,000. The [stress engine](src/lib/observed-stress.ts) measures simultaneous shocks. | [Portfolio tests](tests/portfolio.test.ts) reconcile fills, NAV and drawdown actions; [stress tests](tests/observed-stress.test.ts) check each position's contribution. | Target limits can drift after execution. Controlled tests do not establish historical trading performance. |
| **7. Explains simply** | The [filing reader](app/public-filings.tsx) shows a plain-language quarterly finding, its half-year comparator and expandable calculations. | [Presentation tests](tests/public-filings.test.ts) check named sections and disclosures. The [browser audit](docs/accessibility.md) records keyboard and zoom results. | Text interface; no voice or Indian-language support is claimed. |
| **8. Stays within guardrails** | [Signed receipts](src/lib/receipt.ts) authenticate state; the [spend guard](src/lib/spend-guard.ts) reserves capacity and spending before hosted calls. Models cannot set probabilities, balances or orders. | [API tests](tests/api.test.ts) reject private operations before reading input. [Budget tests](tests/spend-guard.test.ts) exercise atomic Redis admission and settlement. | Educational, paper-only research. **No brokerage connection, real trades or promised returns.** |

## Technical evaluation

- **Code quality:** source acquisition, validation, calculations, model decisions and presentation have distinct modules and typed contracts. Rejected or incomplete stages have explicit outcomes.
- **Security:** server-only credentials; bounded source origins and payloads; signed receipts; strict model-output schemas; deterministic validation before economic decisions. Public rendering requires no secrets. Synthetic records and protocol stubs belong to tests, not a production data path.
- **Efficiency:** independent calls can run concurrently. Stage reuse binds model identity, actual input, source dependencies, prompt version and accepted output. A changed historical context can go back to the judge without recomputing unchanged analyst findings. In prior private two-worker production proofs, two such end-to-end revisions took **1.032 s and 3.630 s**. These are engineering measurements, not a latency guarantee or a public replay of those inputs.
- **Testing:** `npm test`, `npm run typecheck`, `npm run build`, `npm run check:evidence`. Tests distinguish fixture success from live inference. A no-key clean build is the acceptance path for this checkpoint.
- **Accessibility:** see the [checkpoint audit](docs/accessibility.md) for keyboard operation, semantic structure, focus, contrast and the scope of the browser checks.
- **Problem-statement alignment:** the eight rows above distinguish implemented mechanisms, runnable public evidence and data-dependent functionality.

**Checkpoint acceptance evidence:** 150 tests passed with local Redis available. The separately invoked **real Groq SEC-only council** completed with three validated findings, a rebuttal and a judge in **3.417 seconds** wall time (five successful stages, two rejected attempts). No cached financial output or recorded model reply was needed. The accessible public page and the static export were both exercised in Chrome; the [audit](docs/accessibility.md) reports the measured contrasts and zoom checks.

## Limits and disclosures

Forecasts are estimates, not evidence of predictive superiority. Historical paper simulations are not a trading record and do not establish achievable fills. Legal access to a quote, permission to retain history, permission to display it publicly, publication of derivatives and permission to send data to a model are separate. This repository does not supply any market-data licence. See the [SEC EDGAR reuse FAQ](https://www.sec.gov/files/about/webmaster-faq.htm), [NSE data policy](https://archives.nseindia.com/web/sites/default/files/inline-files/NSE_Data_Sharing%26Usage_Policy.pdf) and [SEBI educational-use circular](https://www.sebi.gov.in/sebi_data/attachdocs/may-2026/1778242522289.pdf).

**Stack and AI assistance:** TypeScript, Next.js App Router, React, Zod, Node.js tests and cryptography. OpenCode and its coding/review agents assisted implementation, testing and packaging; Codex assisted project preparation. Runtime Groq routing uses `openai/gpt-oss-20b` for fundamental, quant and rebuttal roles, and `openai/gpt-oss-120b` for sceptic and judge. Local Ollama inference is supported when separately configured. No model is required to view the filing, verify the period comparison or run the offline test suite.
