/* thebetceo-tennis — the tennis engine's backend.
   Design: lines only, no prices. The matches and their lines come from Cloudbet and are served whatever state SportyBet is
   in (cb-fallback.js); a match's SportyBet copy is used while it is fresh, and gives the ids bookings need. Every SportyBet
   request goes through one gate (gate.js, Durable Object SbGate) and nothing waits for it.
   Fixtures, live scores, results, stored finals, player history, ratings, picks, booking and the prediction ledger:
   backend.js (replaces the old tennis-engine worker, which no longer exists). A cron settles picks 24/7.

   Routes (GET, JSON, CORS *):
     /health                                   build, whether the Cloudbet key is configured
     /tn-cb/match?home=&away=&start=<ms>       find the Cloudbet event for a fixture + its market lines,
                                               oriented to Player A = `home`, Player B = `away`
     /tn-cb/event?id=<cloudbet id>&home=&away= lines for a known Cloudbet event
     /tn-cb/fixtures?date=YYYY-MM-DD           Cloudbet tennis fixtures for one UTC day
     /tn-cb/keys?date=YYYY-MM-DD&limit=12      diagnostic: every tennis market key seen and how it was classified
   + every route listed in backend.js (/sporty/*, /sr/gismo/*, /tn/*) and /lock/v1/check, /lock/v1/unlock (worker/engine-lock.js)
   Secrets: CLOUDBET_API_KEY (same secret the basketball worker uses); optional TN_ENGINE_PIN.
   Bindings: BRAIN_BUCKET (R2 bucket thebetceo-tennis on the tennis-only Cloudflare account, keys under tennis/v2/), SB_GATE (Durable Object SbGate). */
import { mapEvent, orient, pickMain, matchFixture, withoutPrices } from "./cloudbet-map.js";
import { backendRoute, cronPass, TN_PUSH_CFG } from "./backend.js";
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

/* Cloudbet fetch with an edge-cache copy: fresh copies are served for `freshMs`; if Cloudbet fails, a copy
   up to 30 minutes old is served and marked stale (never silently). */
async function staleOf(hit) { if (!hit) return null; const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at >= 30 * 60e3) return null; try { return { body: await hit.json(), cached: true, stale: true, ageMs: Date.now() - at }; } catch (_e) { return null; } }
async function cbGet(env, path, freshMs) {
  const key = String(env && env.CLOUDBET_API_KEY || "").trim();
  if (!key) return { error: "missing_cloudbet_key" };
  const cache = caches.default, ck = new Request("https://tn-cache.local" + path);
  const hit = await cache.match(ck);
  if (hit) { const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at < freshMs) return { body: await hit.json(), cached: true, ageMs: Date.now() - at }; }
  let res, text;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    res = await fetch(CB_BASE + path, { headers: { "X-API-Key": key, accept: "application/json" }, signal: ctl.signal });
    text = await res.text(); clearTimeout(t);
  } catch (e) {
    return (await staleOf(hit)) || { error: "cloudbet_fetch_failed", detail: String(e && e.message || e) };
  }
  /* audit 3, Issue 6: an HTTP error or a reply that is not JSON also falls back to the copy of the last 30 minutes */
  if (!res.ok) return (await staleOf(hit)) || { error: "cloudbet_http_" + res.status, detail: String(text || "").slice(0, 200) };
  let body; try { body = JSON.parse(text); } catch (_e) { return (await staleOf(hit)) || { error: "cloudbet_not_json" }; }
  await cache.put(ck, new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-At": String(Date.now()), "Cache-Control": "max-age=1800" } }));
  return { body, cached: false, ageMs: 0 };
}

