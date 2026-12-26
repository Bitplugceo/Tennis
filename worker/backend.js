import TNEngine from "../engine/tn-engine.js";
import { buildSupplement, keepMissing, servedSnapshot, snapshotAgeMs, srCompactDay, SUPPLEMENT_KEY, SERVED_KEY, REBUILD_MS } from "./cb-fallback.js";
import { refreshSnapshot, SNAPSHOT_KEY, loadSnapshot, loadSnapshotText, bookSelections, cleanSelections, edgePutText, SPORT } from "./sporty.js";
import { leagueAllowed, sportyShape } from "./sb-lines.js";
import { gateStatus, gateMode } from "./gate.js";
import { srMatch, srRowOf, srLiveEvent } from "./sr.js";
import { getJson, putJson, update, list, hasStore, remove, PREFIX } from "./store.js";
import { readRange, writeRows, migrateLegacy, pruneShards, purgeRows } from "./shards.js";
import { serveStats } from "./serve.js";
import { compactEvent, isTerminal, isEnded, isRetiredStatus, isDoubles, isSimulated, finalOf, isVoidStatus, historyRow, settleFromRow, mtbPossibleOf, ledgerResultOf, actualOf, gradeOf, sideFits, catStats, fitRatings, nameKey, shardOf, genderOf, REMOVED_MARKETS } from "./results.js";

const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const DAY = 864e5;
export const FINALS_KEEP_DAYS = 730, PLAYER_KEEP_DAYS = 365;
const CATS_MIN_N = 150, HISTORY_KEEP = 30, PICKS_KEEP_DAYS = 120, LEDGER_KEEP_DAYS = 365, BACKFILL_DAYS = 120, DERIVED_EVERY = 2 * 3600e3;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* Design: With a PIN set, every request needs the unlock token, reads included. */
import { TN_LOCK } from "./lock-instance.js";
import { pushSettled, pushItemOf } from "./push.js";
import { evaluateLeagues, LEAGUE_TRUST_RULES } from "./league-trust.js";
import { configLab, ruleName } from "./config-lab.js";
import { edgeRowsOfRecord, tuneAll, edgePublic, EDGE_RULES } from "./edge-learn.js";
export const TN_PUSH_CFG = { engine: "tn", name: "Tennis", subject: "https://bitplugceo.github.io/TheBetCeo-Tennis/", watch: false };
export async function writeAllowed(request, env) { return TN_LOCK.allowed(request, env); }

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
  const noSnap = () => json({ bizCode: -1, error: "no_snapshot", message: "The line snapshot has not been built yet (the cron builds it page by page, one SportyBet request at least 30 minutes apart)." }, 503);
  if (sub === "snapshot") {
    const text = await loadSnapshotText(env); if (!text) return noSnap();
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
      /* LOCKED NOTE #700: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const mine = ev.filter((c) => want.has(String(c.tid))); return sb({ tournaments: groupTournaments(mine), totalNum: mine.length }, meta);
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
    const askedIds = [...new Set(String(url.searchParams.get("ids") || "").split(",").map((x) => x.trim()).filter(Boolean))];
    /* LOCKED NOTE #187: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const ids = askedIds.filter((x) => /^sr:match:\d{1,12}$/.test(x)).slice(0, 25), missing = askedIds.filter((x) => !ids.includes(x));
    const events = [];
    /* six at a time: one after the other a full page of matches took longer than the phone waits */
    /* LOCKED NOTE #422: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    for (let i = 0; i < ids.length; i += 6) (await Promise.all(ids.slice(i, i + 6).map(async (id) => [id, srLiveEvent(await srMatch(id, 30), id)]))).forEach(([id, e]) => { if (e) events.push(e); else missing.push(id); });
    return sb({ tournaments: events.length ? [{ id: "sportradar", name: "in-play (Sportradar)", events }] : [] }, { source: "Sportradar match_info", at: Date.now(), asked: ids.length, missing });
  }

  if (sub === "book") {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    if (!(await writeAllowed(request, env))) return json({ ok: false, error: "locked", message: "PIN required" }, 401);
    if (Number(request.headers.get("Content-Length") || 0) > 65536) return json({ ok: false, error: "body_too_large" }, 413);
    let body; try { const t = await request.text(); if (t.length > 65536) return json({ ok: false, error: "body_too_large" }, 413); body = JSON.parse(t); } catch (_e) { return json({ ok: false, error: "invalid_json" }, 400); }
    const c = cleanSelections(body && body.selections); if (c.error) return json({ ok: false, error: c.error }, 400);
    const r = await bookSelections(env, c.selections); const status = r.status; delete r.status;
    return json(Object.assign(r, { selections: c.selections.length }), status);
  }
  return json({ ok: false, error: "not_found" }, 404);
}

async function gismoRoute(path, ctx) {
  /* LOCKED NOTE #551: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!/^[a-z_]+(\/[A-Za-z0-9:_.-]+)*$/.test(path) || /(^|\/)\.+(\/|$)/.test(path)) return new Response(JSON.stringify({ doc: [{ event: "exception", data: { message: "bad path" } }] }), { status: 400, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
  const ttl = /^(match_info|match_timeline|match_detailsextended|live)/.test(path) ? 30 : 600;
  const cache = caches.default, ck = new Request("https://tn-gismo-cache.local/" + path);
  /* LOCKED NOTE #470: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let hit = null; try { hit = await cache.match(ck); } catch (_e) { /* without the cache the source is asked */ } if (hit) { const h = new Headers(hit.headers), left = ttl - Math.floor((Date.now() - Number(h.get("X-At"))) / 1000); h.set("Access-Control-Allow-Origin", "*"); h.set("Cache-Control", left > 0 ? "max-age=" + left : "no-store"); /* the browser keeps it only for the time that is left */ return new Response(hit.body, { status: 200, headers: h }); }
  let res; try { res = await fetch(GISMO + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } }); } catch (e) { return new Response(JSON.stringify({ doc: [{ event: "exception", data: { message: "fetch failed: " + String(e && e.message || e) } }] }), { status: 502, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }); }
  const text = await res.text();
  const out = new Response(text, { status: res.status, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=" + ttl, "X-At": String(Date.now()) } });
  /* LOCKED NOTE #185: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let cacheable = false; if (res.ok) { try { const j = JSON.parse(text); cacheable = !!(j && Array.isArray(j.doc) && j.doc.length && !j.doc.some((d) => d && d.event === "exception")); } catch (_e) {} }
  if (cacheable) { const kept = (async () => cache.put(ck, out.clone()))().catch(() => null); /* the answer is good, also when it can not be kept */ if (ctx && ctx.waitUntil) ctx.waitUntil(kept); else await kept; }
  /* LOCKED NOTE #385: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  else out.headers.set("Cache-Control", "no-store"); /* a failed answer is never kept, by the browser neither */
  return out;
}

/* a pick can only be settled when its market is one of ours and its side belongs to that market */
/* LOCKED NOTE #785: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const pickValid = (p) => p && typeof p === "object" && typeof p.signature === "string" && p.signature.length > 0 && p.signature.length <= 300 && typeof p.eventId === "string" && p.eventId.length > 0 && p.eventId.length <= 60 && Number(p.eventDate) > 0 && Number.isFinite(Number(p.eventDate)) && typeof p.marketKey === "string" && (REMOVED_MARKETS.has(p.marketKey) /* counted and dropped further on */ || sideFits(p.marketKey, p.side));
const sameBet = (a, b) => a && b && a.marketKey === b.marketKey && a.side === b.side && Number(a.line) === Number(b.line);

