/* === TN-FORMULA BEGIN === */
/* Design: The one formula of the tennis engine. The app, its learner and the backtest on past matches all work with this file, so a setting that was proven
   is the setting that plays. The app carries a copy in index.html (node tools/build.js). Everything it needs comes in as an argument: X holds what is known
   about one match (hist and histFull: the last matches of A and B, h2h, ratings, elo, eloS, fatigue, serve, params, fixture, now). */
(function (root, factory) {
  const Eng = typeof module === "object" && module && module.exports ? require("../engine/tn-engine.js") : root.TNEngine, api = factory(Eng);
  if (typeof module === "object" && module && module.exports) module.exports = api; else root.TNFormula = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Eng) {
"use strict";
const logit = Eng.util.logit;
const CFG = Object.freeze({
  window: 10,               /* Design: The last 10 matches per player, nothing older. */
  serveMinMatches: 3, serveK: 300, holdK: 30, eloMinN: 10, surfEloMinN: 5, priorN: 300, n0: 4, h2hK: 8, ratingMinN: 5, surfaceOther: 0.5, recencyHalfLifeDays: 90, tau: 0.35, minEdge: 0.03, lowConfMatches: 7,
});
function surfaceKey(value) { const x = String(value || "").toLowerCase(); return /clay|terre battue/.test(x) ? "clay" : /grass|lawn/.test(x) ? "grass" : /carpet/.test(x) ? "carpet" : /hard|acrylic|plexi|decoturf|laykold/.test(x) ? "hard" : ""; }

/* a category's own numbers, drawn toward all categories of that gender while it has few matches */
function category(own, pool, priorN) {
  const w = own ? own.n / (own.n + (priorN || CFG.priorN)) : 0; return { w, n: own ? own.n : 0, avgTotal: w * (own ? own.avgTotal : 0) + (1 - w) * pool.avgTotal, p3: w * (own ? own.p3 : 0) + (1 - w) * pool.p3, mtb: own ? Number(own.mtb) || 0 : 0 };
}
const calMemo = new Map();
function calibrate(C) {
  const key = (C.cat || "") + "|" + C.avgTotal.toFixed(3) + "|" + C.p3.toFixed(4);
  if (!calMemo.has(key)) { if (calMemo.size > 4000) calMemo.clear(); calMemo.set(key, Eng.calibrateCategory(C.avgTotal, C.p3, "bo3-tb7")); }
  return calMemo.get(key);
}

function format(name, bo, C, matchTiebreak) {
  name = String(name || "");
  const slam = /(australian open|french open|roland garros|us open|wimbledon)/i.test(name) && !/qualif/i.test(name);
  if (bo === 5) return { mix: [{ fmt: slam ? "bo5-tb10" : "bo5-tb7", w: 1 }], label: slam ? "Best of 5, 10-point final-set tiebreak (Grand Slam rule)" : "Best of 5, tiebreak in every set", known: slam };
  if (matchTiebreak) return { mix: [{ fmt: "bo3-mtb", w: 1 }], label: "Best of 3, match tiebreak instead of a third set (ITF qualifying rule)", known: true };
  if (slam) return { mix: [{ fmt: "bo3-tb10", w: 1 }], label: "Best of 3, 10-point final-set tiebreak (Grand Slam rule)", known: true };
  const r = Math.max(0, Math.min(1, Number(C && C.mtb) || 0));
  if (r > 0.005) return { mix: [{ fmt: "bo3-tb7", w: 1 - r }, { fmt: "bo3-mtb", w: r }], label: `Best of 3; ${Math.round(r * 100)}% of this category's deciding sets were match tiebreaks, so both formats are weighted`, known: false };
  return { mix: [{ fmt: "bo3-tb7", w: 1 }], label: "Best of 3, tiebreak in every set (standard; not confirmed by the feed)", known: false };
}

/* tau, n0 and h2hK may come from the backtest, inside these bounds */
function par(X, k) { const b = { tau: [0.05, 1], n0: [0, 20], h2hK: [1, 50] }[k], v = X.params ? Number(X.params[k]) : NaN; return b && Number.isFinite(v) && v >= b[0] && v <= b[1] ? v : CFG[k]; }

function share(X, hist, win, wf) {
  const g = (hist || []).slice(0, win); let w = 0, l = 0;
  g.forEach((m) => { const k = wf ? wf(m) : 1; w += k * m.gW; l += k * m.gL; });
  const n0 = par(X, "n0"), s = (w + n0 * 6) / (w + l + n0 * 12);
  return { s, n: g.length, games: w + l, v: 1 / ((w + l + n0 * 12) * s * (1 - s)) };
}
function strength(X, win, cal, wf) {
  const H = X.histFull || X.hist || {}, a = share(X, H.A, win, wf), b = share(X, H.B, win, wf);
  let x = logit(a.s) - logit(b.s), src = `game share, last ${win} (not opponent-adjusted)`;
  const seX = Math.sqrt(a.v + b.v);
  const R = X.ratings; let rA = null, rB = null;
  if (R && R.A && R.B && R.A[1] >= CFG.ratingMinN && R.B[1] >= CFG.ratingMinN) {
    rA = R.A[0]; rB = R.B[0]; x = rA - rB; src = "opponent-adjusted worker rating gap " + (rA - rB).toFixed(2);
    if (wf) { const a0 = share(X, H.A, win), b0 = share(X, H.B, win); x += (logit(a.s) - logit(b.s)) - (logit(a0.s) - logit(b0.s)); }
  }
  let h2hTerm = 0, h2hN = 0;
  if (Array.isArray(X.h2h) && X.h2h.length) {
    const res = X.h2h.map((m) => Math.log((m.gW + 0.5) / (m.gL + 0.5)) - x);
    h2hN = res.length; h2hTerm = res.reduce((s, y) => s + y, 0) / (res.length + par(X, "h2hK")); x += h2hTerm;
  }
  const c = cal && Number.isFinite(cal.c) ? cal.c : 1.2, d = Eng.gapForShareLogit(c, x), seD = seX / Math.max(0.2, Eng.shareSlope(c, d));
  return { d, x, seD, src, a, b, rA, rB, h2hTerm, h2hN };
}

function serveSide(list, S) {
  let sw = 0, sp = 0, rw = 0, rp = 0, n = 0;
  (list || []).slice(0, CFG.window).forEach((v) => {
    if (typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a); if (!x || ![x[0], x[1], x[2], x[3]].every((y) => Number.isFinite(y)) || !(x[1] > 0 && x[3] > 0)) return;
    sw += x[0]; sp += x[1]; rw += x[2]; rp += x[3]; n++;
  });
  return n ? { serveWon: sw, servePlayed: sp, returnWon: rw, returnPlayed: rp, n } : null;
}
function serveModel(X, cal) {
  const H = X.hist || {}, S = X.serve; if (!S || !S.rows) return null;
  const a = serveSide(H.A, S), b = serveSide(H.B, S); if (!a || !b || a.n < CFG.serveMinMatches || b.n < CFG.serveMinMatches) return null;
  let sr; try { sr = Eng.serveReturnPoints(a, b, Eng.pointFromHold(Eng.util.sigm(cal.c)), CFG.serveK); } catch (_e) { return null; } if (!sr) return null;
  const lA = logit(Eng.holdProb(sr.pA)), lB = logit(Eng.holdProb(sr.pB));
  if (![lA, lB].every(Number.isFinite)) return null;
  return { c: (lA + lB) / 2, d: (lA - lB) / 2, n: [a.n, b.n], pA: sr.pA, pB: sr.pB, rates: sr.rates };
}

function holdSide(list, S) {
  let hw = 0, hp = 0, bw = 0, bp = 0, n = 0;
  (list || []).slice(0, CFG.window).forEach((v) => {
    if (typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a), o = r && (v.home ? r.a : r.h);
    if (!x || !o || ![x[10], x[11], o[10], o[11]].every((y) => Number.isFinite(y)) || !(x[11] > 0 && o[11] > 0) || x[10] > x[11] || o[10] > o[11]) return;
    hw += x[10]; hp += x[11]; bw += o[11] - o[10]; bp += o[11]; n++;
  });
  return n ? { hw, hp, bw, bp, n } : null;
}
function holdModel(X, cal) {
  const H = X.hist || {}, S = X.serve; if (!S || !S.rows || !cal || !Number.isFinite(cal.c)) return null;
  const a = holdSide(H.A, S), b = holdSide(H.B, S); if (!a || !b || a.n < CFG.serveMinMatches || b.n < CFG.serveMinMatches) return null;
  const h0 = Eng.util.sigm(cal.c), k = CFG.holdK, sh = (w, p, base) => (w + k * base) / (p + k);
  const svA = logit(sh(a.hw, a.hp, h0)) - cal.c, svB = logit(sh(b.hw, b.hp, h0)) - cal.c;
  const rtA = logit(sh(a.bw, a.bp, 1 - h0)) + cal.c, rtB = logit(sh(b.bw, b.bp, 1 - h0)) + cal.c;
  const lA = cal.c + svA - rtB, lB = cal.c + svB - rtA; if (![lA, lB].every(Number.isFinite)) return null;
  return { c: (lA + lB) / 2, d: (lA - lB) / 2, n: [a.n, b.n], holdA: Eng.util.sigm(lA), holdB: Eng.util.sigm(lB), raw: { a, b } };
}
function eloModel(X, cal, sigR, fmt) {
  const E = X.elo; if (!E || !Array.isArray(E.A) || !Array.isArray(E.B) || !cal || !Number.isFinite(cal.c)) return null;
  const [rA, nA] = E.A.map(Number), [rB, nB] = E.B.map(Number); if (!(nA >= CFG.eloMinN && nB >= CFG.eloMinN) || ![rA, rB].every(Number.isFinite)) return null;
  const p = Eng.eloExpected(rA, rB), d = gapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: [nA, nB], p, rA, rB };
}
function gapForWin(cal, p, sigR, fmt) {
  if (!(p > 0.01 && p < 0.99)) return null;
  let lo = -4, hi = 4; for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (Eng.matchWinFromGap(cal.c, mid, sigR, fmt) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
function surfaceElo(X, cal, sigR, fmt) {
  const E = X.elo, S = X.eloS, g = X.serve && X.serve.ground;
  const sk = g ? surfaceKey(g.g || g.main) : "", i = { hard: 0, carpet: 0, clay: 2, grass: 4 }[sk];
  if (i === undefined || !E || !S || ![E.A, E.B, S.A, S.B].every(Array.isArray) || !cal || !Number.isFinite(cal.c)) return null;
  const [oA, nA] = E.A.map(Number), [oB, nB] = E.B.map(Number), sA = Number(S.A[i]), nsA = Number(S.A[i + 1]), sB = Number(S.B[i]), nsB = Number(S.B[i + 1]);
  if (!(nA >= CFG.eloMinN && nB >= CFG.eloMinN && nsA >= CFG.surfEloMinN && nsB >= CFG.surfEloMinN) || ![oA, oB, sA, sB].every(Number.isFinite)) return null;
  const rA = (oA + sA) / 2, rB = (oB + sB) / 2, p = Eng.eloExpected(rA, rB), d = gapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: [nsA, nsB], p, rA, rB, surface: sk === "carpet" ? "hard" : sk };
}
function load(list, t) { let g7 = 0, m3 = 0; (list || []).forEach((v) => { const x = Number(v.t); if (!(x < t)) return; if (t - x <= 7 * 864e5) g7 += (Number(v.gW) || 0) + (Number(v.gL) || 0); if (t - x <= 3 * 864e5) m3++; }); return { g7, m3 }; }
function fatigueModel(X, cal, sigR, fmt) {
  const F = X.fatigue, el = eloModel(X, cal, sigR, fmt); if (!F || !el) return null;
  const useG = F.g && F.g.use === true && Number.isFinite(F.g.b), useM = F.m && F.m.use === true && Number.isFinite(F.m.b); if (!useG && !useM) return null;
  const H = X.histFull || X.hist || {}, t = X.fixture && Number(X.fixture.start) > 0 ? Number(X.fixture.start) : X.now || Date.now();
  const a = load(H.A, t), b = load(H.B, t), z = logit(el.p) + (useG ? F.g.b * (a.g7 - b.g7) / 10 : 0) + (useM ? F.m.b * (a.m3 - b.m3) : 0);
  const p = Eng.util.sigm(z), d = gapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: el.n, p, pElo: el.p, load: { A: a, B: b } };
}

function candidates(X, cal, format) {
  const w = CFG.window, out = {}, tau = par(X, "tau"), sig = (st) => Math.sqrt(st.seD * st.seD + tau * tau);
  const pack = (st, src) => ({ st, c: cal.c, d: st.d, sigR: sig(st), n: [st.a.n, st.b.n], src: src || st.src });
  out[String(w)] = pack(strength(X, w, cal));
  const sv = serveModel(X, cal);
  if (sv) out["s" + w] = { c: sv.c, d: sv.d, sigR: out[String(w)].sigR, n: sv.n, pts: { pA: sv.pA, pB: sv.pB }, serve: sv, src: `serve & return points, last ${w} (${sv.n[0]} / ${sv.n[1]} matches with statistics)` };
  const g = X.serve && X.serve.ground, fs = g ? surfaceKey(g.g || g.main) : "";
  if (fs) { const ind = /indoor/i.test(g.g || ""); const wf = (v) => { const m = v.m || {}; return surfaceKey(m.surface || m.ground) === fs && /indoor/i.test(m.ground || "") === ind ? 1 : CFG.surfaceOther; };
    out["f" + w] = pack(strength(X, w, cal, wf), `game share weighted to ${g.g}, last ${w}`); }
  const now = X.now || Date.now(), hl = CFG.recencyHalfLifeDays * 864e5;
  out["r" + w] = pack(strength(X, w, cal, (v) => (Number.isFinite(Number(v.t)) ? Math.pow(0.5, Math.max(0, now - Number(v.t)) / hl) : 1)), `recency-weighted game share (half-life ${CFG.recencyHalfLifeDays} days), last ${w}`);
  const hb = holdModel(X, cal), sigBase = out[String(w)].sigR;
  if (hb) out["h" + w] = { c: hb.c, d: hb.d, sigR: sigBase, n: hb.n, hold: hb, src: `service games held / broken, last ${w} (${hb.n[0]} / ${hb.n[1]} matches with statistics)` };
  const fmt = format && format.mix && format.mix.length ? format.mix.slice().sort((x, y) => y.w - x.w)[0].fmt : "bo3-tb7";
  let el = null; try { el = eloModel(X, cal, sigBase, fmt); } catch (_e) { el = null; }
  if (el) out["e" + w] = { c: el.c, d: el.d, sigR: sigBase, n: el.n, elo: el, src: `pool Elo ${Math.round(el.rA)} v ${Math.round(el.rB)} (${el.n[0]} / ${el.n[1]} rated matches): Player A ${(el.p * 100).toFixed(1)}%` };
  let su = null; try { su = surfaceElo(X, cal, sigBase, fmt); } catch (_e) { su = null; }
  if (su) out["u" + w] = { c: su.c, d: su.d, sigR: sigBase, n: su.n, elo: su, src: `overall + ${su.surface} Elo ${Math.round(su.rA)} v ${Math.round(su.rB)} (${su.n[0]} / ${su.n[1]} ${su.surface} matches): Player A ${(su.p * 100).toFixed(1)}%` };
  let fa = null; try { fa = fatigueModel(X, cal, sigBase, fmt); } catch (_e) { fa = null; }
  if (fa) out["k" + w] = { c: fa.c, d: fa.d, sigR: sigBase, n: fa.n, fatigue: fa, src: `pool Elo with recent load (A ${fa.load.A.g7} games / 7 days, B ${fa.load.B.g7}): Player A ${(fa.p * 100).toFixed(1)}% (Elo alone ${(fa.pElo * 100).toFixed(1)}%)` };
  return out;
}

function distribution(cal, d, sigR, format) {
  const parts = format.mix.map((x) => ({ d: Eng.gapDistribution(cal.c, d, sigR, x.fmt, null), w: x.w }));
  return parts.length === 1 ? parts[0].d : Eng.mixDistributions(parts);
}

/* the version of the formula: any change of a setting or a rule gives another id */
const MARK = "1", ID = (function () { let h = 2166136261, i; const s = JSON.stringify([MARK, CFG]); for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return MARK + "." + (h >>> 0).toString(36); })();
return { ID, CFG, category, calibrate, format, par, share, strength, serveSide, serveModel, holdSide, holdModel, eloModel, gapForWin, surfaceElo, load, fatigueModel, candidates, distribution, surfaceKey };
});
/* === TN-FORMULA END === */
