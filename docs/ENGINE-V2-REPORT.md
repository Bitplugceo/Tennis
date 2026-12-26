# Tennis engine v2: what changed, what was tested, what is still open

> Old report of 17 December 2026, kept for the record. Much of it changed since: how it works today stands in the code, `LOCKED-NOTES.md` and on the Learning page.

Date: 17 Dec 2026. Branding, layout, fixtures, history fetch, tracker and Auto Parlay are unchanged. The calculations and the source of the bookmaker lines changed.

## 1. What the old engine got wrong, and what replaces it

| Old behaviour | Problem | v2 |
|---|---|---|
| Tiebreak win chance = 0.5 + (pA − pB) × 0.6 | A guess, not tennis scoring. Example: holds 0.80 / 0.75 gave 0.530; the exact value is 0.5425 | Exact point-by-point tiebreak with the real service order (1 point, then 2 each) |
| Sets and match built from per-set totals | Who serves first in the next set was not carried over | One exact recursion over every reachable score. The server carries across sets, and the first server is weighted 50/50 when unknown |
| 4 markets (total games, total sets, Player A games, Player B games) | No winner or handicap markets, no first-set markets | 7 markets from one final-score distribution: total games, game handicap, Player A games, Player B games, set handicap, first-set total games, first-set handicap |
| Missing price replaced by 1.87 | Edges and EV built on a made-up price | No price = projection only. An edge needs both sides' prices; the margin is removed from that pair |
| Push lines compared to an unconditional probability | Integer lines looked weaker or stronger than they were | The model is compared to the bookmaker on the no-push basis. EV uses the push-adjusted formula |
| Basketball rules: UNDER surcharge, mismatch multiplier, 7/10 form + H2H veto, fixed 0.6 probability shrink | Rules copied from basketball, never tested on tennis | Removed. A pick is decided only by edge, EV and confidence |
| Categories under 100 matches ("tier X") blocked | Whole leagues could never be predicted | Thin categories are shrunk toward their gender pool (weight n / (n + 300)) and flagged low confidence |
| Format: one tiebreak-in-every-set model plus a match-tiebreak rate | Grand Slam 10-point final-set rule missing | Formats: best of 3 / best of 5, with final set 7-point tiebreak, 10-point tiebreak, match tiebreak or advantage. Slams use the 10-point rule; ITF qualifying uses the match tiebreak; otherwise the category's match-tiebreak rate weights the formats |
| TennisGOD learner changed probabilities and edge thresholds | Untested adjustments | The old learner is retired. A new ledger records every prediction (the last-10 default and every candidate strength model) and grades it after the final. Predictions change only through tested steps: the strength-model switch (tnV2PickWindow), per-market calibration (tnV2Calibration) and the weekly backtest constants |
| One history window (last 10) | No way to tell whether another strength model is better | The ledger logs the last-10 default and every candidate: serve & return, hold rate, pool Elo, surface Elo, fatigue, blend, surface weight and recency (engine/tn-app-v2.js lines 214-224). The learner uses a candidate only when it beats the default on the same settled rows by more than its significance bar, with at least 200 settled rows (tnV2PickWindow); until then, last 10 |
| One SportyBet request per match, from the page | 100 predictions = 100+ requests; rate limits | Lines come from one SportyBet line snapshot the worker rebuilds one list page at a time, at least 10 minutes apart (all 7 markets, whole slate). Predicting sends no SportyBet request; booking sends one. Each market shows its source and snapshot time; a typed change becomes "Manual". See `docs/SPORTYBET-LINES.md` |
| ITF, doubles and Simulated Reality offered | ITF feed mostly winner-only; doubles and simulations are not modelled | Removed everywhere: dropdowns, fixtures, stored finals, history, ratings. Leagues are listed only when they have a match on the selected day |

## 2. Files

