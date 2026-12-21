/* The tennis data backend that the old tennis-engine worker used to provide (that worker is gone: every route
   answers Cloudflare error 1042). Same response shapes the page already reads:

     /sporty/snapshot               the SportyBet line snapshot (whole slate, 7 markets, packed; see sb-lines.js)
     /sporty/tournaments            [{id, name: "Category - Tournament", cat, n}]       (from the snapshot)
     /sporty/list?tids=a,b          {tournaments:[...]} not-started events of those tournaments (from the snapshot)
     /sporty/event?id=sr:match:N    one snapshot event in SportyBet shape + its packed lines (data.tn)
     /sporty/results?start&end&page stored finals in eventResultList shape (no SportyBet request)
     /sporty/live                   in-play scores from Sportradar match_info (30 s edge cache; SportyBet is not asked)
     POST /sporty/book {selections} one booking code through the gate (PIN token needed when a PIN is set)
     /sr/gismo/<path>               Sportradar gismo pass-through (cached)
     /tn/health                     store, gate, snapshot and collector status
     /tn/picks       GET ?since     {ok, rows:[{sig, status, actual, settled, p}]}
                     POST {picks}   upsert by signature
     /tn/ledger      GET ?since&after {ok, rows:[ledger records]}   POST {rows} upsert by eventId
     /tn/predictions GET            {ok, rows:[saved final decisions of matches not started]}
     /tn/fast        GET            {ok, rows:{eventId: saved inputs}}  POST {snaps} from the whole-slate run (fast predict)
     /tn/cats                       per-category stats from stored finals (only categories with >= 150 matches)
     /tn/ratings?names=A|B&ids=a|b  {rows:{name:[rating, matches]}, elo:{name:[elo, matches]}, eloS:{name:[hard,n,clay,n,grass,n]}, fatigue, params, at}
     /tn/history?name=&id=          {rows:[{id, t, lg, h, a, hid, aid, s, gender, bestOf}]} newest first
     /tn/pool        GET            the Sportradar ratings pool {rows}   POST ?part=derived|params from tools/pool-fit.mjs and the backtest
     /tn/serve?ids=<match id>@<start ms>,...  serve and return statistics of finished matches (at most 40)
     POST /tn/cron                  one cron pass on demand (write-protected, writeAllowed)
     /lock/v1/check?token=          PIN gate (only when the TN_ENGINE_PIN secret is set)

   Cron (every 5 min, at most one SportyBet request, 10 min apart): line snapshot pages, then finals; settles picks and ledger every 10 min from stored finals or Sportradar
   rows from validated finals; every 2 hours rebuild category stats + ratings + Elo.
   ITF, doubles and Simulated Reality are dropped everywhere (sb-lines.js leagueBlockReason). */
import TNEngine from "../engine/tn-engine.js";
import { buildSupplement, keepMissing, servedSnapshot, snapshotAgeMs, srCompactDay, SUPPLEMENT_KEY, SERVED_KEY, REBUILD_MS } from "./cb-fallback.js";
import { refreshSnapshot, SNAPSHOT_KEY, loadSnapshot, loadSnapshotText, bookSelections, cleanSelections, edgeGet, edgePut, edgePutText, SPORT } from "./sporty.js";
import { leagueAllowed, sportyShape } from "./sb-lines.js";
import { gateStatus, gateMode } from "./gate.js";
import { srMatch, srRowOf, srLiveEvent } from "./sr.js";
import { getJson, putJson, update, list, hasStore, remove, PREFIX } from "./store.js";
import { readRange, writeRows, migrateLegacy, pruneShards, purgeRows } from "./shards.js";
import { serveStats } from "./serve.js";
import { compactEvent, isTerminal, isEnded, isRetiredStatus, isDoubles, isSimulated, finalOf, historyRow, settleFromRow, mtbPossibleOf, ledgerResultOf, actualOf, gradeOf, catStats, fitRatings, normName, nameKey, shardOf, genderOf, REMOVED_MARKETS } from "./results.js";

const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const DAY = 864e5;
/* Nothing grows forever: finished-match files older than FINALS_KEEP_DAYS are deleted, a player whose newest stored match is older
   than PLAYER_KEEP_DAYS is dropped, picks go after PICKS_KEEP_DAYS, the prediction ledger after LEDGER_KEEP_DAYS, fast-predict
   stats at kickoff, the watch list after 2 days. */
export const FINALS_KEEP_DAYS = 730, PLAYER_KEEP_DAYS = 365; /* finals are tiny (one file a day) and are the backtest history */
const CATS_MIN_N = 150, HISTORY_KEEP = 30, PICKS_KEEP_DAYS = 120, LEDGER_KEEP_DAYS = 365, BACKFILL_DAYS = 120, DERIVED_EVERY = 2 * 3600e3;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* ---------------- PIN lock ----------------
   ENGINE-LOCK-V3 (worker/engine-lock.js, owner order 18 Dec 2026): with TN_ENGINE_PIN set, the worker's fetch handler
   refuses every request without the token (reads too, like basketball); a write is allowed when its request came
   through that gate. Without the secret there is no lock. */
import { TN_LOCK } from "./lock-instance.js";
import { pushSettled, pushItemOf } from "./push.js";
import { evaluateLeagues, LEAGUE_TRUST_RULES } from "./league-trust.js"; /* LEAGUE-TRUST-V1 */
import { edgeRowsOfRecord, tuneAll, edgePublic, EDGE_RULES } from "./edge-learn.js"; /* TN-EDGE-LM-V1 */
export const TN_PUSH_CFG = { engine: "tn", name: "Tennis", subject: "https://bitplugceo.github.io/Tennis/", watch: false }; /* PUSH-V1 */
export async function writeAllowed(request, env) { return TN_LOCK.allowed(request, env); }

/* ---------------- SportyBet routes ----------------
   Nothing here calls SportyBet except /sporty/book (one POST per booking, through the gate);
   /sporty/live reads Sportradar match_info. Fixtures, leagues and lines all come from the snapshot
   the cron stores every 5 minutes; results come from the finals the cron stores. */
