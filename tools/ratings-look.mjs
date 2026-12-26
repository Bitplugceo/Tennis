/* Design: Where the player ratings are too bold. For the numbers that play and for others beside them (--other=<JSON>) this tells, on the matches before July 2025 and
   since: how much of a called difference in total games came true (1 = all of it), taken apart into the part of the level and the part of the gap between the
   players; whether the spread is as wide as in reality; and what every market loses when the level counts less or is taken as less certain. Reads only, totals only.
   CF_TOKEN=... R2_BUCKET=... node tools/ratings-look.mjs [--other='{"luck":0.2}'] */
import { createRequire } from "module"; import { Worker, isMainThread, parentPort, workerData } from "worker_threads"; import { fileURLToPath } from "url"; import { openStore } from "./r2-store.mjs"; import { openSeasons } from "./season-store.mjs"; import { MARKETS, LATER_FROM, actual } from "./backtest-core.mjs"; import { RATING, prepare, through } from "./ratings-core.mjs"; import { table, chance, mean, AT } from "./tn-fast.mjs";
const FROM = Date.UTC(2023, 3, 1) / 1000;
const low = (p) => -Math.log(Math.max(1e-9, p));
/* the ways to take the level: k = how much of the players' own level counts, u = whether its uncertainty counts, t = what a single day adds (variance) */
export const WAYS = [[1, 0, 0], [0.85, 0, 0], [0.7, 0, 0], [0.5, 0, 0], [1, 1, 0], [1, 1, 0.03], [1, 1, 0.08], [0.85, 1, 0.03], [0.7, 1, 0.03], [0.7, 1, 0.08]];
const keep = createRequire(import.meta.url)("../shared/tn-formula.js").level;
export function wide(c, d, s, mix, sc) { c = keep(c); if (!(sc > 0)) return table(c, d, s, mix); const a = table(c - sc, d, s, mix), b = table(c + sc, d, s, mix); for (let i = 0; i < a.length; i++) a[i] = (a[i] + b[i]) / 2; return a; }
/* least squares of y on [1, a, b] from sums */
export function solve(S) { const A = [[S[0], S[1], S[2], S[6]], [S[1], S[3], S[4], S[7]], [S[2], S[4], S[5], S[8]]]; for (let i = 0; i < 3; i++) { const p = A[i][i]; if (Math.abs(p) < 1e-9) return null; for (let j = i; j < 4; j++) A[i][j] /= p; for (let r = 0; r < 3; r++) if (r !== i) { const f = A[r][i]; for (let j = i; j < 4; j++) A[r][j] -= f * A[i][j]; } } return [A[0][3], A[1][3], A[2][3]]; }
export function look(all, cfg, part = 0, parts = 1) {
  const sums = {}, L = [0, 1].map(() => WAYS.map(() => new Float64Array(8))), n = [0, 0], out = [0, 0]; let i = 0;
  through(all, cfg, (m, S) => {
    if (!m.app || m.t < FROM) return; const q = S.before(m), r = S.rate(m); if (r.nA < 7 || r.nB < 7 || i++ % parts !== part) return;
    const b = m.t >= LATER_FROM ? 1 : 0, act = actual(m), own = q.A.c + q.B.c, base = keep(q.c - own), mix = S.mix(m), y = act[0], m0 = mean(table(base, 0, r.s, mix), "tg"), m1 = mean(table(r.c, 0, r.s, mix), "tg"), T = table(r.c, r.d, r.s, mix), m2 = mean(T, "tg"), [z, len] = AT.tg; let v = 0, w = 0; for (let g = 0; g < len; g++) { v += T[z + g] * (g - m2) ** 2; w += T[z + g]; }
    for (const k of ["all", m.gender === 2 ? "women" : m.gender === 1 ? "men" : "unknown", "best of " + m.bo]) { const s = ((sums[k] = sums[k] || [new Float64Array(11), new Float64Array(11)])[b]), p = m1 - m0, g = m2 - m1, e = y - m0; [1, p, g, p * p, p * g, g * g, e, p * e, g * e, (y - m2) ** 2, v / w].forEach((x, j) => { s[j] += x; }); }
    n[b]++; if (q.c !== r.c) out[b]++; WAYS.forEach(([k, u, t], j) => { const D = wide(k === 1 ? q.c : base + k * own, r.d, r.s, mix, Math.sqrt(u * q.cv + t)); MARKETS.forEach((name, h) => { const l = low(chance(D, name, act[h])); L[b][j][h] += l; L[b][j][7] += l; }); });
  });
  return { n, sums, L, out };
}
if (!isMainThread) { const S = await openSeasons(openStore()), all = prepare(S.all(), S.tours); parentPort.postMessage(look(all, workerData.cfg, workerData.part, workerData.parts)); }
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const o = (process.argv.find((x) => x.startsWith("--other=")) || "").slice(8), runs = [["the numbers that play", RATING], ...(o ? [["the others", Object.assign({}, RATING, JSON.parse(o))]] : [])], N = 4, f = (x, d = 4) => x.toFixed(d);
  for (const [name, cfg] of runs) {
    const R = await Promise.all(Array.from({ length: N }, (_, part) => new Promise((ok, no) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { cfg, part, parts: N } }); w.on("message", ok); w.on("error", no); }))), n = [0, 1].map((b) => R.reduce((s, r) => s + r.n[b], 0));
    console.log("== " + name + ": " + n.join(" and ") + " matches (before July 2025 | since); level outside its bounds in " + [0, 1].map((b) => R.reduce((s, r) => s + r.out[b], 0)).join(" and "));
    /* LOCKED NOTE #582: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    for (const k of new Set(R.flatMap((r) => Object.keys(r.sums)))) console.log("  total games, " + k + ": " + [0, 1].map((b) => { const S = new Float64Array(11); R.forEach((r) => r.sums[k] && r.sums[k][b].forEach((x, i) => { S[i] += x; })); const c = solve(S); return c ? "shift " + f(c[0], 2) + ", level " + f(c[1], 2) + ", gap " + f(c[2], 2) + ", real spread / called " + f(Math.sqrt(S[9] / S[10]), 3) : "-"; }).join(" | "));
    console.log("  loss " + MARKETS.join(" ") + " all"); WAYS.forEach(([k, u, t], j) => console.log("  level x" + k + (u ? ", its uncertainty counts" : "") + (t ? ", day " + t : "") + ": " + [0, 1].map((b) => Array.from({ length: 8 }, (_, h) => f(R.reduce((s, r) => s + r.L[b][j][h], 0) / n[b])).join(" ")).join(" | ")));
  }
  process.exit(0);
}
