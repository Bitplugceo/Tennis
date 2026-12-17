# Basketball vs tennis: how each app is wired, and what tennis still lacks

Checked 17 Dec 2026 against the basketball repo at commit `725bd74`. Both apps were opened in headless Chromium, and every screen and tracker view was captured.

## 1. How the basketball app is wired

| Screen | How you open it | What is on it |
|---|---|---|
| Lock screen | on load | PIN checked **by the Worker**. Without the PIN no request leaves the phone, and a refused token locks the app again |
| Main page | — | League → Auto-Fetch (Today / Tomorrow fixtures) → Fetch Stats → injuries → "Quality and pace" audit card → Market Lines (Cloudbet, auto-filled) → Team A / Team B / H2H boxes → Run / Clear / 🗒️ copy inputs → results table |
| Tracked Picks (📊) | header | Record strip "live • pending • wins • losses". Filter **All / My picks / Auto**: AUTO picks come from the server's whole-slate run. Then the table Date · League · Match · Market · Line · Pick · Grade · Status |
| Engine Report | tap the tracker title | Overall record, active picks, settled picks this version, out-of-sample check, checkpoint review, measurement lab, grade / edge-bucket / tracker-impact / line-move tables, CLV card (says closing-line capture is **switched off**), market, league and team tables, post-mortem log |
| Learning & Backtest (⚙️) | tracker | **At a glance** tiles (saved, settled, waiting, games, 24/7 settler, paused markets, live learned changes), Evidence Centre (research → promotion), OMEGA brain, then 12 folded boxes, Brain v2 backtester |
| Engine Health | Learning page | Check-engine light, errors, storage, save failures, win-rate drift, calibration, volume, last retraining |
| System logs | double-tap 🚨 | engine, network and tracker logs |
| Debug Brain (🔬) | header | full diagnostic console |
| Error page | ⚠️ | summary + **Copy all errors**, Open debug, **Clear log** |
| Auto Parlay (🎯) | tracker | legs, day, leagues, Predict / Pause / Clear, min grade **C / B / A**, rank (Strongest / Best value / Kickoff), "Hard" strict-qualification switch, split / shuffle, booking codes, **🔴 Live** page, **🧠 Reverse Intelligence** (paste SportyBet booking codes) |
| Background | — | 15-min Worker cron, R2 "brain" storage, whole-slate shadow run and last-10 rebuild on GitHub Actions, server-side evidence job, fast re-predict snapshots, 429 cool-down, IndexedDB copy, home-screen app (manifest + service worker) |

## 2. What is wrong or risky in the basketball app (not copied to tennis)

1. **Too many learners doing overlapping jobs.** Autonomous Learning Core, OMEGA, Brain v2, the GOD supervisor, the Evidence Engine with promotion, Edge Lab 1 and 2, competition thresholds and the independent-prediction layer each keep their own state. It is hard to say which one changed a pick. Tennis has one: the forward-test ledger, and the only thing it can change is the history window.
2. **Reference prices.** OMEGA counts units at a fixed 1.909 (`DEFAULT_ODDS`), and the evidence engine falls back to 1.909 when a real price is missing (labelled there). Win/loss counted against an assumed price is not real profit. Tennis counts money only at the price actually recorded with the pick.
3. **CLV is switched off.** The report's own card says automatic closing-line capture is disabled. Closing-line value is the quickest honest check of whether picks beat the market, so tennis now records it.
4. **357 "AUDIT-LOCKED … do NOT flag" notes** tell reviewers and AI models to skip code. That hides problems instead of fixing them.
5. **Size.** One 4.6 MB page with 53 script blocks and 41 different storage keys. Old keys need regular purges (the debug log shows 8 "zombie" tracker keys removed on load).
6. **The engine is tuned to SportyBet in places:** Reverse Intelligence and booking codes. Tennis now takes its lines from Cloudbet, so those parts do not carry over.

## 3. Tennis against basketball, feature by feature

| Feature | Basketball | Tennis before today | Tennis now |
|---|---|---|---|
| Lines and prices | Cloudbet | SportyBet | **Cloudbet** (new worker, not yet deployed) |
| Markets | full game, halves, quarters, team totals | 4 | **10** |
| Engine Report record and tables | yes | yes, but "Win rate NaN", a fixed "break-even at 1.85", text about GOD gates, edge buckets in games | **Fixed**: dashes for missing values, edge buckets as model % minus fair %, wording for v2 |
| Profit / ROI at real prices | partly (reference prices) | no | **Yes**: by market, grade and expected value |
| Closing-line value | card shown, capture switched off | no | **Yes**: the last Cloudbet quote in the 30 minutes before the start, for the same line |
| Calibration table | health page (Brier only) | Brier only | **Yes**: a predicted % against an actual % table, for tracked picks and for every prediction |
| Learning page with "At a glance" | yes | Tennis GOD page describing gates that no longer exist | **New v2 Learning page**: at-a-glance tiles, model vs bookmaker by market, history-window comparison, settings in use, calibration, ledger export, settle-now |
| Engine Health | yes | yes, with raw JSON and a GOD section | **Fixed**: readable text, Prediction Ledger section |
| Error page Copy all / Clear log | yes | no | **Added** |
| 429 cool-down for the Workers | yes | no | **Added** (15 s doubling to 180 s, shared by every worker call) |
| Auto Parlay min grade C | yes | B / A only | **Added C** (EV 2–4%); B stays the default |
| Build id on picks | current | "tn-engine-v1.1-basketball-learning" | `tn-engine-v2.0.0-cloudbet-20261217` |
| All / My picks / Auto filter | yes | no | not yet: needs the whole-slate server run (below) |
| Whole-slate shadow run + auto picks | GitHub Actions + R2 | no | not yet |
| 24/7 server settler | Worker cron | unknown (old worker code is not in the repo) | not yet: settling needs the app open |
| PIN checked by the server | yes | local lock only | not yet |
| Home-screen app (manifest + service worker) | yes | no | not yet |
| Live bet page | yes | no | not planned: the tennis model is prematch only |
| Reverse Intelligence (SportyBet codes) | yes | no | not planned: lines are Cloudbet now |
| Injuries / pace audit | yes | — | not relevant. The tennis equivalents (retirements, fatigue) are features in `tn-engine.js`, still to be connected |

## 4. What is still missing, most useful first

1. **Deploy the Cloudbet worker and confirm the tennis market names.** Until then, Cloudbet lines cannot make picks.
2. **24/7 server settler and prediction store:** a cron on the tennis worker plus KV or R2 storage, so results settle and the ledger fills while the phone is closed. The tennis ledger currently lives only on the device that made the prediction.
3. **Whole-slate shadow run** (GitHub Actions + headless page, as in basketball). Every upcoming match would be predicted automatically, giving the forward test hundreds of matches a week instead of only the ones tapped by hand. The **All / My picks / Auto** filter comes with it.
4. **Bulk history for Elo, serve/return and backtest** (the data-source decision is still open).
5. **PIN checked by the worker** and **home-screen install**: copy the basketball pattern once the worker is deployed.

## 5. How this was checked

- `tests/page.test.js` (33 checks) loads the real page. The new checks cover: the pick fields saved for money and closing-line value; capture of a closing price from a mocked Cloudbet quote; profit and ROI at the real price; the new report, Learning and Health pages showing no retired text; the old learner no longer installed; grade C; Copy all errors; and the 429 pause.
- Engine tests 173/173 and worker tests 54/54 still pass.
