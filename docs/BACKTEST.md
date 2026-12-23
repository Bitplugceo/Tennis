# Tennis strength backtest

> Old report, kept for the record. Since 23 Dec 2026 the past matches are played again every day by `tools/backtest-job.mjs`; its numbers stand on the Learning page.

Generated 2026-12-21T11:12:32.392Z by tools/backtest.mjs from the Sportradar pool (player form and H2H use only earlier matches; category centres use only matches before the held-out 30 days).

Matches scored: 93 (training 56, held-out last 30 days 37).
Score: mean negative log-likelihood of total games, game margin, first-set score and winner (lower is better).
Not modelled: the page's optional surface and recency weighting (engine/tn-app-v2.js tnV2Strength).

| Setting | tau | n0 | h2hK | training | held-out |
|---|---|---|---|---|---|
| current | 0.35 | 4 | 8 | 9.5856 | 8.5405 |
| best on training | 0.65 | 8 | 4 | 9.3118 | 8.7587 |

**Verdict:** keep the current constants: only 37 held-out matches (needs 100)
