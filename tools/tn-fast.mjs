/* Design: The tennis engine's own chances (engine/tn-engine.js), worked out once on a fine grid and read off between the grid points. The replay needs them
   millions of times; the exact way takes thousandths of a second each time. tests/backtest.test.mjs compares both. A table: [total 0-70, margin -40..40,
   first player's games 0-45, second's 0-45, sets margin -3..3, games of the first set 0-14, its margin -7..7, first player wins, three sets, all] */
import { createRequire } from "module"; const require = createRequire(import.meta.url), E = require("../engine/tn-engine.js");
export const AT = { tg: [0, 71], gh: [111, 81, 40], pa: [152, 46], pb: [198, 46], sh: [247, 7, 3], ft: [251, 15], fh: [273, 15, 7] }, WIN = 281, THREE = 282, ALL = 283, SIZE = 284;
const STEP = 0.05, C0 = -1.5, CN = 100, DN = 121, QZ = [-4.512746, -3.205429, -2.076848, -1.023256, 0, 1.023256, 2.076848, 3.205429, 4.512746], QW = [2.23458e-5, 0.00278914, 0.0499164, 0.244098, 0.406349, 0.244098, 0.0499164, 0.00278914, 2.23458e-5];
const cells = new Map();
/* a number outside of a part (a last set without a tie-break) counts at its edge and never lands in the next part */
/* LOCKED NOTE #873: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const spot = (k, v) => { const [z, n, h] = AT[k], a = -(h || 0); return z + Math.max(a, Math.min(a + n - 1, v)); };
function cell(fmt, i, j) {
  const k = fmt + i + "," + j; let t = cells.get(k); if (t) return t; t = new Float64Array(SIZE); const D = E.gapDistribution(C0 + i * STEP, j * STEP, 0, fmt, null);
  D.final.forEach((p, key) => { const [sa, sb, a, b] = key.split(",").map(Number); t[spot("tg", a + b)] += p; t[spot("gh", a - b)] += p; t[spot("pa", a)] += p; t[spot("pb", b)] += p; t[spot("sh", sa - sb)] += p; if (sa > sb) t[WIN] += p; if (sa + sb === 3) t[THREE] += p; t[ALL] += p; });
  D.first.forEach((p, key) => { const [a, b] = key.split(",").map(Number); t[spot("ft", a + b)] += p; t[spot("fh", a - b)] += p; }); cells.set(k, t); return t;
}
/* the same table seen from the other player */
const back = new Int32Array(SIZE).map((_x, i) => i); for (const k of ["gh", "sh", "fh"]) { const [z, , h] = AT[k]; for (let v = -h; v <= h; v++) back[z + v] = z - v; } for (let v = 0; v < 46; v++) { back[152 + v] = 198 + v; back[198 + v] = 152 + v; }
function put(out, fmt, c, d, w) {
  const x = Math.max(0, Math.min(CN - 1.001, (c - C0) / STEP)), y = Math.min(DN - 1.001, Math.abs(d) / STEP), i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, neg = d < 0;
  for (const [a, b, f] of [[i, j, (1 - fx) * (1 - fy)], [i + 1, j, fx * (1 - fy)], [i, j + 1, (1 - fx) * fy], [i + 1, j + 1, fx * fy]]) { if (f < 1e-9) continue; const t = cell(fmt, a, b), g = f * w; if (neg) { for (let k = 0; k < SIZE; k++) out[k] += g * t[back[k]]; out[WIN] += g * (t[ALL] - 2 * t[WIN]); } else for (let k = 0; k < SIZE; k++) out[k] += g * t[k]; }
}
/* the chances for a level c, a gap d and a spread s; mix: [{ fmt, w }] */
export function table(c, d, s, mix) { const out = new Float64Array(SIZE); for (const x of mix) if (s > 0) for (let i = 0; i < 9; i++) { if (x.w * QW[i] > 1e-6) put(out, x.fmt, c, d + QZ[i] * s, x.w * QW[i]); } else put(out, x.fmt, c, d, x.w); return out; }
/* LOCKED NOTE #590: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const chance = (t, k, v) => { const [z, n, h] = AT[k], i = z + v; return Number.isInteger(v) && i >= z - (h || 0) && i < z - (h || 0) + n ? t[i] : 0; };
export function mean(t, k) { const [z, n, h] = AT[k], a = -(h || 0); let s = 0, w = 0; for (let v = a; v < a + n; v++) { const p = t[z + v]; s += p * v; w += p; } return s / w; }
export function over(t, k, l) { const [z, n, h] = AT[k], a = -(h || 0); let o = 0, w = 0; for (let v = a; v < a + n; v++) { if (v === l) continue; /* the stake comes back */ const p = t[z + v]; w += p; if (v > l) o += p; } return o / w; }

