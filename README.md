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

- **Research Desk, Market Shock, and `check:evidence`.** Source-linked filings, reporting bases, multi-claim verification, before/after comparison, and dated replay. Accepts pasted text and UTF-8 text/HTML files. Official-source lookup is bounded. Local snapshots and deterministic checks need no key; see the [public runtime guide](docs/public-runtime.md) for deployment.
- **Risk Lab.** Compare funded allocations with a capped fictional portfolio. Apply successive shocks and inspect cash, position contributions, peak value, and the next-allocation lock. Runs in the browser using user-selected assumptions, not historical trading returns.
- **Company and currency forecasts.** Estimate the direction of Infosys’s next reported consolidated net margin and of the ECB INR-per-EUR reference after 20 published observations. Panels show settlement rules, sample sizes, and matched Brier losses. Reviewed EDGAR and ECB inputs are included; NSE prices are not. Issuing a current forecast requires signed, first-write receipt storage. Replay does not issue a prospective forecast.
- **Local tests.** `npm test` runs unit and integration checks, including provider fixtures. Redis integration tests require `redis-server` and `redis-cli`; they report a skip when the tools are missing.
- **Live Council check.** `npm run check:council` makes real analyst, rebuttal, and judge calls on public filing facts and reports missing configuration, rejected output, or partial inference. It requires a supported runtime. For Groq, put `GROQ_API_KEY` in an untracked `.env.local`; the command can incur provider charges.
- **Equity and historical portfolio engines.** Inspectable code for price direction, next-open execution, NAV, and drawdown. No public stock forecast or named-stock trading record is supplied. See the [input contracts](docs/operation.md) for data rights, exchange sessions, price basis, corporate actions, and cutoffs.

### Forecasts and benchmarks

| December 2026 target | Estimate | Brier loss: model / 50% |
|---|---:|---:|
| Infosys consolidated net margin lower than in September | 64% | 0.2684 / 0.2500 |
| ECB INR per EUR higher on the 20th observation after December 9 | 53.90% | 0.2556 / 0.2500 |

The Infosys evaluation scored 8 quarters from 33 verified quarters. The currency evaluation scored 151 windows. Lower Brier loss is better, so **both models lost to constant 50%** in these historical checks. These are not live performance scores or share-price forecasts. The desk distinguishes a study from an estimate issued and signed within its prospective window.

## Eight handbook requirements

1. **Researches.** The [public registry](src/lib/public-registry.ts) combines [official-reference acquisition](src/lib/public-acquisition.ts), [filing calculations](src/lib/public-filings.ts), and [BIS policy-rate observations](src/lib/public-bis.ts).

   **Evidence:** [Source tests](tests/public-registry.test.ts) distinguish periods, guidance, and speakers. [Acquisition tests](tests/public-acquisition.test.ts) reject mismatched origins and future records. **Boundary:** Earnings-call concerns do not represent retail sentiment; approved-source checks do not provide a live ticker.

2. **Debates.** The [Council](src/lib/council.ts) gives fundamental, quant, and sceptic analysts separate contexts. A rebuttal addresses an actual finding before the judge resolves or retains differences.

   **Evidence:** [Protocol tests](tests/council.test.ts) cover consensus and disagreement. `npm run check:council` runs all five stages on SEC facts. **Boundary:** Source-rendered wording is labeled separately from model prose. Dissent and transcripts are never invented.

3. **Commits to a forecast.** The public targets are an [operating outcome](src/lib/filing-forecast.ts) and [ECB currency direction](src/lib/public-fx.ts), with [signed issuance](src/lib/public-issuance.ts). A separate [equity engine](src/lib/forecast.ts) and [sensitivity study](src/lib/sensitivity.ts) are also inspectable.

   **Evidence:** [Filing](tests/filing-forecast.test.ts), [FX](tests/public-fx.test.ts), and [issuance](tests/public-issuance.test.ts) tests cover cutoffs, benchmarks, and immutable first writes. **Boundary:** The public targets do not predict share prices. Reconstructed scores do not count as prospective wins.

4. **Cites claims.** The [filing reader](app/public-filings.tsx) shows exhibit links, periods, units, and formulas. The [verifier](src/lib/ingestion.ts) binds claims to registered observations.

   **Evidence:** `npm run check:evidence` rejects the half-year figure presented as quarterly. [Filing tests](tests/public-filings.test.ts) verify the source columns. **Boundary:** A valid source ID alone does not prove the interpretation.

5. **Rejects manipulation.** The [public verifier](src/lib/public-shock.ts) checks individual assertions and can recover a correct financial fact from an independent original even when part of an input is quarantined.

   **Evidence:** [Shock tests](tests/public-shock.test.ts) cover paraphrases, wrong units, partial support, conflicts, withdrawals, and isolation. [API tests](tests/public-research-api.test.ts) bind mutations to a session and cutoff. **Boundary:** Repeating a claim adds no independent evidence. Unrecognized wording may leave a true claim unverified.

6. **Manages risk.** The [paper engine](src/lib/portfolio.ts) plans from prior closes and fills at the next verified open. It accounts for fees and enforces cash funding and 20% name / 30% sector targets on ₹100,000. The [stress engine](src/lib/observed-stress.ts) measures simultaneous shocks.

   **Evidence:** [Portfolio tests](tests/portfolio.test.ts) reconcile fills, NAV, and drawdown actions. [Stress tests](tests/observed-stress.test.ts) check each position’s contribution. **Boundary:** Targets can drift after execution. Controlled tests do not establish historical trading performance.

7. **Explains simply.** The [filing reader](app/public-filings.tsx) presents the quarterly finding in plain language, with a half-year comparison and expandable calculations.

   **Evidence:** [Presentation tests](tests/public-filings.test.ts) check named sections and disclosures. The [browser audit](docs/accessibility.md) records keyboard and zoom checks. **Boundary:** The live interface is text-based; voice and Indian-language support are outside its scope.

8. **Stays within guardrails.** [Signed receipts](src/lib/receipt.ts) authenticate state. The [provider guard](src/lib/spend-guard.ts) bounds requests and retries and reserves spend for metered inference. Models cannot change probabilities, balances, or orders.

   **Evidence:** [API tests](tests/api.test.ts) reject private operations before reading input. [Budget tests](tests/spend-guard.test.ts) exercise atomic Redis admission and settlement. **Boundary:** Educational, paper-only research; no brokerage connection, real trades, or promised returns.

## Technical evaluation

- **Code quality:** source acquisition, validation, calculations, model decisions and presentation have distinct modules and typed contracts. Rejected or incomplete stages have explicit outcomes.
- **Security:** server-only credentials; bounded source origins and payloads; signed receipts; strict model-output schemas; deterministic validation before economic decisions. Public rendering requires no secrets. Synthetic records and protocol stubs belong to tests, not a production data path.
- **Efficiency:** independent analysts can run concurrently. Stage reuse checks the model, input, evidence dependencies, prompt version and prior result. An unchanged claim does not require new inference.
- **Testing:** **246 tests** pass, including the Redis integration suite. The two-worker proof used real local Redis over TLS: an identical retry returned the same signed result; stale parents and cross-browser mutations were rejected; during a Redis outage the research API returned `503` and `/filings` remained available. No paid inference ran in this proof.
- **Accessibility:** see the [checkpoint audit](docs/accessibility.md) for keyboard operation, semantic structure, focus, contrast and the scope of the browser checks.
- **Problem-statement alignment:** the eight requirements above distinguish implemented mechanisms, runnable public evidence and data-dependent functionality.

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
