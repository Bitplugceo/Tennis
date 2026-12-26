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
  /* LOCKED NOTE #368: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const w = own ? own.n / (own.n + (priorN || CFG.priorN)) : 0; return { w, n: own ? own.n : 0, avgTotal: w * (own ? own.avgTotal : 0) + (1 - w) * pool.avgTotal, p3: w * (own ? own.p3 : 0) + (1 - w) * pool.p3, mtb: w * (own ? Number(own.mtb) || 0 : 0) + (1 - w) * (Number(pool.mtb) || 0) };
}
const calMemo = new Map();
function calibrate(C) {
  /* LOCKED NOTE #789: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!C || !Number.isFinite(C.avgTotal) || !Number.isFinite(C.p3)) throw new Error("the averages of this kind of tournament are no numbers"); /* never worked out, never remembered */
  const key = (C.cat || "") + "|" + C.avgTotal.toFixed(3) + "|" + C.p3.toFixed(4);
  if (!calMemo.has(key)) { if (calMemo.size > 4000) calMemo.clear(); calMemo.set(key, Eng.calibrateCategory(C.avgTotal, C.p3, "bo3-tb7")); }
  return calMemo.get(key);
}

function format(name, bo, C, matchTiebreak) {
  name = String(name || "");
  /* LOCKED NOTE #771: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const slam = /\b(australian open|french open|roland garros|us open|wimbledon)\b/i.test(name) && !/qualif/i.test(name);
  if (bo === 5) return { mix: [{ fmt: slam ? "bo5-tb10" : "bo5-tb7", w: 1 }], label: slam ? "Best of 5, 10-point final-set tiebreak (Grand Slam rule)" : "Best of 5, tiebreak in every set", known: slam };
  if (matchTiebreak) return { mix: [{ fmt: "bo3-mtb", w: 1 }], label: "Best of 3, match tiebreak instead of a third set (ITF qualifying rule)", known: true };
  if (slam) return { mix: [{ fmt: "bo3-tb10", w: 1 }], label: "Best of 3, 10-point final-set tiebreak (Grand Slam rule)", known: true };
  const r = Math.max(0, Math.min(1, Number(C && C.mtb) || 0));
  if (r > 0.005) return { mix: [{ fmt: "bo3-tb7", w: 1 - r }, { fmt: "bo3-mtb", w: r }], label: `Best of 3; ${Math.round(r * 100)}% of this category's deciding sets were match tiebreaks, so both formats are weighted`, known: false };
  return { mix: [{ fmt: "bo3-tb7", w: 1 }], label: "Best of 3, tiebreak in every set (standard; not confirmed by the feed)", known: false };
}

/* tau, n0 and h2hK may come from the backtest, inside these bounds */
/* LOCKED NOTE #658: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function par(X, k) { const b = { tau: [0.05, 1], n0: [0.5, 20], h2hK: [1, 50] }[k], v = X.params ? Number(X.params[k]) : NaN; return b && Number.isFinite(v) && v >= b[0] && v <= b[1] ? v : CFG[k]; }

/* a match with real numbers of games; an empty number is no 0 */
/* LOCKED NOTE #659: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const played = (m) => !!m && [m.gW, m.gL].every((v) => v !== null && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)) && Number(v) >= 0);
function share(X, hist, win, wf) {
  /* LOCKED NOTE #660: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const g = (hist || []).slice(0, win).filter(played); let w = 0, l = 0;
  g.forEach((m) => { const k = wf ? wf(m) : 1; if (Number.isFinite(k)) { w += k * Number(m.gW); l += k * Number(m.gL); } });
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
    const res = X.h2h.filter(played).map((m) => Math.log((Number(m.gW) + 0.5) / (Number(m.gL) + 0.5)) - x);
    h2hN = res.length; h2hTerm = res.reduce((s, y) => s + y, 0) / (res.length + par(X, "h2hK")); x += h2hTerm;
  }
  const c = cal && Number.isFinite(cal.c) ? cal.c : 1.2, d = Eng.gapForShareLogit(c, x), seD = seX / Math.max(0.2, Eng.shareSlope(c, d));
  return { d, x, seD, src, a, b, rA, rB, h2hTerm, h2hN };
}

function serveSide(list, S) {
  let sw = 0, sp = 0, rw = 0, rp = 0, n = 0;
  (list || []).slice(0, CFG.window).forEach((v) => {
    if (!v || typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a); if (!x || ![x[0], x[1], x[2], x[3]].every((y) => Number.isSafeInteger(y) && y >= 0) || !(x[1] > 0 && x[3] > 0) || x[0] > x[1] || x[2] > x[3]) return;
    sw += x[0]; sp += x[1]; rw += x[2]; rp += x[3]; n++;
  });
  return n ? { serveWon: sw, servePlayed: sp, returnWon: rw, returnPlayed: rp, n } : null;
}
function serveModel(X, cal) {
  const H = X.hist || {}, S = X.serve; if (!S || !S.rows) return null;
  const a = serveSide(H.A, S), b = serveSide(H.B, S); if (!a || !b || a.n < CFG.serveMinMatches || b.n < CFG.serveMinMatches) return null;
  /* LOCKED NOTE #772: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let sr; try { sr = Eng.serveReturnPoints(a, b, Eng.pointFromHold(Eng.util.sigm(cal.c)), CFG.serveK); } catch (_e) { return null; } if (!sr || sr.issues && sr.issues.length) return null; /* numbers that can not be real say nothing */
  const lA = logit(Eng.holdProb(sr.pA)), lB = logit(Eng.holdProb(sr.pB));
  if (![lA, lB].every(Number.isFinite)) return null;
  return { c: (lA + lB) / 2, d: (lA - lB) / 2, n: [a.n, b.n], pA: sr.pA, pB: sr.pB, rates: sr.rates };
}

