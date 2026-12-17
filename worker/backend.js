/* The tennis data backend that the old tennis-engine worker used to provide (that worker is gone: every route
   answers Cloudflare error 1042). Same routes and response shapes the page already reads:

     /sporty/tournaments            [{id, name: "Category - Tournament", cat}]          (from upcoming events)
     /sporty/list?tids=a,b          {tournaments:[...]} upcoming events of those tournaments
     /sporty/event?id=sr:match:N    SportyBet event pass-through
     /sporty/results?start&end&page eventResultList page pass-through
     /sporty/live                   in-play rows of eventResultList, status set to 1
     /sr/gismo/<path>               Sportradar gismo pass-through (cached)
     /tn/health                     store + collector status
     /tn/picks       GET ?since     {ok, rows:[{sig, status, actual, settled, p}]}
                     POST {picks}   upsert by signature
     /tn/ledger      GET ?since     {ok, rows:[ledger records]}   POST {rows} upsert by eventId
     /tn/cats                       per-category stats from stored finals (only categories with >= 150 matches)
     /tn/ratings?names=A|B          {rows:{name:[rating, matches]}, elo:{name:[elo, matches]}, at}
     /tn/history?name=              {rows:[{id, t, lg, h, a, s, gender, bestOf}]} newest first
     /lock/v1/check?pin=            PIN gate (only when the TN_ENGINE_PIN secret is set)

   Cron (every 15 min): store new finals, settle stored picks and ledger rows from validated finals, backfill
   one older day, and rebuild category stats + ratings every 2 hours. */
import TNEngine from "../engine/tn-engine.js";
import { upcomingAll, resultsWindow, sbCached, liveOnly, SPORT } from "./sporty.js";
import { getJson, putJson, update, list, hasStore } from "./store.js";
import { compactEvent, isTerminal, isEnded, isDoubles, isSimulated, finalOf, historyRow, settleFromRow, ledgerResultOf, catStats, fitRatings, normName, shardOf, genderOf } from "./results.js";

const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const DAY = 864e5;
const CATS_MIN_N = 150, HISTORY_KEEP = 30, PICKS_KEEP_DAYS = 120, LEDGER_KEEP_DAYS = 180, BACKFILL_DAYS = 120, DERIVED_EVERY = 2 * 3600e3;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* ---------------- PIN lock ---------------- */
async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const pinOf = (env) => String(env && env.TN_ENGINE_PIN || "").trim();
export async function lockToken(env) { const pin = pinOf(env); return pin ? hmacHex(pin, "tn-lock-v1") : ""; }
/* Writes need the token when a PIN is set. Reads stay open (fixtures and scores are public data). */
export async function writeAllowed(request, env) { const pin = pinOf(env); if (!pin) return true; const t = request.headers.get("X-TN-Lock") || ""; return t.length === 64 && t === await lockToken(env); }
async function lockRoute(url, env, json) {
  const pin = pinOf(env); if (!pin) return json({ ok: true, locked: false });
  const given = String(url.searchParams.get("pin") || ""); const tok = url.searchParams.get("token") || "";
  if (tok) return json({ ok: true, locked: true, valid: tok === await lockToken(env) });
  if (!given) return json({ ok: true, locked: true, need: "pin" });
  if (given !== pin) { await new Promise((r) => setTimeout(r, 1200)); return json({ ok: false, locked: true, error: "wrong_pin" }, 403); }
  return json({ ok: true, locked: true, valid: true, token: await lockToken(env) });
}

