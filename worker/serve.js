/* Serve / return statistics per finished match, from Sportradar match_detailsextended (checked on a real reply,
   17 Dec 2026: Aces, 1st Serve Successful "in/out/total", 1st and 2nd Serve Pts. Won "won/lost/total",
   Service Points Won, Receiver Points Won, Service Games Won "won/lost/total", Break Points Won "won/total").
   A finished match never changes, so each one is fetched once and kept in day files (serve/YYYY-MM-DD.json),
   deleted with the finished-match files after FINALS_KEEP_DAYS.

   Compact form per side: [svW, svP, rtW, rtP, fsIn, fsTot, fsW, fsP, ssW, ssP, sgW, sgP]
     sv = service points, rt = return (receiver) points, fsIn/fsTot = first serves in / serve points,
     fs = points won on 1st serve, ss = points won on 2nd serve, sg = service games held / played.
   A missing figure is null, never 0. A match Sportradar has no statistics for is stored as { none: 1 }. */
import { getJson, update } from "./store.js";

const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
export const SERVE_FIELDS = ["svW", "svP", "rtW", "rtP", "fsIn", "fsTot", "fsW", "fsP", "ssW", "ssP", "sgW", "sgP"];
const DAY = 864e5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

/* "49/29/78" -> [49, 78] (won, total); "6/14" -> [6, 14]; anything else -> [null, null] */
export function wonOf(v) {
  if (typeof v !== "string") return [null, null];
  const n = v.split("/").map((x) => Number(x));
  if (n.length === 3 && n.every(Number.isFinite) && n[0] + n[1] === n[2]) return [n[0], n[2]];
  if (n.length === 2 && n.every(Number.isFinite) && n[0] <= n[1]) return [n[0], n[1]];
  return [null, null];
}
/* match_detailsextended doc data -> { h: [...], a: [...] } or null when the reply has no serve figures */
export function parseDetails(data) {
  const v = data && data.values; if (!v || typeof v !== "object") return null;
  const side = (s) => {
    const g = (id) => wonOf(v[id] && v[id].value && v[id].value[s]);
    const sv = g("141"), rt = g("1410"), fs = g("1189"), fw = g("137"), sw = g("138"), sg = g("145");
    return [sv[0], sv[1], rt[0], rt[1], fs[0], fs[1], fw[0], fw[1], sw[0], sw[1], sg[0], sg[1]];
  };
  const h = side("home"), a = side("away");
  if (h[1] === null && a[1] === null) return null;
  /* the two sides must agree: A's service points are B's return points */
  if (h[1] !== null && a[3] !== null && h[1] !== a[3]) return null;
  if (a[1] !== null && h[3] !== null && a[1] !== h[3]) return null;
  return { h, a };
}

async function fetchDetails(id) {
  try {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(GISMO + "match_detailsextended/" + id, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" }, signal: ctl.signal });
    clearTimeout(to); if (!r.ok) return { error: "http_" + r.status };
    const j = await r.json(); const d = j && j.doc && j.doc[0];
    if (!d || d.event === "exception") return { none: 1 };
    return parseDetails(d.data) || { none: 1 };
  } catch (e) { return { error: String(e && e.message || e) }; }
}

/* The court of an upcoming match: Sportradar match_info data.tournament.ground (checked 17 Dec 2026 on match_info/77653320:
   { name: "Hardcourt outdoor", main: "Hardcourt" }). Kept with the serve rows of the match day under "g:<id>",
   so each match is asked once. null when Sportradar does not say. */
export function groundOfInfo(data) {
  const g = data && data.tournament && data.tournament.ground;
  return g && typeof g.name === "string" && g.name ? { g: g.name, main: String(g.main || "") } : null;
}
async function fetchGround(id) {
  try {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(GISMO + "match_info/" + id, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" }, signal: ctl.signal });
    clearTimeout(to); if (!r.ok) return null;
    const j = await r.json(); const d = j && j.doc && j.doc[0];
    return d && d.event !== "exception" ? groundOfInfo(d.data) : null;
  } catch (_e) { return null; }
}

/* ids: [{ id: "77653320", t: ms }]. Reads the stored days, fetches at most maxFetch missing matches from Sportradar
   (the free plan allows 50 outgoing requests per request), stores what it fetched. */
export async function serveStats(env, ids, opt) {
  const o = Object.assign({ maxFetch: 30, now: Date.now(), fixture: null }, opt || {}), out = {}, byDay = new Map();
  const keyOf = (t) => "serve/" + dayOf(t) + ".json";
  ids.forEach((x) => { const k = keyOf(x.t); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(x); });
  const fx = o.fixture, fk = fx ? keyOf(fx.t) : null; if (fk && !byDay.has(fk)) byDay.set(fk, []);
  const missing = []; let ground = null, groundKnown = false;
  for (const [k, list] of byDay) {
    const { value } = await getJson(env, k, { rows: {} }); const rows = (value && value.rows) || {};
    list.forEach((x) => { if (rows[x.id]) out[x.id] = rows[x.id]; else missing.push(Object.assign({ k }, x)); });
    if (k === fk && rows["g:" + fx.id]) { ground = rows["g:" + fx.id]; groundKnown = true; }
  }
  let fetched = 0; const save = new Map();
  if (fx && !groundKnown) { fetched++; ground = await fetchGround(fx.id); if (ground) { save.set(fk, {}); save.get(fk)["g:" + fx.id] = ground; } }
  for (const x of missing) {
    if (fetched >= o.maxFetch) { out[x.id] = { later: 1 }; continue; }
    if (!(x.t < o.now - 3 * 3600e3)) { out[x.id] = { later: 1 }; continue; } /* not finished long enough ago */
    fetched++; const r = await fetchDetails(x.id);
    if (r.error) { out[x.id] = { later: 1 }; continue; }
    /* "no statistics" is only final a day after the match (Sportradar can add them late) */
    if (r.none && x.t > o.now - DAY) { out[x.id] = r; continue; }
    out[x.id] = r; if (!save.has(x.k)) save.set(x.k, {}); save.get(x.k)[x.id] = r;
  }
  for (const [k, rows] of save) await update(env, k, { rows: {} }, (v) => { v.rows = Object.assign(v.rows || {}, rows); });
  return { rows: out, ground, fetched, stored: [...save.values()].reduce((s, r) => s + Object.keys(r).length, 0) };
}
