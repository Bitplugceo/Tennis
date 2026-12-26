# Tennis calculation engine audit — fixes (17 Dec 2026)

> Old report of 17 December 2026, kept for the record. Much of it changed since: how it works today stands in the code, `LOCKED-NOTES.md` and on the Learning page.

| # | Issue | Fix | Where |
|---|---|---|---|
| 1 | Game-share log-odds used as the hold-logit gap (favourites under-rated) | exact conversion `TNEngine.gapForShareLogit`, standard error by the local slope; `k1` / `opp` removed | engine/tn-engine.js, engine/tn-app-v2.js `tnV2Strength` |
| 2 | Opponent-adjusted ratings never reached the model (1–2 matches per player) | the hourly run keeps a 365-day Sportradar pool, fits ratings + Elo in Node, the worker serves them from 32 shards | tools/pool-fit.mjs, tools/shadow-run.js, worker `/tn/pool`, `/tn/ratings` |
| 3 | Category baselines frozen at the October snapshot | category stats (last 60 days) from the same pool; `/tn/cats` serves them | same |
| 4 | 7–9 eligible matches gave NO PLAY everywhere | `lowConfMatches: 7` (the page's own 7/10 rule) | engine/tn-app-v2.js |
| 5 | No chronological backtest | tools/backtest.mjs (train / last-30-day hold-out, grid over tau, n0, h2hK), weekly workflow, docs/BACKTEST.md; reports only | tools/backtest.mjs, .github/workflows/backtest.yml |
| 6 | Surface / indoor unused | candidate `f10` (other surface counts 0.5), learner-tested | engine/tn-app-v2.js `tnV2Candidates` |
| 7 | No recency weighting | candidate `r10` (half-life 90 days), learner-tested | same |
| 8 | Uncertainty nodes cut at ±2σ (0.926 of the spread) | exact 9-point Gauss–Hermite rule | engine/tn-engine.js |
| 9 | Learner switched on any lower log loss | switch only with ≥ 200 paired predictions and a gain above twice its standard error | engine/tn-app-v2.js `tnV2Paired` |
| 10 | Advantage-set state key collided above 128 games | key `a * 256 + b` | engine/tn-engine.js |

Measured after the fixes (dry run, 9 of tomorrow's matches, nothing saved): the model still leans to the underdog
handicap (18 of 19). Cause found: with the pool only one run old, the players' strength gaps are small (most last-10
game shares are 52–55 %, opponent-adjusted ratings still heavily shrunk), so the model sees near-even matches where the
bookmaker sees clear favourites. The pool grows by thousands of matches a day; the lean must be re-measured once most
players have 20+ rated matches.

## Accuracy upgrades (18 Dec 2026)

All six are measured before they can move a prediction. None adds a SportyBet request. None adds a page request: the new data comes back with the existing `/tn/ratings` answer.

| # | Upgrade | Where | When it prices a match |
|---|---|---|---|
| 1 | Blend `b10`: every strength model mixed into one scoreline distribution. Weights are learned by exponentiated gradient on settled predictions and shrunk toward equal weights by n / (n + 200). | `tnV2BlendWeights`, `tnV2RunEngine` | Once it beats the default in the learner's forward test (200 paired settled predictions, gain > 2 SE). |
| 2 | Per-market calibration `sigm(a + b·logit p)` of the model in use. Fitted on the first 70% of settled predictions, tested on the last 30%, then refitted on all of them. | `tnV2Calibration`, `tnV2ApplyCalib` | 200+ settled predictions of that market and a held-out gain > 2 SE. The ledger keeps the raw model. |
| 3 | Surface Elo `u10`: half the overall pool Elo, half the Elo on the match's surface (hard / clay / grass from the Sportradar court). | `tools/pool-fit.mjs` (`eloS`), worker rating shards, `tnV2SurfaceEloModel` | Learner forward test, as for every candidate. |
| 4 | Fatigue `k10`: pool Elo moved by games in the last 7 days and matches in the last 3 days. Coefficients come from a logistic fit with an Elo offset on the pool. | `fitFatigue`, `tnV2FatigueModel` | A coefficient needs 300+ pool matches and \|b\| > 2 SE, and then the learner forward test. |
| 5 | The weekly backtest applies its constants (tau, n0, h2hK). | `tools/backtest.mjs`, `POST /tn/pool?part=params`, `tnV2P` | 100+ held-out matches and a paired held-out gain > 2 SE. |
| 6 | Underdog check: share of handicap picks on the underdog, their results, and model vs bookmaker log loss on the handicap lines. | Learning page, `tnV2UnderdogLean` | Report only. |

### First readings on 18 Dec (real data)

**Pool:** 1,405 matches, 779 players with a surface Elo.

**Fatigue:** only 32 matches are usable so far. The games coefficient is -0.23 ± 0.11, which is not used (300 needed).

**Backtest:** 70 matches scored, 16 held out (100 needed), so the constants stay as they are.

**Ledger:**
- 41 handicap picks, 28 of them on the underdog.
- Underdog picks settled: 10 won, 10 lost.
- On handicap lines the model gives the underdog 61% on average; the bookmaker's fair price gives 51%.
- Over 12 settled priced matches the model's log loss is worse than the bookmaker's. That is too few matches to change anything safely; calibration (upgrade 2) is the measured fix once 200 predictions exist.
