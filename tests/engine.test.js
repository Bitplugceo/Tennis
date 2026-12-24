/* Independent checks for engine/tn-engine.js. Run: node tests/engine.test.js
   Every expected value here is computed a different way from the engine (closed form vs recursion,
   exact vs simulation, hand-worked scorelines), so a passing run means two methods agree. */
"use strict";
const E = require("../engine/tn-engine.js");
let pass = 0, fail = 0; const failures = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; failures.push(name + (detail ? " — " + detail : "")); } }
const near = (a, b, tol) => Math.abs(a - b) <= (tol || 1e-9);
const sumMap = (m) => [...m.values()].reduce((s, x) => s + x, 0);

/* ---- game ---- */
function gameRec(p) { const q = 1 - p, memo = new Map(); const f = (a, b) => { if (a >= 4 && a - b >= 2) return 1; if (b >= 4 && b - a >= 2) return 0; if (a >= 60 || b >= 60) return 0.5; /* deep deuce: mass below 1e-12 */ const k = a + "," + b; if (!memo.has(k)) memo.set(k, p * f(a + 1, b) + q * f(a, b + 1)); return memo.get(k); }; return f(0, 0); }
[0.3, 0.5, 0.55, 0.6, 0.64, 0.7, 0.8].forEach((p) => ok("hold(" + p + ") closed form = point recursion", near(E.holdProb(p), gameRec(p), 1e-4), E.holdProb(p) + " vs " + gameRec(p)));
ok("hold(0.5) = 0.5 exactly", near(E.holdProb(0.5), 0.5, 1e-12));
ok("hold(0.64) = 0.8126", near(E.holdProb(0.64), 0.812615, 1e-6));
ok("holdFrom(0,0) = holdProb", near(E.holdFrom(0, 0, 0.62), E.holdProb(0.62), 1e-12));
ok("holdFrom deuce = p²/(p²+q²)", near(E.holdFrom(3, 3, 0.6), 0.36 / (0.36 + 0.16), 1e-12));
ok("pointFromHold inverts holdProb", near(E.holdProb(E.pointFromHold(0.8)), 0.8, 1e-9));
ok("no-ad hold(0.5) = 0.5", near(E.holdProb(0.5, true), 0.5, 1e-12));

/* ---- tiebreak ---- */
function tbSim(pa, pb, T, aFirst, N, seed) { const r = E.rng32(seed); let w = 0; for (let i = 0; i < N; i++) { let a = 0, b = 0, n = 0; for (;;) { const aSrv = (Math.floor((n + 1) / 2) % 2 === 0) === aFirst; if (r() < (aSrv ? pa : 1 - pb)) a++; else b++; n++; if (a >= T && a - b >= 2) { w++; break; } if (b >= T && b - a >= 2) break; } } return w / N; }
ok("tiebreak symmetric players = 0.5", near(E.tiebreakProb(0.62, 0.62, true, 7), 0.5, 1e-12));
const tbx = E.tiebreakProb(0.64, 0.60, true, 7), tbs = tbSim(0.64, 0.60, 7, true, 300000, 7);
ok("tiebreak exact vs 300k simulation (A first)", near(tbx, tbs, 0.004), tbx + " vs " + tbs);
const tbx2 = E.tiebreakProb(0.64, 0.60, false, 10), tbs2 = tbSim(0.64, 0.60, 10, false, 300000, 9);
ok("10-point tiebreak exact vs simulation (B first)", near(tbx2, tbs2, 0.004), tbx2 + " vs " + tbs2);
ok("tiebreak service order: points 0..6 = F,O,O,F,F,O,O", [0, 1, 2, 3, 4, 5, 6].map(E.tbServerIsFirst).join() === "true,false,false,true,true,false,false");

