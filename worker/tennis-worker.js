/* Design: lines only, no prices. The matches and their lines come from Cloudbet and are served whatever state SportyBet
   is in (cb-fallback.js); a match's SportyBet copy is used while it is fresh, and gives the ids bookings need. Every
   SportyBet request goes through one gate (gate.js, Durable Object SbGate) and nothing waits for it. Fixtures, live
   scores, results, stored finals, player history, ratings, picks, booking and the prediction ledger: backend.js
   (replaces the old tennis-engine worker, which no longer exists). A cron settles picks 24/7. Routes (GET, JSON, CORS
   *): /health build, whether the Cloudbet key is configured /tn-cb/match?home=&away=&start=<ms> find the Cloudbet event
   for a fixture + its market lines, oriented to Player A = `home`, Player B = `away` /tn-cb/event?id=<cloudbet
   id>&home=&away= lines for a known Cloudbet event /tn-cb/fixtures?date=YYYY-MM-DD Cloudbet tennis fixtures for one UTC
   day /tn-cb/keys?date=YYYY-MM-DD&limit=12 diagnostic: every tennis market key seen and how it was classified + every
   route listed in backend.js (/sporty/*, /sr/gismo/*, /tn/*) and /lock/v1/check, /lock/v1/unlock (worker/engine-lock.js)
   Secrets: CLOUDBET_API_KEY (same secret the basketball worker uses); optional TN_ENGINE_PIN. Bindings: BRAIN_BUCKET (R2
   bucket thebetceo-tennis on the tennis-only Cloudflare account, keys under tennis/v2/), SB_GATE (Durable Object
   SbGate). */
import { mapEvent, orient, pickMain, matchFixture, withoutPrices } from "./cloudbet-map.js";
import { backendRoute, cronPass, TN_PUSH_CFG } from "./backend.js";
import { linesTick, linesPage } from "./lines.js";
import { pushRoute } from "./push.js";
import { usageRoute, backgroundAllowed } from "./usage.js";
import { TN_LOCK } from "./lock-instance.js";
export { SbGate } from "./gate.js";

const BUILD = "tn-backend-v2.1.0";
const CB_BASE = "https://sports-api.cloudbet.com/pub/v2/odds";
const FRESH = { fixtures: 5 * 60e3, event: 60e3 };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-TN-Lock, X-Engine-Proxy-Token" };

function json(body, status, extra) { return new Response(JSON.stringify(body), { status: status || 200, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS, extra || {}) }); }
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/* LOCKED NOTE #883: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const cbShapeOk = (path, body) => !!body && typeof body === "object" && !Array.isArray(body) && (path.startsWith("/fixtures") ? Array.isArray(body.competitions) : (body.id != null || !!body.markets) && (body.id == null || String(body.id) === decodeURIComponent(path.slice(8).split("?")[0])) /* another match than the one asked for is no answer */);
async function staleOf(hit, path) { if (!hit) return null; const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at >= 30 * 60e3) return null; try { const body = await hit.json(); return cbShapeOk(path, body) ? { body, cached: true, stale: true, ageMs: Date.now() - at } : null; } catch (_e) { return null; } }
/* the cache helps, but nobody waits for it longer than three seconds, and a fault of it is no fault of the request */
const quick = (p, ms = 3000) => { let t; return Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => { t = setTimeout(r, ms, null); })]).finally(() => clearTimeout(t)); };
async function cbGet(env, path, freshMs) {
  const key = String(env && env.CLOUDBET_API_KEY || "").trim();
  if (!key) return { error: "missing_cloudbet_key" };
  const cache = caches.default, ck = new Request("https://tn-cache.local" + path);
  /* LOCKED NOTE #471: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const hit = await quick(Promise.resolve().then(() => cache.match(ck))); /* without the cache the source is asked */
  if (hit) { const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at < freshMs) { let body = null; try { body = await hit.json(); } catch (_e) {} if (cbShapeOk(path, body)) return { body, cached: true, ageMs: Date.now() - at }; } }
  let res, text;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    res = await fetch(CB_BASE + path, { headers: { "X-API-Key": key, accept: "application/json" }, signal: ctl.signal });
    text = await res.text(); clearTimeout(t);
  } catch (e) {
    return (await staleOf(hit, path)) || { error: "cloudbet_fetch_failed", detail: String(e && e.message || e) };
  }
  if (!res.ok) return (await staleOf(hit, path)) || { error: "cloudbet_http_" + res.status, detail: String(text || "").slice(0, 200) };
  let body; try { body = JSON.parse(text); } catch (_e) { return (await staleOf(hit, path)) || { error: "cloudbet_not_json" }; }
  /* LOCKED NOTE #207: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!cbShapeOk(path, body)) return (await staleOf(hit, path)) || { error: "cloudbet_unexpected_shape" };
  /* LOCKED NOTE #451: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  try { await quick(cache.put(ck, new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-At": String(Date.now()), "Cache-Control": "max-age=1800" } }))); } catch (_e) { /* the answer is good, also when it can not be kept */ }
  return { body, cached: false, ageMs: 0 };
}