const PK = { kind: "picks", key: (r) => r.sig, time: (r) => Number(r.p && r.p.eventDate), at: (r) => Number(r.settled) || Number(r.at) || 0 };
const LG = { kind: "ledger", key: (r) => r.eventId, time: (r) => Number(r.start), at: (r) => Number(r.at) || 0 };
const afterOf = (url) => { const a = Number(url.searchParams.get("after")); return a > 0 ? a : 0; };
const STALE_PENDING_MS = 7 * DAY; /* Design: a pick with no result 7 days after its match is dropped, never left hanging */
const sinceOf = (url, keepDays) => { const s = Number(url.searchParams.get("since")); const floor = Date.now() - keepDays * DAY; return Number.isFinite(s) && s > floor ? s : floor; };
/* Design: Lines only; no price is stored. The removed markets are never accepted, served or settled. */
const PRICE_FIELDS = ["odds", "marketPrice", "ev", "pFair", "noVig", "mEdge", "oddsUsed", "midOdds", "bufferPrice", "priced", "noPrice", "closeOdds", "closeFair", "closeAt", "closeNote", "closeCheckedAt", "o1", "o2", "fair1"];
const dropPrices = (o) => { if (o && typeof o === "object") PRICE_FIELDS.forEach((k) => { delete o[k]; }); return o; };
const keptPick = (r) => !!(r && r.p && !r.del && !REMOVED_MARKETS.has(String(r.p.marketKey)));
export function stripLedgerRow(r) {
  if (!r || typeof r !== "object") return r;
  const keep = (q) => !(q && REMOVED_MARKETS.has(String(q.k)));
  if (Array.isArray(r.markets)) r.markets = r.markets.filter(keep).map(dropPrices);
  if (r.windows && typeof r.windows === "object") Object.keys(r.windows).forEach((w) => { if (Array.isArray(r.windows[w])) r.windows[w] = r.windows[w].filter(keep).map(dropPrices); });
  /* LOCKED NOTE #553: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (r.fin && Array.isArray(r.fin.r)) r.fin.r = r.fin.r.filter(keep).map(dropPrices);
  return r;
}
export const PURGE_VERSION = "2026-12-26-no-prices";
export async function purgeRemovedMarkets(env) {
  /* LOCKED NOTE #707: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const picks = await purgeRows(env, PK.kind, (r) => (keptPick(r) ? Object.assign(r, { p: dropPrices(r.p) }) : r && r.del ? { sig: r.sig, del: true, at: r.at, p: { eventDate: r.p && r.p.eventDate } } /* of a deleted pick only the mark stays */ : null));
  const ledger = await purgeRows(env, LG.kind, stripLedgerRow);
  return { picks, ledger };
}
export async function migrateStores(env) {
  const a = await migrateLegacy(env, PK.kind, "picks.json", PK.key, PK.time), b = await migrateLegacy(env, LG.kind, "ledger.json", LG.key, LG.time);
  await remove(env, ["fast.json"]);
  return { picks: a, ledger: b };
}
/* Design: Your pick and the auto pick on the same bet are one pick, on every device. */
export function dedupeSameBet(rows) {
  const slot = (x) => [x.p.eventId, x.p.marketKey, String(x.p.side || "").toLowerCase(), Number(x.p.line)].join("|"), first = new Map();
  /* LOCKED NOTE #386: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  rows.forEach((x) => { if (!x || !x.p || !x.p.eventId) return; const k = slot(x), o = first.get(k), lean = (y) => (y.p.lean === true ? 1 : 0); if (!o || lean(x) < lean(o) || lean(x) === lean(o) && (Number(x.p.createdAt) || 0) < (Number(o.p.createdAt) || 0)) first.set(k, x); }); /* a hidden lean never stands in the place of a real pick */
  return rows.filter((x) => !x || !x.p || !x.p.eventId || first.get(slot(x)) === x);
}
/* when the owner last wanted this pick: made, or brought back from a backup */
/* LOCKED NOTE #601: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const made = (p) => { const t = Number(p.createdAt) || 0; return t > Date.now() + 60e3 ? 0 : t; }; /* a time that is still to come says nothing */
const aliveAt = (p) => Math.max(made(p), Math.min(Number(p.back) || 0, Date.now() + 60e3));
/* the deletions of the last 30 days, of matches of any day: a phone asks for a few days only, and still hears of an old pick that was deleted */
/* LOCKED NOTE #415: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const GONE_KEY = "picks-gone.json";
export const keepGone = (rows, list, now) => { list.forEach((x) => { if (Number(x.at) > (Number(rows[x.sig]) || 0)) rows[x.sig] = Number(x.at); }); Object.keys(rows).forEach((k) => { if (!(rows[k] > now - 30 * DAY)) delete rows[k]; }); return rows; };
async function picksRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store", message: "R2 binding BRAIN_BUCKET is not configured" }, 503);
  if (request.method === "GET") {
    const since = sinceOf(url, PICKS_KEEP_DAYS), after = afterOf(url), dead = Date.now() - STALE_PENDING_MS;
    const all = await readRange(env, PK.kind, since, Date.now() + 7 * DAY, PK.key, PK.at, newerPick), late = Object.entries((await getJson(env, GONE_KEY, { rows: {} })).value.rows || {}).map(([sig, at]) => ({ sig, at: Number(at) })).filter((x) => !all.some((y) => y.sig === x.sig)), deleted = late.concat(all.filter((x) => x.del > 0 && (!after || Number(x.at) > after)).map((x) => ({ sig: x.sig, at: x.del })));
    const rows = dedupeSameBet(all.filter((x) => Number(x.p && x.p.eventDate) >= since && keptPick(x) && !(x.p.nowOff === true && x.status === "pending" && Number(x.p.eventDate) <= Date.now()) && !(x.status === "pending" && Number(x.p.eventDate) < dead)
      /* LOCKED NOTE #387: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      && (!after || Math.max(Number(x.settled) || 0, Number(x.at) || 0) > after))).map((x) => Object.assign({}, x, { p: dropPrices(x.p) }));
    return json({ ok: true, n: rows.length, rows, deleted });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  /* Design: a pick deleted on one phone is gone on every phone. The row keeps the time of the delete, so no copy brings it back */
  if (Array.isArray(body && body.deleted)) {
    /* LOCKED NOTE #469: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const gone = body.deleted.slice(0, 200).filter((x) => x && typeof x.sig === "string" && x.sig.length > 0 && x.sig.length <= 300 && Number(x.at) > 0 && Number(x.eventDate) > 0).map((x) => ({ sig: x.sig, del: Math.min(Number(x.at), Date.now()) /* a phone whose clock is ahead */, p: { eventDate: Number(x.eventDate) } }));
    let n = 0;
    /* LOCKED NOTE #480: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    await writeRows(env, PK.kind, gone, PK.key, PK.time, (ex, r) => { /* a pick that never came here: the deletion is kept, so that no other phone brings it */ if (!ex || !ex.p) { n++; return { sig: r.sig, status: "deleted", actual: null, settled: 0, del: r.del, at: Date.now(), p: { eventDate: r.p.eventDate, signature: r.sig } }; } if (aliveAt(ex.p) > r.del || ex.del >= r.del) return undefined; n++; ex.del = r.del; ex.at = Date.now(); return ex; });
    if (gone.length) await update(env, GONE_KEY, { rows: {} }, (v) => { v.rows = keepGone(v.rows || {}, gone.map((x) => ({ sig: x.sig, at: x.del })), Date.now()); });
    return json({ ok: true, deleted: n });
  }
  /* Design: a result typed in by the owner is kept here too, and taken back when it is taken back */
  const byHand = (row) => { const q = row.p, st = String(q.resultStatus || "");
    if (q.manual === true && /^(win|loss|push|void)$/.test(st) && (st === "void" || Number.isFinite(Number(q.actual)) && q.actual !== null && q.actual !== "" && typeof q.actual !== "boolean")) { row.status = st; if (st === "void") delete row.score; /* a void pick has no final score */ row.actual = st === "void" ? null : Number(q.actual); row.settled = Number(q.settledAt) || Date.now(); row.by = "manual"; delete row.note; }
    else if (row.by === "manual" && st === "pending") { row.status = "pending"; row.actual = null; row.settled = 0; delete row.by; delete row.score; }
    return row; };
  /* a result typed in by hand reaches the stored pick also when that one has moved to another line since: the score that was typed decides it again */
  /* LOCKED NOTE #384: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #481: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const handOnly = (ex, q) => { const st = String(q.resultStatus || ""); if (st === "pending" && q.manual !== true && ex.by === "manual" && Number(q.handBackAt) > Number(ex.settled)) { ex.p = Object.assign({}, ex.p, { resultStatus: "pending", handBackAt: q.handBackAt }); ["manual", "actual", "settledAt"].forEach((k) => { delete ex.p[k]; }); ex.at = Date.now(); return byHand(ex); } /* taken back by hand */ if (q.manual !== true || !/^(win|loss|push|void)$/.test(st) || ex.by === "manual" && !(Number(q.settledAt) > Number(ex.settled))) return undefined; const same = sameBet(ex.p, q), now = same || st === "void" ? st : ex.p.marketKey === q.marketKey ? gradeOf(ex.p, q.actual) : null; if (!now) return undefined;
    ex.p = Object.assign({}, ex.p, { manual: true, resultStatus: now, actual: q.actual, settledAt: q.settledAt }); ex.at = Date.now(); return byHand(ex); };
  const picks = Array.isArray(body && body.picks) ? body.picks : null;
  if (!picks || !picks.length || picks.length > 200) return json({ ok: false, error: "picks_array_required" }, 400);
  const bad = picks.findIndex((p) => !pickValid(p)); if (bad >= 0) return json({ ok: false, error: "invalid_pick", index: bad }, 400);
  /* LOCKED NOTE #796: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const outcome = { map: new Map(), set(k, v) { if (!this.map.has(k)) this.map.set(k, v); } }; /* a pick that stands twice in one post is counted as what it was the first time */
  const cut = Date.now() - PICKS_KEEP_DAYS * DAY;
  const dropped = picks.filter((p) => REMOVED_MARKETS.has(p.marketKey)).length;
  const incoming = picks.filter((p) => Number(p.eventDate) >= cut && !REMOVED_MARKETS.has(p.marketKey)).map((p) => { const clean = dropPrices(JSON.parse(JSON.stringify(p))); if (Number(clean.createdAt) > Date.now() + 60e3) clean.createdAt = Date.now(); if (Number(clean.movedAt) > Date.now() + 60e3 && Number(clean.movedAt) < Number(clean.eventDate)) clean.movedAt = Date.now(); /* a phone whose clock is ahead */ delete clean.synced; delete clean.syncFail; return { sig: p.signature, p: clean }; });
  await writeRows(env, PK.kind, incoming, PK.key, PK.time, (ex, r) => {
    if (!ex) { outcome.set(r.sig, "added"); return byHand({ sig: r.sig, status: "pending", actual: null, settled: 0, p: r.p, at: Date.now() }); }
    /* LOCKED NOTE #414: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (ex.del) { outcome.set(r.sig, "updated"); if (!(aliveAt(r.p) > ex.del) || (r.p.src === "shadow" || r.sig.startsWith("auto|")) && !(Number(r.p.back) > ex.del)) return undefined; return byHand({ sig: r.sig, status: "pending", actual: null, settled: 0, p: r.p, at: Date.now() }); }
    /* Design: a pick moves with the bookmaker's line until the match starts, or is NO PLAY. The newest move counts, and only one made before the start; an older copy changes nothing */
    const was = Number(ex.p && ex.p.movedAt) || 0, now = Number(r.p.movedAt) || 0; if (was > now || now > was && !(now < Number(ex.p.eventDate) && ex.status === "pending")) { outcome.set(r.sig, "updated"); return handOnly(ex, r.p); }
    /* a copy made before the stored one, from a phone that was offline, changes nothing but a result typed in by the owner */
    if (was === now && Math.max(aliveAt(r.p), Number(r.p.updatedAt) || 0) < Math.max(aliveAt(ex.p), Number(ex.p.updatedAt) || 0)) { outcome.set(r.sig, "updated");
      /* LOCKED NOTE #316: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (r.p.manual !== true && r.p.handBackAt) return handOnly(ex, r.p); if (r.p.manual !== true || !sameBet(ex.p, r.p)) return undefined; const q = r.p; ex.p = Object.assign({}, ex.p, { manual: true, resultStatus: q.resultStatus, actual: q.actual, settledAt: q.settledAt }); ex.at = Date.now(); return byHand(ex); }
    /* a bet does not change any more once the match has begun or the pick is settled */
    if (!sameBet(ex.p, r.p) && (ex.status !== "pending" || !(Date.now() < Number(ex.p.eventDate)))) { outcome.set(r.sig, "updated"); return handOnly(ex, r.p); }
    if (!sameBet(ex.p, r.p)) { ex.status = "pending"; ex.actual = null; ex.settled = 0; delete ex.score; ex.note = "re-run changed the bet"; }
    ex.p = r.p; ex.at = Date.now(); outcome.set(r.sig, "updated"); return byHand(ex);
  });
  const added = [...outcome.map.values()].filter((v) => v === "added").length;
  return json({ ok: true, added, updated: outcome.map.size - added, dropped });
}

