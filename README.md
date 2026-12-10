# Crosscheck

[![Crosscheck — Right number. Wrong period. Infosys reported ₹49,244 crore for three months and ₹97,454 crore for six months.](docs/media/crosscheck-banner.webp)](https://crosscheck-promptwaves.vercel.app/)

**Can a real filing support the wrong headline?**

Crosscheck is an evidence-first research desk for first-time Indian investors, built for **PromptWaves · Signal in the noise**. Start with an Infosys claim, open the exact filing passage, then see what the evidence changes in the desk.

**[Live Research Desk](https://crosscheck-promptwaves.vercel.app/) · [Watch the 1:51 demo](https://crosscheck-promptwaves.vercel.app/demo) · [Check a claim](https://crosscheck-promptwaves.vercel.app/check)**

[Try the wrong-period claim](#try-the-wrong-period-claim) · [How it works](#how-it-works) · [Run locally](#run-locally) · [Judging rubric](#eight-handbook-requirements)

## Try the wrong-period claim

> For the quarter ended September 30, 2026, Infosys reported consolidated operating revenue of INR 97,454 crore.

1. Paste the claim into [Quick Check](https://crosscheck-promptwaves.vercel.app/check).
2. Look for **Contradicted**, then open **Revenue from operations**.
3. Compare the periods in the [same SEC exhibit](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/exv99w03.htm): **₹49,244 crore** is the quarter; **₹97,454 crore** covers six months.

[![Quick Check contradicts the quarterly claim and opens the filing row showing ₹49,244 crore for three months.](docs/media/quick-check.gif)](https://crosscheck-promptwaves.vercel.app/demo)

[Full-size decision and source passage](docs/media/quick-check-proof.webp) · [Standalone filing reader](https://crosscheck-promptwaves.vercel.app/filings) · [Download the MP4](https://crosscheck-promptwaves.vercel.app/crosscheck-demo.mp4)

| Result | What it means |
|---|---|
| **Supported** | The registered evidence agrees with the assertion for the period, scope, and basis given. |
| **Contradicted** | The registered evidence establishes a different value or movement for that assertion. |
| **Unverified** | The available evidence or wording does not establish the claim. The claim may still be true. |

## Explore the Research Desk

[![Live Research Desk showing the Infosys outlook, cited guidance, and earnings bridge.](docs/media/research-desk.webp)](https://crosscheck-promptwaves.vercel.app/)

### Try one mixed claim

In **Market Shock**, paste: *“Infosys has reduced both its revenue growth guidance and operating margin guidance for FY27.”* The [July release](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000034/exv99w02.htm) and [October release](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/exv99w02.htm) support different answers for the two parts:

| Claim | What the filings establish |
|---|---|
| Revenue growth guidance fell | **Supported.** The constant-currency range fell from 1.5–3.0% to 1–2%. In the current desk this fact is already admitted, so repeating it adds no new evidence. |
| Operating margin guidance fell | **Contradicted.** The range remained 20–22%. |

Open the decision history to see the cited comparison and the forecast that stayed unchanged. Then try your own wording, upload a UTF-8 text or HTML file, or advance the July replay to October to inspect the change in outlook. Unknown wording or an unreachable source can leave a true claim unverified. PDF uploads are not supported.

<details>
<summary><strong>See Analyst Council and Risk Lab</strong></summary>

### Analyst Council · Open the evidence behind the verdict

![Recorded Council hearing showing a rebuttal, the judge’s verdict, and clickable sources.](docs/media/council-proof.webp)

A signed-out production check completed a separate hearing in **18.61 seconds** from click to visible verdict. Two Groq `429` responses cleared on retry, and the final verdict linked to a passage the visitor could open. Live provider capacity can vary.

### Risk Lab · Same shock, different losses

![Risk Lab shows a 30% banking shock and losses of ₹9,000 for the capped portfolio versus ₹18,000 for the uncapped portfolio.](docs/media/risk-lab.webp)

</details>

## How it works

```mermaid
flowchart LR
  QC["Quick Check"] --> V["Claim verifier"]
  D["Research Desk / dated replay"] --> S["Public research API"]
  S <-->|"Signed session"| R["Redis"]
  S -->|"Market Shock"| V
  E["Dated evidence registry"] --> V
  V --> P["Assertion results and cited passages"]
  S --> C["Analyst Council"]
  E -->|"Approved facts"| C
  C <--> G["Groq"]
  S --> F["Forecast studies"]
  L["Risk Lab"] --> B["Browser simulation"]
```

Quick Check reads the pinned evidence registry without opening a research session or calling a model. Market Shock uses the verifier inside a signed desk, and Council receives eligible source facts. Risk Lab runs its fictional simulations in the browser.

The public view distinguishes group profit from profit attributable to owners. It shows its operands: net margin is group profit divided by revenue from operations, calculated separately for each period before rounding. See the [confirming Exhibit 99.10](https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w10.htm) alongside Exhibit 99.3. Both are issuer filings, not independent votes for a claim.

## Run locally

**Node.js 22.18+** and npm are required. The research desk and pinned evidence can be used without an account, API key, or exchange-data download:

```sh
npm ci
npm run check:evidence
npm run dev
```

Open **http://127.0.0.1:3000** and choose **Check a claim**. `npm run check:evidence` checks the quarterly and half-year claims through the same verifier. Use **Market Shock** to save a decision in the desk. **July replay** uses only evidence released by that cutoff; advancing it to October is a historical comparison.

Public Council uses the operator’s Groq Free project; judges never enter credentials. If Groq returns a rate limit, keep the desk open and resume there so validated stages can be reused. Newly acquired official documents need source connectivity. See [production setup and receipt storage](docs/public-runtime.md). `npm run export:public` produces only the standalone filing reader as HTML and CSS.

## What is in the submission

The [submitted Round 1 checkpoint](https://github.com/Sarvesh5273/crosscheck-promptwaves/tree/dddd3ea) remains in the repository history.

The Research Desk, Market Shock, Analyst Council and Evidence Library share a public research API. The Risk Lab runs separately in the browser. The desk reconciles the **₹463 crore** increase in group profit to its income, expense and tax components and distinguishes **10.69% reported INR growth**, **1.3% reported USD growth** and **1.5% constant-currency growth**. Four attributed earnings-call exchanges show what analysts asked and what management answered; they are not a retail sentiment survey.

The browser and CLI verifier use the same evidence registry. Signed receipts bind a review to its session, cutoff and parent. The private desk and analysis endpoints remain locked (`403`); restricted price data and historical portfolio books are not included.

| Execution path | What runs | Additional requirements |
|---|---|---|
| Research Desk, Market Shock and `check:evidence` | Source-linked filings, reporting bases, multi-claim verification, before/after and dated replay. Text and UTF-8 text/HTML documents; official-source lookup is bounded. | No key for local snapshots and deterministic analysis. See [public runtime](docs/public-runtime.md) for deployment. |
| Risk Lab | Compare user-defined, funded allocation requests with a capped fictional book. Apply successive shocks and inspect cash, position contributions, peak value and the next-allocation lock. | Runs locally in the browser. These are user-selected assumptions, not historical shares or trading returns. |
| Company and currency forecast studies | One direction for Infosys's next reported consolidated net margin and a separate direction for the ECB INR-per-EUR reference after 20 published observations. The detail panels show the settling measures, sample sizes and matched Brier losses, including losses to a constant benchmark. | Reviewed EDGAR and ECB inputs included; no NSE prices. An eligible **current** issue requires the first-write receipt store and signing key. Replay is never a prospective issue. |
| `npm test` | Deterministic unit and integration tests, including controlled inputs and provider protocol fixtures | Node; the real Redis integration test also requires `redis-server` and `redis-cli` on `PATH`, and reports a skip without them |
| `npm run check:council` | Actual analyst → rebuttal → judge calls over the **public filing facts**. Missing configuration, rejected output and partial inference are explicit | A supported model runtime; for Groq, put `GROQ_API_KEY` in the server's untracked `.env.local`. The command can incur provider charges |
| Indian equity forecast and historical portfolio engines | Inspectable code for price-direction forecasts, next-open execution, NAV and drawdown. No public stock forecast or named-stock trading record is supplied. | Authorized input series with verified exchange sessions, price basis, corporate actions, source and cutoff. See [input contracts](docs/operation.md). |

### Forecasts and benchmarks

| Target at the December 2026 milestone | Estimate | Matched historical Brier loss (model / constant 50%) |
|---|---:|---:|
| Infosys consolidated net margin for the December quarter is lower than for September | 64% | 0.2684 / 0.2500 · 8 scored quarters from 33 verified quarters |
| One euro buys more rupees than the 9 December ECB reference rate on the 20th subsequent published observation | 53.90% | 0.2556 / 0.2500 · 151 scored windows |

Lower Brier loss is better: **both models lost to constant 50%**. These are historical evaluation scores, not live performance or share-price forecasts. The interface distinguishes a study from an estimate actually issued and signed within its prospective window.

## Eight handbook requirements

| Handbook requirement | Implementation | Evidence / test | Boundary |
|---|---|---|---|
| **1. Researches** | [Public registry](src/lib/public-registry.ts), [official-reference acquisition](src/lib/public-acquisition.ts), [filing calculations](src/lib/public-filings.ts) and [BIS policy-rate observations](src/lib/public-bis.ts). | [Source tests](tests/public-registry.test.ts) distinguish reporting periods, issuer guidance and attributed speakers; [acquisition tests](tests/public-acquisition.test.ts) reject mismatched origins and future records. | Earnings-call concerns are not retail sentiment. On-demand checks of approved sources are not a live Indian equity ticker. |
| **2. Debates** | The [council](src/lib/council.ts) gives separate contexts to fundamental, quant and sceptic analysts. A rebuttal addresses an actual finding before the judge resolves or retains differences. | [Protocol tests](tests/council.test.ts) cover both consensus and disagreement. `npm run check:council` runs the real five stages on SEC facts. | No invented dissent or fallback transcript. Source-rendered wording is labeled separately from model prose. |
| **3. Commits to a forecast** | [Operating outcome](src/lib/filing-forecast.ts), [ECB currency direction](src/lib/public-fx.ts) and [signed issuance](src/lib/public-issuance.ts). The [separate equity engine](src/lib/forecast.ts) and its [sensitivity study](src/lib/sensitivity.ts) remain inspectable. | [Filing tests](tests/filing-forecast.test.ts), [FX tests](tests/public-fx.test.ts) and [issuance tests](tests/public-issuance.test.ts) cover cutoffs, benchmarks and immutable first writes. | Neither public target is a share-price forecast. Reconstructed scores are not prospective wins. |
| **4. Cites claims** | The [filing reader](app/public-filings.tsx) shows exhibit links, periods, units and formulas. The [verifier](src/lib/ingestion.ts) binds claims to registered observations. | `npm run check:evidence` contradicts a half-year figure presented as quarterly. [Filing tests](tests/public-filings.test.ts) check which exhibit columns supply the amounts. | A valid source ID alone does not establish a correct interpretation. |
| **5. Rejects manipulation** | The [public verifier](src/lib/public-shock.ts) makes claim-level decisions. A correct financial fact can be recovered from an independent original even when part of the submitted file is quarantined. | [Shock tests](tests/public-shock.test.ts) cover true paraphrases, wrong units, partial support, conflicts, withdrawals and document isolation. [API tests](tests/public-research-api.test.ts) bind mutations to a public session and cutoff. | Repetition is not independent evidence. Unrecognized wording may remain unverified even when true. |
| **6. Manages risk** | The [paper engine](src/lib/portfolio.ts) plans from prior closes, fills at the next verified open, accounts for fees, and enforces cash funding and 20% name / 30% sector target limits on ₹100,000. The [stress engine](src/lib/observed-stress.ts) measures simultaneous shocks. | [Portfolio tests](tests/portfolio.test.ts) reconcile fills, NAV and drawdown actions; [stress tests](tests/observed-stress.test.ts) check each position's contribution. | Target limits can drift after execution. Controlled tests do not establish historical trading performance. |
| **7. Explains simply** | The [filing reader](app/public-filings.tsx) shows a plain-language quarterly finding, its half-year comparator and expandable calculations. | [Presentation tests](tests/public-filings.test.ts) check named sections and disclosures. The [browser audit](docs/accessibility.md) records keyboard and zoom results. | Text interface; no voice or Indian-language support is claimed. |
| **8. Stays within guardrails** | [Signed receipts](src/lib/receipt.ts) authenticate state. The [provider guard](src/lib/spend-guard.ts) bounds requests and retries, and reserves spend for metered inference. Models cannot set probabilities, balances or orders. | [API tests](tests/api.test.ts) reject private operations before reading input. [Budget tests](tests/spend-guard.test.ts) exercise atomic Redis admission and settlement. | Educational, paper-only research. **No brokerage connection, real trades or promised returns.** |

## Technical evaluation

- **Code quality:** source acquisition, validation, calculations, model decisions and presentation have distinct modules and typed contracts. Rejected or incomplete stages have explicit outcomes.
- **Security:** server-only credentials; bounded source origins and payloads; signed receipts; strict model-output schemas; deterministic validation before economic decisions. Public rendering requires no secrets. Synthetic records and protocol stubs belong to tests, not a production data path.
- **Efficiency:** independent analysts can run concurrently. Stage reuse checks the model, input, evidence dependencies, prompt version and prior result. An unchanged claim does not require new inference.
- **Testing:** **246 tests** pass, including the Redis integration suite. The two-worker proof used real local Redis over TLS: an identical retry returned the same signed result; stale parents and cross-browser mutations were rejected; during a Redis outage the research API returned `503` and `/filings` remained available. No paid inference ran in this proof.
- **Accessibility:** see the [checkpoint audit](docs/accessibility.md) for keyboard operation, semantic structure, focus, contrast and the scope of the browser checks.
- **Problem-statement alignment:** the eight rows above distinguish implemented mechanisms, runnable public evidence and data-dependent functionality.

To reproduce from an installed checkout:

```sh
npm test
npm run check:evidence
npm run typecheck
npm run build
python3 scripts/prove-public-workers.py
npm run export:public
```

The worker proof uses local Redis, `redis-cli`, and OpenSSL without calling Groq. `npm run export:public` exports the standalone filing reader.

Chrome checks on the interactive desk covered mixed claims, contaminated HTML, restoring a receipt after reload, keyboard focus returning from source inspection and 320-pixel reflow. The [checkpoint accessibility audit](docs/accessibility.md) documents additional measurements specific to the retained filing reader.

## Limits and disclosures

### Forecasts and data rights

Forecasts are estimates, not evidence of predictive superiority. Historical paper simulations are not a trading record and do not establish achievable fills.

Legal access to a quote, permission to retain history, permission to display it publicly, publication of derivatives, and permission to send data to a model are separate. This repository does not supply any market-data licence. See the [SEC EDGAR reuse FAQ](https://www.sec.gov/files/about/webmaster-faq.htm), [NSE data policy](https://archives.nseindia.com/web/sites/default/files/inline-files/NSE_Data_Sharing%26Usage_Policy.pdf), and [SEBI educational-use circular](https://www.sebi.gov.in/sebi_data/attachdocs/may-2026/1778242522289.pdf).

### Sources and attribution

The Evidence Library identifies each EDGAR exhibit, reporting basis and exact source location. Supplementary sources are the [PIB Ministry of Finance release](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2120509) ([PIB copyright policy](https://pib.gov.in/content/102_2_Copyright-Policy.aspx)), Reserve Bank of India via [BIS, daily series D.IN](https://data.bis.org/topics/CBPOL/BIS,WS_CBPOL,1.0/D.IN) ([BIS terms](https://data.bis.org/help/legal)), and [ECB reference exchange rates](https://data.ecb.europa.eu/data/datasets/EXR/EXR.D.INR.EUR.SP00.A) ([reuse policy](https://www.ecb.europa.eu/stats/ecb_statistics/governance_and_quality_framework/html/usage_policy.en.html)). A statistical observation is not an MPC vote. Crosscheck's calculations and interpretations are not those publishers' recommendations.

### Stack and AI assistance

- **Stack:** TypeScript, Next.js App Router, React, Zod, Node.js tests, and cryptography.
- **Council models:** `openai/gpt-oss-20b` for fundamental, quant, and rebuttal; `openai/gpt-oss-120b` for sceptic and judge. Local Ollama inference is supported when separately configured. Viewing filings, verifying the period comparison, and running offline tests do not require a model.
- **Development tools:** OpenCode and its coding/review agents assisted implementation, testing, and packaging. Codex assisted project preparation.
