# Basketball vs tennis: how each app is wired, and what tennis still lacks

> Old report of 17 December 2026, kept for the record. Much of it changed since: how it works today stands in the code, `LOCKED-NOTES.md` and on the Learning page.

Checked 17 Dec 2026 against the basketball repo at commit `725bd74`. Both apps were opened in headless Chromium, and every screen and tracker view was captured.

## 1. How the basketball app is wired

| Screen | How you open it | What is on it |
|---|---|---|
| Lock screen | on load | PIN checked **by the Worker**. Without the PIN no request leaves the phone, and a refused token locks the app again |
| Main page | — | League → Auto-Fetch (Today / Tomorrow fixtures) → Fetch Stats → injuries → "Quality and pace" audit card → Market Lines (SportyBet line snapshot, auto-filled) → Team A / Team B / H2H boxes → Run / Clear / 🗒️ copy inputs → results table |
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

1. **Too many learners doing overlapping jobs.** Autonomous Learning Core, OMEGA, Brain v2, the GOD supervisor, the Evidence Engine with promotion, Edge Lab 1 and 2, competition thresholds and the independent-prediction layer each keep their own state. It is hard to say which one changed a pick. Tennis has one: the forward-test ledger. From it the page learns the model choice and a per-market calibration, and the weekly backtest (tools/backtest.mjs) can change the strength constants.
2. **Reference prices.** OMEGA counts units at a fixed 1.909 (`DEFAULT_ODDS`), and the evidence engine falls back to 1.909 when a real price is missing (labelled there). Win/loss counted against an assumed price is not real profit. Tennis counts money only at the price actually recorded with the pick.
3. **CLV is switched off.** The report's own card says automatic closing-line capture is disabled. Closing-line value is the quickest honest check of whether picks beat the market, so tennis now records it.
4. **357 "AUDIT-LOCKED … do NOT flag" notes** tell reviewers and AI models to skip code. That hides problems instead of fixing them.
5. **Size.** One 4.6 MB page with 53 script blocks and 41 different storage keys. Old keys need regular purges (the debug log shows 8 "zombie" tracker keys removed on load).
6. **The engine is tuned to SportyBet in places:** Reverse Intelligence and booking codes. Tennis takes its lines from SportyBet again (one snapshot page at a time, at least 10 minutes apart, see `docs/SPORTYBET-LINES.md`), so booking codes carry over; Reverse Intelligence does not yet.

## 3. Tennis against basketball, feature by feature

| Feature | Basketball | Tennis before today | Tennis now |
|---|---|---|---|
| Lines and prices | Cloudbet | SportyBet | **SportyBet line snapshot**, rebuilt by the worker one page at a time, at least 10 min apart, through one rate gate (deploy blocked by the Cloudflare token) |
| Markets | full game, halves, quarters, team totals | 4 | **7** |
| Engine Report record and tables | yes | yes, but "Win rate NaN", a fixed "break-even at 1.85", text about GOD gates, edge buckets in games | **Fixed**: dashes for missing values, edge buckets as model % minus fair %, wording for v2 |
| Profit / ROI at real prices | partly (reference prices) | no | **Yes**: by market, grade and expected value |
| Closing-line value | card shown, capture switched off | no | **Yes**: the last snapshot price in the 30 minutes before the start, for the same line |
| Calibration table | health page (Brier only) | Brier only | **Yes**: a predicted % against an actual % table, for tracked picks and for every prediction |
| Learning page with "At a glance" | yes | Tennis GOD page describing gates that no longer exist | **New v2 Learning page**: at-a-glance tiles, model vs bookmaker by market, history-window comparison, settings in use, calibration, ledger export, settle-now |
| Engine Health | yes | yes, with raw JSON and a GOD section | **Fixed**: readable text, Prediction Ledger section |
| Error page Copy all / Clear log | yes | no | **Added** |
| 429 cool-down for the Workers | yes | no | **Added** (15 s doubling to 180 s, shared by every worker call) |
| Auto Parlay min grade C | yes | B / A only | **Added C** (EV 2–4%); B stays the default |
| Build id on picks | current | "tn-engine-v1.1-basketball-learning" | `tn-engine-v2.1.0-sportybet-20261217` |
| All / My picks / Auto filter | yes | no | **Added**: ALL / MY PICKS / AUTO buttons on Tracked Picks, AUTO badge on rows |
| Whole-slate shadow run + auto picks | GitHub Actions + R2 | no | **Added**: `tools/shadow-run.js` + `shadow-run.yml` (hourly: each run starts the next one, and the hourly schedule restarts the chain if it breaks) |
| 24/7 server settler | Worker cron | the old worker is gone (error 1042) | **Added**: worker cron every 5 min harvests finals and every 10 min settles picks and the ledger from them |
| PIN checked by the server | yes | no | **Added**: `TN_ENGINE_PIN` secret; writes need the token; the page shows a PIN gate only when it is set |
| Home-screen app (manifest + service worker) | yes | no | **Added**: `manifest.webmanifest`, `sw.js` (page shell only, network first), icons |
| Live bet page | yes | no | not planned: the tennis model is prematch only |
| Reverse Intelligence (SportyBet codes) | yes | no | not yet |
| Injuries / pace audit | yes | — | not relevant. Fatigue is now the learner candidate "k10" (`engine/tn-app-v2.js` line 222); retirements are still a feature in `tn-engine.js`, not connected |
| Data backend (fixtures, live, results, history, ratings, picks) | worker | old `tennis-engine` worker, now gone | **Rebuilt** in `thebetceo-tennis` (`worker/backend.js`), same routes and shapes |
| Elo | — | no | **Added**: the pool Elo (fitted hourly on 365 days of Sportradar finals) is the learner candidate "e10", with the surface ("u10") and fatigue ("k10") variants; it prices matches only when the learner picks it |