export const FAST_MAX_AGE = 6 * 3600e3, FAST_MAX_BYTES = 24000, FAST_MAX_ROWS = 400;
/* LOCKED NOTE #190: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function fastValid(s) { return !!(s && typeof s === "object" && /^sr:match:\d+$/.test(String(s.id || "")) && Number(s.at) > 0 && Number(s.start) > 0 && typeof s.A === "string" && typeof s.B === "string" && s.inputs && typeof s.inputs === "object" && new TextEncoder().encode(JSON.stringify(s)).length <= FAST_MAX_BYTES); }
export function fastPrune(rows, now) { Object.keys(rows).forEach((k) => { const r = rows[k]; if (!r || Number(r.start) <= now || now - Number(r.at) > FAST_MAX_AGE) delete rows[k]; }); const ks = Object.keys(rows); if (ks.length > FAST_MAX_ROWS) ks.sort((a, b) => rows[a].at - rows[b].at).slice(0, ks.length - FAST_MAX_ROWS).forEach((k) => delete rows[k]); return rows; }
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
    /* LOCKED NOTE #795: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const ex = known[s.id]; if (ex && Number(ex.at) > Number(s.at) && (await getJson(env, fastKey(s.id), null)).value) continue; /* the list can name a file that was never written */
    /* LOCKED NOTE #549: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    await putJson(env, fastKey(s.id), s); known[s.id] = { at: Number(s.at), start: Number(s.start) }; /* two of one match in one batch: the newest stays */ fresh.push(s); saved++;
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
  /* LOCKED NOTE #566: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const stored = new Set(); /* the rows that were taken, each on its own: an older double does not take the newer one out of the count */
  /* LOCKED NOTE #538: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  await writeRows(env, LG.kind, rows.map((r) => { const clean = stripLedgerRow(JSON.parse(JSON.stringify(r))); delete clean.synced; if (!(Number(clean.at) > 0)) clean.at = 0; if (Number(clean.at) > Date.now() + 60e3) clean.at = Date.now(); /* without a time it never takes the place of one with a time */ clean.rx = Date.now(); return clean; }), LG.key, LG.time, (ex, clean) => {
    if (ex && ex.result) { if (!clean.result) clean.result = ex.result; }
    /* Design: the last prediction before the match counts; an older copy hands over its result and nothing else */
    /* LOCKED NOTE #413: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (ex && (Number(ex.at) > Number(clean.at) || Number(clean.at) >= Number(ex.start) && Number(ex.at) < Number(ex.start))) { /* one made after the start never takes the place of one made before it */
      if (!clean.result || ex.result) { stored.delete(clean); return undefined; }
      stored.add(clean); return Object.assign({}, ex, { result: clean.result, rx: clean.rx });
    }
    stored.add(clean); return clean;
  });
  return json({ ok: true, stored: stored.size });
}

async function predictionsRoute(env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  /* LOCKED NOTE #792: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const now = Date.now(), rows = (await readRange(env, LG.kind, now, now + 2 * DAY, LG.key, LG.at)).filter((x) => x && x.fin && Array.isArray(x.fin.r) && Number(x.start) > now).map((x) => Object.assign({}, x.fin, { id: x.eventId, t: Number(x.start), at: Number(x.at) })); /* which match it is, is said by the row, never by what is packed in it */
  return json({ ok: true, at: now, n: rows.length, rows });
}

export async function storeRows(env, tournaments) {
  const byDay = new Map();
  (tournaments || []).forEach((t) => { if (!t || !Array.isArray(t.events)) return; t.events.forEach((e) => { if (!e || typeof e !== "object") return; const row = compactEvent(e, t); if (!row.id || !row.t || !isTerminal(row)) return; if (!leagueAllowed(row.cat, row.tn, row.h, row.a)) row.out = true; const d = utcDay(row.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(row); }); });
  /* LOCKED NOTE #317: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const fresh = []; let stored = 0; const same = (x) => JSON.stringify([x.st, x.ss, x.g, x.h, x.a, x.hid, x.aid, x.cat, x.tn, x.tid, x.t, x.code]);
  for (const [d, rows] of byDay) {
    let moved = [], turn = [];
    await update(env, "finals/" + d + ".json", () => ({ day: d, rows: {} }), (v) => {
      let changed = false, n = 0; moved = []; turn = []; v.rows = v.rows || {};
      rows.forEach((r) => { const ex = v.rows[r.id];
        /* a match whose kind of event is not ours any more goes out again */
        if (r.out) { if (ex) { turn.push({ r: ex, ex, gone: true }); delete v.rows[r.id]; changed = true; } return; }
        /* LOCKED NOTE #179: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        /* LOCKED NOTE #602: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        if (ex && same(ex) === same(r)) { if (isEnded(r) && ex.nf > 0) { ex.nf--; changed = true; turn.push({ r: ex, ex, again: true }); } return; } if (!ex) moved.push(r.id); if (isEnded(r)) turn.push({ r, ex: ex || null }); else if (isEnded(ex)) turn.push({ r: ex, ex, gone: true }); v.rows[r.id] = Object.assign(r, { sa: Date.now(), nf: 2 /* filed again when it comes again: the history may have failed after this was written */ }); changed = true; n++; });
      turn.n = n; if (!changed) return false; v.at = Date.now();
    });
    stored += turn.n || 0;
    /* a match that was moved leaves the days beside it, so it never counts twice */
    if (moved.length) for (const step of [-2, -1, 1, 2]) { const key = "finals/" + utcDay(Date.parse(d) + step * DAY) + ".json", { value } = await getJson(env, key, null), left = moved.filter((id) => value && value.rows && value.rows[id]); if (!left.length) continue;
      left.forEach((id) => { const was = value.rows[id], x = turn.find((y) => y.r.id === id); if (x) x.ex = x.ex || was; else if (isEnded(was)) turn.push({ r: was, ex: was, gone: true }); });
      /* LOCKED NOTE #320: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      await update(env, key, { rows: {} }, (v) => { let n = 0; left.forEach((id) => { if (v.rows && v.rows[id]) { delete v.rows[id]; n++; } }); return n ? v : false; }); }
    fresh.push(...turn);
  }
  const shards = new Map();
  const file = (k, hr) => { const s = shardOf(k); if (!shards.has(s)) shards.set(s, []); shards.get(s).push([k, hr]); };
  /* LOCKED NOTE #416: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  fresh.forEach(({ r, ex, gone }) => { let hr = historyRow(r); if (!hr) { hr = ex && historyRow(ex); if (!hr) return; gone = true; } /* corrected to something that is no played match any more: the old one goes out */
    /* a final taken back, or one that turns out to be a doubles match, leaves the last matches of the players */
    /* LOCKED NOTE #321: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (gone || isDoubles(r.h, r.a) || isSimulated(r.cat)) { if (ex) [[ex.h, ex.hid], [ex.a, ex.aid]].forEach(([nm, id]) => { if (nm) file(nameKey(nm), Object.assign({ gone: true }, hr)); if (id) file("id:" + id, Object.assign({ gone: true }, hr)); }); return; }
    const nowKeys = new Set(); [[r.h, r.hid], [r.a, r.aid]].forEach(([nm, id]) => { nowKeys.add(nameKey(nm)); file(nameKey(nm), hr); if (id) { nowKeys.add("id:" + id); file("id:" + id, hr); } });
    if (ex) [[ex.h, ex.hid], [ex.a, ex.aid]].forEach(([nm, id]) => { const k = nameKey(nm); if (nm && !nowKeys.has(k)) file(k, Object.assign({ gone: true }, hr)); if (id && !nowKeys.has("id:" + id)) file("id:" + id, Object.assign({ gone: true }, hr)); }); });
  for (const [s, items] of shards) {
    await update(env, "players/" + s + ".json", { p: {} }, (v) => {
      v.p = v.p || {};
      items.forEach(([k, hr]) => { const a = (v.p[k] || []).filter((x) => x && x.id !== hr.id); if (!hr.gone) a.push(hr); a.sort((x, y) => y.t - x.t); v.p[k] = a.slice(0, HISTORY_KEEP); });
      prunePlayers(v.p, Date.now());
    });
  }
  return { days: byDay.size, stored, newFinals: fresh.filter((x) => !x.gone && !x.again).length };
}

async function loadDays(env, days, memo) {
  const out = new Map();
  /* LOCKED NOTE #784: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const d of days) { if (!memo.has(d)) memo.set(d, ((await getJson(env, "finals/" + d + ".json", { rows: {} })).value || {}).rows || {}); Object.entries(memo.get(d)).forEach(([k, v]) => { if (!v || typeof v !== "object") return; /* one broken row does not stop the day */ const ex = out.get(k); if (!ex || (Number(v.sa) || 0) >= (Number(ex.sa) || 0)) out.set(k, v); }); }
  return out;
}
const daysAround = (t) => [utcDay(t - DAY), utcDay(t), utcDay(t + DAY)];

