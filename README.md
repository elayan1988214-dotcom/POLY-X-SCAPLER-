# POLY-X SCALPER V5 — Coinbase + Polymarket, paper-only

## Update the existing GitHub Pages repository
1. Keep the old ZIP as a backup. Extract this ZIP.
2. Upload the application files in the ZIP root to the existing repository main branch, replacing the same names: index.html, app.js, feeds.js, research.js, core.js, chart.js, draw.js, style.css, sw.js, manifest.webmanifest, icon.png, README.md. The tests folder and TEST-REPORT.txt are optional developer materials.
3. Commit, wait for Pages deployment, then hard-refresh the browser. Look for **POLY-X V5** in the header.
4. Open https://elayan1988214-dotcom.github.io/POLY-X-SCAPLER-/ on laptop or iPad. No API key, wallet or laptop is needed to open the app on iPad.
5. Select 1m on the BTC chart for the initial backfilled OHLC history; 10/15/30/45s charts use actual recent trades and locally recorded trades, so have less history. They may need time for Hull/MACD to warm up. Never split a minute candle into invented seconds candles.

## What changed
- Exact Polymarket market lookup tries list, market-by-slug, and event-by-slug endpoints; failure/status is isolated by market. Never switches to a nearby incorrect contract. Official strike metadata retried; blank when unavailable.
- Coinbase BTC/USD spot candles are the movement signal. Official Polymarket CLOB bid/ask books are the contract execution source. Coinbase is NOT the Polymarket settlement feed. Missing strike is not a training blocker for scalping.
- Coinbase minute OHLC history and recent actual trades load separately for chart display. A missing/blocked public REST API just means less chart history; never fabricate candles. Historical data is not treated as an executable paper fill.
- Research starts automatically with fresh BTC/order-book data and 15 seconds of overlapping lookback. Labels resolve after simulated entry/exit (usually 30–120s, sometimes sooner/later). Both durations and both sides run independently of chart visibility. Only current exact contract books are eligible. Freshness guards pause stale sources.
- Two adaptive models (linear and neural network) across four target/stop/duration settings. Paper fills use book depth, later asks and bids, delay, market fee rate when available, and configured fee/slippage estimates otherwise. No real orders.
- Experiments compare Hull 9/16/21/34/55/88/120; 10/15/30/45/60s candles; EMA, RSI, MACD and band re-entry variants on BTC, plus contract reversal/momentum. These are separate experimental rules, not guaranteed profitable settings. The report compares earlier/later samples and does not automatically change personal chart settings.
- Training counts non-overlapping 15-minute time blocks, not interleaved 5m/15m markets. After at least 100 distinct training blocks, each candidate is frozen; the next 30 eligible completed blocks are evaluated with no-trade blocks counted as zero. A failed candidate is replaced by a newer trained snapshot for a new later validation period. Candidate selection requires a conservative lower confidence bound. The final selected snapshot is evaluated only on later blocks. This reduces but cannot eliminate overfitting, and paper performance cannot establish live profitability.
- Original user chart settings and drawings remain in their prior keys. V5 models are intentionally separate because the input features and validation changed. Research > Export pre-V5 research retrieves previous stored model data, if any. Latest V5 data is saved in IndexedDB on that browser.

## Research status
Open Research. The phase, resolved prediction count and active paper experiment count update while the panel is open. Reopen Research to refresh the detailed tables. The initial model is expected to say NO TRADE, even while it is learning. 100 training + 30 validation blocks require at least 32.5 hours of distinct eligible 15-minute intervals, commonly longer; this is not a profitability promise. If a candidate fails, the app keeps studying instead of forcing a signal.
Keep the browser open, awake and foregrounded. iPadOS can suspend an app; there is no 24/7 hosted backend or cross-device sync.

## Limits and tests
Use node --test tests/test_core.js tests/test_v5.js. Synthetic test fixtures never become live training data. test_v5_browser.py covers a mocked browser at iPad size, but was blocked on this build environment (Chromium executable unavailable). legacy_v3_browser.py is retained only for reference and not compatible with V5 data routes. See TEST-REPORT.txt. Neither a real iPad nor live exchange endpoints were validated here. Actual market availability, CORS, history depth and official strike publication remain dependent on upstream services.