/* ---------------- SportyBet routes ---------------- */
async function sportyRoute(sub, url, env, ctx, json) {
  const sb = (body, stale, extra) => json(Object.assign({ bizCode: 10000, data: body, stale: !!stale }, extra || {}));
  const fail = (r) => json({ bizCode: -1, error: r.error || "sportybet_failed", message: r.error || "SportyBet failed", detail: r.detail || null }, 502);
  if (sub === "tournaments" || sub === "list") {
    const u = await upcomingAll(ctx); if (u.error && !u.tournaments.length) return fail(u);
    if (sub === "tournaments") return sb(u.tournaments.map((t) => ({ id: String(t.id), name: String(t.categoryName || "") + " - " + String(t.name || ""), cat: String(t.categoryName || "") })), u.stale);
    const want = new Set(String(url.searchParams.get("tids") || "").split(",").map((x) => x.trim()).filter(Boolean));
    return sb({ tournaments: u.tournaments.filter((t) => want.has(String(t.id))), totalNum: u.totalNum }, u.stale);
  }
  if (sub === "event") {
    const id = String(url.searchParams.get("id") || ""); if (!/^sr:match:\d{1,12}$/.test(id)) return json({ bizCode: -1, error: "bad_id" }, 400);
    const r = await sbCached("event?eventId=" + encodeURIComponent(id), { fresh: 15e3, staleMax: 10 * 60e3 }, ctx);
    return r.body ? json(Object.assign({}, r.body, { stale: !!r.stale })) : fail(r);
  }
  if (sub === "results") {
    const s = Number(url.searchParams.get("start")), e = Number(url.searchParams.get("end")), page = Math.max(1, Math.min(50, Number(url.searchParams.get("page")) || 1));
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || e - s > 8 * DAY) return json({ bizCode: -1, error: "bad_window" }, 400);
    const r = await sbCached("eventResultList?sportId=" + encodeURIComponent(SPORT) + "&startTime=" + Math.floor(s) + "&endTime=" + Math.floor(e) + "&pageNum=" + page + "&pageSize=100", { fresh: 120e3, staleMax: 3600e3 }, ctx);
    return r.body ? json(Object.assign({}, r.body, { stale: !!r.stale })) : fail(r);
  }
  if (sub === "live") {
    const now = Math.floor(Date.now() / 300e3) * 300e3; /* 5-minute steps so the cache key is shared between calls */
    const r = await resultsWindow(now - 10 * 3600e3, now + 35 * 60e3, { fresh: 25e3, swr: 120e3, staleMax: 10 * 60e3 }, ctx, 6);
    if (r.error && !r.tournaments.length) return fail(r);
    return sb({ tournaments: liveOnly(r.tournaments) }, r.stale, { source: "eventResultList (in-play rows)" });
  }
  if (sub === "book") return json({ ok: false, error: "not_supported", message: "booking codes are not built by this worker" }, 404);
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

async function picksRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store", message: "R2 binding BRAIN_BUCKET is not configured" }, 503);
  if (request.method === "GET") {
    const since = Number(url.searchParams.get("since")) || 0;
    const { value } = await getJson(env, "picks.json", { rows: {} });
    const rows = Object.values(value.rows || {}).filter((x) => !since || Number(x.p && x.p.eventDate) >= since);
    return json({ ok: true, n: rows.length, rows });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  const picks = Array.isArray(body && body.picks) ? body.picks : null;
  if (!picks || !picks.length || picks.length > 200) return json({ ok: false, error: "picks_array_required" }, 400);
  const bad = picks.findIndex((p) => !pickValid(p)); if (bad >= 0) return json({ ok: false, error: "invalid_pick", index: bad }, 400);
  let added = 0, updated = 0;
  await update(env, "picks.json", { rows: {} }, (v) => {
    v.rows = v.rows || {};
    picks.forEach((p) => {
      const ex = v.rows[p.signature]; const clean = JSON.parse(JSON.stringify(p)); delete clean.synced; delete clean.syncFail;
      if (!ex) { v.rows[p.signature] = { sig: p.signature, status: "pending", actual: null, settled: 0, p: clean, at: Date.now() }; added++; return; }
      if (!sameBet(ex.p, clean)) { ex.status = "pending"; ex.actual = null; ex.settled = 0; ex.note = "re-run changed the bet"; }
      ex.p = clean; ex.at = Date.now(); updated++;
    });
    const cut = Date.now() - PICKS_KEEP_DAYS * DAY; Object.keys(v.rows).forEach((k) => { if (Number(v.rows[k].p && v.rows[k].p.eventDate) < cut) delete v.rows[k]; });
  });
  return json({ ok: true, added, updated });
}