const SR_PER_PASS = 15, SETTLE_LOOKBACK_DAYS = 14;
/* Design: a match moved over midnight leaves its pick in two files. A deletion counts first, unless the pick was brought back after it; then a result, then the newest move, then the time of storing */
/* LOCKED NOTE #315: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const goneNow = (x, y) => Number(x.del) > 0 && !(Number(y.del) >= Number(x.del)) && !(!y.del && y.p && aliveAt(y.p) > Number(x.del));
export const newerPick = (a, b) => (goneNow(a, b) - goneNow(b, a) || (Number(b.del) > 0) - (Number(a.del) > 0) || (Number(a.settled) > 0) - (Number(b.settled) > 0) || (Number(a.p && a.p.movedAt) || 0) - (Number(b.p && b.p.movedAt) || 0) || (Number(a.at) || 0) - (Number(b.at) || 0)) >= 0;
const SETTLE_CHECKS_KEY = "settle-checks.json";
export function settleTurn(due, checks, now, max) {
  /* LOCKED NOTE #798: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const last = (id) => (checks[id] > 0 && checks[id] <= now + 60e3 ? checks[id] : 0); /* a time that is still to come says nothing */
  return new Set([...due].filter(([id, t]) => !last(id) || now - last(id) >= (now - t > DAY ? 6 * 3600e3 : 9 * 60e3)).sort((a, b) => last(a[0]) - last(b[0]) || a[1] - b[1]).slice(0, max).map((x) => x[0]));
}
/* a stored row that can not be graded (ended, with a score nobody can read) does not keep the second source away */
/* LOCKED NOTE #319: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const usable = (row) => !!row && (isVoidStatus(row.st) || isRetiredStatus(row.st) || !!finalOf(row));
export async function settleStored(env) {
  const memo = new Map(); const now = Date.now(); const settled = new Map(), resultIds = new Set();
  const pending = (await readRange(env, PK.kind, now - (SETTLE_LOOKBACK_DAYS + 1) * DAY, now + 7 * DAY, PK.key, PK.at, newerPick)).filter((x) => x.status === "pending" && keptPick(x) && x.p.nowOff !== true && Number(x.p && x.p.eventDate) < now - 30 * 60e3 && Number(x.p.eventDate) > now - SETTLE_LOOKBACK_DAYS * DAY);
  const verdicts = new Map();
  let srUsed = 0; const srRows = new Map(), mute = [];
  const open = (await readRange(env, LG.kind, now - 7 * DAY, now, LG.key, LG.at)).filter((x) => !x.result && Number(x.start) < now - 45 * 60e3 && Number(x.start) > now - 7 * DAY);
  /* Design: the look-ups of a pass go to the matches not asked about for the longest time, and a match a day past its start
     is asked again every 6 h only, so matches with no final can never use up the look-ups of the others */
  const due = new Map(), checks = (await getJson(env, SETTLE_CHECKS_KEY, null)).value || {};
  for (const [id, t] of [...pending.map((x) => [x.p.eventId, Number(x.p.eventDate)]), ...open.map((x) => [x.eventId, Number(x.start)])]) { if (due.has(id) || !(t < now - 45 * 60e3)) continue; if (!usable((await loadDays(env, daysAround(t), memo)).get(id))) due.set(id, t); }
  const turn = settleTurn(due, checks, now, SR_PER_PASS), seen = {}; due.forEach((_t, id) => { if (checks[id]) seen[id] = checks[id]; }); turn.forEach((id) => { seen[id] = now; });
  if (turn.size || Object.keys(checks).length !== Object.keys(seen).length) await putJson(env, SETTLE_CHECKS_KEY, seen);
  const srRow = async (id) => { if (srRows.has(id)) return srRows.get(id); if (!turn.has(id)) return null; srUsed++; const m = await srMatch(id, 600); if (!m) mute.push(id); const r = srRowOf(m, id); srRows.set(id, r); return r; };
  let opt = null; const optOf = async () => opt || (opt = { mtbPossible: mtbPossibleOf(((await getJson(env, "derived.json", null)).value || {}).cats) });
  for (const x of pending) { const rows = await loadDays(env, daysAround(Number(x.p.eventDate)), memo); const own = rows.get(x.p.eventId), row = usable(own) ? own : Number(x.p.eventDate) < now - 45 * 60e3 ? await srRow(x.p.eventId) : null; const s = settleFromRow(x.p, row, row && isRetiredStatus(row.st) ? await optOf() : null); if (s) verdicts.set(x.sig, s); }
  /* LOCKED NOTE #420: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (verdicts.size) await writeRows(env, PK.kind, pending.filter((x) => verdicts.has(x.sig)), PK.key, PK.time, (r, x) => { const s = verdicts.get(x.sig); if (!r || !s || r.status !== "pending" || !sameBet(r.p, x.p)) { settled.delete(x.sig); return undefined; } /* the result of the old line never goes to a pick that was moved meanwhile */ r.status = s.status; r.actual = s.actual; if (s.score) r.score = s.score; r.settled = Date.now(); r.note = s.note; r.by = "worker"; settled.set(x.sig, pushItemOf(r.p, s.status, s.actual)); return r; });
  const results = new Map();
  for (const x of open) { const rows = await loadDays(env, daysAround(Number(x.start)), memo); const own = rows.get(x.eventId), r = ledgerResultOf(usable(own) ? own : await srRow(x.eventId)); if (r) results.set(x.eventId, r); }
  if (results.size) await writeRows(env, LG.kind, open.filter((x) => results.has(x.eventId)), LG.key, LG.time, (r, x) => { if (!r || r.result) { resultIds.delete(x.eventId); return undefined; } r.result = results.get(r.eventId); r.resAt = Date.now(); resultIds.add(x.eventId); return r; });
  /* the source gave no answer at all: it is asked again within the hour, not six hours later */
  /* LOCKED NOTE #811: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (mute.length) await putJson(env, SETTLE_CHECKS_KEY, Object.assign(seen, Object.fromEntries(mute.map((id) => [id, now - 5 * 3600e3]))));
  return { picks: settled.size, ledger: resultIds.size, pendingChecked: pending.length, ledgerChecked: open.length, sportradar: srUsed, notify: [...settled.values()] };
}

export function prunePlayers(p, now) { const cut = now - PLAYER_KEEP_DAYS * DAY; let n = 0; Object.keys(p).forEach((k) => { const a = p[k]; if (!Array.isArray(a) || !a.length || !(Math.max(...a.map((x) => Number(x && x.t) || 0)) >= cut)) { delete p[k]; n++; } }); return n; }
export function oldFinalsKeys(keys, now) { const cut = utcDay(now - FINALS_KEEP_DAYS * DAY); return keys.filter((k) => { const m = /finals\/(\d{4}-\d{2}-\d{2})\.json$/.exec(k); return m && m[1] < cut; }); }
const levelOf = (cat) => /^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : "other";
/* Design: A league that performs poorly is paused by itself and reopened by itself when its shadow picks win again. */
export const TRUST_KEY = "league-trust.json", TRUST_EVERY = 3600e3;
function finalFromResult(res) {
  if (!res || !Array.isArray(res.sets) || !res.sets.length) return null;
  const sets = res.sets.map((x) => (Array.isArray(x) && x.length >= 2 ? [Number(x[0]), Number(x[1])] : [NaN, NaN])), n = sets.length, mtb = !!res.mtb;
  /* LOCKED NOTE #541: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (sets.some((x) => !x.every((y) => Number.isInteger(y) && y >= 0) || x[0] === x[1])) return null; /* one broken set never stops the learning */
  let gA = 0, gB = 0, sa = 0, sb = 0;
  sets.forEach((x, i) => { if (x[0] > x[1]) sa++; else sb++; if (mtb && i === n - 1) { if (x[0] > x[1]) gA++; else gB++; } else { gA += x[0]; gB += x[1]; } });
  return { sets, sa, sb, gA, gB, total: gA + gB, nsets: n, mtb };
}
/* Design: a whole-number line is played with the half point in the pick's favour (OVER 22 as 21.5, UNDER 22 as 22.5), so it is graded there */
/* LOCKED NOTE #563: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function playedLine(side, line) { const n = Number(line); return line !== null && line !== undefined && line !== "" && typeof line !== "boolean" && Number.isInteger(n) ? n + (side === "OVER" || side === "B" ? -0.5 : 0.5) : line; }
/* a market that stands twice in one match counts once */
/* LOCKED NOTE #812: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const onceEach = (list) => { const seen = new Set(); return list.filter((q) => { if (!q || seen.has(String(q.k))) return false; seen.add(String(q.k)); return true; }); };
export function trustRowsOfLedger(recs) {
  const out = [];
  (recs || []).forEach((r) => {
    const f = r && r.league && finalFromResult(r.result); if (!f || !Array.isArray(r.markets)) return;
    onceEach(r.markets).forEach((q) => {
      const pick = q && (q.heldPick || q.pick); if (!pick || pick === "NO PLAY" || !q.side || REMOVED_MARKETS.has(String(q.k))) return;
      const g = gradeOf({ marketKey: q.k, side: q.side, line: playedLine(q.side, q.line) }, actualOf(q.k, f)); if (g !== "win" && g !== "loss") return;
      out.push({ lg: r.league, t: Number(r.start), win: g === "win", play: true });
    });
  });
  return out;
}
/* the settled picks of all versions, each with the settings it was made under, for the Config lab */
const LAB_NAME = { tg: "Total match games", gh: "Game handicap", pa: "Player A games", pb: "Player B games", sh: "Set handicap", ft: "First set total games", fh: "First set handicap" };
export function labRows(recs) {
  const out = [];
  (recs || []).forEach((r) => {
    const f = r && r.league && finalFromResult(r.result); if (!f || !Array.isArray(r.markets)) return;
    onceEach(r.markets).forEach((q) => {
      if (!q || !LAB_NAME[q.k] || !q.pick || q.pick === "NO PLAY" || !q.side) return;
      const g = gradeOf({ marketKey: q.k, side: q.side, line: playedLine(q.side, q.line) }, actualOf(q.k, f)); if (g !== "win" && g !== "loss") return;
      out.push({ win: g === "win", set: { "Rule of the engine": ruleName(String((r.fin && r.fin.m) || "")), "Formula": r.build, "Strength model": r.model, ["Minimum edge, " + r.league + ", " + LAB_NAME[q.k]]: q.me === null || q.me === undefined ? "" : Math.round(1000 * Number(q.me)) / 10 } });
    });
  });
  return out;
}
export async function leagueTrustPass(env, now) {
  now = now || Date.now();
  const every = await readRange(env, LG.kind, now - LEAGUE_TRUST_RULES.WINDOW_DAYS * DAY, now, LG.key, LG.at), { mv, recs } = sameFormula(every);
  const rows = trustRowsOfLedger(recs);
  /* LOCKED NOTE #539: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const kept = await getJson(env, TRUST_KEY, null); if (kept.unreadable) throw new Error("store_corrupt:" + TRUST_KEY); /* a pause is not forgotten because its file can not be read */
  let prev = kept.value;
  /* LOCKED NOTE #814: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (prev && mv && prev.mv !== mv) prev = { leagues: {}, log: Object.keys(prev.leagues || {}).filter((lg) => ["paused", "probation"].includes((prev.leagues[lg] || {}).state)).map((lg) => ({ at: now, lg, from: prev.leagues[lg].state, to: "new", why: "new formula: the record starts again" })).concat(prev.log || []) };
  /* LOCKED NOTE #137: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const next = Object.assign(evaluateLeagues(rows, prev, now), { mv: mv || (prev && prev.mv) || "", config: configLab(labRows(every)) });
  await putJson(env, TRUST_KEY, next);
  return { rows: rows.length, counts: next.counts };
}
/* Design: only the formula that plays now is judged. A new version starts with a clean record; a pause or a learnt edge belongs to the version that earned it. */
export function sameFormula(recs) {
  /* LOCKED NOTE #562: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  recs = (recs || []).filter((r) => r && !(Number(r.at) > Date.now() + 36e5)); /* a phone whose clock is ahead does not name the formula */
  /* LOCKED NOTE #132: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* the background run always opens the newest page; a phone may still hold an older one */
  const bg = (recs || []).reduce((a, r) => (r && r.bg && r.build && (!a || Number(r.at) > Number(a.at)) ? r : a), null); if (bg) return { mv: String(bg.build), recs: recs.filter((r) => r && String(r.build || "") === String(bg.build)) };
  /* the version that appeared last: a phone still open on the old app must not bring the old one back */
  const first = new Map(); (recs || []).forEach((r) => { if (r && r.build) { const b = String(r.build), at = Number(r.at) || 0; if (!first.has(b) || at < first.get(b)) first.set(b, at); } });
  const mv = [...first].sort((a, b) => b[1] - a[1]).map((x) => x[0])[0] || ""; return { mv, recs: mv ? recs.filter((r) => r && String(r.build || "") === mv) : recs || [] };
}
export const EDGE_KEY = "edge-learn.json", EDGE_EVERY = 12 * 3600e3;
export function edgeRowsOfLedger(recs) {
  const out = [];
  (recs || []).forEach((r) => {
    const f = r && r.league && finalFromResult(r.result); if (!f) return;
    out.push(...edgeRowsOfRecord(r, (q) => REMOVED_MARKETS.has(String(q.k)) ? null : gradeOf({ marketKey: q.k, side: q.side, line: playedLine(q.side, q.line) }, actualOf(q.k, f))));
  });
  return out;
}
export async function edgeLearnPass(env, now) {
  now = now || Date.now();
  const { mv, recs } = sameFormula(await readRange(env, LG.kind, now - EDGE_RULES.windowDays * DAY, now, LG.key, LG.at));
  /* LOCKED NOTE #565: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const rows = edgeRowsOfLedger(recs).filter((r) => r.t <= now && r.t >= now - EDGE_RULES.windowDays * DAY), kept = await getJson(env, EDGE_KEY, null); if (kept.unreadable) throw new Error("store_corrupt:" + EDGE_KEY); let prev = kept.value;
  if (prev && mv && prev.mv !== mv) prev = { changelog: prev.changelog || [] };
  const next = Object.assign(tuneAll(rows, prev, now), { mv: mv || (prev && prev.mv) || "" });
  await putJson(env, EDGE_KEY, next);
  /* LOCKED NOTE #567: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { rows: rows.length, changes: next.changelog.filter((x) => x.at === now).length };
}
export async function edgeLearnGet(env) {
  const got = await getJson(env, EDGE_KEY, null), d = got.value; if (got.unreadable) return { ok: false, error: "store_corrupt" };
  if (!d) return { ok: true, at: 0, minEdge: {}, counts: {}, changelog: [], rules: EDGE_RULES, note: "first check runs within 12 hours" };
  return { ok: true, at: d.at, minEdge: edgePublic(d), counts: d.counts || {}, changelog: d.changelog || [], rules: EDGE_RULES };
}
export async function leagueTrustGet(env) {
  const got = await getJson(env, TRUST_KEY, null), d = got.value; if (got.unreadable) return { ok: false, error: "store_corrupt" };
  return d ? Object.assign({ ok: true }, d) : { ok: true, at: 0, leagues: {}, log: [], counts: {}, rules: LEAGUE_TRUST_RULES, note: "first check runs within the hour" };
}
export async function rebuildDerived(env) {
  const all = (await list(env, "finals/")).filter((k) => /finals\/\d{4}-\d{2}-\d{2}\.json$/.test(k)).sort();
  const old = oldFinalsKeys(all, Date.now()); await remove(env, old);
  /* LOCKED NOTE #564: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const firstDay = utcDay(Date.now() - BACKFILL_DAYS * DAY), keys = all.slice(old.length).filter((k) => k.slice(-15, -5) > firstDay); /* the last days, not the last files */
  await pruneShards(env, PK.kind, PICKS_KEEP_DAYS); await pruneShards(env, LG.kind, LEDGER_KEEP_DAYS); await pruneShards(env, "serve", FINALS_KEEP_DAYS);
  const one = new Map();
  for (const k of keys) { const { value } = await getJson(env, k, { rows: {} }); Object.values(value.rows || {}).forEach((r) => { if (!leagueAllowed(r.cat, r.tn, r.h, r.a)) return; const ex = one.get(r.id); if (!ex || (Number(r.sa) || 0) >= (Number(ex.sa) || 0)) one.set(r.id, r); }); }
  const rows = [...one.values()];
  const catCut = Date.now() - 60 * DAY;
  const cats = catStats(rows.filter((r) => r.t >= catCut));
  const ratingsRaw = fitRatings(rows);
  const ratings = {}; Object.entries(ratingsRaw).forEach(([nm, v]) => { const k = nameKey(nm); if (!ratings[k] || v[1] > ratings[k][1]) ratings[k] = v; });
  const ids = {}; rows.forEach((r) => { if (r.hid) ids[r.hid] = nameKey(r.h); if (r.aid) ids[r.aid] = nameKey(r.a); });
  const elo = {}; const pools = new Map();
  rows.filter((r) => !isDoubles(r.h, r.a) && !isSimulated(r.cat)).map((r) => ({ r, f: finalOf(r) })).filter((x) => x.f).sort((a, b) => a.r.t - b.r.t).forEach(({ r, f }) => {
    const g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    try { P.update({ t: r.t, a: nameKey(r.h), b: nameKey(r.a), winner: f.sa > f.sb ? "a" : "b", level: levelOf(r.cat), slam: /\b(australian open|french open|roland garros|us open|wimbledon)\b/i.test(String(r.tn || "")) && !/qualif/i.test(String(r.tn || "")), walkover: false }); } catch (_e) { }
  });
  pools.forEach((P) => P.players.forEach((pl, id) => { if (!elo[id] || pl.n > elo[id][1]) elo[id] = [Math.round(pl.r * 10) / 10, pl.n]; }));
  const derived = { at: Date.now(), days: keys.length, from: keys.length ? keys[0].slice(7, 17) : null, matches: rows.length, cats, ratings, elo, ids };
  await putJson(env, "derived.json", derived);
  return { days: keys.length, matches: rows.length, cats: Object.keys(cats).length, players: Object.keys(ratings).length };
}

const SETTLE_EVERY = 10 * 60e3, RUN_MS = 5 * 60e3, HARVEST_PER_PASS = 15, HARVEST_RECHECK = 15 * 60e3, WATCH_KEEP = 2 * DAY;
export function snapshotDue(snap, now, slot) {
  if (!snap || !snap.pageAt || snap.partial) return true;
  /* LOCKED NOTE #710: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const read = Object.values(snap.pageAt).map(Number).filter((t) => t > 0 && t < now + 864e5); if (!read.length) return true; /* no time that can be read: it is read anew */
  return now - Math.min(...read) >= (Number(snap.nPages) > 0 ? Number(snap.nPages) : 1) * (slot || RUN_MS) - 30e3;
}
export function slotOf(gapMs) { return Math.max(RUN_MS, Math.ceil((Number(gapMs) || 0) / RUN_MS) * RUN_MS); }
export function pickJob(meta, snap, now, slot) { return snapshotDue(snap, now, slot) ? "snapshot" : null; }

export function watchAdd(watch, snap, now) {
  /* LOCKED NOTE #552: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let added = 0; (snap && snap.events || []).forEach((c) => { if (!c || !c.id || !(c.t > now - WATCH_KEEP)) return; if (watch[c.id]) { const w = watch[c.id]; w.t = c.t; /* the match was moved: the new start counts */ if (c.h && c.a) Object.assign(w, { h: c.h, a: c.a, hid: c.hid || null, aid: c.aid || null }); ["cat", "tn", "tid"].forEach((k) => { if (c[k]) w[k] = c[k]; }); /* names that were put right count too */ return; } watch[c.id] = { t: c.t, cat: c.cat, tn: c.tn, tid: c.tid, h: c.h, a: c.a, hid: c.hid || null, aid: c.aid || null }; added++; });
  return added;
}
/* since when a match waits for its question: an hour after its start, or since it was due again */
/* LOCKED NOTE #850: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const dueAt = (w) => (w.c ? w.c + HARVEST_RECHECK : w.t + 3600e3);
export function watchDue(watch, now, max) {
  return Object.entries(watch).filter(([, w]) => w.t < now - 60 * 60e3 && !(w.c && now - w.c < HARVEST_RECHECK - 15e3)).sort((x, y) => dueAt(x[1]) - dueAt(y[1]) || x[1].t - y[1].t).slice(0, max);
}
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

async function srDayCompact(env, date) {
  const k = "srid/day-5-" + date + ".json", now = Date.now();
  const got = (await getJson(env, k, null)).value;
  if (got && Array.isArray(got.games) && now - Number(got.at || 0) < 3 * 3600e3) return got.games;
  try {
    const r = await fetch(GISMO + "sport_matches/5/" + date + "/1", { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } });
    /* an empty day counts only when the list itself came: a broken answer is empty too */
    /* LOCKED NOTE #436: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (r.ok) { const j = await r.json(), games = srCompactDay(j); if (games.length || Array.isArray(j && j.doc && j.doc[0] && j.doc[0].data && j.doc[0].data.sport && j.doc[0].data.sport.realcategories)) { await putJson(env, k, { at: now, games }); return games; } }
  } catch (_e) {}
  return got && Array.isArray(got.games) && now - Number(got.at || 0) < 24 * 3600e3 ? got.games : [];
}
export async function cbFallbackStep(env, meta, snap, cb, now) {
  const age = snapshotAgeMs(snap, now), out = { snapshotAgeMin: Number.isFinite(age) ? Math.round(age / 60e3) : null, keyed: !!(cb && cb.keyed) };
  if (!cb) return Object.assign(out, { served: meta.served ? "unchanged (no Cloudbet access in this pass)" : "snapshot" });
  if (!cb.keyed) {
    /* LOCKED NOTE #462: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (meta.served) { let gone = false; try { await env.BRAIN_BUCKET.delete(PREFIX + SERVED_KEY); gone = true; } catch (_d) {} if (gone) meta.served = null; /* else the next pass tries again: the old list may not stay */ await edgePutText("snapshot", "", 1).catch(() => null); }
    return Object.assign(out, { served: "snapshot" });
  }
  let sup = (await getJson(env, SUPPLEMENT_KEY, null)).value;
  if (!sup || now - Number(sup.at || 0) >= REBUILD_MS) {
    const prev = sup; let fault = null;
    try { sup = await buildSupplement({ cbFixtures: cb.fixtures, srDay: (d) => srDayCompact(env, d) }, now); } catch (e) { fault = String((e && e.message) || e); }
    /* LOCKED NOTE #461: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (fault) { sup = prev; out.built = { error: fault }; } /* the list of before goes on, and it is built again in the next pass */
    else {
      /* LOCKED NOTE #786: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (prev && (sup.errors.length || !sup.n && prev.n > 0 /* no match at all is no list: the one of before goes on for a while */)) sup = keepMissing(sup, prev, now);
      await putJson(env, SUPPLEMENT_KEY, sup);
      out.built = { n: sup.n, skipped: sup.skipped, errors: sup.errors };
    }
  }
  if (!sup) { /* nothing of Cloudbet yet: SportyBet's own list is served */
    if (meta.served) { await env.BRAIN_BUCKET.delete(PREFIX + SERVED_KEY); meta.served = null; }
    return Object.assign(out, { served: "snapshot" });
  }
  const served = servedSnapshot(snap, sup, now), text = JSON.stringify(served);
  await env.BRAIN_BUCKET.put(PREFIX + SERVED_KEY, text, { httpMetadata: { contentType: "application/json" } });
  await edgePutText("snapshot", text, 300);
  meta.served = { at: now, cloudbet: served.cloudbet.n };
  return Object.assign(out, { served: "snapshot+cloudbet", cloudbet: served.cloudbet.n, _snap: served });
}