function snapEvents(snap) { return (snap && Array.isArray(snap.events)) ? snap.events : []; }
function groupTournaments(events) {
  const by = new Map();
  events.forEach((c) => { const k = c.tid || c.cat + "|" + c.tn; if (!by.has(k)) by.set(k, { id: c.tid, name: c.tn, categoryName: c.cat, categoryId: c.catId, events: [] }); by.get(k).events.push(sportyShape(c)); });
  return [...by.values()];
}
function rowToSporty(r) {
  return { eventId: r.id, estimateStartTime: r.t, status: r.code, matchStatus: r.st, homeTeamName: r.h, awayTeamName: r.a, homeTeamId: r.hid, awayTeamId: r.aid, setScore: r.ss,
    gameScore: (r.g || []).map((x) => x.join(":")), sport: { id: SPORT, name: "Tennis", category: { name: r.cat, tournament: { id: r.tid, name: r.tn } } } };
}
async function sportyRoute(sub, request, url, env, ctx, json) {
  const sb = (body, extra) => json(Object.assign({ bizCode: 10000, data: body }, extra || {}));
  const noSnap = () => json({ bizCode: -1, error: "no_snapshot", message: "The line snapshot has not been built yet (the cron builds it page by page, one SportyBet request at least 10 minutes apart)." }, 503);
  if (sub === "snapshot") {
    const text = await loadSnapshotText(env); if (!text) return noSnap();
    /* the page says which copy it holds: nothing newer = a few bytes instead of the whole slate */
    const have = Number(url.searchParams.get("have")), at = Number((/^\{[^{\[]*?"at":(\d+)/.exec(text) || [])[1]);
    if (have > 0 && have === at) return json({ ok: true, same: true, at });
    return new Response(text, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  if (sub === "tournaments" || sub === "list" || sub === "event") {
    const snap = await loadSnapshot(env); if (!snap) return noSnap(); const ev = snapEvents(snap), meta = { snapshotAt: snap.at, source: "snapshot" };
    if (sub === "tournaments") {
      const by = new Map(); ev.forEach((c) => { const k = c.tid; if (!by.has(k)) by.set(k, { id: String(c.tid), name: c.cat + " - " + c.tn, cat: c.cat, n: 0, first: c.t }); by.get(k).n++; });
      return sb([...by.values()], meta);
    }
    if (sub === "list") {
      const want = new Set(String(url.searchParams.get("tids") || "").split(",").map((x) => x.trim()).filter(Boolean));
      return sb({ tournaments: groupTournaments(ev.filter((c) => want.has(String(c.tid)))), totalNum: ev.length }, meta);
    }
    const id = String(url.searchParams.get("id") || ""); if (!/^sr:match:\d{1,20}$/.test(id)) return json({ bizCode: -1, error: "bad_id" }, 400);
    const c = ev.find((x) => x.id === id); if (!c) return json({ bizCode: -1, error: "not_in_snapshot", message: "This match is not in the line list (started, removed, or not offered).", snapshotAt: snap.at }, 404);
    return sb(Object.assign(sportyShape(c), { tn: c }), meta);
  }
  if (sub === "results") {
    const s = Number(url.searchParams.get("start")), e = Number(url.searchParams.get("end")), page = Math.max(1, Math.min(50, Number(url.searchParams.get("page")) || 1));
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || e - s > 8 * DAY) return json({ bizCode: -1, error: "bad_window" }, 400);
    if (!hasStore(env)) return sb({ tournaments: [], totalNum: 0 }, { source: "stored finals", store: false });
    const days = []; for (let t = Date.parse(utcDay(s) + "T00:00:00Z"); t <= e; t += DAY) days.push(utcDay(t));
    const rows = [...(await loadDays(env, days, new Map())).values()].filter((r) => r.t >= s && r.t <= e).sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : 1));
    const slice = rows.slice((page - 1) * 100, page * 100);
    return sb({ tournaments: [{ id: "stored", name: "stored finals", events: slice.map(rowToSporty) }], totalNum: rows.length }, { source: "stored finals (collected hourly)" });
  }
  if (sub === "live") {
    /* in-play scores for the tracked picks the page names (?ids=sr:match:1,sr:match:2), from Sportradar
       match_info (30 s edge cache). SportyBet is not asked: its read budget is kept for the line pages. */
    const ids = [...new Set(String(url.searchParams.get("ids") || "").split(",").map((x) => x.trim()).filter((x) => /^sr:match:\d{1,12}$/.test(x)))].slice(0, 25);
    const events = [];
    for (const id of ids) { const e = srLiveEvent(await srMatch(id, 30), id); if (e) events.push(e); }
    return sb({ tournaments: events.length ? [{ id: "sportradar", name: "in-play (Sportradar)", events }] : [] }, { source: "Sportradar match_info", at: Date.now(), asked: ids.length });
  }

  if (sub === "book") {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    if (!(await writeAllowed(request, env))) return json({ ok: false, error: "locked", message: "PIN required" }, 401);
    let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "invalid_json" }, 400); }
    const c = cleanSelections(body && body.selections); if (c.error) return json({ ok: false, error: c.error }, 400);
    const r = await bookSelections(env, c.selections); const status = r.status; delete r.status;
    return json(Object.assign(r, { selections: c.selections.length }), status);
  }
  return json({ ok: false, error: "not_found" }, 404);
}

