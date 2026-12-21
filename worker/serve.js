/* LOCKED INPUT FILE. Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */
import { getJson, update } from "./store.js";

const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
export const SERVE_FIELDS = ["svW", "svP", "rtW", "rtP", "fsIn", "fsTot", "fsW", "fsP", "ssW", "ssP", "sgW", "sgP"];
const DAY = 864e5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

export function wonOf(v) {
  if (typeof v !== "string") return [null, null];
  const n = v.split("/").map((x) => Number(x));
  if (n.length === 3 && n.every(Number.isFinite) && n[0] + n[1] === n[2]) return [n[0], n[2]];
  if (n.length === 2 && n.every(Number.isFinite) && n[0] <= n[1]) return [n[0], n[1]];
  return [null, null];
}
export function parseDetails(data) {
  const v = data && data.values; if (!v || typeof v !== "object") return null;
  const side = (s) => {
    const g = (id) => wonOf(v[id] && v[id].value && v[id].value[s]);
    const sv = g("141"), rt = g("1410"), fs = g("1189"), fw = g("137"), sw = g("138"), sg = g("145");
    return [sv[0], sv[1], rt[0], rt[1], fs[0], fs[1], fw[0], fw[1], sw[0], sw[1], sg[0], sg[1]];
  };
  const h = side("home"), a = side("away");
  if (h[1] === null && a[1] === null) return null;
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
    if (!(x.t < o.now - 3 * 3600e3)) { out[x.id] = { later: 1 }; continue; }
    fetched++; const r = await fetchDetails(x.id);
    if (r.error) { out[x.id] = { later: 1 }; continue; }
    if (r.none && x.t > o.now - DAY) { out[x.id] = r; continue; }
    out[x.id] = r; if (!save.has(x.k)) save.set(x.k, {}); save.get(x.k)[x.id] = r;
  }
  for (const [k, rows] of save) await update(env, k, { rows: {} }, (v) => { v.rows = Object.assign(v.rows || {}, rows); });
  return { rows: out, ground, fetched, stored: [...save.values()].reduce((s, r) => s + Object.keys(r).length, 0) };
}