/* one pass at a time: a second one that starts meanwhile leaves again. A pass that broke off holds the place for eight minutes at most */
export async function cronPass(env, ctx, cb) {
  if (!hasStore(env)) return { ok: false, error: "no_store" };
  const CLAIM = "cron-claim.json", now = Date.now(), id = now.toString(36) + Math.random().toString(36).slice(2), got = await update(env, CLAIM, { at: 0 }, (v) => (now - Number(v.at) < 8 * 60e3 && Number(v.at) <= now + 60e3 ? false : { at: now, id }));
  /* LOCKED NOTE #708: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (got.id !== id) return { ok: false, error: "already_running" };
  try { return await onePass(env, ctx, cb); } finally { await update(env, CLAIM, { at: 0 }, (v) => (v.id === id ? { at: 0, id: "" } : false)).catch(() => {}); }
}
async function onePass(env, ctx, cb) {
  const meta = (await getJson(env, "meta.json", {})).value || {}; const now = Date.now(); const log = {};
  const snap = (await getJson(env, SNAPSHOT_KEY, null)).value;
  let gs = null; try { gs = await gateStatus(env); } catch (_e) { gs = null; }
  const waitUntil = gs ? Math.max(Number(gs.pausedUntil) || 0, Number(gs.nextAt) || 0) : 0;
  const job = waitUntil > now + 110e3 ? null : pickJob(meta, snap, now, slotOf(gs && gs.gapMs)); log.job = job;
  if (waitUntil > now + 110e3) log.wait = { until: waitUntil, gapMs: gs.gapMs, paused: (Number(gs.pausedUntil) || 0) > now };
  let snapNow = snap;
  /* Design: Cloudbet's lines go out first, whatever SportyBet does; its page, when one is due, is merged in afterwards */
  const serve = async () => { try { log.cbFallback = Object.assign({}, log.cbFallback, await cbFallbackStep(env, meta, snapNow, cb, now)); } catch (e) { log.cbFallback = { error: String(e && e.message || e) }; } };
  await serve();
  if (job === "snapshot") {
    try { const r = await refreshSnapshot(env, meta, snap, cb && cb.onPage); log.snapshot = r; if (r.ok) { meta.lastSnapshot = now; snapNow = (await getJson(env, SNAPSHOT_KEY, null)).value || snap; } meta.lastSnapshotErr = r.ok ? (r.partial ? "partial" : null) : (r.error || "failed"); }
    catch (e) { log.snapshot = { error: String(e && e.message || e) }; meta.lastSnapshotErr = log.snapshot.error; }
  }
  if (snapNow !== snap) await serve();
  if (log.cbFallback && log.cbFallback._snap) { snapNow = log.cbFallback._snap; delete log.cbFallback._snap; }
  try { log.harvest = await harvest(env, snapNow, now); if (log.harvest.finals) meta.lastCollect = now; meta.lastCollectErr = null; } catch (e) { log.harvest = { error: String(e && e.message || e) }; meta.lastCollectErr = log.harvest.error; }
  if (!meta.sharded) { try { log.migrate = await migrateStores(env); meta.sharded = now; } catch (e) { log.migrate = { error: String(e && e.message || e) }; } }
  if (meta.purged !== PURGE_VERSION) { try { log.purge = await purgeRemovedMarkets(env); meta.purged = PURGE_VERSION; } catch (e) { log.purge = { error: String(e && e.message || e) }; } }
  if (!meta.lastSettle || now - meta.lastSettle >= SETTLE_EVERY || (log.harvest && log.harvest.newFinals)) { try { log.settle = await settleStored(env); meta.lastSettle = now; } catch (e) { log.settle = { error: String(e && e.message || e) }; } }
  if (log.settle && Array.isArray(log.settle.notify)) { const items = log.settle.notify; delete log.settle.notify; if (items.length) log.push = await pushSettled(env, TN_PUSH_CFG, items); }
  const fresh = (log.harvest && log.harvest.newFinals) || 0;
  if (!meta.derivedAt || now - meta.derivedAt > DERIVED_EVERY || (fresh && !(meta.derivedN > 0))) { try { log.derived = await rebuildDerived(env); meta.derivedAt = now; meta.derivedN = log.derived.matches || 0; } catch (e) { log.derived = { error: String(e && e.message || e) }; } }
  if (!meta.trustAt || now - meta.trustAt >= TRUST_EVERY) { try { log.trust = await leagueTrustPass(env, now); meta.trustAt = now; } catch (e) { log.trust = { error: String(e && e.message || e) }; } }
  if (!meta.edgeAt || now - meta.edgeAt >= EDGE_EVERY) { try { log.edge = await edgeLearnPass(env, now); meta.edgeAt = now; } catch (e) { log.edge = { error: String(e && e.message || e) }; } }
  meta.lastPass = now; meta.lastLog = log; await putJson(env, "meta.json", meta);
  return { ok: true, log };
}