async function fixturesFor(env, dates) {
  const results = await Promise.all(dates.map((d) => cbGet(env, "/fixtures?sport=tennis&date=" + d, FRESH.fixtures)));
  const events = [], errors = [], seen = new Set(); /* a match that stands twice in the lists counts once */
  results.forEach((r, i) => {
    if (!r.body || !Array.isArray(r.body.competitions)) { errors.push({ date: dates[i], error: r.error || "unexpected_shape", detail: r.detail || null }); return; }
    /* LOCKED NOTE #603: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* LOCKED NOTE #884: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    r.body.competitions.forEach((c) => (c && Array.isArray(c.events) ? c.events : []).forEach((e) => { if (e && e.id != null && !seen.has(String(e.id)) && seen.add(String(e.id))) events.push(Object.assign({}, e, { _comp: { key: c.key, name: c.name, category: c.category || null } })); }));
  });
  return { events, errors };
}

function linesPayload(ev, swapped, quote) {
  const mapped = mapEvent(ev);
  const lines = withoutPrices(orient(mapped.lines, swapped));
  const main = pickMain(lines);
  return {
    cloudbetId: String(ev.id), cbHome: ev.home && ev.home.name || "", cbAway: ev.away && ev.away.name || "",
    swapped: !!swapped, status: ev.status || "", startTime: ev.startTime || ev.cutoffTime || null,
    competition: ev.competition ? { key: ev.competition.key, name: ev.competition.name } : (ev._comp || null),
    main, all: lines, unclassified: mapped.unclassified,
    quoteFetchedAt: Date.now() - (quote.ageMs || 0), stale: !!quote.stale,
  };
}

/* a day that exists */
/* LOCKED NOTE #545: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const realDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(Date.parse(d)).toISOString().slice(0, 10) === d;
async function matchRoute(url, env) {
  const home = String(url.searchParams.get("home") || "").trim(), away = String(url.searchParams.get("away") || "").trim();
  const start = Number(url.searchParams.get("start") || NaN);
  /* LOCKED NOTE #546: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!home || !away) return json({ ok: false, error: "home_and_away_required" }, 400);
  if (Number.isFinite(start) && !(Math.abs(start) < 8e15)) return json({ ok: false, error: "bad_start" }, 400);
  const base = Number.isFinite(start) ? start : Date.now();
  const dates = [...new Set([utcDate(base - 864e5), utcDate(base), utcDate(base + 864e5)])];
  const fx = await fixturesFor(env, dates);
  if (!fx.events.length && fx.errors.length) return json({ ok: false, error: fx.errors[0].error, detail: fx.errors[0].detail, errors: fx.errors }, fx.errors[0].error === "missing_cloudbet_key" ? 503 : 502);
  const m = matchFixture(fx.events, home, away, Number.isFinite(start) ? start : NaN);
  if (!m) return json({ ok: true, found: false, reason: "no Cloudbet tennis event matched both player names within 6 hours of the start time", searched: fx.events.length, errors: fx.errors });
  const ev = await cbGet(env, "/events/" + encodeURIComponent(m.ev.id), FRESH.event);
  if (ev.error) return json({ ok: false, found: true, cloudbetId: String(m.ev.id), error: ev.error, detail: ev.detail || null }, 502);
  /* who is home is said by the page of the match itself: the list and the page can have the two the other way round, and then every handicap had the wrong sign */
  let swapped = m.swapped;
  /* LOCKED NOTE #486: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (ev.body.home && ev.body.home.name && ev.body.away && ev.body.away.name) { const own = matchFixture([ev.body], home, away, NaN); if (!own) return json({ ok: false, found: true, cloudbetId: String(m.ev.id), error: "names_do_not_match_event" }, 502); swapped = own.swapped; }
  /* LOCKED NOTE #803: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return json(Object.assign({ ok: true, found: true, build: BUILD, matchScore: m.score, errors: fx.errors /* a day that could not be read is told, also when the match was found */ }, linesPayload(Object.assign({ _comp: m.ev._comp }, ev.body), swapped, ev)));
}