/* ---- set & match: distribution integrity ---- */
const fmts = Object.keys(E.FORMATS);
fmts.forEach((f) => { const D = E.matchDistribution(0.64, 0.6, f, null); ok("distribution sums to 1: " + f, near(sumMap(D.final) + D.lost, 1, 1e-9), String(sumMap(D.final))); ok("first-set distribution sums to 1: " + f, near(sumMap(D.first), 1, 1e-9)); });
fmts.forEach((f) => { const D = E.matchDistribution(0.62, 0.62, f, null), M = E.marginals(D); ok("equal players win 50%: " + f, near(M.win, 0.5, 1e-9), String(M.win)); });

/* swap symmetry */
fmts.forEach((f) => {
  const D1 = E.marginals(E.matchDistribution(0.66, 0.58, f, null)), D2 = E.marginals(E.matchDistribution(0.58, 0.66, f, null));
  ok("swap players -> 1 - P: " + f, near(D1.win, 1 - D2.win, 1e-12));
  ok("swap players -> A games = swapped B games: " + f, near(E.meanOf(D1.A), E.meanOf(D2.B), 1e-9));
  ok("swap players -> game margin mirrors: " + f, near(E.meanOf(D1.M), -E.meanOf(D2.M), 1e-9));
});

/* best-of-5 against an independent set recursion that ignores server carry-over (equal players => equal) */
{ const s = 0.6, d = 0.7; const f = (a, b) => a === 3 ? 1 : b === 3 ? 0 : ((a === 2 && b === 2) ? d : s) * f(a + 1, b) + (1 - ((a === 2 && b === 2) ? d : s)) * f(a, b + 1);
  ok("bo5 3-2 term (doc formula) = recursion", near(s ** 3 + 3 * s ** 3 * (1 - s) + 6 * s * s * (1 - s) ** 2 * d, f(0, 0), 1e-12)); }

/* exact vs Monte Carlo, full scoreline markets, with convergence */
function mcMarg(pA, pB, f, N, seed) { const r = E.rng32(seed); const fm = E.getFormat(f); let w = 0, T = 0, A = 0, S3 = 0, f1 = 0, ft = 0; for (let i = 0; i < N; i++) { const s = E.summarizeSets(E.simulateMatch(pA, pB, f, null, r), fm.mtbGames); if (s.sA > s.sB) w++; T += s.gA + s.gB; A += s.gA; if (s.sA + s.sB === 3) S3++; if (s.first.a > s.first.b) f1++; ft += s.first.a + s.first.b; } return { w: w / N, T: T / N, A: A / N, S3: S3 / N, f1: f1 / N, ft: ft / N }; }
["bo3-tb7", "bo5-tb10", "bo3-mtb", "bo3-adv"].forEach((f) => {
  const M = E.marginals(E.matchDistribution(0.65, 0.6, f, null));
  const ex = { w: M.win, T: E.meanOf(M.T), A: E.meanOf(M.A), S3: M.S.get(3) || 0, f1: M.win1, ft: E.meanOf(M.FT) };
  const small = mcMarg(0.65, 0.6, f, 20000, 11), big = mcMarg(0.65, 0.6, f, 200000, 12);
  ok("MC 200k ≈ exact, match win: " + f, near(big.w, ex.w, 0.004), big.w + " vs " + ex.w);
  ok("MC 200k ≈ exact, total games: " + f, near(big.T, ex.T, 0.06), big.T + " vs " + ex.T);
  ok("MC 200k ≈ exact, A games: " + f, near(big.A, ex.A, 0.05), big.A + " vs " + ex.A);
  ok("MC 200k ≈ exact, P(3 sets): " + f, near(big.S3, ex.S3, 0.004), big.S3 + " vs " + ex.S3);
  ok("MC 200k ≈ exact, first-set winner: " + f, near(big.f1, ex.f1, 0.004), big.f1 + " vs " + ex.f1);
  ok("MC 200k ≈ exact, first-set games: " + f, near(big.ft, ex.ft, 0.03), big.ft + " vs " + ex.ft);
  ok("MC converges (200k closer than 20k, total games): " + f, Math.abs(big.T - ex.T) <= Math.abs(small.T - ex.T) + 0.02);
});

