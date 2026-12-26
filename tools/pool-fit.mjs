import TNEngine from "../engine/tn-engine.js";
import { finalOf, catStats, fitRatings, nameKey, isDoubles, isSimulated, genderOf } from "../worker/results.js";
import { leagueAllowed } from "../worker/sb-lines.js";

export const POOL_KEEP_DAYS = 365, CATS_DAYS = 60, DAY = 864e5;
const compId = (x) => { const s = String(x == null ? "" : x); return /^\d{1,12}$/.test(s) ? "sr:competitor:" + s : /^sr:competitor:\d{1,12}$/.test(s) ? s : null; };

export function poolRowOf(r) {
  if (!r || !r.id || !Number.isFinite(Number(r.t)) || !Array.isArray(r.sets) || !r.h || !r.a) return null;
  if (isDoubles(r.h, r.a)) return null;
  const sets = r.sets.map((s) => [Number(s[0]), Number(s[1])]);
  let sa = 0, sb = 0; sets.forEach((s) => { if (s[0] > s[1]) sa++; else sb++; });
  const gender = String(r.gender || "").toLowerCase(), cat = String(r.tourCat || r.cat || "");
  const row = { id: String(r.id), t: Number(r.t), cat, tn: String(r.lg || "") + (gender ? " " + gender : ""), h: String(r.h), a: String(r.a), hid: compId(r.hid), aid: compId(r.aid), g: sets, st: "Ended", ss: sa + ":" + sb, ground: String(r.ground || "") };
  return finalOf(row) ? row : null;
}

export function mergePool(oldRows, addRows, now) {
  const cut = (now || Date.now()) - POOL_KEEP_DAYS * DAY, soon = (now || Date.now()) + 10 * 60e3 /* a finished match lies in the past */, by = new Map();
  (oldRows || []).forEach((r) => { if (r && r.id && r.t >= cut && r.t <= soon) by.set(r.id, r); });
  /* LOCKED NOTE #156: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  (addRows || []).forEach((r) => { if (r && r.id && r.t >= cut && r.t <= soon) { const o = by.get(r.id); if (o) { const m = Object.assign({}, o, r); Object.keys(o).forEach((k) => { if (m[k] == null || m[k] === "") m[k] = o[k]; }); by.set(r.id, m); } else by.set(r.id, r); } });
  return [...by.values()].sort((a, b) => a.t - b.t);
}

export function fitPool(rows, now) {
  const t0 = now || Date.now();
  /* LOCKED NOTE #825: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const singles = rows.filter((r) => !(r.t > t0 + 10 * 60e3) && !isDoubles(r.h, r.a) && !isSimulated(r.cat) && leagueAllowed(r.cat, r.tn, r.h, r.a) && finalOf(r));
  const ratings = {}; Object.entries(fitRatings(singles)).forEach(([nm, v]) => { const k = nameKey(nm); if (!ratings[k] || v[1] > ratings[k][1]) ratings[k] = v; });
  const ids = {}; singles.forEach((r) => { if (r.hid) ids[r.hid] = nameKey(r.h); if (r.aid) ids[r.aid] = nameKey(r.a); });
  const elo = {}, pools = new Map();
  const levelOf = (cat) => (/^(atp|wta)$/i.test(cat) ? "main" : /challenger|125k/i.test(cat) ? "challenger" : /itf/i.test(cat) ? "itf" : "other");
  const eloS = {}, fat = [], seen = new Map(), sorted = singles.slice().sort((a, b) => a.t - b.t);
  const covered = (k, t) => (seen.get(k) || []).filter((x) => x.t >= t - FAT_COVER_DAYS * DAY).length >= FAT_COVER_N;
  sorted.forEach((r) => {
    const f = finalOf(r), g = genderOf(r.cat, r.tn) || "x"; if (!pools.has(g)) pools.set(g, TNEngine.createEloPool()); const P = pools.get(g);
    const ka = nameKey(r.h), kb = nameKey(r.a), ra = P.players.get(ka), rb = P.players.get(kb);
    if (ra && rb && ra.n >= FAT_MIN_ELO_N && rb.n >= FAT_MIN_ELO_N && covered(ka, r.t) && covered(kb, r.t)) {
      const la = loadOf(seen.get(ka), r.t), lb = loadOf(seen.get(kb), r.t);
      fat.push({ off: logit(TNEngine.eloExpected(ra.r, rb.r)), g: (la.g7 - lb.g7) / 10, m: la.m3 - lb.m3, y: f.sa > f.sb ? 1 : 0 });
    }
    try { P.update({ t: r.t, a: ka, b: kb, winner: f.sa > f.sb ? "a" : "b", surface: surfaceOf(r.ground), level: levelOf(r.cat), slam: /\b(australian open|french open|roland garros|us open|wimbledon)\b/i.test(String(r.tn || "")) && !/qualif/i.test(String(r.tn || "")), walkover: false }); } catch (_e) { }
    const games = gamesOf(r.g); [ka, kb].forEach((k) => { if (!seen.has(k)) seen.set(k, []); seen.get(k).push({ t: r.t, games }); });
  });
  pools.forEach((P) => P.players.forEach((pl, id) => {
    if (elo[id] && elo[id][1] >= pl.n) return; delete eloS[id]; /* two pools: the one with the most matches */
    elo[id] = [Math.round(pl.r * 10) / 10, pl.n];
    if (SURF.some((k) => pl.ns[k] > 0)) eloS[id] = SURF.flatMap((k) => [Math.round(pl.surf[k] * 10) / 10, pl.ns[k]]);
  }));
  const cats = catStats(singles.filter((r) => r.t >= t0 - CATS_DAYS * DAY && leagueAllowed(r.cat, r.tn, r.h, r.a)));
  Object.values(cats).forEach((c) => { c.src = "Sportradar pool"; });
  return { ratings, elo, eloS, fatigue: fitFatigue(fat), ids, cats, matches: singles.length, from: singles.length ? new Date(singles[0].t).toISOString().slice(0, 10) : null };
}

export const SURF = ["hard", "clay", "grass"];
export function surfaceOf(ground) { const x = String(ground || "").toLowerCase(); return /clay/.test(x) ? "clay" : /grass/.test(x) ? "grass" : /hard|carpet/.test(x) ? "hard" : null; }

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