async function eventRoute(url, env) {
  const id = String(url.searchParams.get("id") || ""); if (!/^\d{1,14}$/.test(id)) return json({ ok: false, error: "bad_id" }, 400);
  if (!url.searchParams.get("home") !== !url.searchParams.get("away")) return json({ ok: false, error: "home_and_away_required" }, 400); /* with one name nobody can say which way round the lines stand */
  const ev = await cbGet(env, "/events/" + id, FRESH.event);
  if (ev.error) return json({ ok: false, error: ev.error, detail: ev.detail || null }, ev.error === "missing_cloudbet_key" ? 503 : 502);
  const home = url.searchParams.get("home"), away = url.searchParams.get("away");
  let swapped = false;
  if (home && away) { const m = matchFixture([ev.body], home, away, NaN); if (!m) return json({ ok: false, error: "names_do_not_match_event", cbHome: ev.body.home && ev.body.home.name, cbAway: ev.body.away && ev.body.away.name }, 409); swapped = m.swapped; }
  return json(Object.assign({ ok: true, build: BUILD }, linesPayload(ev.body, swapped, ev)));
}

async function fixturesRoute(url, env) {
  const d = String(url.searchParams.get("date") || utcDate(Date.now())); if (!realDay(d)) return json({ ok: false, error: "bad_date" }, 400);
  const fx = await fixturesFor(env, [d]);
  return json({ ok: !fx.errors.length || fx.events.length > 0, date: d, count: fx.events.length, errors: fx.errors, events: fx.events.map((e) => ({ cloudbetId: String(e.id), home: e.home && e.home.name, away: e.away && e.away.name, startTime: e.startTime || e.cutoffTime || null, status: e.status, competition: e._comp })) });
}