/* formats behave as tennis does */
{ const M = E.marginals(E.matchDistribution(0.64, 0.6, "bo3-tb7", null)); ok("bo3 has only 2 or 3 sets", [...M.S.keys()].every((k) => k === 2 || k === 3)); ok("bo3 total games within 12..39", [...M.T.keys()].every((k) => k >= 12 && k <= 39)); }
{ const M = E.marginals(E.matchDistribution(0.64, 0.6, "bo5-tb7", null)); ok("bo5 has 3, 4 or 5 sets", [...M.S.keys()].every((k) => k >= 3 && k <= 5)); ok("bo5 set margins are ±1..3", [...M.SM.keys()].every((k) => Math.abs(k) >= 1 && Math.abs(k) <= 3)); }
{ const M = E.marginals(E.matchDistribution(0.64, 0.6, "bo3-mtb", null)); ok("match tiebreak counts as one game (max 27 games: 7-6 6-7 + 1)", Math.max(...M.T.keys()) === 27, String(Math.max(...M.T.keys()))); }
{ const D = E.matchDistribution(0.64, 0.6, "bo3-adv", null); const big = [...D.final.keys()].some((k) => { const [, , a, b] = k.split(",").map(Number); return a + b > 39; }); ok("advantage final set allows > 39 games", big); ok("advantage truncation mass < 1e-12", D.lost < 1e-12, String(D.lost)); }
{ const D = E.matchDistribution(0.64, 0.6, "bo3-tb10", null); const fs = [...D.first.keys()]; ok("first set ends at valid scores only", fs.every((k) => { const [a, b] = k.split(",").map(Number); const w = Math.max(a, b), l = Math.min(a, b); return (w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)); })); }
/* known first server matters slightly, unknown is the 50/50 average */
{ const a = E.marginals(E.matchDistribution(0.66, 0.6, "bo3-tb7", true)).win, b = E.marginals(E.matchDistribution(0.66, 0.6, "bo3-tb7", false)).win, u = E.marginals(E.matchDistribution(0.66, 0.6, "bo3-tb7", null)).win;
  ok("unknown first server = average of both", near(u, (a + b) / 2, 1e-12)); }

