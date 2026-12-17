# Tennis calculation engine audit — fixes (17 Dec 2026)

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
