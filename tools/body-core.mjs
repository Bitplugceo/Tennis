/* Design: How fresh a player comes to a match: games played in the last day, the last three and the last seven days, a retirement in the last two weeks, his first match after a month
   or more. Only from matches that were over by then. What each is worth is learnt from the matches before July 2025 and checked on the ones since, beside the same thing with
   the freshness of other matches (then nothing may be found). It changes no prediction by itself; the brain takes it up when it is proven. */
import { knownAt, DAY } from "./backtest-core.mjs";
export const FACTS = ["games in the last day", "games in the last three days", "games in the last seven days", "a retirement in the last two weeks", "the first match after a month"], CUT = Date.UTC(2025, 6, 1) / 1000;
/* what has been seen of every player so far */
export function bodies() {
  const by = new Map(); return {
    /* LOCKED NOTE #572: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    learn(m) { const games = m.gA + m.gB, lost = m.retired && m.sa !== m.sb ? (m.sa > m.sb ? m.a : m.h) : null; /* with the sets level nobody can say who gave up */ for (const p of [m.h, m.a]) { const l = by.get(p) || (by.set(p, []), by.get(p)); l.push([m.t, games, lost === p ? 1 : 0]); if (l.length > 40) l.shift(); } },
    before(p, t) { const l = by.get(p); if (!l) return null; const f = [0, 0, 0, 0, 0]; let last = 0; for (const [at, g, r] of l) { const d = (t - at) / DAY; if (d <= 0) continue; if (d < 1.4) f[0] += g / 20; if (d < 3.4) f[1] += g / 20; if (d < 7.4) f[2] += g / 20; if (r && d < 14) f[3] = 1; last = Math.max(last, at); } if (last && (t - last) / DAY > 30) f[4] = 1; return f; },
  };
}
/* least squares with a hold toward zero */
export function fit(X, y) { const n = X[0].length, M = Array.from({ length: n }, (_a, i) => Array.from({ length: n + 1 }, (_b, j) => X.reduce((s, r, k) => s + r[i] * (j < n ? r[j] : y[k]), 0))); for (let i = 0; i < n; i++) M[i][i] = M[i][i] * 1.002 + 1e-6; for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; } const w = new Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { w[i] = M[i][n]; for (let j = i + 1; j < n; j++) w[i] -= M[i][j] * w[j]; w[i] /= M[i][i]; } return w; }
const dot = (w, x) => w.reduce((s, v, i) => s + v * x[i], 0), avg = (l) => l.reduce((s, x) => s + x, 0) / Math.max(1, l.length);
/* a step that reaches every one: it has no divisor with their number */
/* LOCKED NOTE #573: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const stepOf = (n) => { const gcd = (a, b) => (b ? gcd(b, a % b) : a); let k = 7919; while (n > 1 && gcd(k, n) !== 1) k++; return k; };
/* rows: [{ t, a, b (freshness of both), x (our expected margin or total less, real one less ours): e: [margin, total] }] */
export function judge(rows, cut = CUT) {
  const old = rows.filter((r) => r.t < cut), late = rows.filter((r) => r.t >= cut), out = { n: [old.length, late.length], w: {}, off: {}, test: {} }; if (old.length < 1000 || late.length < 500) return null; const base = FACTS.map((_f, i) => avg(old.map((r) => r.a[i] + r.b[i])));
  for (const [k, at, X] of [["margin", 0, (r) => r.a.map((x, i) => x - r.b[i])], ["total", 1, (r) => r.a.map((x, i) => x + r.b[i] - base[i])]]) { const off = avg(old.map((r) => r.e[at])), w = fit(old.map(X), old.map((r) => r.e[at] - off)), step = stepOf(late.length), other = (i) => late[(i * step + 11) % late.length];
    const see = (f, pick = () => true) => { const d = []; late.forEach((r, i) => { if (!pick(r)) return; const e = r.e[at] - off, z = e - dot(w, f(r, i)); d.push(e * e - z * z); }); const m = avg(d); return { n: d.length, m, se: Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0)) / Math.max(1, d.length) }; }, all = see(X), wrong = see((_r, i) => X(other(i)));
    const facts = FACTS.map((name, i) => { const g = late.filter((r) => (k === "margin" ? r.a[i] !== r.b[i] : r.a[i] + r.b[i] > 0)), s = g.map((r) => (k === "margin" ? Math.sign(r.a[i] - r.b[i]) : 1) * (r.e[at] - off)), m = avg(s); return { name, n: g.length, m, se: Math.sqrt(s.reduce((z, x) => z + (x - m) ** 2, 0)) / Math.max(1, s.length) }; });
    out.off[k] = off; out.w[k] = w; out.test[k] = { all, wrong, facts, spread: avg(late.map((r) => (r.e[at] - off) ** 2)), ok: all.m > 2 * all.se && !(wrong.m > 2 * wrong.se) }; } out.base = base; return out;
}
/* the freshness of both players of every match, seen before it began. numbers(m, S): [our margin, our total] or null */
export function through(all, S, numbers) { const B = bodies(), late = all.map((m) => [knownAt(m.row, m.bo), m]).sort((x, y) => x[0] - y[0]), rows = []; let n = 0; for (const m of all) { while (n < late.length && late[n][0] <= m.t) { const z = late[n++][1]; S.learn(z); B.learn(z); } if (m.retired) continue; const a = B.before(m.h, m.t), b = B.before(m.a, m.t), y = a && b && numbers(m, S); if (y) rows.push({ t: m.t, a, b, e: [m.gA - m.gB - y[0], m.gA + m.gB - y[1]] }); } return rows; }