function holdSide(list, S) {
  let hw = 0, hp = 0, bw = 0, bp = 0, n = 0;
  (list || []).slice(0, CFG.window).forEach((v) => {
    if (!v || typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a), o = r && (v.home ? r.a : r.h);
    if (!x || !o || ![x[10], x[11], o[10], o[11]].every((y) => Number.isSafeInteger(y) && y >= 0) || !(x[11] > 0 && o[11] > 0) || x[10] > x[11] || o[10] > o[11]) return;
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
  const find = (end) => { let lo = -end, hi = end; for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (Eng.matchWinFromGap(cal.c, mid, sigR, fmt) < p) lo = mid; else hi = mid; } return (lo + hi) / 2; };
  /* LOCKED NOTE #682: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const d = find(4); return 4 - Math.abs(d) < 1e-5 ? find(8) : d; /* at the very end the answer lies further out */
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
function load(list, t) { let g7 = 0, m3 = 0; (list || []).forEach((v) => { if (!v) return; const x = Number(v.t); if (!(x < t)) return; if (t - x <= 7 * 864e5) g7 += (Number(v.gW) || 0) + (Number(v.gL) || 0); if (t - x <= 3 * 864e5) m3++; }); return { g7, m3 }; }
function fatigueModel(X, cal, sigR, fmt) {
  const F = X.fatigue, el = eloModel(X, cal, sigR, fmt); if (!F || !el) return null;
  const useG = F.g && F.g.use === true && Number.isFinite(F.g.b), useM = F.m && F.m.use === true && Number.isFinite(F.m.b); if (!useG && !useM) return null;
  const H = X.histFull || X.hist || {}, t = X.fixture && Number(X.fixture.start) > 0 ? Number(X.fixture.start) : X.now || Date.now();
  const a = load(H.A, t), b = load(H.B, t), z = logit(el.p) + (useG ? F.g.b * (a.g7 - b.g7) / 10 : 0) + (useM ? F.m.b * (a.m3 - b.m3) : 0);
  const p = Eng.util.sigm(z), d = gapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: el.n, p, pElo: el.p, load: { A: a, B: b } };
}

/* the models in the order in which they may play: the player ratings, and the last ten matches where a player has no rating */
const FIRST = ["p", ""];
const plays = (cands) => FIRST.map((p) => p + CFG.window).find((k) => cands[k]);
function candidates(X, cal, format, C) {
  const w = CFG.window, out = {}, tau = par(X, "tau"), sig = (st) => Math.sqrt(st.seD * st.seD + tau * tau);
  const pack = (st, src) => ({ st, c: cal.c, d: st.d, sigR: sig(st), n: [st.a.n, st.b.n], src: src || st.src });
  out[String(w)] = pack(strength(X, w, cal));
  let rt = null; try { rt = rated(X, C); } catch (_e) { rt = null; }
  if (rt) out["p" + w] = { c: rt.c, d: rt.d, sigR: rt.s, n: [rt.nA, rt.nB], src: `player ratings (${rt.nA} / ${rt.nB} matches since 2022)` };
  const sv = serveModel(X, cal);
  if (sv) out["s" + w] = { c: sv.c, d: sv.d, sigR: out[String(w)].sigR, n: sv.n, pts: { pA: sv.pA, pB: sv.pB }, serve: sv, src: `serve & return points, last ${w} (${sv.n[0]} / ${sv.n[1]} matches with statistics)` };
  /* LOCKED NOTE #405: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const g = X.serve && X.serve.ground, gt = g ? String(g.g || g.main || "") : "", fs = gt ? surfaceKey(gt) : "";
  if (fs) { const ind = /indoor/i.test(gt); const wf = (v) => { const m = (v && v.m) || {}; return surfaceKey(m.surface || m.ground) === fs && /indoor/i.test(m.ground || m.surface || "") === ind ? 1 : CFG.surfaceOther; };
    out["f" + w] = pack(strength(X, w, cal, wf), `game share weighted to ${gt}, last ${w}`); }
  const now = X.now || Date.now(), hl = CFG.recencyHalfLifeDays * 864e5;
  out["r" + w] = pack(strength(X, w, cal, (v) => (v && Number.isFinite(Number(v.t)) ? Math.pow(0.5, Math.max(0, now - Number(v.t)) / hl) : 1)), `recency-weighted game share (half-life ${CFG.recencyHalfLifeDays} days), last ${w}`);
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

/* Design: Player ratings (23 Dec 2026). Every player carries a strength (in the logarithm of the share of games won), an extra for each kind of ground, and
   a level: how much serving rules in this player's matches, which decides how many games they have. tools/ratings-core.mjs moves them on after every match
   and tools/ratings-job.mjs hands them to the app. On 104,190 past matches they came
   nearer to the results than the version before, whose level ran away: before July 2025 and since, for men and women, on hard ground and clay (on grass
   there are too few matches to tell). The numbers were found on the matches of April 2023 to June 2025. */
const RATING = Object.freeze({
  luck: 0.159,     /* how much one best-of-three match differs by luck alone (variance) */
  first: 24.1,      /* how unsure a new player's strength is */
  grow: 0.0145,    /* how fast a strength becomes unsure again, per year */
  surf: 0.00405, surfGrow: 0.00138,   /* the same for the extra of a kind of ground */
  debut: -1.18,    /* a new player against the average of that kind of tournament */
  cLuck: 0.414, cFirst: 0.0204, cGrow: 0.00736, cBase: 0.0252, /* the same for the level; cBase: how fast the level of a tour moves */
  tau: 0.078, tauW: 0.144, /* spread of a single day beside what the ratings do not know (variance), men and women */
  win: -0.078,      /* how much the sets won count beside the games won */
}), RATED = Object.freeze({ minN: 7, maxAgeDays: 4 }), YEAR = 86400 * 365;
/* the version of the ratings: the app takes no ratings that were made with other numbers */
const RATING_ID = (function () { let h = 2166136261, i; const s = JSON.stringify([RATING, 2]); for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return "r2." + (h >>> 0).toString(36); })();
/* 0 hard ground and carpet, 1 clay, 2 grass, 3 not known */
const groundKind = (key) => ({ hard: 0, carpet: 0, clay: 1, grass: 2 }[key] ?? 3);
/* a player's uncertainty grows while they do not play. player: { m strength, v its variance, at (s), n matches, c level, cv, s: extra per ground, sv, sat } */
function aged(x, t, k, C) { const R = C || RATING, y = Math.max(0, t - x.at) / YEAR, z = Math.max(0, t - x.sat[k]) / YEAR; return { v: x.v + R.grow * y, sv: x.sv[k] + R.surfGrow * z, cv: x.cv + R.cGrow * y }; }
/* two players before their match: c level, x gap in the logarithm of games won, v how unsure x is. base: the level of this kind of tournament and ground */
function meet(A, B, base, k, t, C, women) { const a = aged(A, t, k, C), b = aged(B, t, k, C); return { c: base + A.c + B.c, x: A.m + A.s[k] - B.m - B.s[k], v: a.v + a.sv + b.v + b.sv, cv: a.cv + b.cv, day: (C || RATING)[women ? "tauW" : "tau"], nA: A.n, nB: B.n, a, b }; }
/* Design: a level of 0 means that serving gives nothing: there a set has the fewest games. Below it the number of games would rise again, so a level that fell
   lower ran away and never came back. It stays between these two. */
const LEVEL = Object.freeze([0, 3]), level = (c) => Math.max(LEVEL[0], Math.min(LEVEL[1], c));
/* the same as the numbers every market is worked out from: c level, d gap, s how unsure d is */
/* LOCKED NOTE #780: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function rate(r) { if (![r.v, r.day, r.x, r.c].every(Number.isFinite) || r.v + r.day < 0) return null; /* how sure it is, is not known: no rating is better than a perfectly sure one */ const c = level(r.c), d = Eng.gapForShareLogit(c, r.x); return { c, d, s: Math.sqrt(r.v + r.day) / Math.max(0.2, Eng.shareSlope(c, d)), nA: r.nA, nB: r.nB, x: r.x, v: r.v }; }
const r4 = (x) => Math.round(x * 1e4) / 1e4, r5 = (x) => Math.round(x * 1e5) / 1e5;
/* a player as a short list, and back */
const packPlayer = (x) => [r4(x.m), r5(x.v), Math.round(x.at), x.n, r4(x.c), r5(x.cv), ...x.s.map(r4), ...x.sv.map(r5), ...x.sat.map(Math.round)];
/* LOCKED NOTE #657: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function openPlayer(l) { return Array.isArray(l) && l.length === 18 && l.every((v) => typeof v === "number" && Number.isFinite(v)) && [l[1], l[5]].concat(l.slice(10, 14)).every((v) => v >= 0) /* how unsure a number is, is never below 0 */ ? { m: l[0], v: l[1], at: l[2], n: l[3], c: l[4], cv: l[5], s: l.slice(6, 10), sv: l.slice(10, 14), sat: l.slice(14, 18) } : null; }
const baseKeys = (gender, cat, k, indoor) => [gender + "|" + cat + "|" + k + (indoor ? 8 : 0), gender + "|" + cat + "|" + k + 0, gender + "|" + k];
/* X.form: { at (ms), id, base: { key: level }, A, B: the lists of both players } as the server sends it, X.C: the category numbers of the match (cat, gender) */
function rated(X, C) {
  /* LOCKED NOTE #355: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #661: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const F = X.form; if (!F || !F.base || !C || (C.gender !== "men" && C.gender !== "women")) return null; /* the levels are kept for men and women apart: without that there is no rating */ const now = X.now || Date.now(); if (F.id !== RATING_ID || !(now - Number(F.at) < RATED.maxAgeDays * 864e5 && Number(F.at) - now < 36e5 /* not from tomorrow */)) return null;
  const A = openPlayer(F.A), B = openPlayer(F.B); if (!A || !B || A.n < RATED.minN || B.n < RATED.minN) return null;
  const g = X.serve && X.serve.ground, text = g ? g.g || g.main || "" : "", k = groundKind(surfaceKey(text)), sex = C.gender === "women" ? 2 : 1, base = baseKeys(sex, C.cat, k, /indoor/i.test(text)).map((q) => F.base[q]).find((v) => Number.isFinite(v)); if (base === undefined) return null;
  return rate(meet(A, B, base, k, (X.fixture && Number(X.fixture.start) > 0 ? Number(X.fixture.start) : now) / 1000, null, sex === 2));
}