/* ---- markets ---- */
{ const M = E.marginals(E.matchDistribution(0.65, 0.6, "bo3-tb7", null));
  E.MARKETS.forEach((mk) => { const line = { tg: 22.5, gh: -2.5, pa: 12.5, pb: 10.5, sh: -1.5, ft: 9.5, fh: -1.5 }[mk.key]; const r = E.evaluateMarket(mk.key, M, line); ok("market produced: " + mk.key, r && r.model && near(r.model.s1 + r.model.s2 + r.model.push, 1, 1e-9)); ok("edge = win chance over 50%, best side first: " + mk.key, r.edge && near(r.edge[r.edge.best.side === r.sides[0] ? "s1" : "s2"].diff, Math.max(r.modelNoPush.s1, r.modelNoPush.s2) - 0.5, 1e-9), JSON.stringify(r.edge)); });
  /* integer line push */
  const r = E.evaluateMarket("tg", M, 22); ok("integer line has push mass", r.model.push > 0.02, String(r.model.push)); ok("push excluded from over and under", near(r.model.s1 + r.model.s2, 1 - r.model.push, 1e-12));
  ok("missing line on a total -> no probability", E.evaluateMarket("tg", M).model === null);
  /* handicap direction: A -2.5 covers iff A wins by 3+ games */
  let cover = 0; M.M.forEach((p, v) => { if (v >= 3) cover += p; }); ok("A -2.5 game handicap = P(A margin ≥ 3)", near(E.evaluateMarket("gh", M, -2.5).model.s1, cover, 1e-12));
  let coverB = 0; M.M.forEach((p, v) => { if (v <= 2) coverB += p; }); ok("B +2.5 = P(A margin ≤ 2)", near(E.evaluateMarket("gh", M, -2.5).model.s2, coverB, 1e-12));
  let sh = 0; M.SM.forEach((p, v) => { if (v === 2) sh += p; }); ok("A -1.5 sets (bo3) = P(A wins 2-0)", near(E.evaluateMarket("sh", M, -1.5).model.s1, sh, 1e-12));
  ok("set handicap ≠ game handicap", !near(E.evaluateMarket("sh", M, -1.5).model.s1, E.evaluateMarket("gh", M, -1.5).model.s1, 1e-6));
  ok("first-set winner differs from match winner", !near(M.win, M.win1, 1e-6));
  /* consistency: A games + B games = total games; P(2 sets) = P(2-0) + P(0-2) */
  ok("E[A]+E[B] = E[total]", near(E.meanOf(M.A) + E.meanOf(M.B), E.meanOf(M.T), 1e-9));
  ok("E[A]-E[B] = E[margin]", near(E.meanOf(M.A) - E.meanOf(M.B), E.meanOf(M.M), 1e-9));
  ok("P(2 sets) = P(2-0) + P(0-2)", near(M.S.get(2), (M.SM.get(2) || 0) + (M.SM.get(-2) || 0), 1e-12));
  ok("P(A wins) = P(set margin > 0)", near(M.win, (M.SM.get(2) || 0) + (M.SM.get(1) || 0), 1e-12));
  ok("no price helper is left in the engine", !("noVig" in E) && !("validOdds" in E));
}

/* ---- the example scoreline from the spec: 7-5, 6-4 ---- */
{ const sets = [[7, 5, ""], [6, 4, ""]]; const s = E.summarizeSets(sets);
  ok("7-5 6-4: total 22", s.gA + s.gB === 22); ok("7-5 6-4: A 13, B 9", s.gA === 13 && s.gB === 9); ok("7-5 6-4: 2 sets", s.sA + s.sB === 2);
  ok("7-5 6-4: first set 12 games, margin +2", s.first.a + s.first.b === 12 && s.first.a - s.first.b === 2);
  ["mw", "fw", "ts", "wt"].forEach((k) => { let threw = false; try { E.gradeMarket(k, "A", 2.5, sets); } catch (_e) { threw = true; } ok("removed market is not graded: " + k, threw); });
  ok("removed markets are not engine markets", !E.MARKETS.some((m) => ["mw", "fw", "ts"].includes(m.key)) && E.MARKETS.length === 7);
  ok("grade tg over 21.5 = win", E.gradeMarket("tg", "OVER", 21.5, sets) === "win");
  ok("grade tg over 22 = push", E.gradeMarket("tg", "OVER", 22, sets) === "push");
  ok("grade tg under 22 = push", E.gradeMarket("tg", "UNDER", 22, sets) === "push");
  ok("grade gh A -3.5 = win (margin 4)", E.gradeMarket("gh", "A", -3.5, sets) === "win");
  ok("grade gh A -4 = push", E.gradeMarket("gh", "A", -4, sets) === "push");
  ok("grade gh B +3.5 (line given as A -3.5) = loss", E.gradeMarket("gh", "B", -3.5, sets) === "loss");
  ok("grade sh A -1.5 = win", E.gradeMarket("sh", "A", -1.5, sets) === "win");
  ok("grade sh B -1.5 = loss", E.gradeMarket("sh", "B", -1.5, sets) === "loss");
  ok("grade ft under 12.5 = win", E.gradeMarket("ft", "UNDER", 12.5, sets) === "win");
  ok("grade fh A -1.5 = win", E.gradeMarket("fh", "A", -1.5, sets) === "win");
  ok("grade pa over 12.5 = win; pb under 9.5 = win", E.gradeMarket("pa", "OVER", 12.5, sets) === "win" && E.gradeMarket("pb", "UNDER", 9.5, sets) === "win");
}
/* best of 5 and match tiebreak settlement */
{ const s5 = [[6, 4, ""], [3, 6, ""], [7, 6, "tb"], [4, 6, ""], [7, 6, "tb"]];
  ok("bo5 3-2: A wins, 5 sets", E.summarizeSets(s5).sA === 3 && E.summarizeSets(s5).sB === 2 && E.gradeMarket("sh", "A", -0.5, s5) === "win");
  ok("bo5 total games = 55", E.summarizeSets(s5).gA + E.summarizeSets(s5).gB === 55);
  const mt = [[6, 4, ""], [4, 6, ""], [10, 8, "mtb"]]; const sm = E.summarizeSets(mt, "one");
  ok("match tiebreak counted as 1 game: total 21", sm.gA + sm.gB === 21); ok("match tiebreak: A wins 2-1", sm.sA === 2 && sm.sB === 1); }

