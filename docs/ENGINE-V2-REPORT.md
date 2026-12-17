# Tennis engine v2: what changed, what was tested, what is still open

Date: 17 Dec 2026. Branding, layout, fixtures, history fetch, tracker and Auto Parlay are unchanged. The calculations and the source of the bookmaker lines changed.

## 1. What the old engine got wrong, and what replaces it

| Old behaviour | Problem | v2 |
|---|---|---|
| Tiebreak win chance = 0.5 + (pA − pB) × 0.6 | A guess, not tennis scoring. Example: holds 0.80 / 0.75 gave 0.530; the exact value is 0.5425 | Exact point-by-point tiebreak with the real service order (1 point, then 2 each) |
| Sets and match built from per-set totals | Who serves first in the next set was not carried over | One exact recursion over every reachable score. The server carries across sets, and the first server is weighted 50/50 when unknown |
| 4 markets (total games, total sets, Player A games, Player B games) | No winner or handicap markets, no first-set markets | 10 markets from one final-score distribution: match winner, total games, game handicap, Player A games, Player B games, set handicap, total sets, first-set winner, first-set total games, first-set handicap |
| Missing price replaced by 1.87 | Edges and EV built on a made-up price | No price = projection only. An edge needs both sides' prices; the margin is removed from that pair |
| Push lines compared to an unconditional probability | Integer lines looked weaker or stronger than they were | The model is compared to the bookmaker on the no-push basis. EV uses the push-adjusted formula |
| Basketball rules: UNDER surcharge, mismatch multiplier, 7/10 form + H2H veto, fixed 0.6 probability shrink | Rules copied from basketball, never tested on tennis | Removed. A pick is decided only by edge, EV and confidence |
| Categories under 100 matches ("tier X") blocked | Whole leagues could never be predicted | Thin categories are shrunk toward their gender pool (weight n / (n + 300)) and flagged low confidence |
| Format: one tiebreak-in-every-set model plus a match-tiebreak rate | Grand Slam 10-point final-set rule missing | Formats: best of 3 / best of 5, with final set 7-point tiebreak, 10-point tiebreak, match tiebreak or advantage. Slams use the 10-point rule; ITF qualifying uses the match tiebreak; otherwise the category's match-tiebreak rate weights the formats |
| TennisGOD learner changed probabilities and edge thresholds | Untested adjustments | No influence on predictions. A new ledger records every prediction (all 4 history windows) and grades it after the final |
| One history window (last 10) | No way to tell whether 5, 15 or 20 is better | Last 5/10/15/20 are all computed and logged. The ledger switches to the window with the lowest out-of-sample log loss once each window has 200 settled predictions; until then, last 10 |
| Lines from SportyBet | The user wanted Cloudbet | Lines and prices come from Cloudbet through the new worker. Each market shows its source and quote time; a typed change becomes "Manual" with its own time |

## 2. Files

- `engine/tn-engine.js`: the model (scoring, markets, pricing, grading, strength tools, calibration). Runs in Node and in the page.
- `engine/tn-app-v2.js`: connects the model to the page (inputs, run, results table, Cloudbet fetch, settlement, ledger).
- `tools/build.js`: copies both files into `index.html`. `node tools/build.js --check` fails if the page is out of date.
- `worker/`: the Cloudflare worker that reads Cloudbet (`thebetceo-tennis`, a new name so the old `tennis-engine` worker is never overwritten).
- `legacy/index-v1.html`: the untouched original page.
- `.github/workflows/deploy-tennis-worker.yml` deploys the worker. `.github/workflows/tests.yml` runs all tests.

## 3. Tests

| Suite | Result | What it covers |
|---|---|---|
| `node tests/engine.test.js` | 173 passed, 0 failed | Game, tiebreak, set and match probabilities against brute-force recursion and simulation. Every format. Symmetry when players swap. Every distribution sums to 1. All 10 markets, including pushes and handicap signs. No-vig and EV. Grading, including the match-tiebreak game count. Elo rules. Shrinkage. Missing statistics stay missing (never zero). Calibration to real category averages |
| `node tests/worker.test.mjs` | 54 passed, 0 failed | Cloudbet market mapping, set-scoped markets never mistaken for match markets, re-orientation when Cloudbet lists the players the other way round, name matching, doubles excluded, every route with mocked Cloudbet replies, missing-key reply |
| `node tests/page.test.js` | 24 passed, 0 failed | Headless Chromium loads `index.html` with no page errors. It fetches lines from a mocked worker reply, runs all 10 markets and checks that no default price appears. It checks that unverified Cloudbet markets make no picks, that a typed line and price can make a pick, and that the pick is tracked and settled from a final score (including a match-tiebreak decider). It also checks the window learner on a synthetic ledger |

Speed (this machine): one best-of-3 match with strength uncertainty takes about 6 ms, best of 5 about 30 ms, advantage final set about 56 ms. A full run, with all 10 markets and all 4 windows, takes 250–280 ms. That includes the one-time category calibration, about 330 ms, which is then cached.

## 4. Not verified, or not done yet

1. **The Cloudbet worker has not been deployed or tested against a real Cloudbet reply.** No API key was available here. Every test used mocked replies built from Cloudbet's published format.
2. **The Cloudbet tennis market keys are unverified.** Markets are recognised by structure. Until a real key is confirmed and added to `VERIFIED_KEYS` in `worker/cloudbet-map.js`, Cloudbet lines show projections and edges but **never make a pick**. After the first deploy, open `/tn-cb/keys` to see the real keys.
3. **Strength is still the old route:** game share (last N) or the old worker's opponent-adjusted ratings, plus H2H. The Elo pools (men and women apart), the serve/return model, the form/fatigue/layoff/age features and the logistic blend are built and tested in `tn-engine.js`, but not connected. They need several years of match-by-match history, and that data source has not been chosen.
4. **No backtest has been run,** for the same reason. All pick thresholds are starting values: edge ≥ 3 points, EV ≥ 2%, match-day variation 0.35, low confidence under 10 matches, category prior 300. They should be set by backtest or by the forward ledger.
5. **Retirements on winner/handicap markets are voided locally.** Cloudbet's own retirement rule has not been checked.
6. **Surface is not in the model yet.** The history fetch already restricts to the same tour category and format, and to the same surface where it is known.
7. **The "ITF" category mixes men and women** in the current 30-day category table. The page splits it only when the table carries "ITF M" and "ITF W" rows.
8. **Auto Parlay "Book on SportyBet" no longer receives selections,** because lines are no longer SportyBet's. The line/odds change check now reads Cloudbet.
9. **Old feeds:** `tennis-engine` returned Cloudflare error 1042 and `thebetceo-engine` returned 1027 (daily request limit). Sportradar refused this server (403). Fixtures, history and results still depend on those feeds.

## 5. Needed from you

- Repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDBET_API_KEY`. The deploy workflow then publishes the worker and stores the key.
- Check the Cloudflare account: why `tennis-engine` gives 1042, and the 1027 request limit.
- A decision on the multi-year history source for Elo and the backtest.