async function keysRoute(url, env) {
  const d = String(url.searchParams.get("date") || utcDate(Date.now())); const limit = Math.min(25, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  if (!realDay(d)) return json({ ok: false, error: "bad_date" }, 400);
  const fx = await fixturesFor(env, [d]);
  const ids = fx.events.filter((e) => !/\//.test(String(e.home && e.home.name) + String(e.away && e.away.name))).slice(0, limit).map((e) => e.id);
  const keys = {}, errors = fx.errors.slice(); let read = 0;
  for (const id of ids) {
    /* LOCKED NOTE #604: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* LOCKED NOTE #693: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const ev = await cbGet(env, "/events/" + encodeURIComponent(id), FRESH.event); if (!ev.body) { errors.push({ event: String(id), error: ev.error || "no_answer" }); continue; } read++; /* a match that gave no answer is told */
    const m = mapEvent(ev.body);
    m.lines.forEach((l) => { const k = l.cbKey; keys[k] = keys[k] || { classifiedAs: {}, events: 0, exampleSub: l.sub, verified: l.verified }; keys[k].classifiedAs[l.tnKey] = (keys[k].classifiedAs[l.tnKey] || 0) + 1; });
    /* LOCKED NOTE #544: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    Object.keys(m.unclassified).forEach((k) => { if (!keys[k]) keys[k] = { classifiedAs: {}, events: 0 }; if (!keys[k].unclassified) keys[k].unclassified = m.unclassified[k]; });
    Object.keys(ev.body.markets || {}).forEach((k) => { if (keys[k]) keys[k].events++; });
  }
  return json({ ok: (!fx.errors.length || fx.events.length > 0) && (!ids.length || read > 0), build: BUILD, date: d, eventsChecked: read, errors, keys, note: "Check each classification by hand on cloudbet.com, then add verified pairs to VERIFIED_KEYS in worker/cloudbet-map.js." });
}

export default {
  async fetch(request, env, ctx) {
    { const _mu = new URL(request.url); if (_mu.pathname.startsWith("/app-mirror/")) return await appMirrorRoute(request, _mu, "/TheBetCeo-Tennis/", "/Tennis/"); }
    let url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    try {
      const lr = await TN_LOCK.route(request, env, url); if (lr) return lr;
      const g = await TN_LOCK.gate(request, env, url); if (g.response) return g.response; request = g.request; url = g.url;
      { const pr = await pushRoute(request, url, env, TN_PUSH_CFG); if (pr) return pr; }
      const b = await backendRoute(request, url, env, ctx, json); if (b) return b;
      if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
      if (url.pathname === "/usage/v1") return await usageRoute(env, json);
      if (url.pathname === "/health") return json({ ok: true, build: BUILD, cloudbetKey: !!String(env && env.CLOUDBET_API_KEY || "").trim(), store: !!(env && env.BRAIN_BUCKET), locked: TN_LOCK.configured(env) });
      if (url.pathname === "/tn-cb/match") return await matchRoute(url, env);
      if (url.pathname === "/tn-cb/event") return await eventRoute(url, env);
      if (url.pathname === "/tn-cb/fixtures") return await fixturesRoute(url, env);
      if (url.pathname === "/tn-cb/keys") return await keysRoute(url, env);
      return json({ ok: false, error: "not_found" }, 404);
    } catch (e) {
      return json({ ok: false, error: "worker_exception", detail: String(e && e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    const bg = await backgroundAllowed(env).catch(() => ({ ok: true }));
    if (!bg.ok) { console.log("background paused: account used " + bg.used + " of the " + bg.cap + " background share today"); return; }
    /* Design: The line recorder works on its own: it puts away the page SportyBet has just answered with, and reads Cloudbet's list once. */
    ctx.waitUntil(linesTick(env, env.BRAIN_BUCKET).then((r) => { if (r.task) console.log("lines", JSON.stringify(r)); }).catch((e) => console.log("lines failed", String(e && e.message || e))));
    ctx.waitUntil(cronPass(env, ctx, { onPage: (page) => linesPage(env.BRAIN_BUCKET, page), keyed: !!String(env && env.CLOUDBET_API_KEY || "").trim(), fixtures: (dates) => fixturesFor(env, dates) }).catch((e) => console.log("tennis cron failed", String(e && e.message || e)))); },
};

/* Design: The page is also served by this worker, so the Home Screen app updates without a VPN. */
const APP_MIRROR_ORIGIN = "https://bitplugceo.github.io";
const APP_MIRROR_TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", json: "application/json", webmanifest: "application/manifest+json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", css: "text/css; charset=utf-8" };
/* LOCKED NOTE #49: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* Design: GitHub sends no visitor on from the page address of a renamed repository. An app that was put on the home screen under the old name gets its new versions here, from the new
   address; before is the old one, asked only while the new one does not have the file. */
async function appMirrorRoute(request, url, repoPath, before) {
  if (!url.pathname.startsWith("/app-mirror/")) return null;
  const H = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-App-Mirror": "1" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: Object.assign({ "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "*" }, H) });
  if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: H });
  let rel = ""; try { rel = decodeURIComponent(url.pathname.slice("/app-mirror/".length)); } catch (_d) { return new Response("bad path", { status: 400, headers: H }); }
  if (!/^[A-Za-z0-9._\/-]{0,200}$/.test(rel) || rel.indexOf("..") >= 0 || rel.indexOf("//") >= 0) return new Response("bad path", { status: 400, headers: H });
  const file = rel === "" || rel.endsWith("/") ? rel + "index.html" : rel;
  const ext = (/\.([a-z0-9]+)$/i.exec(file) || [])[1] || "";
  if (!Object.prototype.hasOwnProperty.call(APP_MIRROR_TYPES, ext.toLowerCase())) return new Response("not served", { status: 404, headers: H });
  let r;
  /* LOCKED NOTE #256: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const get = (from) => fetch(APP_MIRROR_ORIGIN + from + file, { signal: AbortSignal.timeout(15000), cf: { cacheTtl: 20, cacheEverything: true } });
  try { r = await get(repoPath); if (r.status === 404 && before) r = await get(before); }
  catch (_e) { return new Response("github unreachable", { status: 502, headers: H }); }
  if (!r.ok) return new Response("github " + r.status, { status: r.status === 404 ? 404 : 502, headers: H });
  const tag = String(r.headers.get("ETag") || "").replace(/^W\//, "");
  if (tag && url.searchParams.get("have") === tag) { try { await r.body.cancel(); } catch (_c) {} return new Response(null, { status: 204, headers: H }); }
  H["X-App-Tag"] = tag; H["Access-Control-Expose-Headers"] = "X-App-Tag";
  return new Response(r.body, { status: 200, headers: Object.assign({ "Content-Type": APP_MIRROR_TYPES[ext.toLowerCase()] }, H) });
}