async function ledgerRoute(request, url, env, json) {
  if (!hasStore(env)) return json({ ok: false, error: "no_store" }, 503);
  if (request.method === "GET") {
    const since = Number(url.searchParams.get("since")) || 0;
    const { value } = await getJson(env, "ledger.json", { rows: {} });
    return json({ ok: true, rows: Object.values(value.rows || {}).filter((x) => !since || Number(x.start) >= since) });
  }
  let body; try { body = await request.json(); } catch (_e) { return json({ ok: false, error: "bad_json" }, 400); }
  const rows = Array.isArray(body && body.rows) ? body.rows : null;
  if (!rows || !rows.length || rows.length > 500) return json({ ok: false, error: "rows_array_required" }, 400);
  if (rows.some((r) => !r || typeof r.eventId !== "string" || !Number.isFinite(Number(r.start)) || !Array.isArray(r.markets))) return json({ ok: false, error: "invalid_row" }, 400);
  let n = 0;
  await update(env, "ledger.json", { rows: {} }, (v) => {
    v.rows = v.rows || {};
    rows.forEach((r) => { const ex = v.rows[r.eventId]; const clean = JSON.parse(JSON.stringify(r)); delete clean.synced;
      if (ex && ex.result) { if (!clean.result) clean.result = ex.result; }
      if (ex && Number(ex.at) > Number(clean.at) && !(clean.result && !ex.result)) return; /* keep the newer prematch record */
      v.rows[r.eventId] = clean; n++; });
    const cut = Date.now() - LEDGER_KEEP_DAYS * DAY; Object.keys(v.rows).forEach((k) => { if (Number(v.rows[k].start) < cut) delete v.rows[k]; });
  });
  return json({ ok: true, stored: n });
}