/* the slow helpers of the engine, read off the same grid, so the live formula itself runs fast in the replay */
const shares = new Map(), one = [{ fmt: "bo3-tb7", w: 1 }];
function curve(i) { let L = shares.get(i); if (!L) { L = new Float64Array(DN); for (let j = 0; j < DN; j++) { const t = table(C0 + i * STEP, j * STEP, 0, one); L[j] = Math.log(mean(t, "pa") / mean(t, "pb")); } shares.set(i, L); } return L; }
const level = (c) => { const x = Math.max(0, Math.min(CN - 1.001, (c - C0) / STEP)), i = Math.floor(x); return [curve(i), curve(i + 1), x - i]; };
const share = (c, d) => { const [L, H, f] = level(c), y = Math.min(DN - 1.001, Math.abs(d) / STEP), j = Math.floor(y), g = y - j; return Math.sign(d) * ((1 - f) * (L[j] + g * (L[j + 1] - L[j])) + f * (H[j] + g * (H[j + 1] - H[j]))); };
const gap = (c, x) => { const [L, H, f] = level(c), at = (j) => (1 - f) * L[j] + f * H[j], a = Math.abs(x); let lo = 0, hi = DN - 1; if (a >= at(hi)) return Math.sign(x) * hi * STEP; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (at(m) <= a) lo = m; else hi = m; } return Math.sign(x) * (lo + (a - at(lo)) / (at(hi) - at(lo))) * STEP; };
export { gap as gapOf }; export const slopeOf = (c, d) => (share(c, d + 0.05) - share(c, d - 0.05)) / 0.1;
/* how many games a set has at this level and gap, and how many more when the level rises by one */
const sets = new Map(); function setAt(i, j) { const k = i * 200 + j; let g = sets.get(k); if (g === undefined) { g = mean(table(C0 + i * STEP, j * STEP, 0, one), "ft"); sets.set(k, g); } return g; }
export function setGames(c, d) { const x = Math.max(4, Math.min(CN - 6, (c - C0) / STEP)), i = Math.floor(x), y = Math.min(DN - 1.001, Math.abs(d) / STEP), j = Math.round(y), f = x - i, m = setAt(i, j) * (1 - f) + setAt(i + 1, j) * f; return { mean: m, up: Math.max(0.5, (setAt(i + 4, j) - setAt(i - 4, j)) / (8 * STEP)) }; }
const wins = new Map();
/* the gap that gives the first player this chance to win */
export function gapForWin(c, p, s, fmt = "bo3-tb7") {
  if (!(p > 0.01 && p < 0.99)) return null; const a = Math.max(p, 1 - p), k = Math.round(c * 10) + "," + Math.round(s * 20) + fmt; let L = wins.get(k); if (!L) { L = Array.from({ length: 41 }, (_x, j) => { const t = table(Math.round(c * 10) / 10, j / 10, Math.round(s * 20) / 20, [{ fmt, w: 1 }]); return t[WIN] / t[ALL]; }); wins.set(k, L); }
  let j = 0; while (j < 39 && L[j + 1] < a) j++; return (p < 0.5 ? -1 : 1) * Math.min(4, (j + (a - L[j]) / (L[j + 1] - L[j])) / 10);
}
export function speedUp() {
  E.gapForShareLogit = (c, x) => gap(c, x); E.shareSlope = (c, d) => (share(c, d + 0.05) - share(c, d - 0.05)) / 0.1;
  E.calibrateCategory = (T, p3) => {
    const err = (c, s) => { const t = table(c, 0, s, one); return ((mean(t, "tg") - T) / 0.3) ** 2 + ((t[THREE] - p3) / 0.02) ** 2; }; let b = { c: 1, s: 0.6, e: Infinity }; const tryIt = (c, s) => { const e = err(c, s); if (e < b.e) b = { c, s, e }; };
    for (let c = 0; c <= 2.4001; c += 0.3) for (let s = 0.1; s <= 1.5001; s += 0.35) tryIt(c, s);
    for (let st = 0.12; st > 0.01;) { const o = b; for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) { if (!x && !y) continue; const c = Math.max(0, Math.min(3, o.c + x * st)), s = Math.max(0.01, Math.min(2, o.s + y * st)), e = err(c, s); if (e < b.e - 0.005) b = { c, s, e }; } if (b === o) st /= 2; } return { c: b.c, sig: b.s, err: b.e };
  };
}
