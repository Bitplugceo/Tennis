# Tennis engine: Cloudflare free-plan budget (measured 17 Dec 2026, worked out again 26 Dec 2026)

The tennis engine has its own Cloudflare account, so its limits are not shared with basketball.
Real usage is read from Cloudflare's own analytics: run the **Cloudflare usage (tennis account)** workflow
(`.github/workflows/cf-usage.yml`, read-only).

## Free-plan limits that apply

| Resource | Free limit | Resets |
|---|---|---|
| Worker requests | 100,000 | every day, 00:00 UTC |
| Durable Object requests (SportyBet gate) | 100,000 | every day |
| R2 Class A operations (writes, lists) | 1,000,000 | every month |
| R2 Class B operations (reads) | 10,000,000 | every month |
| R2 storage | 10 GB | — |

## Where the worker requests come from (measured)

| Source | Cost | Worst case per day |
|---|---|---|
| Worker's own 5-minute job (snapshot, finals, settling) | 12 an hour | 288 |
| Hourly whole-slate run | ~14 fixed + 5 per match (incl. serve stats) + 3 for the ratings pool, at most 120 matches a run | 24 × (17 + 120 × 5) = **14,808** (ceiling; only matches whose prediction is missing, old or on a moved line are run) |
| One open page with tracked picks near or in play | ~300 an hour (live scores and settling every 28 s, as before; owner order 17 Dec 2026) | 7,200 if left open all day |
| Closed app | 0 | 0 |
| Predicting a match by hand | ~5 (1 with fast predict) | 100 matches = 500 |
| Booking on SportyBet | 1–2 | small |

Measured background before anyone used the page: 36–39 requests an hour.

**Worst day:** 288 + 14,808 + three devices open all day with live matches (3 × 7,200) + 100 predictions
≈ **37,200 of 100,000**. Ten devices open all day ≈ 87,600: that is close to the guard below. The aim for every engine is to stay under 60,000 a day.

Guard: before each hourly run the job reads the account's real count for the day from Cloudflare analytics and skips
the run once 90,000 is reached (owner order 18 Dec 2026: 90,000 for background work, 10,000 always kept for using the app), so the automatic work is not what pushes the day over while the count can be read. If it cannot be read (no Cloudflare token,
an analytics error, or the check itself failing), the run goes ahead without the guard.

## Durable Objects

Only the SportyBet gate: about 15–30 an hour (5-minute job + snapshot pages + bookings) ≈ 720 a day of 100,000.

## R2 (the monthly limits)

Measured hours: Class A 8–83 an hour, Class B 54–293 an hour, including test runs.
- Class A worst case: 83 × 24 × 31 ≈ 62,000 a month of 1,000,000 (6 %).
- Class B worst case: 300 × 24 × 31 ≈ 223,000 a month of 10,000,000 (2 %).
- Storage: 0.5 MB in 41 files when measured. Picks go after 120 days, the ledger after 365 days on the worker (180 on a device), finished-match files
  and served match statistics after 730 days, inactive players after a year. The archive of the past seasons (`tools/season-store.mjs`) is never
  thrown away and grows by about one season a year, far below 10 GB.
