# SportyBet lines and booking for the tennis engine

> Old report of 17 December 2026, kept for the record. Much of it changed since: how it works today stands in the code, `LOCKED-NOTES.md` and on the Learning page.

Date: 17 Dec 2026. This page covers where the tennis engine gets its lines and how it books them. It also covers how it keeps SportyBet's request count low and steady however many matches you predict.

## The idea in one line

The worker downloads the whole tennis slate from SportyBet **one list page at a time, at least 10 minutes apart** and stores it as one file, the "line snapshot". The whole app reads that file: leagues, fixtures, lines, Auto Parlay and booking checks. Predicting 1 match or 100 matches sends **no** requests to SportyBet. Only "Book" sends one request.

## What goes to SportyBet, and how often

### Why one snapshot page per run (17 Dec 2026, first live runs)

The first live cron run read page 1 (183 matches listed, 18 kept after dropping 68 ITF, 11 doubles and 3 simulated). Page 2, sent 10 s later, got `{"bizCode":19411,"message":"Rate limit exceeded. Please try again later. Constantly refreshing will result in a longer timeout."}`. The next try read page 1 at 16:25 (clean) and page 2 at 16:30, five minutes later: page 2 was refused again. So the cron now sends **one** list request per run and asks for a **250-row page**, which holds the whole non-live slate (183–188 matches listed that day, ITF included) in a single request. If SportyBet serves fewer rows than asked (a page-size cap), page 1 shows the real size and the runs read the pages in turn, one per run, merged into the stored snapshot (`mergeSnapshotPage` in `worker/sb-lines.js`). If SportyBet refuses the 250-row page with an error that is not a rate limit, the next runs use 100-row pages.

At 16:45 the 250-row page was answered with bizCode 19000 "Invalid" (SportyBet accepts at most 100 rows), and the results request sent 30 s later in the same run was refused with 19411. The worker switched itself back to 100-row pages. Taken together (refused: the second request of a run at 10 s and at 30 s, and a page sent 5 min after two answered requests; answered: single requests after 5-15 min of quiet), **each cron run now sends at most one SportyBet request**:

- **a snapshot page** when a page is missing, or the oldest page is older than pages × the gate's spacing (10 min): 1 page → every 10 min, 2 pages → each page every 20 min
- otherwise **nothing**. Since 17 Dec 2026 (evening) the cron no longer reads SportyBet's results list at all.

That is at most 6 SportyBet requests an hour (144 a day). Finals for settlement, history, ratings and Elo come from **Sportradar** (the harvest below). `/tn/health` shows `lastJob`, `listPageSize`, the gate's current spacing and the last refusal SportyBet sent.

### The Sportradar harvest (history without SportyBet)

Every match the snapshot lists goes onto a watch list (`watch.json`: id, start, category, tournament, players). From 1 h after its start the cron asks Sportradar `match_info` for it (at most 15 a run, each match at most every 15 min). An ended or retired match whose sets agree with Sportradar's own result and winner is stored as a final (same file and shape as before), then dropped from the list; matches still unfinished 2 days after their start are dropped. ITF, doubles and simulated matches never get on the list. `/tn/health` → `log.harvest` shows `watching`, `asked`, `finals` and `newFinals`.

How pages are merged when there is more than one:

- the page just read replaces what was stored from that page number; the other pages stay
- a match on two pages (pages shift as matches start) is kept once, newest copy
- matches more than 60 min past their listed start, and pages not refreshed for 90 min, are dropped
- the snapshot's time is the **oldest** page kept, so the age shown in the app is honest; `/tn/health` shows `pages`, `nPages` and the page the next run reads
- one page is read per 10-minute slot, so with 2 pages each page is refreshed every 20 min; with 3 pages, every 30 min

We do not get around SportyBet's limit (no other IPs, hosts or accounts); we read slowly enough to stay under it.

Every SportyBet request goes through one gate (`worker/gate.js`, a Cloudflare Durable Object). The gate:

- has two lanes with separate queues: **reads** (line pages, results, live scores) and **bookings** (your Book presses). A booking never waits behind the line fetching, and a pause in one lane does not stop the other.
- reads: one at a time, **at least 10 minutes apart**. On 17 Dec 2026 every request sent 10 min or more after the previous one was answered (4 of 4), and every refusal came less than 10 min after another request. After a refusal the spacing widens (straight to the 30-min maximum) and narrows by 10% per answered request, never below 10 min. The cron sends nothing while the next free slot is more than ~2 min away. Reads are at most 144 a day; the daily ceiling is 400.

