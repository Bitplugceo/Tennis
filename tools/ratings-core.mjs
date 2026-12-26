/* Design: Player ratings. Every player carries a strength (in the logarithm of the share of games won), an extra for each surface, and a level: how much
   serving rules in this player's matches, which decides how many games they have. After a match both players move toward what it showed: far when little is
   known about them, little when much is known, and measured against the opponent they had. The longer a player has not played, the less certain the numbers.
   A new player starts where the players of that kind of tournament stand. The level of a tour and surface is learnt from its own matches. Nothing is taken
   from a match before it has ended. */
import { table, mean, gapOf, setGames } from "./tn-fast.mjs"; import { plain, knownAt, DAY } from "./backtest-core.mjs";
import { createRequire } from "module"; const require = createRequire(import.meta.url), F = require("../shared/tn-formula.js");
/* the numbers stand in the formula, so that the app and the replay use the same ones; found by tools/ratings-fit.mjs */
export const RATING = F.RATING;
const kind = (g) => F.groundKind({ 1: "hard", 2: "clay", 3: "grass", 4: "carpet" }[g & 7]);
/* the games of a set we expect: also on the days when one of the two is far better or worse than usual, for those sets are short */
export function expected(c, x, s) { let m = 0, up = 0; for (const [z, w] of [[-1.7320508, 1 / 6], [0, 2 / 3], [1.7320508, 1 / 6]]) { const g = setGames(c, gapOf(c, x + z * s)); m += w * g.mean; up += w * g.up; } return { mean: m, up }; }
/* the ratings, moved on match by match */
export function follow(cfg = RATING) {
  const P = new Map(), tours = new Map(), bases = new Map(), get = (p, m) => {
    /* LOCKED NOTE #826: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    let x = P.get(p); if (!x) { const T = tours.get(m.gender + m.cat); x = { m: (T && T.n > 20 ? T.m : 0) + cfg.debut, v: cfg.first, at: m.t, n: 0, s: [0, 0, 0, 0], sv: [cfg.surf, cfg.surf, cfg.surf, cfg.surf], sat: [m.t, m.t, m.t, m.t], c: 0, cv: cfg.cFirst, last: 0 }; P.set(p, x); } else if (!x.n) { x.at = m.t; x.sat = [m.t, m.t, m.t, m.t]; } /* until his first match counts he is as new as on the first day */ return x;
  };
  const base = (m) => { const k = m.gender + "|" + m.cat + "|" + kind(m.surface) + (m.surface & 8), g = m.gender + "|" + kind(m.surface); let b = bases.get(k); if (!b) { const up = bases.get(g); b = { c: up ? up.c : m.gender === 2 ? 0.6 : 1.1, n: up ? 5 : 0, own: 0 }; bases.set(k, b); } if (!bases.has(g)) bases.set(g, { c: b.c, n: 0, own: 0 }); return [b, bases.get(g)]; };
  const S = { P, bases }, thirds = new Map();
  /* the shape of the match as the app has it (shared/tn-formula.js): the share of match tiebreaks among the third sets of this kind of tournament, of the matches that were over by then */
  /* LOCKED NOTE #327: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  S.mix = (m) => { const o = thirds.get(m.gender + m.cat); return F.format(m.cat + " - " + m.name, m.bo, { mtb: o && o[0] >= 20 ? Math.round(50 * o[1] / o[0]) / 50 : 0 }, false).mix; };
  /* the numbers of a match before it began: c level, x gap in games won, v how unsure x is */
  S.before = (m) => { const k = kind(m.surface), A = get(m.h, m), B = get(m.a, m), [b0] = base(m); return Object.assign(F.meet(A, B, b0.c, k, m.t, cfg, m.gender === 2), { A, B, k }); };
  S.rate = (m) => F.rate(S.before(m));
  S.learn = (m) => {
    if (!m.retired && m.bo === 3 && m.sets.length === 3) { const q = m.gender + m.cat, o = thirds.get(q) || [0, 0]; o[0]++; if (m.mtb) o[1]++; thirds.set(q, o); }
    const r = S.before(m), { A, B, a, b, k } = r, long = m.bo === 5 ? 0.62 : 1, luck = cfg.luck * long * (m.retired ? 3 : 1), games = m.gA + m.gB; if (games < 6) return;
    const y = Math.log((m.gA + 0.5) / (m.gB + 0.5)) + cfg.win * (m.sa - m.sb), all = luck + r.v, sd = Math.sqrt(all), e = Math.max(-3 * sd, Math.min(3 * sd, y - r.x));
    if (!m.retired) { const c = F.level(r.c), g = expected(c, r.x, Math.sqrt(r.v + r.day)), n = m.sets.length - (m.mtb ? 1 : 0), got = m.sets.slice(0, n).reduce((s, z) => s + z[0] + z[1], 0) / n, luckC = cfg.cLuck * 4.4 / n / (g.up * g.up), allC = luckC + r.cv, eC = (got - g.mean) / g.up, cut = 3 * Math.sqrt(allC), gain = (a.cv + b.cv) / allC + Math.max(cfg.cBase, 1 / (base(m)[0].n + 11)) * 0.5, f = Math.max(Math.min(0, (F.LEVEL[0] - r.c) / gain), Math.min(Math.max(0, (F.LEVEL[1] - r.c) / gain), Math.max(-cut, Math.min(cut, eC)))); A.c += a.cv / allC * f; B.c += b.cv / allC * f; A.cv = a.cv * (1 - a.cv / allC); B.cv = b.cv * (1 - b.cv / allC); for (const z of base(m)) { z.n++; z.own++; z.c += Math.max(cfg.cBase, 1 / (z.n + 10)) * f * 0.5; } } else { A.cv = a.cv; B.cv = b.cv; }
    const kA = a.v / all, kB = b.v / all, jA = a.sv / all, jB = b.sv / all; A.m += kA * e; B.m -= kB * e; A.v = a.v * (1 - kA); B.v = b.v * (1 - kB); A.s[k] += jA * e; B.s[k] -= jB * e; A.sv[k] = a.sv * (1 - jA); B.sv[k] = b.sv * (1 - jB);
    for (const x of [A, B]) { x.at = Math.max(x.at, m.t); x.sat[k] = Math.max(x.sat[k], m.t); x.n++; if (x.n >= 8) { const q = m.gender + m.cat, T = tours.get(q) || { m: 0, n: 0 }; T.n++; T.m += (x.m - T.m) / Math.min(T.n, 400); tours.set(q, T); } }
  };
  return S;
}
/* what the app needs: the level of every kind of tournament and ground, and the players of the last 150 days, as short lists */
/* LOCKED NOTE #827: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function handOut(S, now) { const base = {}, players = {}; for (const [k, b] of S.bases) if (b.own > 0 /* learnt from matches, not only taken over */) base[k] = Math.round(b.c * 1e4) / 1e4; for (const [p, x] of S.P) if (x.n >= F.RATED.minN && x.at > now / 1000 - 150 * DAY) players[p] = F.packPlayer(x); return { base, players }; }
/* all matches in order, each rated before it began. each(m, rate, S) */
export function through(all, cfg, each) {
  const S = follow(cfg), late = all.map((m) => [knownAt(m.row, m.bo), m]).sort((x, y) => x[0] - y[0]); let n = 0;
  for (const m of all) { while (n < late.length && late[n][0] <= m.t) S.learn(late[n++][1]); if (!m.retired) each(m, S); } while (n < late.length) S.learn(late[n++][1]); return S;
}
export const prepare = (rows, tours) => rows.map((r) => plain(r, tours)); export { table, mean };
