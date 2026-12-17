# Tennis engine: Cloudflare free-plan budget (measured 17 Dec 2026)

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
| Hourly whole-slate run | ~14 fixed + 4 per match, at most 40 matches a run | 24 × 175 = **4,200** (hard ceiling) |
| One open page, a picked match live | ~195 an hour (live scores every 28 s) | 4,700 if left open all day |
| One open page, nothing live | ~70 an hour (live check every 90 s) | 1,700 |
| Hidden page / closed app | 0 | 0 |
| Predicting a match by hand | ~5 (1 with fast predict) | 100 matches = 500 |
| Booking on SportyBet | 1–2 | small |

Measured background before anyone used the page: 36–39 requests an hour.

**Worst realistic day:** 288 + 4,200 + three devices open all day with live matches (3 × 4,700) + 100 predictions
≈ **19,000 of 100,000**. Even ten devices open all day stay under 52,000.

Guard: before each hourly run the job reads the account's real count for the day from Cloudflare analytics and skips
the run once 50,000 is reached, so the automatic work can never be what pushes the day over.

## Durable Objects

Only the SportyBet gate: about 15–30 an hour (5-minute job + snapshot pages + bookings) ≈ 720 a day of 100,000.

## R2 (the monthly limits)

Measured hours: Class A 8–83 an hour, Class B 54–293 an hour, including test runs.
- Class A worst case: 83 × 24 × 31 ≈ 62,000 a month of 1,000,000 (6 %).
- Class B worst case: 300 × 24 × 31 ≈ 223,000 a month of 10,000,000 (2 %).
- Storage: 0.5 MB in 41 files. It cannot keep growing: picks 120 days, ledger 180 days, finished-match files 130 days,
  inactive players 1 year, fast-predict stats until kickoff.