**SportyBet is asked for two things only: line pages (cron) and bookings (your Book presses).** Everything else uses Sportradar match_info (SportyBet's event ids are Sportradar match ids):

- live scores on the tracked picks: `/sporty/live?ids=sr:match:…` (30 s cache)
- settlement in the worker: a stored SportyBet final if there is one, otherwise Sportradar (cross-checked: the sets in the reply must agree with its own result and winner, or the pick stays pending)
- player stats in the page: Sportradar `stats_team_lastx`, as before
- history, ratings and Elo: the stored finals from the Sportradar harvest
- answers a repeat of the same read from memory if it is recent
- pauses the lane (reads or bookings) whose request SportyBet answers "rate limit" (bizCode 19411, HTTP 429, or a 403 "Request blocked" page). The pause is 10 min, then 20, 40, doubling up to 4 h. One clean answer resets it. The pause is stored, so a restart cannot forget it.
- never sends more than 400 requests in a day (DAILY_CAP in worker/gate.js)

| Job | When | Requests |
|---|---|---|
| Line snapshot (all 7 markets in one list request, 100 matches per page) | cron, when due (see above) | 1 per run at most, at least 10 min apart |
| Finals, history, ratings, Elo | Sportradar harvest, every cron run | 0 SportyBet |
| Live scores on tracked picks | Sportradar, 30 s cache | 0 SportyBet |
| Booking | when you press Book | 1 per booking code (own lane, 10 s apart) |

The page, Auto Parlay, the closing-price sweep and the whole-slate shadow run never call SportyBet themselves. The page tests check this: every request to `www.sportybet.com` or to another worker fails the test.

## Leagues

- **Removed:** every ITF event (category or tournament starting with "ITF", and SportyBet's non-Sportradar ITF feed `BET_GENIUS`), every doubles event ("Doubles" in the name, or a "/" in a player name), and Simulated Reality / SRL. The same rule runs in the worker (`leagueBlockReason`) and in the page (`tnLeagueBlock`). A blocked league never reaches the dropdown, the fixtures, the stored finals, history, ratings or Elo.
- **Everything else is welcome:** ATP, WTA, Challenger, WTA 125K, UTR, Davis Cup, Billie Jean King Cup, exhibitions and any new league SportyBet adds.
- The **league dropdown** and the **Auto Parlay league list** show only leagues with at least one match that has not started on the selected day. Switching Today/Tomorrow rebuilds both. Auto Parlay shows the number of matches per league.

## Matching the right match, the right names

- The fixture and its lines come from the **same SportyBet event** in the same snapshot, by SportyBet event id (`sr:match:…`). Names are never used to find lines, so a re-spelt name cannot attach the wrong lines.
- League and player names are shown **exactly as SportyBet writes them**.
- Player history uses the SportyBet/Sportradar **competitor id** first. Then it uses an order-insensitive name key, so "Djokovic, Novak" and "Novak Djokovic" are the same player. Ratings use the same rule.

## Markets (checked against a real 24-market SportyBet reply)

| Engine market | SportyBet market | Notes |
|---|---|---|
| (removed) Match winner | 186 | still in the request so its shape stays the one checked; dropped when mapped |
| Total games | 189 `total=X` | 12 Over / 13 Under |
| Game handicap | 187 `hcp=X` | X is Player A's line ("Home (+3.5)") |
| Player A games | 190 `total=X` | |
| Player B games | 191 `total=X` | |
| Set handicap | 188 `hcp=X` | negative lines kept with their sign |
| (removed) First-set winner | 202 | dropped when mapped |
| First-set total | 204 `setnr=1\|total=X` | |
| First-set handicap | 203 `setnr=1\|hcp=X` | |
| (removed) Total sets | not offered | removed from the engine |

- The main line is SportyBet's own main line (`favourite: 1`). If that line is suspended, the open line with the closest two prices is used, and the source label says so.
- A price is used only when the market is open, the outcome is active and the price is above 1.00. Otherwise that side is empty, and the engine shows the projection without an edge.
- A handicap or total whose outcome labels disagree with its specifier is refused and listed under `issues` in `/tn/health`. It is never guessed.

## Old lines and booking

- The page shows the snapshot's age next to the lines. You chose: **a snapshot older than 15 minutes still predicts and books.** The status line warns that lines may have moved.
- Before booking, each leg is checked against the snapshot (no extra requests):
  - **Skipped** (with the reason): the exact market and line is no longer offered (the message says where the main line is now), the outcome id changed, or the match is no longer pre-match.
  - **Booked but reported** under "Booked with a change": the price moved since the prediction, the outcome is suspended in the snapshot, or SportyBet now spells a name differently. Check these in the booking code and fix by hand.
- Booking is one POST to `/sporty/book` on the tennis worker. The worker sends it to SportyBet through the gate. When a PIN is set, booking needs the PIN token, like every other write. A rate-limit answer pauses booking too; nothing is sent again automatically.

## Worker routes (all read the snapshot or the store, except live and book)

`/sporty/snapshot` (the file itself), `/sporty/tournaments`, `/sporty/list?tids=`, `/sporty/event?id=`, `/sporty/results?start&end&page` (from stored finals), `/sporty/live` (Sportradar match_info, 30 s edge cache; SportyBet is not asked), `POST /sporty/book`, and `/tn/health`. Health shows the gate state (pause, count today), the snapshot's age, its match count, and the dropped ITF/doubles/simulated counts.

## Limits to know

- **Cloudflare free plan:** 100,000 worker requests a day and 10 ms of CPU per request. The snapshot is stored packed (about 1.7 KB per match), so serving it does not parse JSON. Reading the large SportyBet pages in the cron is the heaviest step. If `/tn/health` ever shows the cron failing with a CPU error, the fix is the $5 Workers Paid plan, not more requests.
- **Not yet tested live:** this server is blocked by SportyBet's CloudFront (403). The mapping was checked on the real replies you pasted, and all tests replay them. The first real check is after the worker is deployed: open `/tn/health` and `/sporty/snapshot`.

## Fast predict and the Cloudflare budget (17 Dec 2026)

The whole-slate run (`.github/workflows/shadow-run.yml`, hourly) predicts every match starting within 12 h and saves each match's fetched stats to the worker (`/tn/fast`, kept until the match starts, at most 6 h). Picking that match in the app reuses them (no stats fetch, only the line snapshot); "Refresh stats" fetches fresh ones. Matches saved less than 2 h ago are skipped by the next run.

Worker requests a day (free plan: 100,000), estimated:

| Source | Requests |
|---|---|
| Cron (every 5 min) | 288 |
| Whole-slate run, hourly, ≤ 40 matches, ~6 requests each, matches saved < 2 h ago skipped | ≤ ~6,000 |
| An open page with live tracked picks: live scores every 28 s, ledger finals ≤ 15 per 5 min | ~300 an hour while open |
| Picking a match: stats + lines (1 with fast predict) | ~6 |

Typical total: well under 20,000 a day.

## Owner orders, 17 Dec 2026 (evening)

- **No winner markets at all.** Match Winner, 1st Set Winner, Total Sets and Winner & Total Games are deleted from the engine: no input, no price, no prediction, no tracked or auto pick, no Auto Parlay leg, no ledger entry, no learner score. Picks already stored were deleted once on the worker (cron step `purge`, `meta.purged`) and are deleted on each device when its tracker loads; the worker refuses new ones (`dropped` in the POST reply).
- **Winner-only matches are never shown.** A match whose SportyBet lines are winner lines only (77 of 94 in the live snapshot at 21:00 UTC, almost all UTR) is left out of the fixtures, the league dropdown, Auto Parlay and the shadow run (`tnSbPlayable`). It appears as soon as a later snapshot carries any other line.
- **Total sets:** SportyBet has no Total Sets market. The real 24-market reply (sr:match:77651972) offers 186-191, 192/193 (player to win a set), 202-204 and 1055 (winner & total), and nothing for total sets. The row stays projection only.
- **Moved start times:** `/sporty/live` answers status 0 with Sportradar's current start for "Not started", "About to start", "Start delayed" and any other pre-match status with a start still ahead. Tracked picks follow it; the page keeps a match whose listed start passed (up to 60 min) and asks Sportradar before Run/Track.
- **Booking:** each Auto Parlay game books its locked pick, else its strongest qualified pick with an exact SportyBet selection (confirmed on the phone: code ZPPUSE, 4 legs).

### Later the same evening: Market Lines down to four boxes

- Total Sets is removed for good: no input box, no prediction, no output row, no pick. SportyBet does not offer the market,
  so it only ever showed a projection. Picks tracked before this change are deleted, on the device and on the worker, and are never settled.
- Game Handicap is hidden from the home-page Market Lines, like the winner and set-handicap boxes. It is still filled from
  the SportyBet snapshot, still predicted, still in the output table, and can still be picked and booked.
- Visible boxes: Total Games | 1st Set Total Games, Player A Games | Player B Games.

### Automatic predictions and storage limits (17 Dec 2026, night)

- The hourly whole-slate run (`.github/workflows/shadow-run.yml`) had never been started by GitHub's schedule: only one
  manual run (18:04 UTC). Each run now starts the next one about an hour after it began, like the basketball jobs; the
  schedule stays as a backup and only one run is ever queued.
- Nothing is stored forever:
  - tracked picks: 120 days after the match, on the device and in the worker;
  - prediction ledger: 365 days on the worker; 180 days on the device, at most 1.8 MB (the oldest settled rows go first);
  - fast-predict stats: deleted at kickoff;
  - finished-match files (`finals/`) and served match statistics (`serve/`): deleted after 730 days (ratings use the last 120);
  - player history: last 30 matches per player, and a player with no match in a year is dropped;
  - match watch list: 2 days.