/* ---- strength ---- */
{ const c = 1.3, d = 0.4; const pp = E.pointsFromGap(c, d); ok("gap -> holds reproduce", near(E.holdProb(pp.pA), E.util.sigm(c + d), 1e-9) && near(E.holdProb(pp.pB), E.util.sigm(c - d), 1e-9));
  const g = E.gapForMatchWin(c, 0.7, 0.5, "bo3-tb7"); ok("gapForMatchWin hits target", near(E.matchWinFromGap(c, g, 0.5, "bo3-tb7"), 0.7, 1e-4));
  ok("gapForMatchWin antisymmetric", near(E.gapForMatchWin(c, 0.3, 0.5, "bo3-tb7"), -g, 1e-4)); }
/* Elo */
{ ok("Elo example: 1900 v 1750 = 0.703", near(E.eloExpected(1900, 1750), 0.7034, 1e-4)); ok("K(100) = 38.86", near(E.eloK(100), 38.86, 0.01));
  const pool = E.createEloPool(); const pre = pool.update({ t: 1, a: "x", b: "y", winner: "a", surface: "hard", level: "main" });
  ok("Elo pre-match prob for debutants = 0.5", near(pre.p, 0.5, 1e-12));
  ok("Elo zero-sum for equal n", near(pool.rating("x", "hard").overall + pool.rating("y", "hard").overall, 3000, 1e-9));
  let threw = false; try { pool.update({ t: 0, a: "x", b: "y", winner: "a", surface: "hard", level: "main" }); } catch (_e) { threw = true; } ok("Elo refuses out-of-order matches", threw);
  const p2 = E.createEloPool(); p2.update({ t: 1, a: "c", b: "d", winner: "a", surface: "clay", level: "challenger" }); ok("Challenger debut = 1350", near(p2.rating("c", "clay").overall + p2.rating("d", "clay").overall, 2700, 1e-9));
  const p3 = E.createEloPool(); const r = p3.update({ t: 1, a: "e", b: "f", winner: "a", surface: "grass", level: "itf", walkover: true }); ok("walkover skipped", r === null && p3.rating("e", "grass") === null);
  const p4 = E.createEloPool(); p4.update({ t: 1, a: "g", b: "h", winner: "a", surface: "hard", level: "main", retired: true }); const p5 = E.createEloPool(); p5.update({ t: 1, a: "g", b: "h", winner: "a", surface: "hard", level: "main" });
  ok("retirement gives half the rating change", near(p4.rating("g", "hard").overall - 1500, 0.5 * (p5.rating("g", "hard").overall - 1500), 1e-9)); }