async function gismoRoute(path, ctx) {
  if (!/^[a-z_]+(\/[A-Za-z0-9:_.-]+)*$/.test(path)) return new Response(JSON.stringify({ doc: [{ event: "exception", data: { message: "bad path" } }] }), { status: 400, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
  const ttl = /^(match_info|match_timeline|match_detailsextended|live)/.test(path) ? 30 : 600;
  const cache = caches.default, ck = new Request("https://tn-gismo-cache.local/" + path);
  const hit = await cache.match(ck); if (hit) { const h = new Headers(hit.headers); h.set("Access-Control-Allow-Origin", "*"); return new Response(hit.body, { status: 200, headers: h }); }
  let res; try { res = await fetch(GISMO + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } }); } catch (e) { return new Response(JSON.stringify({ doc: [{ event: "exception", data: { message: "fetch failed: " + String(e && e.message || e) } }] }), { status: 502, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }); }
  const text = await res.text();
  const out = new Response(text, { status: res.status, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=" + ttl } });
  if (res.ok && /"doc"/.test(text.slice(0, 200)) && !/"event"\s*:\s*"exception"/.test(text.slice(0, 400))) ctx && ctx.waitUntil ? ctx.waitUntil(cache.put(ck, out.clone())) : await cache.put(ck, out.clone());
  return out;
}

/* ---------------- picks and ledger ---------------- */
const pickValid = (p) => p && typeof p === "object" && typeof p.signature === "string" && p.signature.length > 0 && p.signature.length <= 300 && typeof p.eventId === "string" && p.eventId.length <= 60 && Number.isFinite(Number(p.eventDate)) && typeof p.marketKey === "string" && p.marketKey.length <= 12;
const sameBet = (a, b) => a && b && a.marketKey === b.marketKey && a.side === b.side && Number(a.line) === Number(b.line);

/* picks and the prediction ledger live in day files (worker/shards.js), keyed by the match's start day */
const PK = { kind: "picks", key: (r) => r.sig, time: (r) => Number(r.p && r.p.eventDate), at: (r) => Number(r.settled) || Number(r.at) || 0 };
const LG = { kind: "ledger", key: (r) => r.eventId, time: (r) => Number(r.start), at: (r) => Number(r.at) || 0 };
/* ?after=<ms>: only the rows stored or settled after that moment (a page that already holds the rest) */
const afterOf = (url) => { const a = Number(url.searchParams.get("after")); return a > 0 ? a : 0; };
const STALE_PENDING_MS = 7 * DAY; /* Design: a pick with no result 7 days after its match is dropped, never left hanging */
const sinceOf = (url, keepDays) => { const s = Number(url.searchParams.get("since")); const floor = Date.now() - keepDays * DAY; return Number.isFinite(s) && s > floor ? s : floor; };
/* Match Winner, 1st Set Winner, Total Sets and Winner & Total Games are gone from the engine (owner orders 17 Dec 2026):
   their picks are never accepted, served or settled, and the stored ones are deleted once (cron, meta.purged). The
   ledger keeps each match but loses those markets, so the learner never scores them.
   Design: lines only. No price is stored: price fields sent by an old copy of the page are dropped here. */
const PRICE_FIELDS = ["odds", "marketPrice", "ev", "pFair", "noVig", "mEdge", "oddsUsed", "midOdds", "bufferPrice", "priced", "noPrice", "closeOdds", "closeFair", "closeAt", "closeNote", "closeCheckedAt", "o1", "o2", "fair1"];
const dropPrices = (o) => { if (o && typeof o === "object") PRICE_FIELDS.forEach((k) => { delete o[k]; }); return o; };
const keptPick = (r) => !!(r && r.p && !REMOVED_MARKETS.has(String(r.p.marketKey)));
export function stripLedgerRow(r) {
  if (!r || typeof r !== "object") return r;
  const keep = (q) => !(q && REMOVED_MARKETS.has(String(q.k)));
  if (Array.isArray(r.markets)) r.markets = r.markets.filter(keep).map(dropPrices);
  if (r.windows && typeof r.windows === "object") Object.keys(r.windows).forEach((w) => { if (Array.isArray(r.windows[w])) r.windows[w] = r.windows[w].filter(keep); });
  return r;
}
export const PURGE_VERSION = "2026-12-17-no-winner-markets";
export async function purgeRemovedMarkets(env) {
  const picks = await purgeRows(env, PK.kind, (r) => (keptPick(r) ? r : null));
  const ledger = await purgeRows(env, LG.kind, stripLedgerRow);
  return { picks, ledger };
}
export async function migrateStores(env) {
  const a = await migrateLegacy(env, PK.kind, "picks.json", PK.key, PK.time), b = await migrateLegacy(env, LG.kind, "ledger.json", LG.key, LG.time);
  await remove(env, ["fast.json"]); /* the old single fast-predict file (now one file per match) */
  return { picks: a, ledger: b };
}
/* [TN-TRACK-DEDUPE-V1] (owner order 18 Dec 2026): your pick and the AUTO pick for the same match, market, side and line
   are one pick; every device is served only the one made first. A different side or line is a new prediction and stays. */
export function dedupeSameBet(rows) {
  const slot = (x) => [x.p.eventId, x.p.marketKey, String(x.p.side || "").toLowerCase(), Number(x.p.line)].join("|"), first = new Map();
  rows.forEach((x) => { if (!x || !x.p || !x.p.eventId) return; const k = slot(x), o = first.get(k); if (!o || (Number(x.p.createdAt) || 0) < (Number(o.p.createdAt) || 0)) first.set(k, x); });
  return rows.filter((x) => !x || !x.p || !x.p.eventId || first.get(slot(x)) === x);
}
async function picksRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store", message: "R2 binding BRAIN_BUCKET is not configured" }, 503);
  if (request.method === "GET") {
    const since = sinceOf(url, PICKS_KEEP_DAYS), after = afterOf(url), dead = Date.now() - STALE_PENDING_MS;
    const rows = dedupeSameBet((await readRange(env, PK.kind, since, Date.now() + 7 * DAY, PK.key, PK.at)).filter((x) => Number(x.p && x.p.eventDate) >= since && keptPick(x) && !(x.status === "pending" && Number(x.p.eventDate) < dead)))
      .filter((x) => !after || Math.max(Number(x.settled) || 0, Number(x.at) || 0) > after).map((x) => Object.assign({}, x, { p: dropPrices(x.p) }));
    return json({ ok: true, n: rows.length, rows });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  const picks = Array.isArray(body && body.picks) ? body.picks : null;
  if (!picks || !picks.length || picks.length > 200) return json({ ok: false, error: "picks_array_required" }, 400);
  const bad = picks.findIndex((p) => !pickValid(p)); if (bad >= 0) return json({ ok: false, error: "invalid_pick", index: bad }, 400);
  const outcome = new Map(); /* the last outcome per row: update() runs the callback again on every retry (worker/store.js lines 22-24) */
  const cut = Date.now() - PICKS_KEEP_DAYS * DAY;
  const dropped = picks.filter((p) => REMOVED_MARKETS.has(p.marketKey)).length;
  const incoming = picks.filter((p) => Number(p.eventDate) >= cut && !REMOVED_MARKETS.has(p.marketKey)).map((p) => { const clean = dropPrices(JSON.parse(JSON.stringify(p))); delete clean.synced; delete clean.syncFail; return { sig: p.signature, p: clean }; });
  await writeRows(env, PK.kind, incoming, PK.key, PK.time, (ex, r) => {
    if (!ex) { outcome.set(r.sig, "added"); return { sig: r.sig, status: "pending", actual: null, settled: 0, p: r.p, at: Date.now() }; }
    if (!sameBet(ex.p, r.p)) { ex.status = "pending"; ex.actual = null; ex.settled = 0; ex.note = "re-run changed the bet"; }
    ex.p = r.p; ex.at = Date.now(); outcome.set(r.sig, "updated"); return ex;
  });
  const added = [...outcome.values()].filter((v) => v === "added").length;
  return json({ ok: true, added, updated: outcome.size - added, dropped });
}

/* ---------------- fast predict (basketball BB-FAST-REPREDICT parity) ----------------
   The whole-slate run saves each match's fetched inputs (Sportradar history, H2H, ratings) here.
   A page that opens that match before it starts reuses them: no stats fetch, only the line snapshot.
   One snapshot per match, kept until the match starts and at most FAST_MAX_AGE. */
export const FAST_MAX_AGE = 6 * 3600e3, FAST_MAX_BYTES = 24000, FAST_MAX_ROWS = 400;
export function fastValid(s) { return !!(s && typeof s === "object" && /^sr:match:\d+$/.test(String(s.id || "")) && Number(s.at) > 0 && Number(s.start) > 0 && typeof s.A === "string" && typeof s.B === "string" && s.inputs && typeof s.inputs === "object" && JSON.stringify(s).length <= FAST_MAX_BYTES); }
export function fastPrune(rows, now) { Object.keys(rows).forEach((k) => { const r = rows[k]; if (!r || Number(r.start) <= now || now - Number(r.at) > FAST_MAX_AGE) delete rows[k]; }); const ks = Object.keys(rows); if (ks.length > FAST_MAX_ROWS) ks.sort((a, b) => rows[a].at - rows[b].at).slice(0, ks.length - FAST_MAX_ROWS).forEach((k) => delete rows[k]); return rows; }
/* One file per match (fast/<id>.json) plus a small index (fast-index.json: id -> {at, start}). The page asks for the
   one match it opens (?id=); the whole-slate run reads the index. Files are deleted at kickoff. */
const fastKey = (id) => "fast/" + String(id).replace(/[^A-Za-z0-9:_-]/g, "_") + ".json";
async function fastRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  const now = Date.now();
  if (request.method === "GET") {
    const id = String(url.searchParams.get("id") || "");
    if (id) { const { value } = await getJson(env, fastKey(id), null); const rows = value ? fastPrune({ [id]: value }, now) : {}; return json({ ok: true, at: now, n: Object.keys(rows).length, rows }); }
    const { value } = await getJson(env, "fast-index.json", { rows: {} }); const rows = fastPrune(Object.assign({}, value.rows || {}), now);
    return json({ ok: true, at: now, n: Object.keys(rows).length, index: true, rows });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  const snaps = Array.isArray(body && body.snaps) ? body.snaps : null;
  if (!snaps || !snaps.length || snaps.length > 200) return json({ ok: false, error: "snaps_array_required" }, 400);
  let saved = 0, refused = 0; const fresh = [];
  const { value: ix0 } = await getJson(env, "fast-index.json", { rows: {} }); const known = ix0.rows || {};
  for (const s of snaps) {
    if (!fastValid(s) || Number(s.start) <= now || Number(s.at) > now + 60e3 || now - Number(s.at) > FAST_MAX_AGE) { refused++; continue; }
    const ex = known[s.id]; if (ex && Number(ex.at) > Number(s.at)) continue; /* an older save never replaces a newer one */
    await putJson(env, fastKey(s.id), s); fresh.push(s); saved++;
  }
  let dropped = [];
  await update(env, "fast-index.json", { rows: {} }, (v) => { v.rows = v.rows || {}; fresh.forEach((s) => { v.rows[s.id] = { at: Number(s.at), start: Number(s.start) }; });
    const before = Object.keys(v.rows); fastPrune(v.rows, now); dropped = before.filter((k) => !v.rows[k]); });
  if (dropped.length) await remove(env, dropped.map(fastKey));
  return json({ ok: true, saved, refused });
}

async function ledgerRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  if (request.method === "GET") {
    const since = sinceOf(url, LEDGER_KEEP_DAYS), after = afterOf(url);
    return json({ ok: true, rows: (await readRange(env, LG.kind, since, Date.now() + 7 * DAY, LG.key, LG.at)).filter((x) => Number(x.start) >= since && (!after || Math.max(Number(x.rx) || Number(x.at) || 0, Number(x.resAt) || 0) > after)).map((x) => { const c = stripLedgerRow(x); delete c.fin; delete c.rx; return c; }) });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  const rows = Array.isArray(body && body.rows) ? body.rows : null;
  if (!rows || !rows.length || rows.length > 500) return json({ ok: false, error: "rows_array_required" }, 400);
  if (rows.some((r) => !r || typeof r.eventId !== "string" || !Number.isFinite(Number(r.start)) || !Array.isArray(r.markets))) return json({ ok: false, error: "invalid_row" }, 400);
  const stored = new Set(); /* the last outcome per row, as in picksRoute */
  await writeRows(env, LG.kind, rows.map((r) => { const clean = stripLedgerRow(JSON.parse(JSON.stringify(r))); delete clean.synced; clean.rx = Date.now(); return clean; }), LG.key, LG.time, (ex, clean) => {
    if (ex && ex.result) { if (!clean.result) clean.result = ex.result; }
    if (ex && Number(ex.at) > Number(clean.at) && !(clean.result && !ex.result)) { stored.delete(clean.eventId); return undefined; } /* keep the newer prematch record */
    stored.add(clean.eventId); return clean;
  });
  return json({ ok: true, stored: stored.size });
}

/* GET /tn/predictions: the final decisions (NO PLAY included) of the matches that have not started, as the whole-slate run
   and the devices saved them with their ledger rows. The page shows them again instead of predicting the match a second time. */
async function predictionsRoute(env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  const now = Date.now(), rows = (await readRange(env, LG.kind, now, now + 2 * DAY, LG.key, LG.at)).filter((x) => x && x.fin && Array.isArray(x.fin.r) && Number(x.start) > now).map((x) => Object.assign({ id: x.eventId, t: Number(x.start), at: Number(x.at) }, x.fin));
  return json({ ok: true, at: now, n: rows.length, rows });
}

/* ---------------- stored finals ---------------- */
async function storeRows(env, tournaments) {
  const byDay = new Map();
  tournaments.forEach((t) => (t.events || []).forEach((e) => { const row = compactEvent(e, t); if (!row.id || !row.t || !isTerminal(row) || !leagueAllowed(row.cat, row.tn, row.h, row.a)) return; const d = utcDay(row.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(row); }));
  const fresh = []; let stored = 0;
  for (const [d, rows] of byDay) {
    await update(env, "finals/" + d + ".json", () => ({ day: d, rows: {} }), (v) => {
      let changed = false; v.rows = v.rows || {};
      rows.forEach((r) => { const ex = v.rows[r.id]; if (ex && ex.st === r.st && ex.ss === r.ss && JSON.stringify(ex.g) === JSON.stringify(r.g)) return; if (!ex && isEnded(r)) fresh.push(r); v.rows[r.id] = r; changed = true; stored++; });
      if (!changed) return false; v.at = Date.now();
    });
  }
  /* player history shards: real singles finals only */
  const shards = new Map();
  /* each match is filed under both players' order-insensitive name key AND their SportyBet competitor id, so a
     player is found even when one list writes "Last, First" and another "First Last" */
  const file = (k, hr) => { const s = shardOf(k); if (!shards.has(s)) shards.set(s, []); shards.get(s).push([k, hr]); };
  fresh.forEach((r) => { if (isDoubles(r.h, r.a) || isSimulated(r.cat)) return; const hr = historyRow(r); if (!hr) return; [[r.h, r.hid], [r.a, r.aid]].forEach(([nm, id]) => { file(nameKey(nm), hr); if (id) file("id:" + id, hr); }); });
  for (const [s, items] of shards) {
    await update(env, "players/" + s + ".json", { p: {} }, (v) => {
      v.p = v.p || {};
      items.forEach(([k, hr]) => { const a = v.p[k] || []; if (a.some((x) => x.id === hr.id)) return; a.push(hr); a.sort((x, y) => y.t - x.t); v.p[k] = a.slice(0, HISTORY_KEEP); });
      prunePlayers(v.p, Date.now());
    });
  }
  return { days: byDay.size, stored, newFinals: fresh.length };
}

async function loadDays(env, days, memo) {
  const out = new Map();
  for (const d of days) { if (!memo.has(d)) memo.set(d, (await getJson(env, "finals/" + d + ".json", { rows: {} })).value.rows || {}); Object.entries(memo.get(d)).forEach(([k, v]) => out.set(k, v)); }
  return out;
}
const daysAround = (t) => [utcDay(t - DAY), utcDay(t), utcDay(t + DAY)];

const SR_PER_PASS = 15, SETTLE_LOOKBACK_DAYS = 14;
const SETTLE_CHECKS_KEY = "settle-checks.json";
export function settleTurn(due, checks, now, max) {
  return new Set([...due].filter(([id, t]) => !checks[id] || now - checks[id] >= (now - t > DAY ? 6 * 3600e3 : 9 * 60e3)).sort((a, b) => (checks[a[0]] || 0) - (checks[b[0]] || 0) || a[1] - b[1]).slice(0, max).map((x) => x[0]));
}
export async function settleStored(env) {
  const memo = new Map(); const now = Date.now(); const settled = new Map(), resultIds = new Set(); /* the last outcome per row (a retried update() runs the callbacks again); PUSH-V1: settled holds what this pass settled */
  /* audit 3, Issue 8: results that come in late (SportyBet's list can lag; a retirement waits on the page's rule) are
     still looked for up to SETTLE_LOOKBACK_DAYS after the start, not 7. After that a pick stays pending for a manual check. */
  const pending = (await readRange(env, PK.kind, now - (SETTLE_LOOKBACK_DAYS + 1) * DAY, now, PK.key, PK.at)).filter((x) => x.status === "pending" && keptPick(x) && Number(x.p && x.p.eventDate) < now - 30 * 60e3 && Number(x.p.eventDate) > now - SETTLE_LOOKBACK_DAYS * DAY);
  const verdicts = new Map();
  /* a stored SportyBet final first; otherwise Sportradar match_info (final within ~1 min of the last point),
     at most SR_PER_PASS lookups per pass, each id cached 10 min at the edge */
  let srUsed = 0; const srRows = new Map();
  /* the ledger (one row per predicted match, a few KB each) stays on 7 days: reading 15 days of it every pass would cost far more CPU than the tracked picks */
  const open = (await readRange(env, LG.kind, now - 7 * DAY, now, LG.key, LG.at)).filter((x) => !x.result && Number(x.start) < now - 45 * 60e3 && Number(x.start) > now - 7 * DAY);
  /* Design: the look-ups of a pass go to the matches not asked about for the longest time, and a match a day past its start
     is asked again every 6 h only, so matches with no final can never use up the look-ups of the others */
  const due = new Map(), checks = (await getJson(env, SETTLE_CHECKS_KEY, null)).value || {};
  for (const [id, t] of [...pending.map((x) => [x.p.eventId, Number(x.p.eventDate)]), ...open.map((x) => [x.eventId, Number(x.start)])]) { if (due.has(id) || !(t < now - 45 * 60e3)) continue; if (!(await loadDays(env, daysAround(t), memo)).get(id)) due.set(id, t); }
  const turn = settleTurn(due, checks, now, SR_PER_PASS), seen = {}; due.forEach((_t, id) => { if (checks[id]) seen[id] = checks[id]; }); turn.forEach((id) => { seen[id] = now; });
  if (turn.size || Object.keys(checks).length !== Object.keys(seen).length) await putJson(env, SETTLE_CHECKS_KEY, seen);
  const srRow = async (id) => { if (srRows.has(id)) return srRows.get(id); if (!turn.has(id)) return null; srUsed++; const r = srRowOf(await srMatch(id, 600), id); srRows.set(id, r); return r; };
  let opt = null; const optOf = async () => opt || (opt = { mtbPossible: mtbPossibleOf(((await getJson(env, "derived.json", null)).value || {}).cats) });
  for (const x of pending) { const rows = await loadDays(env, daysAround(Number(x.p.eventDate)), memo); const row = rows.get(x.p.eventId) || (Number(x.p.eventDate) < now - 45 * 60e3 ? await srRow(x.p.eventId) : null); const s = settleFromRow(x.p, row, row && isRetiredStatus(row.st) ? await optOf() : null); if (s) verdicts.set(x.sig, s); }
  if (verdicts.size) await writeRows(env, PK.kind, pending.filter((x) => verdicts.has(x.sig)), PK.key, PK.time, (r, x) => { const s = verdicts.get(x.sig); if (!r || !s || r.status !== "pending") { settled.delete(x.sig); return undefined; } r.status = s.status; r.actual = s.actual; r.settled = Date.now(); r.note = s.note; r.by = "worker"; settled.set(x.sig, pushItemOf(r.p, s.status, s.actual)); return r; });
  const results = new Map();
  for (const x of open) { const rows = await loadDays(env, daysAround(Number(x.start)), memo); const r = ledgerResultOf(rows.get(x.eventId) || await srRow(x.eventId)); if (r) results.set(x.eventId, r); }
  if (results.size) await writeRows(env, LG.kind, open.filter((x) => results.has(x.eventId)), LG.key, LG.time, (r, x) => { if (!r || r.result) { resultIds.delete(x.eventId); return undefined; } r.result = results.get(r.eventId); r.resAt = Date.now(); resultIds.add(x.eventId); return r; });
  return { picks: settled.size, ledger: resultIds.size, pendingChecked: pending.length, ledgerChecked: open.length, sportradar: srUsed, notify: [...settled.values()] };
}

export function prunePlayers(p, now) { const cut = now - PLAYER_KEEP_DAYS * DAY; let n = 0; Object.keys(p).forEach((k) => { const a = p[k]; if (!Array.isArray(a) || !a.length || !(Math.max(...a.map((x) => Number(x && x.t) || 0)) >= cut)) { delete p[k]; n++; } }); return n; }
export function oldFinalsKeys(keys, now) { const cut = utcDay(now - FINALS_KEEP_DAYS * DAY); return keys.filter((k) => { const m = /finals\/(\d{4}-\d{2}-\d{2})\.json$/.exec(k); return m && m[1] < cut; }); }
const levelOf = (cat) => /^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : "other";
/* LEAGUE-TRUST-V1 (owner order 19 Dec 2026: "the learner is studying leagues critically too, not just markets ... pause a
   league if it's performing very poorly till it gains the trust back"). Every hour each league's last 60 days of settled
   ledger picks are graded (worker/league-trust.js). The ledger holds the engine's own main-line pick for every match it
   predicted, including picks the page held back while the league was paused, so a paused league keeps a shadow record. */
export const TRUST_KEY = "league-trust.json", TRUST_EVERY = 3600e3;
function finalFromResult(res) {
  if (!res || !Array.isArray(res.sets) || !res.sets.length) return null;
  const sets = res.sets.map((x) => [Number(x[0]), Number(x[1])]), n = sets.length, mtb = !!res.mtb;
  let gA = 0, gB = 0, sa = 0, sb = 0;
  sets.forEach((x, i) => { if (x[0] > x[1]) sa++; else sb++; if (mtb && i === n - 1) { if (x[0] > x[1]) gA++; else gB++; } else { gA += x[0]; gB += x[1]; } });
  return { sets, sa, sb, gA, gB, total: gA + gB, nsets: n, mtb };
}
export function trustRowsOfLedger(recs) {
  const out = [];
  (recs || []).forEach((r) => {
    const f = r && r.league && finalFromResult(r.result); if (!f || !Array.isArray(r.markets)) return;
    r.markets.forEach((q) => {
      const pick = q && (q.heldPick || q.pick); if (!pick || pick === "NO PLAY" || !q.side || REMOVED_MARKETS.has(String(q.k))) return;
      const g = gradeOf({ marketKey: q.k, side: q.side, line: q.line }, actualOf(q.k, f)); if (g !== "win" && g !== "loss") return;
      out.push({ lg: r.league, t: Number(r.start), win: g === "win", play: true });
    });
  });
  return out;
}
export async function leagueTrustPass(env, now) {
  now = now || Date.now();
  const recs = await readRange(env, LG.kind, now - LEAGUE_TRUST_RULES.WINDOW_DAYS * DAY, now, LG.key, LG.at);
  const rows = trustRowsOfLedger(recs);
  const prev = (await getJson(env, TRUST_KEY, null)).value;
  const next = evaluateLeagues(rows, prev, now);
  await putJson(env, TRUST_KEY, next);
  return { rows: rows.length, counts: next.counts };
}
/* TN-EDGE-LM-V1: the minimum edge per league + market (worker/edge-learn.js), from the last 120 days of the settled ledger,
   twice a day (120 ledger day files a pass) */
export const EDGE_KEY = "edge-learn.json", EDGE_EVERY = 12 * 3600e3;
export function edgeRowsOfLedger(recs) {
  const out = [];
  (recs || []).forEach((r) => {
    const f = r && r.league && finalFromResult(r.result); if (!f) return;
    out.push(...edgeRowsOfRecord(r, (q) => REMOVED_MARKETS.has(String(q.k)) ? null : gradeOf({ marketKey: q.k, side: q.side, line: q.line }, actualOf(q.k, f))));
  });
  return out;
}
export async function edgeLearnPass(env, now) {
  now = now || Date.now();
  const recs = await readRange(env, LG.kind, now - EDGE_RULES.windowDays * DAY, now, LG.key, LG.at);
  const rows = edgeRowsOfLedger(recs), prev = (await getJson(env, EDGE_KEY, null)).value;
  const next = tuneAll(rows, prev, now);
  await putJson(env, EDGE_KEY, next);
  return { rows: rows.length, changes: next.changelog.length - ((prev && prev.changelog) || []).length };
}
export async function edgeLearnGet(env) {
  const d = (await getJson(env, EDGE_KEY, null)).value;
  if (!d) return { ok: true, at: 0, minEdge: {}, counts: {}, changelog: [], rules: EDGE_RULES, note: "first check runs within 12 hours" };
  return { ok: true, at: d.at, minEdge: edgePublic(d), counts: d.counts || {}, changelog: d.changelog || [], rules: EDGE_RULES };
}
export async function leagueTrustGet(env) {
  const d = (await getJson(env, TRUST_KEY, null)).value;
  return d ? Object.assign({ ok: true }, d) : { ok: true, at: 0, leagues: {}, log: [], counts: {}, rules: LEAGUE_TRUST_RULES, note: "first check runs within the hour" };
}
export async function rebuildDerived(env) {
  const all = (await list(env, "finals/")).filter((k) => /finals\/\d{4}-\d{2}-\d{2}\.json$/.test(k)).sort();
  const old = oldFinalsKeys(all, Date.now()); await remove(env, old); /* sorted by day, so the old files are the first ones */
  const keys = all.slice(old.length).slice(-BACKFILL_DAYS);
  await pruneShards(env, PK.kind, PICKS_KEEP_DAYS); await pruneShards(env, LG.kind, LEDGER_KEEP_DAYS); await pruneShards(env, "serve", FINALS_KEEP_DAYS);
  const rows = [];
  for (const k of keys) { const { value } = await getJson(env, k, { rows: {} }); Object.values(value.rows || {}).forEach((r) => { if (leagueAllowed(r.cat, r.tn, r.h, r.a)) rows.push(r); }); }
  const catCut = Date.now() - 60 * DAY;
  const cats = catStats(rows.filter((r) => r.t >= catCut));
  const ratingsRaw = fitRatings(rows);
  const ratings = {}; Object.entries(ratingsRaw).forEach(([nm, v]) => { ratings[nameKey(nm)] = v; });
  const ids = {}; rows.forEach((r) => { if (r.hid) ids[r.hid] = nameKey(r.h); if (r.aid) ids[r.aid] = nameKey(r.a); }); /* competitor id -> name key */
  /* Elo per gender from the same finals, chronological (shown on the page as a cross-check; not used until backtested) */
  const elo = {}; const pools = new Map();
  rows.filter((r) => !isDoubles(r.h, r.a) && !isSimulated(r.cat)).map((r) => ({ r, f: finalOf(r) })).filter((x) => x.f).sort((a, b) => a.r.t - b.r.t).forEach(({ r, f }) => {
    const g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    try { P.update({ t: r.t, a: nameKey(r.h), b: nameKey(r.a), winner: f.sa > f.sb ? "a" : "b", level: levelOf(r.cat), slam: /(australian open|french open|roland garros|us open|wimbledon)/i.test(String(r.tn || "")) && !/qualif/i.test(String(r.tn || "")), walkover: false }); } catch (_e) { /* a row earlier than the last one processed: skip (retirements never get here: finalOf keeps only Ended matches) */ }
  });
  pools.forEach((P) => P.players.forEach((pl, id) => { elo[id] = [Math.round(pl.r * 10) / 10, pl.n]; }));
  const derived = { at: Date.now(), days: keys.length, from: keys.length ? keys[0].slice(7, 17) : null, matches: rows.length, cats, ratings, elo, ids };
  await putJson(env, "derived.json", derived);
  return { days: keys.length, matches: rows.length, cats: Object.keys(cats).length, players: Object.keys(ratings).length };
}

/* One cron pass (every 5 minutes). SportyBet is asked for ONE thing here: a line-snapshot page, at most one
   request per run and only when the gate's spacing (10 min floor) allows it. Live runs on 17 Dec 2026 showed
   SportyBet refusing (bizCode 19411) requests sent less than 10 min after another one.
   Everything else uses Sportradar match_info (SportyBet event ids ARE Sportradar match ids):
     - harvest: every match the snapshot listed is watched; from 1 h after its start its Sportradar final is
       fetched (HARVEST_PER_PASS per run, each id at most every 15 min) and stored as history -> player history,
       ratings, Elo and category stats. SportyBet's results list is no longer read.
     - settlement of stored picks and ledger rows (stored final, else Sportradar), every 10 min
   Each run stays under the free plan's 50 outgoing requests: 1 SportyBet + 15 harvest + 15 settlement. */
const SETTLE_EVERY = 10 * 60e3, RUN_MS = 5 * 60e3, HARVEST_PER_PASS = 15, HARVEST_RECHECK = 15 * 60e3, WATCH_KEEP = 2 * DAY;
/* slot = how often the gate currently lets a read through (5 min, or its spacing rounded up to whole runs) */
export function snapshotDue(snap, now, slot) {
  if (!snap || !snap.pageAt || snap.partial) return true;
  const oldest = Math.min(...Object.values(snap.pageAt));
  return now - oldest >= (snap.nPages || 1) * (slot || RUN_MS) - 30e3; /* 30 s slack for cron start jitter */
}
export function slotOf(gapMs) { return Math.max(RUN_MS, Math.ceil((Number(gapMs) || 0) / RUN_MS) * RUN_MS); }
export function pickJob(meta, snap, now, slot) { return snapshotDue(snap, now, slot) ? "snapshot" : null; }

/* the watch list: every match the snapshot listed, until Sportradar has its final (or it is 2 days old) */
export function watchAdd(watch, snap, now) {
  let added = 0; (snap && snap.events || []).forEach((c) => { if (!c || !c.id || watch[c.id] || !(c.t > now - WATCH_KEEP)) return; watch[c.id] = { t: c.t, cat: c.cat, tn: c.tn, tid: c.tid, h: c.h, a: c.a, hid: c.hid || null, aid: c.aid || null }; added++; });
  return added;
}
export function watchDue(watch, now, max) {
  return Object.entries(watch).filter(([, w]) => w.t < now - 60 * 60e3 && !(w.c && now - w.c < HARVEST_RECHECK - 15e3)).sort((x, y) => x[1].t - y[1].t).slice(0, max);
}
/* a Sportradar row + what the snapshot knew -> the SportyBet tournament shape storeRows files */
export function harvestTournament(w, id, row) {
  return { id: w.tid, name: w.tn, categoryName: w.cat, events: [{ eventId: id, estimateStartTime: w.t, matchStatus: row.st, status: 3, setScore: row.ss, gameScore: (row.g || []).map((x) => x.join(":")),
    homeTeamName: w.h, awayTeamName: w.a, homeTeamId: w.hid, awayTeamId: w.aid, sport: { category: { name: w.cat, tournament: { id: w.tid, name: w.tn } } } }] };
}
async function harvest(env, snap, now) {
  const wj = await getJson(env, "watch.json", { m: {} }); const watch = (wj.value && wj.value.m) || {};
  Object.keys(watch).forEach((id) => { if (!(watch[id].t > now - WATCH_KEEP)) delete watch[id]; });
  const added = watchAdd(watch, snap, now), tours = []; let asked = 0, done = 0;
  for (const [id, w] of watchDue(watch, now, HARVEST_PER_PASS)) {
    asked++; w.c = now;
    const row = srRowOf(await srMatch(id, 300), id);
    if (row && (row.st === "Ended" || isTerminal(row))) { tours.push(harvestTournament(w, id, row)); delete watch[id]; done++; }
  }
  const st = tours.length ? await storeRows(env, tours) : { days: 0, stored: 0, newFinals: 0 };
  await putJson(env, "watch.json", { at: now, m: watch });
  return Object.assign({ watching: Object.keys(watch).length, added, asked, finals: done }, st);
}

/* TN-CB-FALLBACK-V1: Sportradar's tennis fixture list for one day, compacted and kept 3 h in R2 (read through the
   same gismo address as /sr/gismo; no SportyBet request) */
async function srDayCompact(env, date) {
  const k = "srid/day-5-" + date + ".json", now = Date.now();
  const got = (await getJson(env, k, null)).value;
  if (got && Array.isArray(got.games) && now - Number(got.at || 0) < 3 * 3600e3) return got.games;
  try {
    const r = await fetch(GISMO + "sport_matches/5/" + date + "/1", { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } });
    if (r.ok) { const games = srCompactDay(await r.json()); if (games.length) { await putJson(env, k, { at: now, games }); return games; } }
  } catch (_e) {}
  return got && Array.isArray(got.games) ? got.games : [];
}
/* the served list, rebuilt on every pass: Cloudbet's lines are read again after REBUILD_MS whatever state SportyBet is in */
export async function cbFallbackStep(env, meta, snap, cb, now) {
  const age = snapshotAgeMs(snap, now), out = { snapshotAgeMin: Number.isFinite(age) ? Math.round(age / 60e3) : null, keyed: !!(cb && cb.keyed) };
  if (!cb) return Object.assign(out, { served: meta.served ? "unchanged (no Cloudbet access in this pass)" : "snapshot" }); /* the manual /tn/cron route leaves the served copy as the cron built it */
  if (!cb.keyed) {
    if (meta.served) { try { await env.BRAIN_BUCKET.delete(PREFIX + SERVED_KEY); } catch (_d) {} meta.served = null; await edgePutText("snapshot", "", 1).catch(() => null); }
    return Object.assign(out, { served: "snapshot" });
  }
  let sup = (await getJson(env, SUPPLEMENT_KEY, null)).value;
  if (!sup || now - Number(sup.at || 0) >= REBUILD_MS) {
    const prev = sup; sup = await buildSupplement({ cbFixtures: cb.fixtures, srDay: (d) => srDayCompact(env, d) }, now);
    if (sup.errors.length && prev) sup = keepMissing(sup, prev, now); /* Cloudbet did not answer for a day: that day's last lines stay */
    await putJson(env, SUPPLEMENT_KEY, sup);
    out.built = { n: sup.n, skipped: sup.skipped, errors: sup.errors };
  }
  const served = servedSnapshot(snap, sup, now), text = JSON.stringify(served);
  await env.BRAIN_BUCKET.put(PREFIX + SERVED_KEY, text, { httpMetadata: { contentType: "application/json" } });
  await edgePutText("snapshot", text, 300);
  meta.served = { at: now, cloudbet: served.cloudbet.n };
  return Object.assign(out, { served: "snapshot+cloudbet", cloudbet: served.cloudbet.n, _snap: served });
}

export async function cronPass(env, ctx, cb) {
  if (!hasStore(env)) return { ok: false, error: "no_store" };
  const meta = (await getJson(env, "meta.json", {})).value || {}; const now = Date.now(); const log = {};
  const snap = (await getJson(env, SNAPSHOT_KEY, null)).value;
  /* the gate decides the pace: while it is paused, or its next free slot is more than ~2 min away, the
     run sends nothing to SportyBet (a request now would only be refused and lengthen SportyBet's timeout) */
  let gs = null; try { gs = await gateStatus(env); } catch (_e) { gs = null; }
  const waitUntil = gs ? Math.max(Number(gs.pausedUntil) || 0, Number(gs.nextAt) || 0) : 0;
  const job = waitUntil > now + 110e3 ? null : pickJob(meta, snap, now, slotOf(gs && gs.gapMs)); log.job = job;
  if (waitUntil > now + 110e3) log.wait = { until: waitUntil, gapMs: gs.gapMs, paused: (Number(gs.pausedUntil) || 0) > now };
  let snapNow = snap;
  /* Design: Cloudbet's lines go out first, whatever SportyBet does; its page, when one is due, is merged in afterwards */
  const serve = async () => { try { log.cbFallback = Object.assign({}, log.cbFallback, await cbFallbackStep(env, meta, snapNow, cb, now)); } catch (e) { log.cbFallback = { error: String(e && e.message || e) }; } };
  await serve();
  if (job === "snapshot") {
    try { const r = await refreshSnapshot(env, meta, snap); log.snapshot = r; if (r.ok) { meta.lastSnapshot = now; snapNow = (await getJson(env, SNAPSHOT_KEY, null)).value || snap; } meta.lastSnapshotErr = r.ok ? (r.partial ? "partial" : null) : (r.error || "failed"); }
    catch (e) { log.snapshot = { error: String(e && e.message || e) }; meta.lastSnapshotErr = log.snapshot.error; }
  }
  if (snapNow !== snap) await serve();
  if (log.cbFallback && log.cbFallback._snap) { snapNow = log.cbFallback._snap; delete log.cbFallback._snap; } /* finals are collected for the Cloudbet matches too */
  /* finals from Sportradar for the matches the snapshot listed (no SportyBet request) */
  try { log.harvest = await harvest(env, snapNow, now); if (log.harvest.finals) meta.lastCollect = now; meta.lastCollectErr = null; } catch (e) { log.harvest = { error: String(e && e.message || e) }; meta.lastCollectErr = log.harvest.error; }
  /* one time: the single picks.json / ledger.json files move into day files (worker/shards.js) */
  if (!meta.sharded) { try { log.migrate = await migrateStores(env); meta.sharded = now; } catch (e) { log.migrate = { error: String(e && e.message || e) }; } }
  /* one time: picks and ledger entries of the removed markets are deleted */
  if (meta.purged !== PURGE_VERSION) { try { log.purge = await purgeRemovedMarkets(env); meta.purged = PURGE_VERSION; } catch (e) { log.purge = { error: String(e && e.message || e) }; } }
  /* settlement reads stored finals and Sportradar, never SportyBet: every 10 min, and right after new finals */
  if (!meta.lastSettle || now - meta.lastSettle >= SETTLE_EVERY || (log.harvest && log.harvest.newFinals)) { try { log.settle = await settleStored(env); meta.lastSettle = now; } catch (e) { log.settle = { error: String(e && e.message || e) }; } }
  /* PUSH-V1: one grouped phone notification for the picks this pass settled (works with the app closed) */
  if (log.settle && Array.isArray(log.settle.notify)) { const items = log.settle.notify; delete log.settle.notify; if (items.length) log.push = await pushSettled(env, TN_PUSH_CFG, items); }
  /* derived tables every 2 h; sooner while they are still empty and this run stored the first finals */
  const fresh = (log.harvest && log.harvest.newFinals) || 0;
  if (!meta.derivedAt || now - meta.derivedAt > DERIVED_EVERY || (fresh && !(meta.derivedN > 0))) { try { log.derived = await rebuildDerived(env); meta.derivedAt = now; meta.derivedN = log.derived.matches || 0; } catch (e) { log.derived = { error: String(e && e.message || e) }; } }
  /* LEAGUE-TRUST-V1: hourly league grades from the settled ledger */
  if (!meta.trustAt || now - meta.trustAt >= TRUST_EVERY) { try { log.trust = await leagueTrustPass(env, now); meta.trustAt = now; } catch (e) { log.trust = { error: String(e && e.message || e) }; } }
  /* TN-EDGE-LM-V1: minimum edge per league + market, twice a day */
  if (!meta.edgeAt || now - meta.edgeAt >= EDGE_EVERY) { try { log.edge = await edgeLearnPass(env, now); meta.edgeAt = now; } catch (e) { log.edge = { error: String(e && e.message || e) }; } }
  meta.lastPass = now; meta.lastLog = log; await putJson(env, "meta.json", meta);
  return { ok: true, log };
}

/* ---------------- derived reads ---------------- */
/* /tn/pool (audit issues 2 and 3): the hourly GitHub run keeps the Sportradar history pool and fits ratings / Elo /
   category stats from it in Node (no Cloudflare CPU limit). The worker only stores what it is given:
     GET                 pool.json as stored (the run merges new rows into it)
     POST ?part=rows     the merged pool, stored as sent (not parsed here: it can be several MB)
     POST ?part=derived  { ratings, elo, eloS, fatigue, ids, cats, matches, from } -> 32 rating shards + pool-cats.json + pool-meta.json
     POST ?part=params   { tau, n0, h2hK, gain, se, n } from the weekly backtest, only when its hold-out gain passed -> pool-meta.json */
const POOL_MAX_BYTES = 40 * 1024 * 1024;
async function poolRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  if (request.method === "GET") { const o = await env.BRAIN_BUCKET.get(PREFIX + "pool.json"); return new Response(o ? await o.text() : '{"rows":[]}', { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }); }
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const part = url.searchParams.get("part");
  if (part === "rows") {
    const buf = await request.arrayBuffer(); if (buf.byteLength > POOL_MAX_BYTES) return json({ ok: false, error: "too_large" }, 413);
    const head = new TextDecoder().decode(buf.slice(0, 12)); if (!/^\{"rows":\[/.test(head)) return json({ ok: false, error: "bad_pool" }, 400);
    await env.BRAIN_BUCKET.put(PREFIX + "pool.json", buf, { httpMetadata: { contentType: "application/json" } });
    return json({ ok: true, bytes: buf.byteLength });
  }
  if (part === "derived") {
    let b; try { b = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
    const okPair = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(Number(x)));
    if (!b || typeof b.ratings !== "object" || typeof b.ids !== "object") return json({ ok: false, error: "bad_derived" }, 400);
    const sh = Array.from({ length: 32 }, () => ({ r: {}, e: {}, id: {} })), at = Date.now(); let players = 0;
    Object.entries(b.ratings).forEach(([k, v]) => { if (!okPair(v)) return; sh[Number(shardOf(k))].r[k] = v; players++; });
    Object.entries(b.elo || {}).forEach(([k, v]) => { if (okPair(v)) sh[Number(shardOf(k))].e[k] = v; });
    /* surface Elo [hard, n, clay, n, grass, n] (upgrade 3) in the same shard, so /tn/ratings reads nothing extra */
    Object.entries(b.eloS || {}).forEach(([k, v]) => { if (Array.isArray(v) && v.length === 6 && v.every((x) => Number.isFinite(Number(x)))) { const o = sh[Number(shardOf(k))]; (o.s || (o.s = {}))[k] = v.map(Number); } });
    Object.entries(b.ids).forEach(([cid, k]) => { if (/^sr:competitor:\d{1,12}$/.test(cid) && typeof k === "string") sh[Number(shardOf("id:" + cid))].id["id:" + cid] = k; });
    for (let i = 0; i < 32; i++) await putJson(env, "ratings/" + String(i).padStart(2, "0") + ".json", sh[i]);
    const cats = {}; Object.entries(b.cats || {}).forEach(([k, v]) => { if (v && Number.isFinite(v.n) && Number.isFinite(v.avgTotal) && Number.isFinite(v.p3) && Number.isFinite(v.mtb)) cats[k] = v; });
    await putJson(env, "pool-cats.json", { at, cats });
    const prev = (await getJson(env, "pool-meta.json", null)).value || {};
    await putJson(env, "pool-meta.json", { at, matches: Number(b.matches) || 0, from: b.from || null, players, fatigue: cleanFatigue(b.fatigue), params: prev.params || null });
    return json({ ok: true, players, cats: Object.keys(cats).length });
  }
  if (part === "params") {
    /* upgrade 5: the weekly backtest's constants, only sent when its hold-out gain passed (tools/backtest.mjs);
       kept in pool-meta.json so /tn/ratings returns them with no extra read */
    let b; try { b = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
    const P = cleanParams(b); if (!P) return json({ ok: false, error: "bad_params" }, 400);
    const prev = (await getJson(env, "pool-meta.json", null)).value || {};
    await putJson(env, "pool-meta.json", Object.assign({}, prev, { params: P }));
    return json({ ok: true, params: P });
  }
  return json({ ok: false, error: "part_required" }, 400);
}

export function cleanFatigue(f) {
  if (!f || typeof f !== "object") return null; const one = (x) => (x && Number.isFinite(Number(x.b)) && Number.isFinite(Number(x.se)) ? { b: Number(x.b), se: Number(x.se), use: x.use === true } : null);
  return { n: Number(f.n) || 0, g: one(f.g), m: one(f.m) };
}
/* tau 0.05-1, n0 0-20, h2hK 1-50, and the hold-out evidence that justified them */
export function cleanParams(b) {
  if (!b || typeof b !== "object") return null; const n = (x) => Number(x), inR = (x, lo, hi) => Number.isFinite(n(x)) && n(x) >= lo && n(x) <= hi;
  if (!inR(b.tau, 0.05, 1) || !inR(b.n0, 0, 20) || !inR(b.h2hK, 1, 50) || !(n(b.gain) > 2 * n(b.se)) || !(n(b.n) >= 100)) return null;
  return { tau: n(b.tau), n0: n(b.n0), h2hK: n(b.h2hK), gain: n(b.gain), se: n(b.se), n: n(b.n), at: Date.now() };
}

async function derived(env) { return (await getJson(env, "derived.json", null)).value; }

export async function backendRoute(request, url, env, ctx, json) {
  const p = url.pathname;
  if (p.startsWith("/sporty/")) { if (request.method !== "GET" && p !== "/sporty/book") return json({ ok: false, error: "method_not_allowed" }, 405); return sportyRoute(p.slice(8), request, url, env, ctx, json); }
  if (p.startsWith("/sr/gismo/")) return gismoRoute(p.slice(10), ctx);
  if ((p === "/tn/picks" || p === "/tn/ledger" || p === "/tn/fast" || p === "/tn/pool") && request.method === "POST" && !(await writeAllowed(request, env))) return json({ ok: false, error: "locked", message: "PIN required" }, 401);
  if (p === "/tn/picks") return picksRoute(request, url, env, json);
  if (p === "/tn/ledger") return ledgerRoute(request, url, env, json);
  if (p === "/tn/predictions") return predictionsRoute(env, json);
  if (p === "/tn/league-trust") return hasStore(env) ? json(await leagueTrustGet(env)) : json({ ok: false, error: "no_store" }, 503); /* LEAGUE-TRUST-V1 */
  if (p === "/tn/min-edge") return hasStore(env) ? json(await edgeLearnGet(env)) : json({ ok: false, error: "no_store" }, 503); /* TN-EDGE-LM-V1 */
  if (p === "/tn/fast") return fastRoute(request, url, env, json);
  if (p === "/tn/pool") return poolRoute(request, url, env, json);
  if (p === "/tn/serve") {
    /* serve / return statistics of finished matches: ids=<sportradar match id>@<start ms>,... (at most 40) */
    if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
    const ids = String(url.searchParams.get("ids") || "").split(",").map((x) => { const [id, t] = x.split("@"); return { id: String(id || "").replace(/^sr:match:/, ""), t: Number(t) }; }).filter((x) => /^\d{1,12}$/.test(x.id) && x.t > 0).slice(0, 40);
    /* fixture=<id>@<start ms>: also the court of the upcoming match (Sportradar ground, asked once per match) */
    const fq = String(url.searchParams.get("fixture") || "").split("@"), fixture = /^(sr:match:)?\d{1,12}$/.test(fq[0] || "") && Number(fq[1]) > 0 ? { id: fq[0].replace(/^sr:match:/, ""), t: Number(fq[1]) } : null;
    if (!ids.length && !fixture) return json({ ok: false, error: "ids_required" }, 400);
    return json(Object.assign({ ok: true }, await serveStats(env, ids, { fixture })));
  }
  if (p === "/tn/health") {
    const meta = hasStore(env) ? (await getJson(env, "meta.json", {})).value || {} : {};
    const snap = await loadSnapshot(env); let gate = null; try { gate = await gateStatus(env); } catch (e) { gate = { error: String(e && e.message || e) }; }
    const snapInfo = snap ? { at: snap.at, ageMs: Date.now() - snap.at, sportyAt: snap.sportyAt || null, cloudbet: snap.cloudbet || null, provider: snap.provider || null, n: snap.n, pages: snap.pages, totalNum: snap.totalNum, partial: !!snap.partial, nPages: snap.nPages || null, pageSize: snap.pageSize || null, next: snap.next || null, newestAt: snap.newestAt || null, skipped: snap.skipped, issues: (snap.issues || []).length } : null;
    return json({ ok: true, store: hasStore(env), locked: TN_LOCK.configured(env), gateMode: gateMode(env), gate, snapshot: snapInfo, lastPass: meta.lastPass || null, lastJob: (meta.lastLog && meta.lastLog.job) || null, listPageSize: meta.snapSize || null, collectPage: meta.collectPage || null, lastSnapshot: meta.lastSnapshot || null, lastSnapshotErr: meta.lastSnapshotErr || null, lastCollect: meta.lastCollect || null, lastCollectErr: meta.lastCollectErr || null, lastSettle: meta.lastSettle || null, backfilledTo: meta.backfillDay || null, derivedAt: meta.derivedAt || null, lastLog: meta.lastLog || null });
  }
  if (p === "/tn/cats") {
    /* the Sportradar pool (last 60 days, fitted by the hourly run) first; the worker's own finals until it exists */
    const pc = hasStore(env) ? (await getJson(env, "pool-cats.json", null)).value : null;
    const d = pc && pc.cats && Object.keys(pc.cats).length ? pc : (hasStore(env) ? await derived(env) : null); const cats = {};
    Object.entries((d && d.cats) || {}).forEach(([k, v]) => { if (v.n >= CATS_MIN_N) cats[k] = v; });
    return json({ ok: true, at: d && d.at || null, minN: CATS_MIN_N, cats, held: Object.keys((d && d.cats) || {}).length - Object.keys(cats).length, source: d === pc ? "Sportradar pool" : "worker finals" });
  }
  if (p === "/tn/ratings") {
    const names = String(url.searchParams.get("names") || "").split("|").map((x) => x.trim()).slice(0, 20);
    const ids = String(url.searchParams.get("ids") || "").split("|").map((x) => x.trim()).slice(0, 20);
    /* the pool ratings (Sportradar histories, 365 days; ratings/NN.json shards) first, the worker's own finals second */
    const d = hasStore(env) ? await derived(env) : null; const rows = {}, elo = {}, eloS = {}, shards = new Map(); let fromPool = 0; const fin = {}, finElo = {}; /* finals-fit answers, used only when no name is in the pool */
    const shard = async (k) => { const n = shardOf(k); if (!shards.has(n)) shards.set(n, hasStore(env) ? (await getJson(env, "ratings/" + n + ".json", null)).value : null); return shards.get(n); };
    const pm = hasStore(env) ? (await getJson(env, "pool-meta.json", null)).value : null;
    for (let i = 0; i < names.length; i++) {
      const nm = names[i]; if (!nm) continue;
      let k = null; if (pm && ids[i]) { const sh = await shard("id:" + ids[i]); k = sh && sh.id && sh.id["id:" + ids[i]] || null; }
      k = k || nameKey(nm); const sh = pm ? await shard(k) : null;
      if (sh && sh.r && sh.r[k]) { rows[nm] = sh.r[k]; if (sh.e && sh.e[k]) elo[nm] = sh.e[k]; if (sh.s && sh.s[k]) eloS[nm] = sh.s[k]; fromPool++; continue; }
      const byId = ids[i] && d && d.ids && d.ids[ids[i]]; const k2 = byId || nameKey(nm); if (d && d.ratings && d.ratings[k2]) fin[nm] = d.ratings[k2]; if (d && d.elo && d.elo[k2]) finElo[nm] = d.elo[k2];
    }
    /* one scale per answer: each ridge fit centres on its own population (worker/results.js fitRatings), and the pool
       includes ITF while the finals fit does not, so a pool value and a finals value are never compared */
    if (!fromPool) { Object.assign(rows, fin); Object.assign(elo, finElo); }
    return json({ ok: true, at: (pm && pm.at) || (d && d.at) || null, rows, elo, eloS, fatigue: (pm && pm.fatigue) || null, params: (pm && pm.params) || null, basis: fromPool ? "opponent-adjusted game-share log-odds from the Sportradar pool (365 days)" : "opponent-adjusted game-share log-odds from stored SportyBet finals", window: pm ? { matches: pm.matches, from: pm.from, players: pm.players } : d ? { days: d.days, from: d.from, matches: d.matches } : null });
  }
  if (p === "/tn/history") {
    const name = String(url.searchParams.get("name") || "").trim(), id = String(url.searchParams.get("id") || "").trim();
    if (!name && !id) return json({ ok: false, error: "name_required" }, 400);
    if (!hasStore(env)) return json({ ok: true, rows: [] });
    if (id) { const k = "id:" + id; const { value } = await getJson(env, "players/" + shardOf(k) + ".json", { p: {} }); const rows = (value.p && value.p[k]) || []; if (rows.length || !name) return json({ ok: true, by: "id", rows }); }
    const k = nameKey(name); const { value } = await getJson(env, "players/" + shardOf(k) + ".json", { p: {} });
    return json({ ok: true, by: "name", rows: (value.p && value.p[k]) || [] });
  }
  if (p === "/tn/cron" && request.method === "POST") {
    if (!(await writeAllowed(request, env))) return json({ ok: false, error: "locked" }, 401);
    const meta = hasStore(env) ? (await getJson(env, "meta.json", {})).value || {} : {};
    if (meta.lastPass && Date.now() - meta.lastPass < 2 * 60e3) return json({ ok: false, error: "too_soon", lastPass: meta.lastPass }, 429);
    return json(await cronPass(env, ctx));
  }
  return null;
}
