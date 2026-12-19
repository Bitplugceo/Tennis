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

/* -> { ratings: {nameKey: [rating, matches]}, elo: {nameKey: [elo, matches]}, eloS: {nameKey: [hard, n, clay, n, grass, n]},
      fatigue: { n, g: {b, se, use}, m: {b, se, use} }, ids: {competitorId: nameKey}, cats, matches, from } */
export function fitPool(rows, now) {
  const t0 = now || Date.now();
  const singles = rows.filter((r) => !isDoubles(r.h, r.a) && !isSimulated(r.cat) && leagueAllowed(r.cat, r.tn, r.h, r.a) && finalOf(r)); /* ITF, doubles and simulations never reach ratings or Elo (as the worker's finals fit) */
  const ratings = {}; Object.entries(fitRatings(singles)).forEach(([nm, v]) => { ratings[nameKey(nm)] = v; });
  const ids = {}; singles.forEach((r) => { if (r.hid) ids[r.hid] = nameKey(r.h); if (r.aid) ids[r.aid] = nameKey(r.a); });
  const elo = {}, pools = new Map();
  const levelOf = (cat) => (/^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : /itf/i.test(cat) ? "itf" : "other");
  const eloS = {}, fat = [], seen = new Map(), sorted = singles.slice().sort((a, b) => a.t - b.t);
  const covered = (k, t) => (seen.get(k) || []).filter((x) => x.t >= t - FAT_COVER_DAYS * DAY).length >= FAT_COVER_N;
  sorted.forEach((r) => {
    const f = finalOf(r), g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    const ka = nameKey(r.h), kb = nameKey(r.a), ra = P.players.get(ka), rb = P.players.get(kb);
    /* fatigue row: the PRE-match overall Elo (no leakage) and both players' load before this match */
    if (ra && rb && ra.n >= FAT_MIN_ELO_N && rb.n >= FAT_MIN_ELO_N && covered(ka, r.t) && covered(kb, r.t)) {
      const la = loadOf(seen.get(ka), r.t), lb = loadOf(seen.get(kb), r.t);
      fat.push({ off: logit(TNEngine.eloExpected(ra.r, rb.r)), g: (la.g7 - lb.g7) / 10, m: la.m3 - lb.m3, y: f.sa > f.sb ? 1 : 0 });
    }
    try { P.update({ t: r.t, a: ka, b: kb, winner: f.sa > f.sb ? "a" : "b", surface: surfaceOf(r.ground), level: levelOf(r.cat), slam: /(australian open|french open|roland garros|us open|wimbledon)/i.test(String(r.tn || "")) && !/qualif/i.test(String(r.tn || "")), walkover: false }); } catch (_e) { /* a row earlier than the last one processed: skip (retirements never get here: finalOf keeps only Ended matches) */ }
    const games = gamesOf(r.g); [ka, kb].forEach((k) => { if (!seen.has(k)) seen.set(k, []); seen.get(k).push({ t: r.t, games }); });
  });
  pools.forEach((P) => P.players.forEach((pl, id) => {
    elo[id] = [Math.round(pl.r * 10) / 10, pl.n];
    if (SURF.some((k) => pl.ns[k] > 0)) eloS[id] = SURF.flatMap((k) => [Math.round(pl.surf[k] * 10) / 10, pl.ns[k]]);
  }));
  const cats = catStats(singles.filter((r) => r.t >= t0 - CATS_DAYS * DAY && leagueAllowed(r.cat, r.tn, r.h, r.a)));
  Object.values(cats).forEach((c) => { c.src = "Sportradar pool"; });
  return { ratings, elo, eloS, fatigue: fitFatigue(fat), ids, cats, matches: singles.length, from: singles.length ? new Date(singles[0].t).toISOString().slice(0, 10) : null };
}