/* serve/return */
{ ok("missing serve stats -> null (not zero)", E.serveReturnPoints({ serveWon: 100, servePlayed: 150 }, { serveWon: 90, servePlayed: 150, returnWon: 50, returnPlayed: 150 }, 0.63, 300) === null);
  const sr = E.serveReturnPoints({ serveWon: 650, servePlayed: 1000, returnWon: 400, returnPlayed: 1000 }, { serveWon: 610, servePlayed: 1000, returnWon: 360, returnPlayed: 1000 }, 0.63, 300);
  const sA = (650 + 300 * 0.63) / 1300, rB = (360 + 300 * 0.37) / 1300; ok("serve/return denominators and baseline", near(sr.pA, 0.63 + (sA - 0.63) - (rB - 0.37), 1e-12));
  ok("percentages rejected as counts", E.shrinkRate(70, 0.6, 0.6, 300) === null); }
/* features & blender */
{ ok("layoff = ln(1+days)", near(E.FEATURES.layoff(0, 10 * 864e5), Math.log(11), 1e-12)); ok("missing layoff -> null", E.FEATURES.layoff(undefined, 1) === null);
  ok("h2h shrinks: one win at E=0.5 -> 0.0833", near(E.FEATURES.h2h([{ S: 1, E: 0.5 }]), 0.5 / 6, 1e-12));
  ok("fatigue unknown minutes -> null", E.FEATURES.fatigue([{ t: 1, minutes: undefined }], 2) === null);
  const coef = { elo: 1.1, form: 0.5 }; const x = { elo: 0.8, form: 0.1 }, xs = { elo: -0.8, form: -0.1 };
  ok("blender swap symmetry", near(E.blendPredict(coef, x), 1 - E.blendPredict(coef, xs), 1e-12)); }

/* audit 17 Dec 2026: exact quadrature, share <-> gap conversion, advantage-set keys */
{ let v = 0, w = 0; E.QZ.forEach((z, i) => { v += E.QW[i] * z * z; w += E.QW[i]; });
  ok("strength uncertainty: Gauss-Hermite weights sum to 1 and give variance 1", Math.abs(w - 1) < 1e-5 && Math.abs(v - 1) < 1e-5, w + " " + v);
  [[23.95, 0.375], [22.31, 0.3295], [21.72, 0.3163]].forEach(([t, p3]) => { const cal = E.calibrateCategory(t, p3, "bo3-tb7");
    [-0.8, 0.15, 0.4, 1.2].forEach((x) => { const d = E.gapForShareLogit(cal.c, x); ok(`gap for share log-odds ${x} (avg total ${t}) reproduces it`, Math.abs(E.shareLogitFromGap(cal.c, d) - x) < 0.002 && Math.sign(d) === Math.sign(x) && Math.abs(d) > Math.abs(x), d); }); });
  [[23.95, 0.375], [23.2, 0.357], [21.72, 0.316], [22.31, 0.3295]].forEach(([t, p3]) => { const q = E.calibrateCategory(t, p3, "bo3-tb7"); ok("the level of a category meets its two targets (" + t + ", " + p3 + ")", q.err < 0.05, q.err + " " + q.c); });
  const cal = E.calibrateCategory(23.95, 0.375, "bo3-tb7"), d = E.gapForShareLogit(cal.c, 0.4);
  ok("ATP: a 0.40 rating gap is a 0.69 hold-logit gap (was used as 0.34)", Math.abs(d - 0.688) < 0.01, d);
  ok("share slope is the conversion factor (0.59 for ATP)", Math.abs(E.shareSlope(cal.c, d) - 0.593) < 0.01, E.shareSlope(cal.c, d));
  const o = E.setOutcomes(0.52, 0.52, true, "adv", false); const tot = o.list.reduce((s, x) => s + x.p, 0) + o.lost;
  ok("advantage set: every score reached is a legal final score and the mass adds to 1", Math.abs(tot - 1) < 1e-9 && o.list.every((x) => Math.max(x.a, x.b) >= 6 && Math.abs(x.a - x.b) >= 2 && Math.max(x.a, x.b) <= 162), tot); }

console.log(`engine tests: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((f) => console.log("  FAIL " + f)); process.exitCode = 1; }
