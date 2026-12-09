# Running and inspecting the checkpoint

## Public path

Use Node **22.18+** and npm. `npm ci` installs the lockfile. `npm run dev` starts the public filing view on loopback, port 3000; `npm run build && npm start` serves its production build. There is no setup, browser login, remote font, Redis database or inference key for this path. `npm run check:evidence` runs the filing-period verification proof, and `npm test` runs the included tests.

The package is marked `"private": true` to prevent accidental **npm** publication. It does not restrict reading the GitHub repository.

## Research engines

`npm run check:council` is a deliberate, potentially billable invocation of the real provider. It passes a strictly bounded set of observations calculated from the public SEC exhibit, not text pasted by a user. Each independent analyst compares evidence, selects a source-backed invalidation condition and can conclude that there is no contradiction. The rebuttal addresses a specific analyst's finding. The judge synthesizes it and can preserve a reservation. Source-rendered selections and model-authored text have different attribution.

For Groq, configure `GROQ_API_KEY` in your environment or untracked `.env.local`; no key is shipped. The console reports the actual model, usage, latency, validation status and stages that succeeded. A failed or partial run is not a verdict. Live provider latency, quota, prices and model availability can change. In production, the hosted budget control requires `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` and the initialized `crosscheck:{hosted-councils}:v1` ledger. It fails closed for missing or damaged state. See `src/lib/spend-guard.ts` and its real-Redis integration tests. A local unit-test response is never an inference fallback.

For local inference **instead** of Groq: start Ollama on loopback, install `qwen3.5:9b`, run `python3 scripts/model-server-probe.py` and then `CROSSCHECK_MODEL_PROVIDER=ollama npm run check:council`. The Python standard-library probe performs real schema checks on clearly labeled artificial inputs and writes the verified runtime descriptor under `.local/`. The checkpoint council itself uses SEC facts. Ollama, the weights and Python are optional, not application startup dependencies.

Core data dependencies are explicit:

| Operation | Required input |
|---|---|
| `npm run forecast -- <authorized-series.json> <YYYY-MM-DD>` | `PriceSeries` in `src/lib/forecast.ts`: exchange, equity symbol, currency, source URL, retrieval timestamp, adjustment basis, verified date range and strictly ascending dated closes. A higher close 20 exchange sessions later is the binary target; a tie is not an increase. Session completeness and the split/bonus basis must be independently established. |
| `node scripts/forecast-sensitivity.ts <authorized-series.json> <YYYY-MM-DD>` | Same approved series. All offsets are evaluated; this does not issue a replacement forecast. |
| `node scripts/build-portfolio.ts` and `--check` | Private `.local/portfolio/market.json`, plus the operator's `data/universe/research.json` and `data/universe/provenance.json`. `src/lib/portfolio.ts` defines `PortfolioMarket`, the identity, sector, action and calendar checks, and the review contract. The model is long-only, works in paise, retains cash and does not spend same-auction sale proceeds. |
| `node scripts/observed-stress.ts --check` | An eligible, locally computed portfolio book, matching private bars, and the independently checked stress summary. Individual minima from different days cannot be added to make a portfolio loss. |
| Full original-source financial extraction | A separately authorized capture conforming to `src/lib/financials.ts`, including source identifiers, scope, period headers, printed amounts and coordinates. It is distinct from the smaller SEC dataset served by the checkpoint. |

The private research modules also include dated issuer-source extraction. Extracting PDF text where available can use **Python 3 plus `pypdf`**; the reader distinguishes an issuer-index description from a verified PDF page. The optional Redis integration test requires `redis-server` and `redis-cli`; without them the test is explicitly skipped. None of Python, Redis, account credentials or market history is required for the public UI, filing proof, or an ordinary Next build.

The preserved private orchestrator is not a public HTTP service in this branch. Its input contracts also require the approved policy and financial-statement receipts and the dated pointer/book described in `src/lib/research.ts`; a signing key does not supply those inputs. `/api/desk` and `/api/analysis` return `403`, including for caller-supplied signed receipts. To evaluate the agent implementation **without** those private inputs, use the SEC-only `check:council` CLI.

`data/`, `.local/` and credential files are ignored. A source digest validates bytes, not their licence, public availability or correctness. Do not commit market inputs, calculated trading records, quotes, model transcripts, account data or private signing material. Public output is limited to the cited SEC filing and our own calculations. Live data display, redistribution of derived results, storage and third-party processing require separate rights.