/* [TN-SURF-ELO] surface Elo (upgrade 3, 18 Dec 2026): the pool's court (Sportradar ground) is passed to the Elo update, so
   every player also gets a hard / clay / grass rating next to the overall one. Stored as [hard, n, clay, n, grass, n]. */
export const SURF = ["hard", "clay", "grass"];
export function surfaceOf(ground) { const x = String(ground || "").toLowerCase(); return /clay/.test(x) ? "clay" : /grass/.test(x) ? "grass" : /hard|carpet/.test(x) ? "hard" : null; }

/* [TN-FATIGUE] fatigue (upgrade 4): does the load in the days before a match move the result beyond what Elo says?
   For every pool match where both players have FAT_MIN_ELO_N rated matches and FAT_COVER_N pool matches in the
   FAT_COVER_DAYS before it (so their recent load is really in the pool, not just the matches against slate players):
     y = 1 if the first player won, offset = logit(pre-match overall Elo probability),
     g = (games played in the 7 days before, first minus second) / 10, m = matches in the 3 days before, first minus second.
   A maximum-likelihood logistic fit with that offset (Newton, no penalty) gives each coefficient and its standard error;
   a coefficient is used by the page only with FAT_MIN_USE_N matches AND more than twice its standard error away from zero
   (use: true). Even then the page's "k10" candidate must still pass the learner's own forward test before it prices a match. */
export const FAT_MIN_ELO_N = 10, FAT_COVER_N = 5, FAT_COVER_DAYS = 120, FAT_MIN_USE_N = 300;
export function gamesOf(sets) { const n = (sets || []).length; return (sets || []).reduce((s, x, i) => s + (n === 3 && i === 2 && Math.max(x[0], x[1]) >= 10 ? 0 : x[0] + x[1]), 0); }
export function loadOf(list, t) { let g7 = 0, m3 = 0; (list || []).forEach((x) => { if (x.t < t && t - x.t <= 7 * DAY) g7 += x.games; if (x.t < t && t - x.t <= 3 * DAY) m3++; }); return { g7, m3 }; }
const logit = (p) => Math.log(p / (1 - p)), sigm = (z) => 1 / (1 + Math.exp(-z));
export function fitFatigue(rows) {
  const X = (rows || []).filter((r) => [r.off, r.g, r.m, r.y].every(Number.isFinite)), n = X.length, out = { n, g: null, m: null };
  if (n < 30) return out;
  let b = [0, 0];
  for (let it = 0; it < 30; it++) {
    const gr = [0, 0], H = [[0, 0], [0, 0]];
    X.forEach((r) => { const x = [r.g, r.m], p = sigm(r.off + b[0] * x[0] + b[1] * x[1]), w = p * (1 - p); for (let i = 0; i < 2; i++) { gr[i] += (r.y - p) * x[i]; for (let j = 0; j < 2; j++) H[i][j] += w * x[i] * x[j]; } });
    const det = H[0][0] * H[1][1] - H[0][1] * H[1][0]; if (!(Math.abs(det) > 1e-9)) return out;
    const step = [(H[1][1] * gr[0] - H[0][1] * gr[1]) / det, (H[0][0] * gr[1] - H[1][0] * gr[0]) / det];
    b = [b[0] + step[0], b[1] + step[1]]; if (Math.abs(step[0]) + Math.abs(step[1]) < 1e-8) {
      const se = [Math.sqrt(H[1][1] / det), Math.sqrt(H[0][0] / det)], r4 = (v) => Math.round(v * 1e4) / 1e4;
      if (!b.every(Number.isFinite) || !se.every(Number.isFinite)) return out;
      out.g = { b: r4(b[0]), se: r4(se[0]), use: n >= FAT_MIN_USE_N && Math.abs(b[0]) > 2 * se[0] }; out.m = { b: r4(b[1]), se: r4(se[1]), use: n >= FAT_MIN_USE_N && Math.abs(b[1]) > 2 * se[1] };
      return out;
    }
  }
  return out;
}
