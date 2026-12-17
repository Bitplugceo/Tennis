/* Ratings and category pool (audit issues 2 and 3, 17 Dec 2026).
   The worker's own finals only start on 15 Dec 2026, so every player had 1-2 rated matches and the opponent-adjusted
   rating never reached the model (it needs 5), and /tn/cats had no category with 150 matches. The hourly whole-slate
   run already reads about 50 Sportradar matches for every player it predicts; this file turns those rows into a pool
   (365 days, one row per match), and fits from it, in GitHub Actions (no Cloudflare CPU limit):
     - opponent-adjusted game-share ratings (worker/results.js fitRatings, one pool per gender),
     - Elo per gender (the same loop as the worker's rebuildDerived),
     - category stats for the last 60 days (worker/results.js catStats).
   Pure functions: tools/shadow-run.js does the I/O, tests/pool.test.mjs checks them. */
import TNEngine from "../engine/tn-engine.js";
import { finalOf, catStats, fitRatings, nameKey, isDoubles, isSimulated, genderOf } from "../worker/results.js";
import { leagueAllowed } from "../worker/sb-lines.js";

export const POOL_KEEP_DAYS = 365, CATS_DAYS = 60, DAY = 864e5;
const compId = (x) => { const s = String(x == null ? "" : x); return /^\d{1,12}$/.test(s) ? "sr:competitor:" + s : /^sr:competitor:\d{1,12}$/.test(s) ? s : null; };

/* A history row as the page builds it (fromGismo / worker history -> finishMatch) -> a stored pool row in the worker's
   finals shape, so finalOf / catStats / fitRatings read it unchanged. null when it is not a usable singles final. */
export function poolRowOf(r) {
  if (!r || !r.id || !Number.isFinite(Number(r.t)) || !Array.isArray(r.sets) || !r.h || !r.a) return null;
  if (isDoubles(r.h, r.a)) return null;
  const sets = r.sets.map((s) => [Number(s[0]), Number(s[1])]);
  let sa = 0, sb = 0; sets.forEach((s) => { if (s[0] > s[1]) sa++; else sb++; });
  const gender = String(r.gender || "").toLowerCase(), cat = String(r.tourCat || r.cat || "");
  const row = { id: String(r.id), t: Number(r.t), cat, tn: String(r.lg || "") + (gender ? " " + gender : ""), h: String(r.h), a: String(r.a), hid: compId(r.hid), aid: compId(r.aid), g: sets, st: "Ended", ss: sa + ":" + sb, ground: String(r.ground || "") };
  return finalOf(row) ? row : null;
}

/* old + new rows, one per match id (the newer copy wins), nothing older than POOL_KEEP_DAYS, oldest first */
export function mergePool(oldRows, addRows, now) {
  const cut = (now || Date.now()) - POOL_KEEP_DAYS * DAY, by = new Map();
  (oldRows || []).forEach((r) => { if (r && r.id && r.t >= cut) by.set(r.id, r); });
  (addRows || []).forEach((r) => { if (r && r.id && r.t >= cut) by.set(r.id, r); });
  return [...by.values()].sort((a, b) => a.t - b.t);
}

/* -> { ratings: {nameKey: [rating, matches]}, elo: {nameKey: [elo, matches]}, ids: {competitorId: nameKey}, cats, matches, from } */
export function fitPool(rows, now) {
  const t0 = now || Date.now();
  const singles = rows.filter((r) => !isDoubles(r.h, r.a) && !isSimulated(r.cat) && finalOf(r));
  const ratings = {}; Object.entries(fitRatings(singles)).forEach(([nm, v]) => { ratings[nameKey(nm)] = v; });
  const ids = {}; singles.forEach((r) => { if (r.hid) ids[r.hid] = nameKey(r.h); if (r.aid) ids[r.aid] = nameKey(r.a); });
  const elo = {}, pools = new Map();
  const levelOf = (cat) => (/^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : /itf/i.test(cat) ? "itf" : "other");
  singles.slice().sort((a, b) => a.t - b.t).forEach((r) => {
    const f = finalOf(r), g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    try { P.update({ t: r.t, a: nameKey(r.h), b: nameKey(r.a), winner: f.sa > f.sb ? "a" : "b", level: levelOf(r.cat), slam: false, retired: false, walkover: false }); } catch (_e) { /* equal times out of order */ }
  });
  pools.forEach((P) => P.players.forEach((pl, id) => { elo[id] = [Math.round(pl.r * 10) / 10, pl.n]; }));
  const cats = catStats(singles.filter((r) => r.t >= t0 - CATS_DAYS * DAY && leagueAllowed(r.cat, r.tn, r.h, r.a)));
  Object.values(cats).forEach((c) => { c.src = "Sportradar pool"; });
  return { ratings, elo, ids, cats, matches: singles.length, from: singles.length ? new Date(singles[0].t).toISOString().slice(0, 10) : null };
}