- `engine/tn-engine.js`: the model (scoring, markets, pricing, grading, strength tools, calibration). Runs in Node and in the page.
- `engine/tn-app-v2.js`: connects the model to the page (inputs, run, results table, SportyBet lines from the snapshot, settlement, ledger). The Cloudbet reader is kept as an unwired backup.
- `tools/build.js`: copies both files into `index.html`. `node tools/build.js --check` fails if the page is out of date.
- `worker/`: the Cloudflare worker `thebetceo-tennis`. `sb-lines.js` maps SportyBet markets and decides which leagues are allowed; `gate.js` is the single door to SportyBet (Durable Object `SbGate`); `sporty.js` builds the line snapshot and books. `cloudbet-map.js` + `tennis-worker.js` still serve the Cloudbet routes. `backend.js`, `sporty.js`, `results.js` and `store.js` rebuild what the old, deleted `tennis-engine` worker served: SportyBet fixtures, live scores and results, a Sportradar pass-through, stored finals in R2 (`thebetceo-tennis`, keys under `tennis/v2/`), player history, ratings, Elo, category stats, picks and ledger sync, a PIN gate, and a cron every 5 minutes (a snapshot page when the gate allows one; finals harvested every run; settlement every 10 min; no backfill; ratings every 2 h).
- `tools/shadow-run.js` + `.github/workflows/shadow-run.yml`: the whole-slate run (headless page, every hour, AUTO picks).
- `manifest.webmanifest`, `sw.js`, `icons/`: home-screen install.
- The original v1 page (`legacy/index-v1.html`) was removed from the published tree: it shared every storage key with the live app. It stays in git history.
- `.github/workflows/deploy-tennis-worker.yml` deploys the worker. `.github/workflows/tests.yml` runs all tests.

## 3. Tests

| Suite | Result | What it covers |
|---|---|---|
| `node tests/engine.test.js` | 186 passed, 0 failed | Game, tiebreak, set and match probabilities against brute-force recursion and simulation. Every format. Symmetry when players swap. Every distribution sums to 1. All 7 markets, including pushes and handicap signs; the 4 removed markets are refused. No-vig and EV. Grading, including the match-tiebreak game count. Elo rules. Shrinkage. Missing statistics stay missing (never zero). Calibration to real category averages |
| `node tests/worker.test.mjs` | 54 passed, 0 failed | Cloudbet market mapping, set-scoped markets never mistaken for match markets, re-orientation when Cloudbet lists the players the other way round, name matching, doubles excluded, every route with mocked Cloudbet replies, missing-key reply |
| `node tests/backend.test.mjs` | 162 passed, 0 failed | Final-score validation (illegal sets, mismatched set scores and retirements are never settled), market actuals and grading identical to the page, category stats, ratings ordering, gender pools, name keys. Every route against the real SportyBet list reply and a mocked R2: snapshot built by the cron, ITF and doubles dropped, **400 app reads (100 predictions + scans) send 0 SportyBet requests**, results from stored finals, live polled 20 times with no new request, booking (payload, refusals, PIN, rate-limit pause), the cron skipping SportyBet while paused, history by name in either order or by competitor id, cron cadence |
| `node tests/sb-lines.test.mjs` | 86 passed, 0 failed | Every market of the real 24-market event reply mapped with the right line, sign, prices and outcome ids; set-2 and other markets ignored; wrong labels, suspended markets and inactive outcomes refused; main-line fallback; league rules; snapshot from the real list reply; packed form lossless. The gate: reads one at a time at least 10 min apart, bookings 10 s apart, reuse, busy, pause on 19411 and on CloudFront 403 with doubling up to 4 h, reset, daily ceiling, booking never answered from memory, pause survives a restart |
| `node tests/page.test.js` | 90 passed, 0 failed | Headless Chromium loads `index.html` with no page errors. League dropdown lists only the day's leagues with exact SportyBet names (no ITF even if the file carried one); fixtures per day; all 7 SportyBet markets filled from a snapshot built from the real reply; every pick carries its exact SportyBet selection; a typed line is never booked as SportyBet's. Auto Parlay: league list with counts from the snapshot, booking check (gone line skipped with the new main line, moved price booked and reported, negative handicap kept, winner market with empty specifier accepted), one booking POST with the PIN token, no direct call to SportyBet or another worker. Plus settlement, closing price, window learner, worker rows, filters, ledger sync, PIN gate |

Speed (this machine): one best-of-3 match with strength uncertainty takes about 6 ms, best of 5 about 30 ms, advantage final set about 56 ms. A full run, with all 7 markets and all 4 windows, takes 250–280 ms. That includes the one-time category calibration, about 330 ms, which is then cached.