async function fixturesFor(env, dates) {
  const results = await Promise.all(dates.map((d) => cbGet(env, "/fixtures?sport=tennis&date=" + d, FRESH.fixtures)));
  const events = [], errors = [];
  results.forEach((r, i) => {
    if (!r.body || !Array.isArray(r.body.competitions)) { errors.push({ date: dates[i], error: r.error || "unexpected_shape", detail: r.detail || null }); return; }
    r.body.competitions.forEach((c) => (c.events || []).forEach((e) => { if (e && e.id != null) events.push(Object.assign({}, e, { _comp: { key: c.key, name: c.name, category: c.category || null } })); }));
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

async function matchRoute(url, env) {
  const home = String(url.searchParams.get("home") || "").trim(), away = String(url.searchParams.get("away") || "").trim();
  const start = Number(url.searchParams.get("start"));
  if (!home || !away) return json({ ok: false, error: "home_and_away_required" }, 400);
  const base = Number.isFinite(start) ? start : Date.now();
  const dates = [...new Set([utcDate(base - 864e5), utcDate(base), utcDate(base + 864e5)])];
  const fx = await fixturesFor(env, dates);
  if (!fx.events.length && fx.errors.length) return json({ ok: false, error: fx.errors[0].error, detail: fx.errors[0].detail, errors: fx.errors }, fx.errors[0].error === "missing_cloudbet_key" ? 503 : 502);
  const m = matchFixture(fx.events, home, away, Number.isFinite(start) ? start : NaN);
  if (!m) return json({ ok: true, found: false, reason: "no Cloudbet tennis event matched both player names within 6 hours of the start time", searched: fx.events.length, errors: fx.errors });
  const ev = await cbGet(env, "/events/" + encodeURIComponent(m.ev.id), FRESH.event);
  if (ev.error) return json({ ok: false, found: true, cloudbetId: String(m.ev.id), error: ev.error, detail: ev.detail || null }, 502);
  return json(Object.assign({ ok: true, found: true, build: BUILD, matchScore: m.score }, linesPayload(Object.assign({ _comp: m.ev._comp }, ev.body), m.swapped, ev)));
}

async function eventRoute(url, env) {
  const id = String(url.searchParams.get("id") || ""); if (!/^\d{1,14}$/.test(id)) return json({ ok: false, error: "bad_id" }, 400);
  const ev = await cbGet(env, "/events/" + id, FRESH.event);
  if (ev.error) return json({ ok: false, error: ev.error, detail: ev.detail || null }, ev.error === "missing_cloudbet_key" ? 503 : 502);
  const home = url.searchParams.get("home"), away = url.searchParams.get("away");
  let swapped = false;
  if (home && away) { const m = matchFixture([ev.body], home, away, NaN); if (!m) return json({ ok: false, error: "names_do_not_match_event", cbHome: ev.body.home && ev.body.home.name, cbAway: ev.body.away && ev.body.away.name }, 409); swapped = m.swapped; }
  return json(Object.assign({ ok: true, build: BUILD }, linesPayload(ev.body, swapped, ev)));
}

async function fixturesRoute(url, env) {
  const d = String(url.searchParams.get("date") || utcDate(Date.now())); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ ok: false, error: "bad_date" }, 400);
  const fx = await fixturesFor(env, [d]);
  return json({ ok: !fx.errors.length || fx.events.length > 0, date: d, count: fx.events.length, errors: fx.errors, events: fx.events.map((e) => ({ cloudbetId: String(e.id), home: e.home && e.home.name, away: e.away && e.away.name, startTime: e.startTime || e.cutoffTime || null, status: e.status, competition: e._comp })) });
}

async function keysRoute(url, env) {
  const d = String(url.searchParams.get("date") || utcDate(Date.now())); const limit = Math.min(25, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  const fx = await fixturesFor(env, [d]);
  const ids = fx.events.filter((e) => !/\//.test(String(e.home && e.home.name) + String(e.away && e.away.name))).slice(0, limit).map((e) => e.id);
  const keys = {};
  for (const id of ids) {
    const ev = await cbGet(env, "/events/" + id, FRESH.event); if (!ev.body) continue;
    const m = mapEvent(ev.body);
    m.lines.forEach((l) => { const k = l.cbKey; keys[k] = keys[k] || { classifiedAs: {}, events: 0, exampleSub: l.sub, verified: l.verified }; keys[k].classifiedAs[l.tnKey] = (keys[k].classifiedAs[l.tnKey] || 0) + 1; });
    Object.keys(m.unclassified).forEach((k) => { keys[k] = keys[k] || { classifiedAs: {}, events: 0, unclassified: m.unclassified[k] }; });
    Object.keys(ev.body.markets || {}).forEach((k) => { if (keys[k]) keys[k].events++; });
  }
  return json({ ok: true, build: BUILD, date: d, eventsChecked: ids.length, keys, note: "Check each classification by hand on cloudbet.com, then add verified pairs to VERIFIED_KEYS in worker/cloudbet-map.js." });
}

export default {
  async fetch(request, env, ctx) {
    { const _mu = new URL(request.url); if (_mu.pathname.startsWith("/app-mirror/")) return await appMirrorRoute(request, _mu, "/Tennis/"); } /* APP-MIRROR-V1 */
    let url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET" && request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    try {
      /* ENGINE-LOCK-V3: /lock/v1/*, then every other route needs the PIN token when TN_ENGINE_PIN is set */
      const lr = await TN_LOCK.route(request, env, url); if (lr) return lr;
      const g = await TN_LOCK.gate(request, env, url); if (g.response) return g.response; request = g.request; url = g.url;
      { const pr = await pushRoute(request, url, env, TN_PUSH_CFG); if (pr) return pr; } /* PUSH-V1: phone notifications with the app closed */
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
  /* every 5 minutes (wrangler.toml [triggers]); each run sends at most one SportyBet request */
  async scheduled(event, env, ctx) {
    /* 90k background / 10k app (all engines): past 90,000 requests today the cron rests until 00:00 UTC */
    const bg = await backgroundAllowed(env).catch(() => ({ ok: true }));
    if (!bg.ok) { console.log("background paused: account used " + bg.used + " of the " + bg.cap + " background share today"); return; }
    ctx.waitUntil(cronPass(env, ctx, { keyed: !!String(env && env.CLOUDBET_API_KEY || "").trim(), fixtures: (dates) => fixturesFor(env, dates) }).catch((e) => console.log("tennis cron failed", String(e && e.message || e)))); },
};

/* APP-MIRROR-V1 19 Dec 2026 (owner: "if I just deployed a new page too it won't update the old one until I turn on vpn").
   The phone's mobile network cannot reach bitplugceo.github.io from the Home Screen app (Safari gets through via iCloud
   Private Relay, Home Screen apps do not), but it reaches this worker. GET /app-mirror/<file> returns that file of this
   engine's own GitHub Pages site, fetched by Cloudflare, so the app's service worker can still load new versions.
   Public on purpose: it only serves the engine's own public page files (same content GitHub Pages serves to anyone);
   only plain file paths under the engine's folder are accepted, and it never forwards anything else. */
const APP_MIRROR_ORIGIN = "https://bitplugceo.github.io";
const APP_MIRROR_TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", json: "application/json", webmanifest: "application/manifest+json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", css: "text/css; charset=utf-8" };
async function appMirrorRoute(request, url, repoPath) {
  if (!url.pathname.startsWith("/app-mirror/")) return null;
  const H = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-App-Mirror": "1" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: Object.assign({ "Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "*" }, H) });
  if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: H });
  let rel = ""; try { rel = decodeURIComponent(url.pathname.slice("/app-mirror/".length)); } catch (_d) { return new Response("bad path", { status: 400, headers: H }); } /* a malformed %-escape */
  if (!/^[A-Za-z0-9._\/-]{0,200}$/.test(rel) || rel.indexOf("..") >= 0 || rel.indexOf("//") >= 0) return new Response("bad path", { status: 400, headers: H });
  const file = rel === "" || rel.endsWith("/") ? rel + "index.html" : rel;
  const ext = (/\.([a-z0-9]+)$/i.exec(file) || [])[1] || "";
  if (!APP_MIRROR_TYPES[ext.toLowerCase()]) return new Response("not served", { status: 404, headers: H });
  let r;
  try { r = await fetch(APP_MIRROR_ORIGIN + repoPath + file, { cf: { cacheTtl: 20, cacheEverything: true } }); }
  catch (_e) { return new Response("github unreachable", { status: 502, headers: H }); }
  if (!r.ok) return new Response("github " + r.status, { status: r.status === 404 ? 404 : 502, headers: H });
  return new Response(r.body, { status: 200, headers: Object.assign({ "Content-Type": APP_MIRROR_TYPES[ext.toLowerCase()] }, H) });
}