/* LOCKED NOTE #662: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* the version of the formula: any change of a setting gives another id. A change of a rule in the code gives none by itself: then MARK goes up by one */
/* 1: the last ten matches; 2: 23 Dec 2026, the player ratings */
const MARK = "3", ID = (function () { let h = 2166136261, i; const s = JSON.stringify([MARK, CFG, RATING, RATED, LEVEL]); for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return MARK + "." + (h >>> 0).toString(36); })();
/* Design: The honest win chance (tools/honest-core.mjs on the server). H: the state of its test and the trust learnt from finished games. While it is still
   being tested nothing changes and this gives null. Once it is live it gives the honest chance for the first side (over, home, player A): the main line is
   an even bet, and only the proven share of our own difference moves it. main: our chance at the main line, here: our chance at the line that is played */
var HONEST_FROM = 0.525;
function honest(H, id, k, lg, main, here) {
  if (!H || H.state !== "LIVE" || H.id !== "H1/" + id || !H.par || !(main > 0 && main < 1) || !(here > 0 && here < 1)) return null;
  var T = H.par.trust || {}, t = T[k + "|" + lg] !== undefined ? T[k + "|" + lg] : T[k] !== undefined ? T[k] : T["*"] || 0, L = function (p) { var q = Math.min(0.95, Math.max(0.05, p)); return Math.log(q / (1 - q)); };
  return 1 / (1 + Math.exp(-(t * (L(main) - ((H.par.lean || {})[k] || 0)) + L(here) - L(main))));
}
return { honest, HONEST_FROM, ID, RATING_ID, RATING, RATED, groundKind, aged, meet, LEVEL, level, rate, packPlayer, openPlayer, baseKeys, rated, CFG, category, calibrate, format, par, share, strength, serveSide, serveModel, holdSide, holdModel, eloModel, gapForWin, surfaceElo, load, fatigueModel, candidates, plays, distribution, surfaceKey };
});
/* === TN-FORMULA END === */