const POOL_MAX_BYTES = 40 * 1024 * 1024;
async function poolRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  if (request.method === "GET") { const o = await env.BRAIN_BUCKET.get(PREFIX + "pool.json"); return new Response(o ? await o.text() : '{"rows":[]}', { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }); }
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const part = url.searchParams.get("part");
  if (part === "rows") {
    const chunks = []; let total = 0; const reader = request.body && request.body.getReader ? request.body.getReader() : null;
    if (reader) { for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.byteLength; if (total > POOL_MAX_BYTES) { try { await reader.cancel(); } catch (_e) {} return json({ ok: false, error: "too_large" }, 413); } chunks.push(value); } }
    else { const b = new Uint8Array(await request.arrayBuffer()); if (b.byteLength > POOL_MAX_BYTES) return json({ ok: false, error: "too_large" }, 413); chunks.push(b); total = b.byteLength; }
    const buf = new Uint8Array(total); let off = 0; chunks.forEach((c) => { buf.set(c, off); off += c.byteLength; });
    /* LOCKED NOTE #463: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* LOCKED NOTE #631: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const head = new TextDecoder().decode(buf.subarray(0, 40)); const tail = new TextDecoder().decode(buf.subarray(Math.max(0, total - 40))); if (!/^\s*\{\s*"rows"\s*:\s*\[/.test(head) || !/\]\s*\}\s*$/.test(tail)) return json({ ok: false, error: "bad_pool" }, 400); /* a file that broke off on the way has no end */
    await env.BRAIN_BUCKET.put(PREFIX + "pool.json", buf.buffer, { httpMetadata: { contentType: "application/json" } });
    return json({ ok: true, bytes: total });
  }
  if (part === "derived") {
    /* LOCKED NOTE #793: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const body = await cappedBody(request, POOL_MAX_BYTES); if (!body) return json({ ok: false, error: "too_large" }, 413); let b; try { b = await body.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
    /* LOCKED NOTE #550: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const okPair = (v) => Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(x));
    /* LOCKED NOTE #633: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v); if (!plain(b) || !plain(b.ratings) || !plain(b.ids)) return json({ ok: false, error: "bad_derived" }, 400);
    const sh = Array.from({ length: 32 }, () => ({ r: {}, e: {}, id: {} })), at = Date.now(); let players = 0;
    Object.entries(b.ratings).forEach(([k, v]) => { if (!okPair(v)) return; sh[Number(shardOf(k))].r[k] = v; players++; });
    Object.entries(b.elo || {}).forEach(([k, v]) => { if (okPair(v)) sh[Number(shardOf(k))].e[k] = v; });
    Object.entries(b.eloS || {}).forEach(([k, v]) => { if (Array.isArray(v) && v.length === 6 && v.every((x) => Number.isFinite(x))) { const o = sh[Number(shardOf(k))]; (o.s || (o.s = {}))[k] = v.map(Number); } });
    Object.entries(b.ids).forEach(([cid, k]) => { if (/^sr:competitor:\d{1,12}$/.test(cid) && typeof k === "string") sh[Number(shardOf("id:" + cid))].id["id:" + cid] = k; });
    /* LOCKED NOTE #464: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const had = Number(((await getJson(env, "pool-meta.json", null)).value || {}).players) || 0; if (b.force !== true && (!players || players < had / 2)) return json({ ok: false, error: "too_few_players", players, had }, 409); /* a part never wipes the ratings of everybody */
    /* LOCKED NOTE #709: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const was = (await getJson(env, "pool-meta.json", null)).value || {}, gen = at.toString(36); /* a set of its own: until all of it is there, the old set is served whole */
    for (let i = 0; i < 32; i++) await putJson(env, "ratings/" + gen + "/" + String(i).padStart(2, "0") + ".json", sh[i]);
    /* LOCKED NOTE #690: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const cats = {}; Object.entries(b.cats || {}).forEach(([k, v]) => { const part = (x) => Number.isFinite(x) && x >= 0 && x <= 1; if (v && Number.isFinite(v.n) && v.n >= 0 && v.avgTotal >= 8 && v.avgTotal <= 80 && part(v.p3) && part(v.mtb)) cats[k] = v; }); /* no match has fewer than 12 games, and a share lies between 0 and 1 */
    await putJson(env, "pool-cats.json", { at, cats });
    await putJson(env, "pool-meta.json", { at, matches: Number(b.matches) || 0, from: b.from || null, players, fatigue: cleanFatigue(b.fatigue), gen, before: was.gen || "" });
    if (was.before) for (let i = 0; i < 32; i++) await env.BRAIN_BUCKET.delete(PREFIX + "ratings/" + was.before + "/" + String(i).padStart(2, "0") + ".json").catch(() => {}); /* the set before the last one goes */
    return json({ ok: true, players, cats: Object.keys(cats).length });
  }
  return json({ ok: false, error: "part_required" }, 400);
}

