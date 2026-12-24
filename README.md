# POLY-X SCALPER (paper research only)

Two synchronized charts (Polymarket's Chainlink BTC reference, and the UP/DOWN contract order book), touch drawing tools, and a paper-only scalping research engine. It cannot place orders.

## Install from an iPad
1. Download `poly-x.zip`, open the **Files** app and tap the zip to unpack it.
2. In Safari open github.com/elayan1988214-dotcom/POLY-X-SCAPLER- and sign in.
3. **Add file → Upload files → choose your files**. Select every file in the unpacked folder (not the `tests` folder), then **Commit changes**. This replaces the old `index.html`; the old version stays in the repository history.
4. If the site does not update within a few minutes: repository **Settings → Pages → Deploy from a branch → main / (root)**.
5. Open elayan1988214-dotcom.github.io/POLY-X-SCAPLER-/ in Safari, then **Share → Add to Home Screen**.

Saved V2 settings, reference-chart lines and research are read and kept (same website address). Safari and the Home Screen app can have **separate storage**: pick one and stay with it, and export research regularly.

## Reference price (needed for Chart A and for all research)
- **Public RTDS** (default): no keys, but Polymarket has deprecated it and it may send nothing.
- **PolyBolt**: Settings → Data. Needs Polymarket CLOB API key, secret and passphrase, plus a Chainlink API key (free on request: institutional.polymarket.com/request-chainlink-api-key).
  Creating CLOB credentials requires signing with your Polymarket wallet; see docs.polymarket.com. **Never type a private key or seed phrase into this app.**
- With neither working, Chart A stays empty and research pauses. No exchange price is substituted.

## Gestures
Drag: move. Drag right price scale: stretch price. Drag bottom time scale: stretch time. Pinch sideways / up-down: zoom time / price. Long press: crosshair. Double tap: reset. Live: return to now. Drag the bar between charts to resize.
Drawing: pick a tool, then tap each point (or press-drag-release). Tap a drawing to select it; drag it or its anchor dots.

## How the research decides
- Every 2 s, for UP and DOWN of the 5 m and 15 m markets, it records predictions before the outcome exists.
- Paper entry is the ask (walking depth), exit is the bid, after the order delay, with taker fees. A stop can fill worse than its level.
- Two online learners (linear, small neural net) × four target/stop/hold settings.
- It needs 100 market windows of training, then 30 later windows with a positive lower confidence bound before a model is frozen. Only then can it show SCALP NOW, and that model is judged on new data only. Otherwise: NO TRADE.
- Fixed rules (dip recovery, momentum, high probability, Hull reversal/cross over 5/15/30/60 s × 21/55/88) are comparisons, not AI.
- It learns only while the app is open and in front. iPadOS suspends background apps.

## Limitations
- Not tested against Polymarket's live servers, and not tested on an iPad or in Safari. Tests used Chrome with iPad screen size and touch events, and simulated servers.
- The price to beat is captured only if the app is receiving data when the window opens (or if the market publishes it). Otherwise research skips that window; you can type a manual strike.
- Reference history is only what this iPad has recorded plus the feed's short snapshot. Contract history from Polymarket is 1-minute prices, drawn as a grey line, not candles.
- PolyBolt offers a 60 s TWAP only; if a market settles on 30 s, use RTDS or expect no data.
- Paper fills ignore competition for the same orders, so real results would likely be worse.
- The chart engine is custom canvas code, not TradingView's library.
- Recorded ticks are kept 3 days; only the last 24 h are loaded onto the chart.

## Tests
`node --test tests/test_core.js` and `python3 -I tests/test_browser.py` (Playwright + Chrome).