## 4. Not verified, or not done yet

0. **SportyBet lines replace Cloudbet** (your decision). The SportyBet mapping is checked on the real replies you pasted; this server is blocked by SportyBet (CloudFront 403), so the first live check is `/tn/health` and `/sporty/snapshot` after deploy. Details: `docs/SPORTYBET-LINES.md`.
1. **The worker has not been deployed yet.** The deploy failed with "Invalid access token [code: 9109]": the `CLOUDFLARE_API_TOKEN` repo secret is not a valid Cloudflare API token. Nothing on the worker (Cloudbet lines, backend, cron) has run against a real reply yet; every test used mocked replies. SportyBet's upcoming and results endpoints were tested from here against real replies on 17 Dec; `pcLiveEvents` returns 404, so live scores come from the results list.
2. **Cloudbet is no longer the line source.** Its routes stay on the worker as a backup; its market keys are still unverified.
3. **Strength by default is still the old route:** game share (last 10) or the opponent-adjusted ratings (the Sportradar pool first, the worker's stored finals second), plus H2H. The serve & return model, the pool Elo (men and women apart), surface Elo, fatigue and a learned blend are connected as learner candidates (`engine/tn-app-v2.js` lines 214-224); one of them prices matches only when the learner picks it (line 344). The form, layoff and age features in `tn-engine.js` are still not connected.
4. **Pick thresholds are starting values:** edge ≥ 3 points, EV ≥ 2%, low confidence under 7 matches, category prior 300. The weekly backtest (`tools/backtest.mjs`, `.github/workflows/backtest.yml`) tunes only the match-day variation tau (start 0.35), n0 and h2hK; no report from it is in the repository yet.
5. **Retirements on winner/handicap markets are voided locally.** Cloudbet's own retirement rule has not been checked.
6. **Surface is not in the default model.** It enters through two learner candidates: "f10" (a match on another surface counts half) and "u10" (overall plus surface Elo). The history fetch already restricts to the same tour category and format, and to the same surface where it is known.
7. **ITF is removed** (your decision), so the ITF category rows are no longer used for leagues or the gender pools.
8. **Auto Parlay "Book on SportyBet" works again** from the snapshot selections. A line older than the snapshot can still be booked; moved prices are listed after booking for you to check.
9. **Old feeds:** `tennis-engine` returns Cloudflare error 1042 on every route (the worker is gone); the page now points at `thebetceo-tennis` instead. The page no longer uses `thebetceo-engine` (the basketball worker) for anything. Sportradar refused this server (403); the page still falls back to it directly for stats.
10. **History starts small.** The worker stores finals from its first run. It does not backfill older days. Ratings need 5 matches per player before the page uses them; category stats are published only at 150 matches per category, so the built-in table is used until then.
11. **Cloudflare plan limits.** If the account is on the free plan (10 ms CPU per run), the 2-hourly ratings rebuild may hit the limit once the store holds months of finals. `/tn/health` shows the last cron log, including any error.

## 5. Needed from you

The tennis engine now has its own Cloudflare account (nothing of the tennis worker ever ran on the basketball account: every deploy there stopped at the token check, so there is no tennis data to move).

1. In the tennis Cloudflare account: open **Workers & Pages** once and choose a `workers.dev` subdomain; open **R2 Object Storage** once and enable it (free tier).
2. Create an API token in that account: My Profile > API Tokens > Create Token > **Edit Cloudflare Workers** template > Account Resources: the tennis account > Zone Resources: All zones > Create. Copy only the token.
3. In GitHub (Bitplugceo/TheBetCeo-Tennis > Settings > Secrets and variables > Actions): set `CLOUDFLARE_API_TOKEN` to that token and add `CLOUDFLARE_ACCOUNT_ID` (the 32-character Account ID shown on the Workers & Pages overview). `CLOUDBET_API_KEY` is optional now; `TN_ENGINE_PIN` turns the PIN gate on.
4. Re-run "Deploy tennis worker". It creates the R2 bucket `thebetceo-tennis`, deploys the worker with its Durable Object and cron, and prints the worker address; the page's `TN_WORKER_URL` is then set to that address.

Still open: a decision on the multi-year history source for Elo and the backtest.