/* ---------------- stored finals ---------------- */
async function storeRows(env, tournaments) {
  const byDay = new Map();
  tournaments.forEach((t) => (t.events || []).forEach((e) => { const row = compactEvent(e, t); if (!row.id || !row.t || !isTerminal(row)) return; const d = utcDay(row.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(row); }));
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
  fresh.forEach((r) => { if (isDoubles(r.h, r.a) || isSimulated(r.cat)) return; const hr = historyRow(r); if (!hr) return; [r.h, r.a].forEach((nm) => { const s = shardOf(nm); if (!shards.has(s)) shards.set(s, []); shards.get(s).push([normName(nm), hr]); }); });
  for (const [s, items] of shards) {
    await update(env, "players/" + s + ".json", { p: {} }, (v) => {
      v.p = v.p || {};
      items.forEach(([k, hr]) => { const a = v.p[k] || []; if (a.some((x) => x.id === hr.id)) return; a.push(hr); a.sort((x, y) => y.t - x.t); v.p[k] = a.slice(0, HISTORY_KEEP); });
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

export async function settleStored(env) {
  const memo = new Map(); const now = Date.now(); let picks = 0, ledger = 0;
  const pk = await getJson(env, "picks.json", { rows: {} });
  const pending = Object.values(pk.value.rows || {}).filter((x) => x.status === "pending" && Number(x.p && x.p.eventDate) < now - 30 * 60e3 && Number(x.p.eventDate) > now - 14 * DAY);
  const verdicts = new Map();
  for (const x of pending) { const rows = await loadDays(env, daysAround(Number(x.p.eventDate)), memo); const s = settleFromRow(x.p, rows.get(x.p.eventId)); if (s) verdicts.set(x.sig, s); }
  if (verdicts.size) await update(env, "picks.json", { rows: {} }, (v) => { verdicts.forEach((s, sig) => { const r = v.rows[sig]; if (!r || r.status !== "pending") return; r.status = s.status; r.actual = s.actual; r.settled = Date.now(); r.note = s.note; r.by = "worker"; picks++; }); });
  const lg = await getJson(env, "ledger.json", { rows: {} });
  const open = Object.values(lg.value.rows || {}).filter((x) => !x.result && Number(x.start) < now - 3 * 3600e3 && Number(x.start) > now - 14 * DAY);
  const results = new Map();
  for (const x of open) { const rows = await loadDays(env, daysAround(Number(x.start)), memo); const r = ledgerResultOf(rows.get(x.eventId)); if (r) results.set(x.eventId, r); }
  if (results.size) await update(env, "ledger.json", { rows: {} }, (v) => { results.forEach((r, id) => { if (v.rows[id] && !v.rows[id].result) { v.rows[id].result = r; ledger++; } }); });
  return { picks, ledger, pendingChecked: pending.length, ledgerChecked: open.length };
}

const levelOf = (cat) => /^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : /itf/i.test(cat) ? "itf" : "other";
export async function rebuildDerived(env) {
  const keys = (await list(env, "finals/")).filter((k) => /finals\/\d{4}-\d{2}-\d{2}\.json$/.test(k)).sort().slice(-BACKFILL_DAYS);
  const rows = [];
  for (const k of keys) { const { value } = await getJson(env, k, { rows: {} }); Object.values(value.rows || {}).forEach((r) => rows.push(r)); }
  const catCut = Date.now() - 60 * DAY;
  const cats = catStats(rows.filter((r) => r.t >= catCut));
  const ratingsRaw = fitRatings(rows);
  const ratings = {}; Object.entries(ratingsRaw).forEach(([nm, v]) => { ratings[normName(nm)] = v; });
  /* Elo per gender from the same finals, chronological (shown on the page as a cross-check; not used in the price until backtested) */
  const elo = {}; const pools = new Map();
  rows.filter((r) => !isDoubles(r.h, r.a) && !isSimulated(r.cat)).map((r) => ({ r, f: finalOf(r) })).filter((x) => x.f).sort((a, b) => a.r.t - b.r.t).forEach(({ r, f }) => {
    const g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    try { P.update({ t: r.t, a: normName(r.h), b: normName(r.a), winner: f.sa > f.sb ? "a" : "b", level: levelOf(r.cat), slam: false, retired: false, walkover: false }); } catch (_e) { /* equal timestamps out of order: skip */ }
  });
  pools.forEach((P) => P.players.forEach((pl, id) => { elo[id] = [Math.round(pl.r * 10) / 10, pl.n]; }));
  const derived = { at: Date.now(), days: keys.length, from: keys.length ? keys[0].slice(7, 17) : null, matches: rows.length, cats, ratings, elo };
  await putJson(env, "derived.json", derived);
  return { days: keys.length, matches: rows.length, cats: Object.keys(cats).length, players: Object.keys(ratings).length };
}

/* One cron pass. Each step is independent: a failure in one is recorded in meta and the next still runs. */
export async function cronPass(env, ctx) {
  if (!hasStore(env)) return { ok: false, error: "no_store" };
  const meta = (await getJson(env, "meta.json", {})).value || {}; const now = Date.now(); const log = {};
  try { const w = Math.floor(now / 300e3) * 300e3; const r = await resultsWindow(w - 36 * 3600e3, w + 300e3, { fresh: 60e3, staleMax: 30 * 60e3 }, ctx, 12); log.collect = Object.assign({ pages: r.pages, error: r.error }, await storeRows(env, r.tournaments)); meta.lastCollect = now; meta.lastCollectErr = r.error || null; }
  catch (e) { log.collect = { error: String(e && e.message || e) }; meta.lastCollectErr = log.collect.error; }
  try { log.settle = await settleStored(env); meta.lastSettle = now; } catch (e) { log.settle = { error: String(e && e.message || e) }; }
  try {
    const startDay = meta.backfillDay ? Date.parse(meta.backfillDay + "T00:00:00Z") - DAY : Date.parse(utcDay(now - 2 * DAY) + "T00:00:00Z");
    if (startDay > now - BACKFILL_DAYS * DAY && (meta.backfillEmpty || 0) < 3) {
      const r = await resultsWindow(startDay, startDay + DAY, { fresh: 12 * 3600e3, staleMax: 12 * 3600e3 }, ctx, 15);
      if (!r.error) { const s = await storeRows(env, r.tournaments); meta.backfillDay = utcDay(startDay); meta.backfillEmpty = r.totalNum ? 0 : (meta.backfillEmpty || 0) + 1; log.backfill = Object.assign({ day: meta.backfillDay, total: r.totalNum }, s); }
      else log.backfill = { day: utcDay(startDay), error: r.error };
    }
  } catch (e) { log.backfill = { error: String(e && e.message || e) }; }
  if (!meta.derivedAt || now - meta.derivedAt > DERIVED_EVERY) { try { log.derived = await rebuildDerived(env); meta.derivedAt = now; } catch (e) { log.derived = { error: String(e && e.message || e) }; } }
  meta.lastPass = now; meta.lastLog = log; await putJson(env, "meta.json", meta);
  return { ok: true, log };
}

/* ---------------- derived reads ---------------- */
async function derived(env) { return (await getJson(env, "derived.json", null)).value; }

export async function backendRoute(request, url, env, ctx, json) {
  const p = url.pathname;
  if (p === "/lock/v1/check") return lockRoute(url, env, json);
  if (p.startsWith("/sporty/")) { if (request.method !== "GET" && p !== "/sporty/book") return json({ ok: false, error: "method_not_allowed" }, 405); return sportyRoute(p.slice(8), url, env, ctx, json); }
  if (p.startsWith("/sr/gismo/")) return gismoRoute(p.slice(10), ctx);
  if ((p === "/tn/picks" || p === "/tn/ledger") && request.method === "POST" && !(await writeAllowed(request, env))) return json({ ok: false, error: "locked", message: "PIN required" }, 401);
  if (p === "/tn/picks") return picksRoute(request, url, env, json);
  if (p === "/tn/ledger") return ledgerRoute(request, url, env, json);
  if (p === "/tn/health") {
    const meta = hasStore(env) ? (await getJson(env, "meta.json", {})).value || {} : {};
    return json({ ok: true, store: hasStore(env), locked: !!pinOf(env), lastCollect: meta.lastCollect || null, lastCollectErr: meta.lastCollectErr || null, lastSettle: meta.lastSettle || null, backfilledTo: meta.backfillDay || null, derivedAt: meta.derivedAt || null, lastLog: meta.lastLog || null });
  }
  if (p === "/tn/cats") {
    const d = hasStore(env) ? await derived(env) : null; const cats = {};
    Object.entries((d && d.cats) || {}).forEach(([k, v]) => { if (v.n >= CATS_MIN_N) cats[k] = v; });
    return json({ ok: true, at: d && d.at || null, minN: CATS_MIN_N, cats, held: Object.keys((d && d.cats) || {}).length - Object.keys(cats).length });
  }
  if (p === "/tn/ratings") {
    const names = String(url.searchParams.get("names") || "").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 20);
    const d = hasStore(env) ? await derived(env) : null; const rows = {}, elo = {};
    names.forEach((nm) => { const k = normName(nm); if (d && d.ratings && d.ratings[k]) rows[nm] = d.ratings[k]; if (d && d.elo && d.elo[k]) elo[nm] = d.elo[k]; });
    return json({ ok: true, at: d && d.at || null, rows, elo, basis: "opponent-adjusted game-share log-odds from stored SportyBet finals", window: d ? { days: d.days, from: d.from, matches: d.matches } : null });
  }
  if (p === "/tn/history") {
    const name = String(url.searchParams.get("name") || "").trim(); if (!name) return json({ ok: false, error: "name_required" }, 400);
    if (!hasStore(env)) return json({ ok: true, rows: [] });
    const { value } = await getJson(env, "players/" + shardOf(name) + ".json", { p: {} });
    return json({ ok: true, rows: (value.p && value.p[normName(name)]) || [] });
  }
  if (p === "/tn/cron" && request.method === "POST") {
    if (!(await writeAllowed(request, env))) return json({ ok: false, error: "locked" }, 401);
    const meta = hasStore(env) ? (await getJson(env, "meta.json", {})).value || {} : {};
    if (meta.lastPass && Date.now() - meta.lastPass < 2 * 60e3) return json({ ok: false, error: "too_soon", lastPass: meta.lastPass }, 429);
    return json(await cronPass(env, ctx));
  }
  return null;
}
