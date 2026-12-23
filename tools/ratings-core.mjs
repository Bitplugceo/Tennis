/* Design: Player ratings. Every player carries a strength (in the logarithm of the share of games won), an extra for each surface, and a level: how much
   serving rules in this player's matches, which decides how many games they have. After a match both players move toward what it showed: far when little is
   known about them, little when much is known, and measured against the opponent they had. The longer a player has not played, the less certain the numbers.
   A new player starts where the players of that kind of tournament stand. The level of a tour and surface is learnt from its own matches. Nothing is taken
   from a match before it has ended. */
import { table, mean, gapOf, slopeOf, setGames } from "./tn-fast.mjs"; import { plain, knownAt, DAY } from "./backtest-core.mjs";
/* found by tools/ratings-fit.mjs on the matches of April 2023 to June 2025 (23 Dec 2026) */
export const RATING = {
  luck: 0.0713,     /* how much one best-of-three match differs by luck alone (variance) */
  first: 2.01,      /* how unsure a new player's strength is */
  grow: 0.00744,    /* how fast a strength becomes unsure again, per year */
  surf: 0.00181, surfGrow: 0.000661,   /* the same for the extra of a surface */
  debut: -0.456,    /* a new player against the average of that kind of tournament */
  cLuck: 1, cFirst: 0.05, cGrow: 0.01, cBase: 0.0441, /* the same for the level; cBase: how fast the level of a tour moves */
  tau: 0.10,        /* spread of a single day beside what the ratings do not know (variance) */
  win: -0.048,      /* how much the sets won count beside the games won */
};
const kind = (g) => ({ 1: 0, 2: 1, 3: 2, 4: 0 }[g & 7] ?? 3);
/* the ratings, moved on match by match */
export function follow(cfg = RATING) {
  const P = new Map(), tours = new Map(), bases = new Map(), get = (p, m) => {
    let x = P.get(p); if (!x) { const T = tours.get(m.gender + m.cat); x = { m: (T && T.n > 20 ? T.m : 0) + cfg.debut, v: cfg.first, at: m.t, n: 0, s: [0, 0, 0, 0], sv: [cfg.surf, cfg.surf, cfg.surf, cfg.surf], sat: [m.t, m.t, m.t, m.t], c: 0, cv: cfg.cFirst, last: 0 }; P.set(p, x); } return x;
  };
  const base = (m) => { const k = m.gender + "|" + m.cat + "|" + kind(m.surface) + (m.surface & 8), g = m.gender + "|" + kind(m.surface); let b = bases.get(k); if (!b) { const up = bases.get(g); b = { c: up ? up.c : m.gender === 2 ? 0.6 : 1.1, n: up ? 5 : 0 }; bases.set(k, b); } if (!bases.has(g)) bases.set(g, { c: b.c, n: 0 }); return [b, bases.get(g)]; };
  const seen = (x, t, k) => { const y = Math.max(0, t - x.at) / DAY / 365, z = Math.max(0, t - x.sat[k]) / DAY / 365; return { v: x.v + cfg.grow * y, sv: x.sv[k] + cfg.surfGrow * z, cv: x.cv + cfg.cGrow * y }; };
  const S = { P };
  /* the numbers of a match before it began: c level, x gap in games won, v how unsure x is */
  S.before = (m) => { const k = kind(m.surface), A = get(m.h, m), B = get(m.a, m), a = seen(A, m.t, k), b = seen(B, m.t, k), [b0] = base(m); return { c: b0.c + A.c + B.c, x: A.m + A.s[k] - B.m - B.s[k], v: a.v + a.sv + b.v + b.sv, cv: a.cv + b.cv, nA: A.n, nB: B.n, A, B, a, b, k }; };
  S.rate = (m) => { const r = S.before(m), c = Math.max(-1, Math.min(3, r.c)), d = gapOf(c, r.x), sl = Math.max(0.2, slopeOf(c, d)); return { c, d, s: Math.sqrt(r.v + cfg.tau) / sl, nA: r.nA, nB: r.nB, x: r.x, v: r.v }; };
  S.learn = (m) => {
    const r = S.before(m), { A, B, a, b, k } = r, long = m.bo === 5 ? 0.62 : 1, luck = cfg.luck * long * (m.retired ? 3 : 1), games = m.gA + m.gB; if (games < 6) return;
    const y = Math.log((m.gA + 0.5) / (m.gB + 0.5)) + cfg.win * (m.sa - m.sb), all = luck + r.v, sd = Math.sqrt(all), e = Math.max(-3 * sd, Math.min(3 * sd, y - r.x));
    if (!m.retired) { const c = Math.max(-1, Math.min(3, r.c)), g = setGames(c, gapOf(c, r.x)), n = m.sets.length - (m.mtb ? 1 : 0), got = m.sets.slice(0, n).reduce((s, z) => s + z[0] + z[1], 0) / n, luckC = cfg.cLuck * 4.4 / n / (g.up * g.up), allC = luckC + r.cv, eC = (got - g.mean) / g.up, cut = 3 * Math.sqrt(allC), f = Math.max(-cut, Math.min(cut, eC)); A.c += a.cv / allC * f; B.c += b.cv / allC * f; A.cv = a.cv * (1 - a.cv / allC); B.cv = b.cv * (1 - b.cv / allC); for (const z of base(m)) { z.n++; z.c += Math.max(cfg.cBase, 1 / (z.n + 10)) * f * 0.5; } } else { A.cv = a.cv; B.cv = b.cv; }
    const kA = a.v / all, kB = b.v / all, jA = a.sv / all, jB = b.sv / all; A.m += kA * e; B.m -= kB * e; A.v = a.v * (1 - kA); B.v = b.v * (1 - kB); A.s[k] += jA * e; B.s[k] -= jB * e; A.sv[k] = a.sv * (1 - jA); B.sv[k] = b.sv * (1 - jB);
    for (const x of [A, B]) { x.at = Math.max(x.at, m.t); x.sat[k] = Math.max(x.sat[k], m.t); x.n++; if (x.n >= 8) { const q = m.gender + m.cat, T = tours.get(q) || { m: 0, n: 0 }; T.n++; T.m += (x.m - T.m) / Math.min(T.n, 400); tours.set(q, T); } }
  };
  return S;
}
/* all matches in order, each rated before it began. each(m, rate, S) */
export function through(all, cfg, each) {
  const S = follow(cfg), late = all.map((m) => [knownAt(m.row, m.bo), m]).sort((x, y) => x[0] - y[0]); let n = 0;
  for (const m of all) { while (n < late.length && late[n][0] <= m.t) S.learn(late[n++][1]); if (!m.retired) each(m, S); } while (n < late.length) S.learn(late[n++][1]); return S;
}
export const prepare = (rows, tours) => rows.map((r) => plain(r, tours)); export { table, mean };