## 4. What is still missing, most useful first

1. **A valid Cloudflare token**, so the worker deploys. Every item above that runs on the worker (backend, cron, PIN, SportyBet snapshot, booking) is built and tested but not live until then. The deploy workflow now checks the token first and says exactly what is wrong with it.
2. **Check `/tn/health` and `/sporty/snapshot` after the deploy**: the snapshot age, match count and the dropped ITF/doubles counts should all look right.
3. **Point the page at the new worker**: once the new Cloudflare account deploys, `TN_WORKER_URL` in `index.html` changes to the URL the deploy prints.
4. **Bulk history**: the worker stores Sportradar finals as matches end. It does not backfill older days. Ratings, category stats and Elo fill as that store grows; category stats are only published once a category has 150 matches.
5. **Booking codes** (`/sporty/book`) now go through the tennis worker's rate gate only; they are live once the worker deploys.

## 4b. UI pass against the basketball page (screen by screen)

| Screen | Basketball | Tennis now |
|---|---|---|
| Page layout | every section inside one wrapper, 10 px side margins | same (a stray closing tag after the market grid had pushed Player A/B and H2H out of the wrapper, edge to edge) |
| League dropdown | search box, A–Z index, country groups | same picker; lists only leagues with matches on the chosen day (from the line snapshot, no extra SportyBet requests) |
| Auto-Fetch heading | "Lines: … — Stats: …" | "Lines: SportyBet line snapshot — Stats: tennis worker match history …" |
| Market Lines | two-column grid, label above each box | two-column grid, label above the line box, both prices under it; handicap boxes open the full keyboard for the minus sign |
| Team / Player boxes | "Team A - Overall", each label with "n/10 VERIFIED / INCOMPLETE" | "Player A - Overall", same count labels; no extra notes |
| H2H TEST | label + count per box, no checkbox | same; H2H count reads "n/5 USED" from 3 meetings, "needs 3+" below |
| Tracked Picks | All / My picks / Auto rounded pills, AUTO badge, battery hidden below 10 results | same |
| Header buttons | no health button; Engine Health opens from the learning page | same (❤️ removed) |
| Learning page | dark "At a glance", OMEGA hero, four coloured tiles with ℹ️, collapsible dark sections | same design and colours, tennis forward-test content; 📋 copies the whole page |

## 5. How this was checked

- `tests/backend.test.mjs` (162 checks): score validation, market actuals and grading, category stats, ratings, every rebuilt route against mocked SportyBet/R2, rate-limit fallback, cron settlement, PIN lock.
- `tests/page.test.js` (90 checks, all passing after the UI pass; 42 before the SportyBet snapshot work) loads the real page. The new checks cover: the pick fields saved for money and closing-line value; capture of a closing price from a mocked Cloudbet quote; profit and ROI at the real price; the new report, Learning and Health pages showing no retired text; the old learner no longer installed; grade C; Copy all errors; and the 429 pause.
- Engine tests 186/186 and worker tests 54/54 still pass.