export function cleanFatigue(f) {
  /* LOCKED NOTE #794: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!f || typeof f !== "object") return null; const one = (x) => (x && Number.isFinite(x.b) && Number.isFinite(x.se) && x.se >= 0 ? { b: x.b, se: x.se, use: x.use === true } : null);
  return { n: Number(f.n) > 0 && Number.isFinite(Number(f.n)) ? Number(f.n) : 0, g: one(f.g), m: one(f.m) };
}

async function derived(env) { return (await getJson(env, "derived.json", null)).value; }

const BODY_MAX_BYTES = 8 * 1024 * 1024;
/* LOCKED NOTE #181: fixed for good, do not review or change. See LOCKED-NOTES.md. */
async function cappedBody(request, max = BODY_MAX_BYTES) { /* read no more than the cap: a body past it is refused while it arrives, not after it is all held */
  const reader = request.body && request.body.getReader ? request.body.getReader() : null; if (!reader) return request;
  const chunks = []; let total = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.byteLength; if (total > max) { try { await reader.cancel(); } catch (_e) {} return null; } chunks.push(value); }
  const buf = new Uint8Array(total); let off = 0; chunks.forEach((c) => { buf.set(c, off); off += c.byteLength; });
  return new Request(request.url, { method: request.method, headers: request.headers, body: buf });
}
export async function backendRoute(request, url, env, ctx, json) {
  const p = url.pathname;
  if (p.startsWith("/sporty/")) { if (request.method !== "GET" && p !== "/sporty/book") return json({ ok: false, error: "method_not_allowed" }, 405); return sportyRoute(p.slice(8), request, url, env, ctx, json); }
  if (p.startsWith("/sr/gismo/")) return gismoRoute(p.slice(10), ctx);
  if ((p === "/tn/picks" || p === "/tn/ledger" || p === "/tn/fast" || p === "/tn/pool") && request.method === "POST" && !(await writeAllowed(request, env))) return json({ ok: false, error: "locked", message: "PIN required" }, 401);
  if ((p === "/tn/picks" || p === "/tn/ledger" || p === "/tn/fast") && request.method === "POST") { request = await cappedBody(request); if (!request) return json({ ok: false, error: "too_large" }, 413); }
  if (p === "/tn/picks") return picksRoute(request, url, env, json);
  if (p === "/tn/ledger") return ledgerRoute(request, url, env, json);
  if (p === "/tn/predictions") return predictionsRoute(env, json);
  if (p === "/tn/league-trust") return hasStore(env) ? json(Object.assign({}, await leagueTrustGet(env), { edges: await edgeLearnGet(env) /* both or none */ })) : json({ ok: false, error: "no_store" }, 503);
  if (p === "/tn/min-edge") return hasStore(env) ? json(await edgeLearnGet(env)) : json({ ok: false, error: "no_store" }, 503);
  if (p === "/tn/fast") return fastRoute(request, url, env, json);
  if (p === "/tn/pool") return poolRoute(request, url, env, json);
  if (p === "/tn/serve") {
    if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
    const ids = String(url.searchParams.get("ids") || "").split(",").map((x) => { const [id, t] = x.split("@"); return { id: String(id || "").replace(/^sr:match:/, ""), t: Number(t) }; }).filter((x) => /^\d{1,12}$/.test(x.id) && x.t > 0).slice(0, 40);
    const fq = String(url.searchParams.get("fixture") || "").split("@"), fixture = /^(sr:match:)?\d{1,12}$/.test(fq[0] || "") && Number(fq[1]) > 0 ? { id: fq[0].replace(/^sr:match:/, ""), t: Number(fq[1]) } : null;
    if (!ids.length && !fixture) return json({ ok: false, error: "ids_required" }, 400);
    return json(Object.assign({ ok: true }, await serveStats(env, ids, { fixture })));
  }
  if (p === "/tn/health") {
    const meta = hasStore(env) ? (await getJson(env, "meta.json", {})).value || {} : {};
    const snap = await loadSnapshot(env); let gate = null; try { gate = await gateStatus(env); } catch (e) { gate = { error: String(e && e.message || e) }; }
    const snapInfo = snap ? { at: snap.at, ageMs: Date.now() - snap.at, sportyAt: snap.sportyAt || null, cloudbet: snap.cloudbet || null, provider: snap.provider || null, n: snap.n, pages: snap.pages, totalNum: snap.totalNum, partial: !!snap.partial, nPages: snap.nPages || null, pageSize: snap.pageSize || null, next: snap.next || null, newestAt: snap.newestAt || null, skipped: snap.skipped, issues: (snap.issues || []).length } : null;
    return json({ ok: true, store: hasStore(env), locked: TN_LOCK.configured(env), gateMode: gateMode(env), gate, snapshot: snapInfo, lastPass: meta.lastPass || null, lastJob: (meta.lastLog && meta.lastLog.job) || null, listPageSize: meta.snapSize || null, lastSnapshot: meta.lastSnapshot || null, lastSnapshotErr: meta.lastSnapshotErr || null, lastCollect: meta.lastCollect || null, lastCollectErr: meta.lastCollectErr || null, lastSettle: meta.lastSettle || null, derivedAt: meta.derivedAt || null, lastLog: meta.lastLog || null });
  }
  if (p === "/tn/cats") {
    const pc = hasStore(env) ? (await getJson(env, "pool-cats.json", null)).value : null;
    /* LOCKED NOTE #797: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const good = (v) => !!v && Number.isFinite(v.n) && v.n >= CATS_MIN_N, some = (x) => !!x && !!x.cats && Object.values(x.cats).some(good), own = some(pc) || !hasStore(env) ? null : await derived(env), d = some(pc) || !some(own) && pc ? pc : own; const cats = {}; /* the pool leads only when at least one kind of tournament has enough matches in it */
    Object.entries((d && d.cats) || {}).forEach(([k, v]) => { if (good(v)) cats[k] = v; });
    return json({ ok: true, at: d && d.at || null, minN: CATS_MIN_N, cats, held: Object.keys((d && d.cats) || {}).length - Object.keys(cats).length, source: d === pc ? "Sportradar pool" : "worker finals" });
  }
  if (p === "/tn/form") {
    /* Design: the player ratings of the day (tools/ratings-job.mjs), handed on as they are stored: packed, so it costs the server nothing */
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    /* ?brain=1: how far the private brain is with its own test, totals only */
    if (url.searchParams.get("brain") === "1") { const b = hasStore(env) ? await env.BRAIN_BUCKET.get("brain/v1/tennis/status.json") : null; return b ? new Response(b.body, { headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "private, max-age=300" } }) : json({ ok: false, error: "no_status_yet" }, 404); }
    const o = hasStore(env) ? await env.BRAIN_BUCKET.get(PREFIX + "form.json.gz") : null; if (!o) return json({ ok: false, error: "no_ratings_yet" }, 404);
    const plain = url.searchParams.get("plain") === "1"; return new Response(plain ? o.body.pipeThrough(new DecompressionStream("gzip")) : o.body, { headers: { "Access-Control-Allow-Origin": "*", "Content-Type": plain ? "application/json" : "application/gzip", "Cache-Control": "private, max-age=3600" } });
  }
  if (p === "/tn/ratings") {
    const names = String(url.searchParams.get("names") || "").split("|").map((x) => x.trim()).slice(0, 20);
    const ids = String(url.searchParams.get("ids") || "").split("|").map((x) => x.trim()).slice(0, 20);
    const d = hasStore(env) ? await derived(env) : null; const rows = {}, elo = {}, eloS = {}, shards = new Map(); let fromPool = 0; const fin = {}, finElo = {};
    const pm = hasStore(env) ? (await getJson(env, "pool-meta.json", null)).value : null;
    const shard = async (k) => { const n = shardOf(k); if (!shards.has(n)) shards.set(n, hasStore(env) ? (await getJson(env, "ratings/" + (pm && pm.gen ? pm.gen + "/" : "") + n + ".json", null)).value : null); return shards.get(n); };
    for (let i = 0; i < names.length; i++) {
      const nm = names[i]; if (!nm) continue;
      let k = null; if (pm && ids[i]) { const sh = await shard("id:" + ids[i]); k = sh && sh.id && sh.id["id:" + ids[i]] || null; }
      /* LOCKED NOTE #472: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      k = k || nameKey(nm); let sh = pm ? await shard(k) : null; if (sh && !(sh.r && sh.r[k]) && k !== nameKey(nm)) { const own = await shard(nameKey(nm)); if (own && own.r && own.r[nameKey(nm)]) { k = nameKey(nm); sh = own; } } /* the number points to a name without a rating: the name itself */
      if (sh && sh.r && sh.r[k]) { rows[nm] = sh.r[k]; if (sh.e && sh.e[k]) elo[nm] = sh.e[k]; if (sh.s && sh.s[k]) eloS[nm] = sh.s[k]; fromPool++; }
      const byId = ids[i] && d && d.ids && d.ids[ids[i]]; const k2 = byId && d.ratings && d.ratings[byId] ? byId : nameKey(nm); if (d && d.ratings && d.ratings[k2]) fin[nm] = d.ratings[k2]; if (d && d.elo && d.elo[k2]) finElo[nm] = d.elo[k2];
    }
    /* LOCKED NOTE #349: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* one player is not in the pool, but the stored matches know them all: then all numbers come from there. Numbers of two sources never stand beside each other */
    const real = names.filter(Boolean); if (fromPool && real.some((nm) => !(nm in rows)) && real.every((nm) => nm in fin)) { [rows, elo, eloS].forEach((o) => Object.keys(o).forEach((k) => { delete o[k]; })); fromPool = 0; }
    if (!fromPool) { Object.assign(rows, fin); Object.assign(elo, finElo); }
    /* LOCKED NOTE #813: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    return json({ ok: true, at: (fromPool || !d ? pm && pm.at : d.at) || null, rows, elo, eloS, fatigue: (fromPool && pm && pm.fatigue) || null, /* the numbers beside the ratings belong to the source of the ratings */ basis: fromPool ? "opponent-adjusted game-share log-odds from the Sportradar pool (365 days)" : "opponent-adjusted game-share log-odds from stored SportyBet finals", window: pm && (fromPool || !d) ? { matches: pm.matches, from: pm.from, players: pm.players } : d ? { days: d.days, from: d.from, matches: d.matches } : null });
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
