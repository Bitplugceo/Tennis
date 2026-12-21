/* TN-APP-V2 — wires TNEngine into the existing app (fixtures, history, tracker stay as they were).
   Replaces: computeModel, evaluate, the 7/10 + H2H veto, the basketball UNDER surcharge / mismatch
   multiplier, the fixed 0.6 probability shrink, the 1.87 default price, the tier-X league block and
   SportyBet line fetching. Copied into index.html by tools/build.js. */
const TN_V2 = Object.freeze({
  build: "tn-engine-v2.1.0-sportybet-20261217", /* keep equal to TN_BUILD in index.html: tracked picks are stamped with it */
  cbUrl: TN_WORKER_URL,     /* one worker address for the whole page: change it only in TN_WORKER_URL (index.html) */
  window: 10,               /* last 10 eligible matches per player (owner order 17 Dec 2026: "let's use last 10") */
  windowMinN: 200,          /* paired settled, non-push market predictions a candidate model needs before it may replace game share */
  windows: [10],
  serveMinMatches: 3,       /* matches with Sportradar serve statistics each player needs (in the last 10) for the serve & return model */
  serveK: 300,              /* serve / return point rates shrink toward the category average with this many pseudo-points */
  holdK: 30,                /* "h10" candidate: service games of the category hold rate added to each player's own (shrinkage) */
  eloMinN: 10,              /* "e10" candidate: rated matches each player needs before the pool Elo is logged as a candidate */
  surfEloMinN: 5,           /* "u10" candidate: rated matches on this match's surface each player needs for the surface Elo */
  blendShrinkN: 200,        /* "b10" candidate: learned blend weights move from equal toward the fitted ones as n / (n + this) */
  calibMinN: 200,           /* calibration: settled predictions of a market before its calibration may be tested */
  priorN: 300,              /* category averages shrink toward their gender pool with this many pseudo-matches */
  n0: 4, h2hK: 8, ratingMinN: 5, /* strength constants carried over from v1: starting values (game share, rating and H2H are all
                            in game-share log-odds and converted to the hold-logit gap exactly by TNEngine.gapForShareLogit) */
  surfaceOther: 0.5,        /* "f10" candidate: weight of a match on another surface (or indoor vs outdoor) */
  recencyHalfLifeDays: 90,  /* "r10" candidate: a match this many days old counts half */
  tau: 0.35,                /* match-day strength variation in hold-logit units: starting value, tune by backtest */
  minEdge: 0.03,            /* model (no-push) probability minus bookmaker fair probability needed for a pick: starting value */
  lowConfMatches: 7,        /* fewer eligible matches than this = low confidence: the page's own 7/10 minimum (TN_CONFIG.minGames) */
});
const TN_V2_MARKETS = [
  { k: "tg", label: "Total match games",       line: "tgMarket", s: ["OVER", "UNDER"] },
  { k: "gh", label: "Game handicap (A line)",  line: "ghMarket", s: ["A", "B"] },
  { k: "pa", label: "Player A games",          line: "paMarket", s: ["OVER", "UNDER"] },
  { k: "pb", label: "Player B games",          line: "pbMarket", s: ["OVER", "UNDER"] },
  { k: "sh", label: "Set handicap (A line)",   line: "shMarket", s: ["A", "B"] },
  { k: "ft", label: "First set total games",   line: "ftMarket", s: ["OVER", "UNDER"] },
  { k: "fh", label: "First set handicap (A line)", line: "fhMarket", s: ["A", "B"] },
];
const TN_V2_AB = new Set(["gh", "sh", "fh"]);
/* Match Winner, 1st Set Winner, Total Sets and Winner & Total Games are gone for good (owner orders 17 Dec 2026):
   not priced, not predicted, not tracked, not logged, not scored. Old rows holding them are dropped on load
   (tracker: tnPruneOldPicks, ledger: tnV2LedgerLoad) and on the worker (purgeRemovedMarkets). */
const TN_V2_KEYS = new Set(TN_V2_MARKETS.map((m) => m.k));
const tnV2El = (id) => document.getElementById(id);
function tnV2Num(id, signed) {
  const v = String((tnV2El(id) || {}).value || "").trim(); if (!v) return null;
  if (!(signed ? /^[+-]?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(v)) return NaN;
  return Number(v);
}
function tnV2Odds(id) { const n = tnV2Num(id, false); return n === null ? null : (Number.isFinite(n) && n > 1 && n < 1000 ? n : NaN); }

/* ---------------- category baselines (no league is blocked; thin categories shrink to their gender pool) ---------------- */
function tnV2CatGender(cat) {
  if (/women|wta|billie jean/i.test(cat)) return "women";
  if (/^(atp|challenger|utr men|davis cup)$/i.test(cat)) return "men";
  return "";
}
function tnV2Pool(gender) {
  let n = 0, t = 0, p = 0, m = 0;
  Object.entries(TN_DATA.cats || {}).forEach(([k, c]) => { if (!c || !(c.n > 0) || /simulated|^itf/i.test(k) || (gender && tnV2CatGender(k) !== gender)) return; n += c.n; t += c.n * c.avgTotal; p += c.n * c.p3; m += c.n * (Number(c.mtb) || 0); });
  return n ? { n, avgTotal: t / n, p3: p / n, mtb: m / n } : null;
}
function tnV2Category(lg) {
  const own = catStats(lg), gender = tnGenderKeyFromLabel(lg.name, lg.cat) || tnV2CatGender(lg.cat);
  const pool = tnV2Pool(gender) || tnV2Pool("");
  const notes = [];
  if (/simulated/i.test(lg.cat)) notes.push("Simulated Reality events are computer-simulated, not real matches.");
  if (!own) { notes.push(`${lg.cat}: no category results in the data window; using the ${gender || "all-tour"} pool (${pool.n} matches).`); return { cat: lg.cat, n: 0, avgTotal: pool.avgTotal, p3: pool.p3, mtb: 0, gender, pooled: true, notes }; }
  const w = own.n / (own.n + TN_V2.priorN);
  if (w < 0.75) notes.push(`${lg.cat}: ${own.n} matches in the data window, shrunk ${Math.round((1 - w) * 100)}% toward the ${gender || "all-tour"} pool.`);
  return { cat: lg.cat, n: own.n, avgTotal: w * own.avgTotal + (1 - w) * pool.avgTotal, p3: w * own.p3 + (1 - w) * pool.p3, mtb: Number(own.mtb) || 0, gender, pooled: false, raw: own, notes };
}
const g_tnV2Cal = new Map();
function tnV2Calibrate(C) {
  const key = C.cat + "|" + C.avgTotal.toFixed(3) + "|" + C.p3.toFixed(4);
  if (!g_tnV2Cal.has(key)) g_tnV2Cal.set(key, TNEngine.calibrateCategory(C.avgTotal, C.p3, "bo3-tb7"));
  return g_tnV2Cal.get(key);
}

/* ---------------- match format (actual competition rules where the name identifies them) ---------------- */
function tnV2Format(lg, bo, C) {
  const name = String(lg && lg.name || "");
  const slam = /(australian open|french open|roland garros|us open|wimbledon)/i.test(name) && !/qualif/i.test(name);
  if (bo === 5) return { mix: [{ fmt: slam ? "bo5-tb10" : "bo5-tb7", w: 1 }], label: slam ? "Best of 5, 10-point final-set tiebreak (Grand Slam rule)" : "Best of 5, tiebreak in every set", known: slam };
  if (mtbRateOf(lg) === 1) return { mix: [{ fmt: "bo3-mtb", w: 1 }], label: "Best of 3, match tiebreak instead of a third set (ITF qualifying rule)", known: true };
  if (slam) return { mix: [{ fmt: "bo3-tb10", w: 1 }], label: "Best of 3, 10-point final-set tiebreak (Grand Slam rule)", known: true };
  const r = Math.max(0, Math.min(1, Number(C && C.mtb) || 0));
  if (r > 0.005) return { mix: [{ fmt: "bo3-tb7", w: 1 - r }, { fmt: "bo3-mtb", w: r }], label: `Best of 3; ${Math.round(r * 100)}% of this category's deciding sets were match tiebreaks, so both formats are weighted`, known: false };
  return { mix: [{ fmt: "bo3-tb7", w: 1 }], label: "Best of 3, tiebreak in every set (standard; not confirmed by the feed)", known: false };
}

/* [TN-PARAMS] upgrade 5 (18 Dec 2026): tau, n0 and h2hK as the weekly backtest applied them (/tn/ratings params; sent
   only after a held-out gain of more than twice its standard error on 100+ matches), the TN_V2 starting values otherwise.
   The bounds are the worker's own check. */
function tnV2P(k) {
  const P = typeof AppState !== "undefined" && AppState.params, b = { tau: [0.05, 1], n0: [0, 20], h2hK: [1, 50] }[k], v = P ? Number(P[k]) : NaN;
  return b && Number.isFinite(v) && v >= b[0] && v <= b[1] ? v : TN_V2[k];
}

/* ---------------- strength from history (game share, worker ratings, H2H) ---------------- */
function tnV2Share(hist, win, wf) {
  const g = (hist || []).slice(0, win); let w = 0, l = 0;
  g.forEach((m) => { const k = wf ? wf(m) : 1; w += k * m.gW; l += k * m.gL; });
  const n0 = tnV2P("n0"), s = (w + n0 * 6) / (w + l + n0 * 12);
  return { s, n: g.length, games: w + l, v: 1 / ((w + l + n0 * 12) * s * (1 - s)) };
}
/* Strength gap. Every input is measured in game-share log-odds, log(games won / games lost): own game share, the worker's
   opponent-adjusted rating and H2H. Their sum x is converted to the scoring model's hold-logit gap d exactly
   (TNEngine.gapForShareLogit), and the standard error by the local slope. Until 17 Dec 2026 x was used as d directly,
   which made every match look closer than it is (audit issue 1). wf: optional per-match weight (surface / recency). */
function tnV2Strength(win, cal, wf) {
  const H = AppState.histFull || AppState.hist || {}, a = tnV2Share(H.A, win, wf), b = tnV2Share(H.B, win, wf);
  let x = logit(a.s) - logit(b.s), src = `game share, last ${win} (not opponent-adjusted)`;
  const seX = Math.sqrt(a.v + b.v);
  const R = AppState.ratings; let rA = null, rB = null;
  if (R && R.A && R.B && R.A[1] >= TN_V2.ratingMinN && R.B[1] >= TN_V2.ratingMinN) {
    rA = R.A[0]; rB = R.B[0]; x = rA - rB; src = "opponent-adjusted worker rating gap " + (rA - rB).toFixed(2);
    if (wf) { const a0 = tnV2Share(H.A, win), b0 = tnV2Share(H.B, win); x += (logit(a.s) - logit(b.s)) - (logit(a0.s) - logit(b0.s)); } /* the weighting moves the rating by what it moves the game share */
  }
  let h2hTerm = 0, h2hN = 0;
  if (Array.isArray(AppState.h2h) && AppState.h2h.length) {
    const res = AppState.h2h.map((m) => Math.log((m.gW + 0.5) / (m.gL + 0.5)) - x);
    h2hN = res.length; h2hTerm = res.reduce((s, y) => s + y, 0) / (res.length + tnV2P("h2hK")); x += h2hTerm;
  }
  const c = cal && Number.isFinite(cal.c) ? cal.c : 1.2, d = TNEngine.gapForShareLogit(c, x), seD = seX / Math.max(0.2, TNEngine.shareSlope(c, d));
  return { d, x, seD, src, a, b, rA, rB, h2hTerm, h2hN };
}

/* [TN-SERVE] candidate strength model: serve and return points won in the last 10 (Sportradar match_detailsextended,
   stored by the worker). Each player's serve-point rate is shrunk toward the category average, then corrected by the
   opponent's return rate (TNEngine.serveReturnPoints); the two point rates give the two hold probabilities, so it moves
   the totals (how often both hold) as well as the gap. It is logged next to game share for every prediction and only
   replaces game share once the forward test shows a lower log loss on the same settled predictions. */
function tnV2ServeSide(list, S) {
  let sw = 0, sp = 0, rw = 0, rp = 0, n = 0;
  (list || []).slice(0, TN_V2.window).forEach((v) => {
    if (typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a); if (!x || ![x[0], x[1], x[2], x[3]].every((y) => Number.isFinite(y)) || !(x[1] > 0 && x[3] > 0)) return;
    sw += x[0]; sp += x[1]; rw += x[2]; rp += x[3]; n++;
  });
  return n ? { serveWon: sw, servePlayed: sp, returnWon: rw, returnPlayed: rp, n } : null;
}
function tnV2ServeModel(cal) {
  const H = AppState.hist || {}, S = AppState.serve; if (!S || !S.rows) return null;
  const a = tnV2ServeSide(H.A, S), b = tnV2ServeSide(H.B, S); if (!a || !b || a.n < TN_V2.serveMinMatches || b.n < TN_V2.serveMinMatches) return null;
  let sr; try { sr = TNEngine.serveReturnPoints(a, b, TNEngine.pointFromHold(TNEngine.util.sigm(cal.c)), TN_V2.serveK); } catch (_e) { return null; } if (!sr) return null;
  const lA = logit(TNEngine.holdProb(sr.pA)), lB = logit(TNEngine.holdProb(sr.pB));
  if (![lA, lB].every(Number.isFinite)) return null;
  return { c: (lA + lB) / 2, d: (lA - lB) / 2, n: [a.n, b.n], pA: sr.pA, pB: sr.pB, rates: sr.rates };
}

/* [TN-HOLD] candidate "h10": service games held and broken in the last 10 (the same Sportradar statistics, fields 10-11:
   service games won / played). A player's hold rate is his own service games; his break rate is his opponents' service
   games in those matches. Both are shrunk toward the category hold sigm(c) with TN_V2.holdK games, then
     logit hold(A serving v B) = c + (logit holdA - c) - (logit breakB - logit(1 - sigm(c))),  and the same for B. */
function tnV2HoldSide(list, S) {
  let hw = 0, hp = 0, bw = 0, bp = 0, n = 0;
  (list || []).slice(0, TN_V2.window).forEach((v) => {
    if (typeof v.home !== "boolean") return; const id = String((v.m && v.m.id) || "").replace(/^sr:match:/, ""), r = S && S.rows && S.rows[id];
    const x = r && (v.home ? r.h : r.a), o = r && (v.home ? r.a : r.h);
    if (!x || !o || ![x[10], x[11], o[10], o[11]].every((y) => Number.isFinite(y)) || !(x[11] > 0 && o[11] > 0) || x[10] > x[11] || o[10] > o[11]) return;
    hw += x[10]; hp += x[11]; bw += o[11] - o[10]; bp += o[11]; n++;
  });
  return n ? { hw, hp, bw, bp, n } : null;
}
function tnV2HoldModel(cal) {
  const H = AppState.hist || {}, S = AppState.serve; if (!S || !S.rows || !cal || !Number.isFinite(cal.c)) return null;
  const a = tnV2HoldSide(H.A, S), b = tnV2HoldSide(H.B, S); if (!a || !b || a.n < TN_V2.serveMinMatches || b.n < TN_V2.serveMinMatches) return null;
  const h0 = TNEngine.util.sigm(cal.c), k = TN_V2.holdK, sh = (w, p, base) => (w + k * base) / (p + k);
  const svA = logit(sh(a.hw, a.hp, h0)) - cal.c, svB = logit(sh(b.hw, b.hp, h0)) - cal.c;
  const rtA = logit(sh(a.bw, a.bp, 1 - h0)) + cal.c, rtB = logit(sh(b.bw, b.bp, 1 - h0)) + cal.c;
  const lA = cal.c + svA - rtB, lB = cal.c + svB - rtA; if (![lA, lB].every(Number.isFinite)) return null;
  return { c: (lA + lB) / 2, d: (lA - lB) / 2, n: [a.n, b.n], holdA: TNEngine.util.sigm(lA), holdB: TNEngine.util.sigm(lB), raw: { a, b } };
}
/* [TN-ELO] candidate "e10": the pool Elo (fitted hourly in Node on 365 days of Sportradar finals, /tn/ratings) gives a
   match-win probability; the gap d is the one whose exact match-win probability (same c and match-day spread) equals it.
   Needs TN_V2.eloMinN rated matches for both players. Elo has no window: "e10" keeps the ledger keys uniform. */
function tnV2EloModel(cal, sigR, fmt) {
  const E = AppState.elo; if (!E || !Array.isArray(E.A) || !Array.isArray(E.B) || !cal || !Number.isFinite(cal.c)) return null;
  const [rA, nA] = E.A.map(Number), [rB, nB] = E.B.map(Number); if (!(nA >= TN_V2.eloMinN && nB >= TN_V2.eloMinN) || ![rA, rB].every(Number.isFinite)) return null;
  const p = TNEngine.eloExpected(rA, rB), d = tnV2GapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: [nA, nB], p, rA, rB };
}
/* the gap d whose exact match-win probability (same c and match-day spread) equals p */
function tnV2GapForWin(cal, p, sigR, fmt) {
  if (!(p > 0.01 && p < 0.99)) return null;
  let lo = -4, hi = 4; for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (TNEngine.matchWinFromGap(cal.c, mid, sigR, fmt) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
/* [TN-SURF-ELO] candidate "u10" (upgrade 3, 18 Dec 2026): half the overall pool Elo, half the Elo on THIS match's surface
   (hard / clay / grass, fitted on the pool's Sportradar courts; /tn/ratings eloS = [hard, n, clay, n, grass, n]).
   Needs the court of the match, TN_V2.eloMinN rated matches overall and TN_V2.surfEloMinN on the surface for both. */
function tnV2SurfaceEloModel(cal, sigR, fmt) {
  const E = AppState.elo, S = AppState.eloS, g = AppState.serve && AppState.serve.ground;
  const sk = g && typeof tnSurfaceKey === "function" ? tnSurfaceKey(g.g || g.main) : "", i = { hard: 0, carpet: 0, clay: 2, grass: 4 }[sk];
  if (i === undefined || !E || !S || ![E.A, E.B, S.A, S.B].every(Array.isArray) || !cal || !Number.isFinite(cal.c)) return null;
  const [oA, nA] = E.A.map(Number), [oB, nB] = E.B.map(Number), sA = Number(S.A[i]), nsA = Number(S.A[i + 1]), sB = Number(S.B[i]), nsB = Number(S.B[i + 1]);
  if (!(nA >= TN_V2.eloMinN && nB >= TN_V2.eloMinN && nsA >= TN_V2.surfEloMinN && nsB >= TN_V2.surfEloMinN) || ![oA, oB, sA, sB].every(Number.isFinite)) return null;
  const rA = (oA + sA) / 2, rB = (oB + sB) / 2, p = TNEngine.eloExpected(rA, rB), d = tnV2GapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: [nsA, nsB], p, rA, rB, surface: sk === "carpet" ? "hard" : sk };
}
/* [TN-FATIGUE] candidate "k10" (upgrade 4): the pool Elo moved by the players' load before this match. The coefficients
   come from the hourly pool fit (tools/pool-fit.mjs fitFatigue, /tn/ratings fatigue): g = games played in the 7 days
   before, m = matches in the 3 days before (A minus B); a coefficient is used only when the fit marked it (300+ matches
   and more than twice its standard error). No usable coefficient = no candidate. Load comes from the fetched history. */
function tnV2Load(list, t) { let g7 = 0, m3 = 0; (list || []).forEach((v) => { const x = Number(v.t); if (!(x < t)) return; if (t - x <= 7 * 864e5) g7 += (Number(v.gW) || 0) + (Number(v.gL) || 0); if (t - x <= 3 * 864e5) m3++; }); return { g7, m3 }; }
function tnV2FatigueModel(cal, sigR, fmt) {
  const F = AppState.fatigue, el = tnV2EloModel(cal, sigR, fmt); if (!F || !el) return null;
  const useG = F.g && F.g.use === true && Number.isFinite(F.g.b), useM = F.m && F.m.use === true && Number.isFinite(F.m.b); if (!useG && !useM) return null;
  const H = AppState.histFull || AppState.hist || {}, t = AppState.fixture && Number(AppState.fixture.start) > 0 ? Number(AppState.fixture.start) : Date.now();
  const a = tnV2Load(H.A, t), b = tnV2Load(H.B, t), z = logit(el.p) + (useG ? F.g.b * (a.g7 - b.g7) / 10 : 0) + (useM ? F.m.b * (a.m3 - b.m3) : 0);
  const p = TNEngine.util.sigm(z), d = tnV2GapForWin(cal, p, sigR, fmt); if (d === null) return null;
  return { c: cal.c, d, n: el.n, p, pElo: el.p, load: { A: a, B: b } };
}

/* Every strength model for this match, keyed as logged in the ledger:
     "10"  game share (or the worker's opponent-adjusted rating), last 10      — the default
     "s10" serve & return points won, last 10 (needs Sportradar statistics)
     "f10" as "10", a match on another surface / indoor-outdoor counts TN_V2.surfaceOther (needs this match's court)
     "r10" as "10", each match weighted 0.5 ^ (days ago / TN_V2.recencyHalfLifeDays)
     "h10" service games held and broken, last 10 (needs Sportradar statistics)
     "e10" pool Elo match-win probability (needs TN_V2.eloMinN rated matches each)
     "u10" overall + surface pool Elo (needs this match's court)
     "k10" pool Elo moved by the 7-day / 3-day load (needs a fatigue coefficient the pool fit marked usable)
     "b10" blend of all the others (built in tnV2RunEngine, weights learned on settled predictions)
   Each returns { c, d, sigR, n, src } in hold-logit units. */
function tnV2Candidates(cal, format) {
  const w = TN_V2.window, out = {}, tau = tnV2P("tau"), sig = (st) => Math.sqrt(st.seD * st.seD + tau * tau);
  const pack = (st, src) => ({ st, c: cal.c, d: st.d, sigR: sig(st), n: [st.a.n, st.b.n], src: src || st.src });
  out[String(w)] = pack(tnV2Strength(w, cal));
  const sv = tnV2ServeModel(cal);
  if (sv) out["s" + w] = { c: sv.c, d: sv.d, sigR: out[String(w)].sigR, n: sv.n, pts: { pA: sv.pA, pB: sv.pB }, serve: sv, src: `serve & return points, last ${w} (${sv.n[0]} / ${sv.n[1]} matches with statistics)` };
  const g = AppState.serve && AppState.serve.ground, fs = g && typeof tnSurfaceKey === "function" ? tnSurfaceKey(g.g || g.main) : "";
  if (fs) { const ind = /indoor/i.test(g.g || ""); const wf = (v) => { const m = v.m || {}; return tnSurfaceKey(m.surface || m.ground) === fs && /indoor/i.test(m.ground || "") === ind ? 1 : TN_V2.surfaceOther; };
    out["f" + w] = pack(tnV2Strength(w, cal, wf), `game share weighted to ${g.g}, last ${w}`); }
  const now = Date.now(), hl = TN_V2.recencyHalfLifeDays * 864e5;
  out["r" + w] = pack(tnV2Strength(w, cal, (v) => (Number.isFinite(Number(v.t)) ? Math.pow(0.5, Math.max(0, now - Number(v.t)) / hl) : 1)), `recency-weighted game share (half-life ${TN_V2.recencyHalfLifeDays} days), last ${w}`);
  const hb = tnV2HoldModel(cal), sigBase = out[String(w)].sigR;
  if (hb) out["h" + w] = { c: hb.c, d: hb.d, sigR: sigBase, n: hb.n, hold: hb, src: `service games held / broken, last ${w} (${hb.n[0]} / ${hb.n[1]} matches with statistics)` };
  const fmt = format && format.mix && format.mix.length ? format.mix.slice().sort((x, y) => y.w - x.w)[0].fmt : "bo3-tb7";
  let el = null; try { el = tnV2EloModel(cal, sigBase, fmt); } catch (_e) { el = null; }
  if (el) out["e" + w] = { c: el.c, d: el.d, sigR: sigBase, n: el.n, elo: el, src: `pool Elo ${Math.round(el.rA)} v ${Math.round(el.rB)} (${el.n[0]} / ${el.n[1]} rated matches): Player A ${(el.p * 100).toFixed(1)}%` };
  let su = null; try { su = tnV2SurfaceEloModel(cal, sigBase, fmt); } catch (_e) { su = null; }
  if (su) out["u" + w] = { c: su.c, d: su.d, sigR: sigBase, n: su.n, elo: su, src: `overall + ${su.surface} Elo ${Math.round(su.rA)} v ${Math.round(su.rB)} (${su.n[0]} / ${su.n[1]} ${su.surface} matches): Player A ${(su.p * 100).toFixed(1)}%` };
  let fa = null; try { fa = tnV2FatigueModel(cal, sigBase, fmt); } catch (_e) { fa = null; }
  if (fa) out["k" + w] = { c: fa.c, d: fa.d, sigR: sigBase, n: fa.n, fatigue: fa, src: `pool Elo with recent load (A ${fa.load.A.g7} games / 7 days, B ${fa.load.B.g7}): Player A ${(fa.p * 100).toFixed(1)}% (Elo alone ${(fa.pElo * 100).toFixed(1)}%)` };
  return out;
}

/* ---------------- one exact distribution -> every market ---------------- */
function tnV2Distribution(cal, d, sigR, format) {
  const parts = format.mix.map((x) => ({ d: TNEngine.gapDistribution(cal.c, d, sigR, x.fmt, null), w: x.w }));
  return parts.length === 1 ? parts[0].d : TNEngine.mixDistributions(parts);
}
function tnV2ReadInputs() {
  const out = {};
  TN_V2_MARKETS.forEach((m) => {
    const line = m.line ? tnV2Num(m.line, TN_V2_AB.has(m.k)) : null;
    out[m.k] = { line, o1: tnV2Odds(m.k + "O1"), o2: tnV2Odds(m.k + "O2"), meta: (AppState.lineMeta || {})[m.k] || null };
  });
  return out;
}
function tnV2Confidence(st, C, format) {
  const H = AppState.histFull || AppState.hist || {}, nA = (H.A || []).length, nB = (H.B || []).length, why = [];
  let level = "Medium";
  if (nA < 5 || nB < 5) { level = "Very low"; why.push(`only ${nA} and ${nB} eligible matches`); }
  else if (nA < TN_V2.lowConfMatches || nB < TN_V2.lowConfMatches) { level = "Low"; why.push(`fewer than ${TN_V2.lowConfMatches} eligible matches (${nA} and ${nB})`); }
  if (C.n < 100) { if (level === "Medium") level = "Low"; why.push(`category sample ${C.n}`); }
  if (!format.known) why.push("format rule not confirmed by the feed");
  if (st.rA === null) why.push("strength from raw game share (no opponent adjustment)");
  return { level, why };
}
/* [TN-CALIB] upgrade 2 (18 Dec 2026): one market's no-push probability through its calibration sigm(a + b logit p),
   then the side probabilities, edge and EV again with evaluateMarket's own formulas. Only used for a market whose
   calibration passed its held-out test (tnV2Calibration); the ledger always logs the raw model. */
function tnV2ApplyCalib(r, cb) {
  const pr = r.model; if (!pr || !cb) return r; const nv = 1 - pr.push; if (!(nv > 0)) return r;
  const p = Math.min(1 - 1e-6, Math.max(1e-6, pr.s1 / nv)), q = TNEngine.util.sigm(cb.a + cb.b * logit(p));
  r.calibrated = { from: p, to: q, n: cb.n }; r.model = { s1: q * nv, s2: (1 - q) * nv, push: pr.push }; r.modelNoPush = { s1: q, s2: 1 - q };
  if (r.edge) {
    const side = (e, pm) => Object.assign({}, e, { pModel: pm, diff: pm - e.pFair, ev: (pm * nv) * (e.odds - 1) - ((1 - pm) * nv) });
    const e1 = side(r.edge.s1, q), e2 = side(r.edge.s2, 1 - q); r.edge = { s1: e1, s2: e2, best: e1.ev >= e2.ev ? e1 : e2 };
  }
  return r;
}
/* audit 3, Issue 9 (owner order: "Matches without sportybet price should work ... matches without SportyBet lines should be
   No play"). A line with no usable two-sided price (none listed, one side only, or suspended) is still predicted: the
   model's no-push probability is judged against an even 50% (the bookmaker sets its lines to split the action), with the
   same minimum edge, confidence and mapping checks and the same grade bands as a priced line. No price means no odds,
   no EV and no units: such a pick books on SportyBet at the price shown there and is left out of profit and ROI. */
const TN_MIN_PRICE = 1.55;
function tnV2NoPriceRow(row, r, m, inp, conf, M, suspended) {
  const mp = r.modelNoPush; if (!mp) { row.reason = "The line can only push: nothing to predict."; return row; }
  const sideIdx = mp.s1 >= mp.s2 ? 0 : 1, side = m.s[sideIdx], pm = sideIdx === 0 ? mp.s1 : mp.s2, diff = pm - 0.5;
  Object.assign(row, { side, pSide: pm, pFair: 0.5, diff, ev: null, odds: null, push: r.model.push, pRaw: pm, priced: false, noPrice: true, noVig: null, mEdge: null });
  row.edge = TN_V2_AB.has(m.k) ? (sideIdx === 0 ? 1 : -1) * ((m.k === "sh" ? TNEngine.meanOf(M.SM) : m.k === "fh" ? TNEngine.meanOf(M.FM) : TNEngine.meanOf(M.M)) + inp.line) : r.projection - inp.line;
  const verdict = [], need = tnMinEdgeFor(g_tnEvalLeague, m.k); row.minEdge = need;
  if (diff < need) verdict.push(`edge ${(diff * 100).toFixed(1)} pts is below ${tnEdgePts(need)} pts`);
  if (conf.level === "Very low" || conf.level === "Low") verdict.push(`${conf.level.toLowerCase()} confidence`);
  if (inp.meta && inp.meta.verified === false) verdict.push((inp.meta.source || "bookmaker") + " market mapping not yet verified");
  row.xb = verdict.some((v) => !/^edge /.test(v)) ? 1 : 0; /* TN-EDGE-LM-V1: held back by something other than the edge */
  const sideText = side === "A" ? (AppState.nameA || "Player A") : side === "B" ? (AppState.nameB || "Player B") : side;
  const lineText = " " + (TN_V2_AB.has(m.k) ? (side === "B" ? (inp.line > 0 ? "-" : "+") + Math.abs(inp.line) : (inp.line > 0 ? "+" : "") + inp.line) : inp.line);
  const desc = `${sideText}${lineText}: model ${(pm * 100).toFixed(1)}% vs 50% (${suspended ? "line suspended" : "no SportyBet price"})`;
  if (verdict.length) { row.reason = desc + ". No pick: " + verdict.join("; ") + "."; return row; }
  row.pick = (TN_V2_AB.has(m.k) ? sideText : side) + lineText;
  row.grade = diff >= 0.08 ? "A" : diff >= 0.05 ? "B" : "C";
  row.reason = desc + ".";
  return row;
}
function tnV2Evaluate(M, inputs, conf, calib) {
  return TN_V2_MARKETS.map((m) => {
    const inp = inputs[m.k];
    const badLine = Number.isNaN(inp.line) || (inp.line !== null && Math.abs(inp.line * 2 - Math.round(inp.line * 2)) > 1e-9) /* whole or half lines only: a quarter line settles half win or half loss, which no grading code supports */, badOdds = Number.isNaN(inp.o1) || Number.isNaN(inp.o2);
    const r = TNEngine.evaluateMarket(m.k, M, m.line && !badLine ? inp.line : null, { s1: badOdds ? null : inp.o1, s2: badOdds ? null : inp.o2 });
    if (calib && calib[m.k]) tnV2ApplyCalib(r, calib[m.k]);
    const label = m.k === "pa" ? (AppState.nameA || "Player A") + " games" : m.k === "pb" ? (AppState.nameB || "Player B") + " games" : m.label;
    const row = { marketKey: m.k, name: label, line: m.line ? (badLine ? NaNv : inp.line) : null, proj: r.projection, fairLine: r.fairLine, eval: r, meta: inp.meta, conf: conf.level, pick: "NO PLAY", grade: "", side: "", reason: "" };
    if (badLine) { row.reason = "The line is not a whole or half number (quarter lines are not supported)."; return row; }
    if (badOdds) { row.reason = "An odds value is not a valid decimal price (> 1.00)."; return row; }
    if (m.line && inp.line === null) { row.reason = "No bookmaker line: projection only."; return row; }
    const suspended = !!(inp.meta && inp.meta.suspended);
    if (!r.edge || suspended) return tnV2NoPriceRow(row, r, m, inp, conf, M, suspended);
    const best = r.edge.best, sideIdx = best === r.edge.s1 ? 0 : 1, side = m.s[sideIdx];
    Object.assign(row, { side, pSide: best.pModel, pFair: best.pFair, diff: best.diff, ev: best.ev, odds: best.odds, push: r.model.push, pRaw: best.pModel, priced: true, noVig: best.pFair, mEdge: best.diff });
    row.edge = TN_V2_AB.has(m.k) ? (sideIdx === 0 ? 1 : -1) * ((m.k === "sh" ? TNEngine.meanOf(M.SM) : m.k === "fh" ? TNEngine.meanOf(M.FM) : TNEngine.meanOf(M.M)) + inp.line) : r.projection - inp.line;
    const verdict = [], need = tnMinEdgeFor(g_tnEvalLeague, m.k); row.minEdge = need;
    if (best.diff < need) verdict.push(`edge ${(best.diff * 100).toFixed(1)} pts is below ${tnEdgePts(need)} pts`);
    /* audit 3 (owner: lowest price 1.55): the price floor holds for the main line too, not only for a buffer line */
    if (Number(best.odds) > 1 && Number(best.odds) < TN_MIN_PRICE) verdict.push(`price ${Number(best.odds).toFixed(2)} is below the ${TN_MIN_PRICE.toFixed(2)} floor`);
    /* NO-EV-V1 19 Dec 2026 (owner: "We're not using the EV stuff. You can delete it permanently from all the engine"): no EV gate */
    if (conf.level === "Very low" || conf.level === "Low") verdict.push(`${conf.level.toLowerCase()} confidence`);
    if (inp.meta && inp.meta.verified === false) verdict.push((inp.meta.source || "bookmaker") + " market mapping not yet verified");
    row.xb = verdict.some((v) => !/^edge /.test(v)) ? 1 : 0; /* TN-EDGE-LM-V1: held back by something other than the edge */
    const sideText = side === "A" ? (AppState.nameA || "Player A") : side === "B" ? (AppState.nameB || "Player B") : side;
    const lineText = m.line ? " " + (TN_V2_AB.has(m.k) ? (side === "B" ? (inp.line > 0 ? "-" : "+") + Math.abs(inp.line) : (inp.line > 0 ? "+" : "") + inp.line) : inp.line) : "";
    const desc = `${sideText}${lineText}: model ${(best.pModel * 100).toFixed(1)}% vs bookmaker fair ${(best.pFair * 100).toFixed(1)}% at ${best.odds}` + (r.calibrated ? ` (calibrated on ${r.calibrated.n} settled predictions; raw ${((best === r.edge.s1 ? r.calibrated.from : 1 - r.calibrated.from) * 100).toFixed(1)}%)` : "");
    if (verdict.length) { row.reason = desc + ". No pick: " + verdict.join("; ") + "."; return row; }
    row.pick = (TN_V2_AB.has(m.k) ? sideText : side) + lineText;
    row.grade = best.diff >= 0.08 ? "A" : best.diff >= 0.05 ? "B" : "C"; /* NO-EV-V1: grade from the edge in percentage points, not EV */
    row.reason = desc + ".";
    return row;
  });
}


/* ---------------- [TN-BUFFER-LINE-V1] buffer (alt) line ----------------
   Owner order 19 Dec 2026 (lowest price confirmed at 1.55): an Over/Under pick moves up to 2 listed SportyBet lines toward
   its safe side (Over -> lower line, Under -> higher line). Each alt line is priced again with its OWN SportyBet odds
   (never interpolated); the farthest line that is still a play on the same side, with that side's price 1.55 or more,
   is used. A single listed line, a missing price or a lost edge keeps the main line. Grade, tracking, booking and
   settlement use the adjusted line; midLine / midPick / midDiff keep the main line for learning. */
const TN_BUFFER_MAX_STEPS = 2, TN_BUFFER_MIN_PRICE = 1.55, TN_BUFFER_KEYS = new Set(["tg", "pa", "pb", "ft"]);
function tnBufferLadder(k) {
  const raw = window.__bbSportyRaw, f = AppState.fixture, meta = (AppState.lineMeta || {})[k], sb = meta && meta.sb;
  if (!raw || !f || !sb || String(raw.eventId) !== String(f.eventId) || String(sb.eventId) !== String(f.eventId)) return null;
  const seen = new Set(), out = [];
  (raw.sbAll || []).forEach((L) => {
    if (!L || L.tnKey !== k || String(L.marketId) !== String(sb.marketId) || L.suspended) return;
    const ln = Number(L.line); if (!Number.isFinite(ln) || seen.has(ln)) return;
    const o1 = Number(L.s1 && L.s1.odds), o2 = Number(L.s2 && L.s2.odds);
    if (!(o1 > 1) || !(o2 > 1)) return;
    seen.add(ln); out.push({ line: ln, o1, o2, specifier: String(L.specifier || ""), oid1: String(L.s1.outcomeId), oid2: String(L.s2.outcomeId) });
  });
  out.sort((a, b) => a.line - b.line);
  return { sb, ladder: out };
}
function tnBufferCandidates(ladder, mainLine, side, maxSteps, minPrice) {
  const out = [], rows = (ladder || []).filter((x) => x && Number.isFinite(Number(x.line))).slice().sort((a, b) => a.line - b.line);
  if (rows.length < 2 || (side !== "OVER" && side !== "UNDER")) return out;
  const i0 = rows.findIndex((x) => Math.abs(Number(x.line) - Number(mainLine)) < 1e-6); if (i0 < 0) return out;
  for (let k = 1; k <= maxSteps; k++) {
    const r = rows[side === "OVER" ? i0 - k : i0 + k]; if (!r) break;
    const pr = Number(side === "OVER" ? r.o1 : r.o2); if (!(Number.isFinite(pr) && pr >= minPrice)) break;
    out.push(Object.assign({ price: pr, steps: k }, r));
  }
  return out;
}
function tnV2BufferRows(rows, M, inputs, conf, calib) {
  (rows || []).forEach((row, idx) => {
    if (!row || !TN_BUFFER_KEYS.has(row.marketKey) || row.pick === "NO PLAY" || (row.side !== "OVER" && row.side !== "UNDER")) return;
    const L = tnBufferLadder(row.marketKey); if (!L || Number(L.sb.line) !== Number(row.line)) return;
    const cands = tnBufferCandidates(L.ladder, row.line, row.side, TN_BUFFER_MAX_STEPS, TN_BUFFER_MIN_PRICE);
    for (let i = cands.length - 1; i >= 0; i--) {
      const c = cands[i], alt = Object.assign({}, inputs);
      alt[row.marketKey] = Object.assign({}, inputs[row.marketKey], { line: c.line, o1: c.o1, o2: c.o2 });
      const r2 = tnV2Evaluate(M, alt, conf, calib).find((x) => x.marketKey === row.marketKey);
      if (!r2 || r2.pick === "NO PLAY" || r2.side !== row.side) continue;
      Object.assign(r2, { midLine: row.line, midPick: row.pick, midDiff: row.diff, midOdds: row.odds, bufferSteps: c.steps, bufferPrice: c.price,
        bufferSb: { marketId: String(L.sb.marketId), specifier: c.specifier, line: c.line, o1: c.oid1, o2: c.oid2 }, bufferVersion: "TN-BUFFER-LINE-V1" });
      rows[idx] = r2;
      return;
    }
  });
  return rows;
}

/* ---------------- run ---------------- */
let g_tnV2Last = null;
/* ---------------- [TN-MODE-V1] Normal / Hard / Strong + same-market H2H qualification ----------------
   Basketball parity (owner order 18 Dec 2026: "implement the strong mode and the H2H qualification in all the engines").
   One saved choice for the home Run and the Auto Parlay (the button beside the kickoff sort); the whole-slate run uses Hard.
   H2H: the players' latest same-format meetings (up to 5, the ones the page already loaded), each settled exactly as a
   pick on this market and line would have been (tnV2Actual / tnV2Grade). Pushes are not decided; with fewer than 2
   decided meetings H2H cannot veto; otherwise the pick side needs 2 of 2, 2 of 3, 3 of 4 or 3 of 5 (basketball's rule).
     Normal: the verdict is shown, never vetoes.   Hard: a failed H2H is NO PLAY.   Strong: Hard, and Grade A picks only. */
const TN_PRED_MODE_KEY = "TN_PRED_MODE_V1";
function tnPredMode() {
  try {
    if (window.TN_SHADOW) return window.__APP_SHADOW_MODE || "hard"; /* APP-SETTINGS-V1: the mode saved by the app */
    const c = document.getElementById("tnPredModeBtn");
    const m = c && c.dataset.mode ? String(c.dataset.mode).toLowerCase() : String(localStorage.getItem(TN_PRED_MODE_KEY) || "hard").toLowerCase();
    return m === "normal" || m === "strong" ? m : "hard";
  } catch (_e) { return "hard"; }
}
function tnH2HRequired(d) { const n = Math.floor(Number(d)); if (!(n >= 2)) return NaNv; return n > 5 ? Math.ceil(0.6 * n - 1e-9) : Math.min(Math.max(n - 1, 2), 3); }
/* a meeting from Player A's side (playerView) as the final the settler reads */
function tnH2HFinal(h) {
  if (!h || !h.m || !Array.isArray(h.m.sets)) return null;
  const sets = h.home ? h.m.sets.map((x) => [x[0], x[1]]) : h.m.sets.map((x) => [x[1], x[0]]);
  return { sets, sa: Number(h.won), sb: Number(h.lost), gA: Number(h.own), gB: Number(h.oppG), total: Number(h.total), mtb: !!h.mtb };
}
function tnH2HQualify(r) {
  const list = (Array.isArray(AppState.h2h) ? AppState.h2h : []).slice(0, 5);
  let hits = 0, against = 0, pushes = 0, n = 0;
  list.forEach((h) => { const g = tnV2Grade({ marketKey: r.marketKey, side: r.side, line: Number(r.line) }, tnV2Actual(r.marketKey, tnH2HFinal(h))); if (!g) return; n++; if (g === "win") hits++; else if (g === "loss") against++; else pushes++; });
  const decided = hits + against;
  if (!n) return { status: "UNAVAILABLE", n, hits, decided, pushes, required: null, why: "no same-format meeting" };
  if (!decided) return { status: "FAIL", n, hits, decided, pushes, required: null, why: "every meeting was a push" };
  if (decided < 2) return { status: "UNAVAILABLE", n, hits, decided, pushes, required: null, why: "fewer than 2 decided meetings" };
  const required = tnH2HRequired(decided);
  return { status: hits >= required ? "PASS" : "FAIL", n, hits, decided, pushes, required };
}
function tnApplyPredMode(rows) {
  const mode = tnPredMode();
  (rows || []).forEach((r) => {
    if (!r || r.pick === "NO PLAY") return;
    const q = tnH2HQualify(r); r.h2hQ = q;
    const txt = q.status === "UNAVAILABLE" ? "H2H unavailable (" + q.why + "): not applied" : "H2H " + q.hits + "/" + q.decided + " same-market meetings" + (q.required ? " (needs " + q.required + ")" : "") + (q.status === "PASS" ? ": passed" : ": failed");
    if (mode !== "normal" && q.status === "FAIL") { r.blockedPick = r.pick; r.pick = "NO PLAY"; r.grade = ""; r.reason = "H2H QUALIFICATION: " + txt + ". " + (r.reason || ""); return; }
    if (mode === "strong" && r.grade !== "A") { const g0 = r.grade; r.blockedPick = r.pick; r.strongModeBlocked = true; r.pick = "NO PLAY"; r.grade = ""; r.reason = "STRONG MODE: only Grade A picks are played; this one is Grade " + (g0 || "NaN") + ". " + (r.reason || ""); return; }
    r.reason = (r.reason || "") + " " + txt + (mode === "normal" && q.status === "FAIL" ? " (Normal mode: not applied)" : "") + ".";
  });
  return rows;
}
/* LEAGUE-TRUST-V1 (owner order 19 Dec 2026: "the learner is studying leagues critically too, not just markets ... pause a
   league if it's performing very poorly till it gains the trust back"). The worker grades every league hourly from the
   settled prediction ledger (worker/league-trust.js via /tn/league-trust). A PAUSED league is still predicted and its
   picks are still written to the ledger (as heldPick), so its shadow record keeps building; only the pick shown,
   tracked and played is NO PLAY until the record earns probation. */
const TN_TRUST_KEY = "TN_LEAGUE_TRUST_V1";
let g_tnTrust = (() => { try { const v = JSON.parse(localStorage.getItem(TN_TRUST_KEY) || "null"); return v && v.leagues && Date.now() - Number(v.fetchedAt || 0) < 6 * 3600e3 ? v : null; } catch (_e) { return null; } })(), g_tnTrustAt = 0;
async function tnLoadLeagueTrust(force) {
  if (!force && Date.now() - g_tnTrustAt < 15 * 60e3) return g_tnTrust;
  g_tnTrustAt = Date.now();
  try {
    const r = await fetch(TN_WORKER_URL + "/tn/league-trust", { cache: "no-store" }); const j = await r.json();
    if (j && j.ok && j.leagues) { g_tnTrust = Object.assign({}, j, { fetchedAt: Date.now() }); try { localStorage.setItem(TN_TRUST_KEY, JSON.stringify(g_tnTrust)); } catch (_s) {} }
  } catch (_e) {}
  return g_tnTrust;
}
function tnLeaguePausedWhy(name) {
  const l = g_tnTrust && g_tnTrust.leagues && g_tnTrust.leagues[name];
  if (!l || l.state !== "paused") return "";
  return "LEAGUE PAUSED by the learner: " + l.wins + "/" + l.plays + " (" + Math.round((l.hit || 0) * 100) + "% vs " + Math.round((l.be || 0) * 100) + "% needed), " + l.units + " units. Shadow since pause: " + (l.sincePlays || 0) + " plays, " + (l.sinceUnits || 0) + " units.";
}
function tnLeaguePauseRows(rows, lg) {
  const why = tnLeaguePausedWhy(lg && lg.name); if (!why) return rows;
  (rows || []).forEach((r) => { if (!r || r.pick === "NO PLAY") return; r.heldPick = r.pick; r.blockedPick = r.pick; r.pick = "NO PLAY"; r.grade = ""; r.leaguePaused = true; r.reason = why; });
  return rows;
}
function tnLeagueTrustHtml(row, muted) {
  const T = g_tnTrust, E = tnV2Esc;
  if (!T || !T.leagues) return muted("League trust not loaded yet. The worker checks every league hourly.");
  const R = T.rules || {}, order = { paused: 0, probation: 1, trusted: 2, ok: 3, new: 4 }, lab = { paused: "⛔ PAUSED", probation: "🟡 PROBATION", trusted: "🟢 TRUSTED", ok: "OK", new: "NEW (learning)" };
  const list = Object.keys(T.leagues).map((k) => Object.assign({ lg: k }, T.leagues[k])).sort((a, b) => (order[a.state] - order[b.state]) || (b.plays - a.plays));
  const rows = list.map((l) => row(E(l.lg), (lab[l.state] || E(l.state)) + " · " + l.wins + "/" + l.plays + " (" + Math.round((l.hit || 0) * 100) + "% vs " + Math.round((l.be || 0) * 100) + "%) · " + l.units + "u · " + E(l.consistency || "—") + (l.state === "paused" || l.state === "probation" ? " · shadow since pause " + (l.sincePlays || 0) + " plays, " + (l.sinceUnits || 0) + "u" : ""))).join("");
  const log = (T.log || []).slice(0, 20).map((e) => row(fmtDT(e.at) + " · " + E(e.lg), E(e.from) + " → " + E(e.to) + ": " + E(e.why || ""))).join("");
  return muted("Automatic. Every hour each league's last " + (R.WINDOW_DAYS || 60) + " days of settled picks are graded. A league with " + (R.MIN_JUDGE || 20) + "+ plays that is losing units and whose 80% confidence hit rate stays below break-even, or that collapses over its last " + (R.RECENT || 20) + " plays, is PAUSED: its picks show NO PLAY but it keeps being predicted in the shadow. After " + (R.REGAIN_PLAYS || 15) + "+ shadow plays in profit at or above break-even it goes on PROBATION (picks back on); " + (R.PROBATION_PLAYS || 15) + " probation plays without loss return it to OK, a " + (R.PROBATION_LOSS || 4) + "-unit loss pauses it again. Consistent = 60%+ of 10-play blocks at or above break-even.")
    + (rows || muted("No settled picks yet.")) + muted("<b>Changes</b>") + (log || muted("No changes yet."));
}
if (typeof document !== "undefined") setTimeout(() => { tnLoadLeagueTrust(true); setInterval(() => tnLoadLeagueTrust(false), 20 * 60e3); }, 1500);
/* TN-EDGE-LM-V1 (owner order #111): the minimum edge is learnt per league + market by the worker (worker/edge-learn.js):
   120 settled ledger rows in that league and market, 47 minimums from 0.5 to 12 points tried, kept only when the best on
   the older 70% also beats the current value on the newest 30%. Until then (and for any league + market it has not learnt)
   the starting value TN_V2.minEdge (3 points) is used. Nothing is pooled across leagues. */
const TN_MIN_EDGE_KEY = "TN_MIN_EDGE_V1";
let g_tnMinEdge = (() => { try { const v = JSON.parse(localStorage.getItem(TN_MIN_EDGE_KEY) || "null"); return v && v.minEdge && Date.now() - Number(v.fetchedAt || 0) < 24 * 3600e3 ? v : null; } catch (_e) { return null; } })(), g_tnMinEdgeAt = 0;
let g_tnEvalLeague = ""; /* the league being priced: set by tnV2RunEngine before tnV2Evaluate */
async function tnLoadMinEdge(force) {
  if (!force && Date.now() - g_tnMinEdgeAt < 15 * 60e3) return g_tnMinEdge;
  g_tnMinEdgeAt = Date.now();
  try {
    const r = await fetch(TN_WORKER_URL + "/tn/min-edge", { cache: "no-store" }); const j = await r.json();
    if (j && j.ok && j.minEdge) { g_tnMinEdge = Object.assign({}, j, { fetchedAt: Date.now() }); try { localStorage.setItem(TN_MIN_EDGE_KEY, JSON.stringify(g_tnMinEdge)); } catch (_s) {} }
  } catch (_e) {}
  return g_tnMinEdge;
}
function tnMinEdgeFor(league, k) {
  const x = g_tnMinEdge && g_tnMinEdge.minEdge && league && g_tnMinEdge.minEdge[league] && g_tnMinEdge.minEdge[league][k];
  const v = x ? Number(x.v) : NaN;
  return Number.isFinite(v) && v >= 0.005 - 1e-9 && v <= 0.12 + 1e-9 ? v : TN_V2.minEdge;
}
function tnEdgePts(v) { const p = Math.round(v * 1000) / 10; return Number.isInteger(p) ? p.toFixed(0) : String(p); }
function tnMinEdgeHtml(row, muted) {
  const T = g_tnMinEdge, E = tnV2Esc;
  if (!T) return muted("Not loaded yet. The worker checks every league + market twice a day.");
  const R = T.rules || {}, live = [], prog = [];
  Object.keys(T.counts || {}).forEach((lg) => Object.keys(T.counts[lg] || {}).forEach((mk) => { const c = T.counts[lg][mk]; prog.push({ lg, mk, n: Number(c.n) || 0, st: c.status || "" }); }));
  Object.keys(T.minEdge || {}).forEach((lg) => Object.keys(T.minEdge[lg] || {}).forEach((mk) => live.push(row(E(lg) + " · " + E(mk), tnEdgePts(Number(T.minEdge[lg][mk].v)) + " pts (n " + Number(T.minEdge[lg][mk].n || 0) + ")"))));
  prog.sort((a, b) => b.n - a.n);
  const log = (T.changelog || []).slice(0, 20).map((e) => row(fmtDT(e.at) + " · " + E(e.league) + " · " + E(e.market), E(e.action) + " " + tnEdgePts(Number(e.from)) + " → " + tnEdgePts(Number(e.to)) + " pts: " + E(e.reason || ""))).join("");
  return muted("Automatic. Each league + market learns its own minimum edge from its own settled games: " + (R.minRows || 120) + " needed in that league and market (never pooled across leagues), NO PLAY rows included. Every minimum from 0.5 to 12 points in 0.25-point steps is replayed on every game; the best on the older 70% must beat the current value on the newest 30% (at least 0.02 units a game, p ≤ 0.05), otherwise nothing changes. After a change the next 20 plays are checked and a losing change is rolled back. Starting value everywhere: " + tnEdgePts(TN_V2.minEdge) + " pts.")
    + muted("<b>Live learnt minimums</b>") + (live.join("") || muted("None yet: every league + market still uses " + tnEdgePts(TN_V2.minEdge) + " pts."))
    + muted("<b>Progress (games per league + market)</b>") + (prog.slice(0, 30).map((x) => row(E(x.lg) + " · " + E(x.mk), Math.min(x.n, R.minRows || 120) + " / " + (R.minRows || 120) + " · " + E(x.st))).join("") || muted("No settled league + market games yet."))
    + muted("<b>Changes</b>") + (log || muted("No changes yet."));
}
if (typeof document !== "undefined") setTimeout(() => { tnLoadMinEdge(true); setInterval(() => tnLoadMinEdge(false), 20 * 60e3); }, 1800);
/* The prediction mode and the league pause decide the pick shown AND the pick the ledger keeps. A row moved to a buffer
   line (tnV2BufferRows) is a new object, so its main-line row in rowsMain gets the same rules here; otherwise the ledger
   (and the league trust graded from it) would keep a main-line pick that the mode had refused. */
function tnV2ApplyRules(rows, rowsMain, lg) {
  const own = (rowsMain || []).filter((r) => r && (rows || []).indexOf(r) < 0);
  [rows, own].forEach((list) => { tnApplyPredMode(list); tnLeaguePauseRows(list, lg); });
  return rows;
}
function tnSetPredMode(c, mode, persist) {
  mode = mode === "normal" || mode === "strong" ? mode : "hard";
  if (c) {
    c.dataset.mode = mode; c.textContent = mode === "normal" ? "Normal" : mode === "strong" ? "Strong" : "Hard";
    c.setAttribute("aria-pressed", mode === "hard" ? "false" : "true");
    c.title = mode === "normal" ? "Normal: standard predictions; the same-market H2H verdict is shown but never vetoes. Tap to switch to Hard." : mode === "strong" ? "Strong: Hard rules plus only Grade A picks are played. Tap to switch to Normal." : "Hard: a pick needs same-market H2H support when the players have met (2 of 2, 2 of 3, 3 of 4, 3 of 5). Tap to switch to Strong.";
    c.setAttribute("aria-label", c.textContent + " prediction mode. " + c.title);
  }
  if (persist) { try { localStorage.setItem(TN_PRED_MODE_KEY, mode); } catch (_e) {} }
}
function tnInitPredMode() {
  const row = document.getElementById("apStatusRow"); if (!row || document.getElementById("tnPredModeBtn")) return;
  const wrap = document.createElement("div"); wrap.id = "tnPredModeControl";
  const c = document.createElement("button"); c.type = "button"; c.id = "tnPredModeBtn"; wrap.appendChild(c);
  const sort = document.getElementById("apSortTime"); row.insertBefore(wrap, sort || null);
  let m = "hard"; try { m = localStorage.getItem(TN_PRED_MODE_KEY) || "hard"; } catch (_e) {}
  tnSetPredMode(c, m, false);
  c.addEventListener("click", () => { const cur = tnPredMode(); tnSetPredMode(c, cur === "normal" ? "hard" : cur === "hard" ? "strong" : "normal", true); });
}
if (typeof document !== "undefined") { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tnInitPredMode); else setTimeout(tnInitPredMode, 0); }

function tnV2RunEngine() {
  setEngineAlert(false);
  const table = tnV2El("results"); const lg = curLeague();
  const nameA = tnV2El("teamAName").value.trim(), nameB = tnV2El("teamBName").value.trim();
  AppState.nameA = nameA.split(",")[0] || "Player A"; AppState.nameB = nameB.split(",")[0] || "Player B";
  const stop = (why) => { table.style.display = "table"; table.innerHTML = '<tr><th>Pick</th><th>Projection</th><th>Edge</th><th>Model Grade</th><th>Prediction</th></tr><tr><td colspan="5" class="pred-noplay"></td></tr>'; table.rows[1].cells[0].textContent = "⚠ " + why; addIssue(why); };
  if (!lg) return stop("No league selected.");
  if (isDoubles(lg.name) || /\//.test(nameA + nameB)) return stop("Doubles are not modelled: the singles model would mix singles and doubles statistics.");
  if (!nameA || !nameB) return stop("Player names missing.");
  if (!AppState.lastFetch || AppState.lastFetch.league !== lg.key || normName(AppState.lastFetch.A) !== normName(nameA) || normName(AppState.lastFetch.B) !== normName(nameB)) return stop("Player history was not fetched for these players in this league. Press Fetch Stats.");
  if (AppState.fixture && tnStartedNow(AppState.fixture)) return stop("Match already started. The model is prematch only.");
  const bo = isFiniteVal(AppState.bo) ? Number(AppState.bo) : defaultBo(lg);
  const C = tnV2Category(lg), cal = tnV2Calibrate(C), format = tnV2Format(lg, bo, C);
  const W = tnV2PickWindow();
  try { tnLearnNote(W); } catch (_lnE) {}
  /* the default (game share or rating, key "10") and every candidate that has its data for this match; all are logged,
     the learner decides which one prices the match */
  const cands = tnV2Candidates(cal, format), base = cands["10"], dists = {};
  Object.entries(cands).forEach(([k, x]) => { dists[k] = tnV2Distribution(Object.assign({}, cal, { c: x.c }), x.d, x.sigR, format); });
  /* [TN-BLEND] candidate "b10" (upgrade 1): every model above mixed into one scoreline distribution, weights learned */
  const BW = tnV2BlendWeights(), bk = Object.keys(dists).filter((k) => BW.w[k] > 0), bTot = bk.reduce((s, k) => s + BW.w[k], 0);
  if (bk.length >= 2 && bTot > 0) {
    const wt = Object.fromEntries(bk.map((k) => [k, BW.w[k] / bTot])), avg = (f) => bk.reduce((s, k) => s + wt[k] * f(cands[k]), 0);
    dists["b" + TN_V2.window] = TNEngine.mixDistributions(bk.map((k) => ({ d: dists[k], w: wt[k] })));
    cands["b" + TN_V2.window] = { c: avg((x) => x.c), d: avg((x) => x.d), sigR: base.sigR, n: base.n, blend: wt, src: `blend of ${bk.length} models (${bk.map((k) => k + " " + Math.round(wt[k] * 100) + "%").join(", ")}; weights from ${BW.n} settled predictions)` };
  }
  const use = cands[W.use] ? W.use : "10", sel = cands[use], st = base.st;
  if (use !== "10") st.src = sel.src;
  const sigR = sel.sigR, D = dists[use], M = TNEngine.marginals(D);
  const conf = tnV2Confidence(st, C, format), inputs = tnV2ReadInputs();
  g_tnEvalLeague = lg.name; /* TN-EDGE-LM-V1: this league's own minimum edge per market */
  const CB = tnV2Calibration(use), rows = tnV2Evaluate(M, inputs, conf, CB.use);
  const rowsMain = rows.slice(); /* [TN-BUFFER-LINE-V1] the learning ledger stays on the main line (its window probabilities are main-line) */
  try { tnV2BufferRows(rows, M, inputs, conf, CB.use); } catch (_bufE) { console.warn("[TN-BUFFER-LINE-V1]", _bufE); }
  const pts = sel.pts || TNEngine.pointsFromGap(sel.c, sel.d);
  const byWindow = {};
  const probsOf = (Dx) => tnV2Evaluate(TNEngine.marginals(Dx), inputs, conf).map((r) => ({ k: r.marketKey, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj }));
  Object.entries(cands).forEach(([k, x]) => { byWindow[k] = { d: x.d, c: x.c, n: x.n, probs: probsOf(dists[k]) }; });
  const sv = cands["s" + TN_V2.window] ? cands["s" + TN_V2.window].serve : null;
  const model = { build: TN_V2.build, engine: TNEngine.VERSION, C, cal, format, st, sigR, pts, M, conf, byWindow, lost: D.lost, W, use, serve: sv, useServe: use === "s" + TN_V2.window, calib: CB, blend: BW, params: { tau: tnV2P("tau"), n0: tnV2P("n0"), h2hK: tnV2P("h2hK") } };
  g_tnV2Last = { lg, nameA, nameB, model, rows, at: Date.now() };
  window.__tnLastModel = { league: lg.name, bo, model, C };
  rows.forEach((r) => { r.model = model; });
  tnV2ApplyRules(rows, rowsMain, lg); /* TN-MODE-V1 + LEAGUE-TRUST-V1, also on the ledger's main-line rows */
  /* [TN-SB-ONLY-MARKETS] owner order 18 Dec 2026: a market SportyBet does not offer for this match (no line) is not
     predicted or shown at all (e.g. no Set Handicap line = no Set Handicap row). The ledger still logs the model. */
  const offered = rows.filter((r) => !(r.line === null && /No bookmaker line/.test(String(r.reason || ""))));
  if (!offered.length) { tnV2LedgerRecord(lg, nameA, nameB, model, rowsMain, inputs); return stop("SportyBet offers no lines for this match yet, so nothing is predicted. Lines come from the SportyBet snapshot (refreshed every 10-20 minutes)."); }
  tnV2RenderRows(table, offered, lg, nameA, nameB, model);
  tnV2LedgerRecord(lg, nameA, nameB, model, rowsMain, inputs);
  setTimeout(() => { try { table.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_e) {} }, 300);
}
const tnV2F1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "–" : (Math.round(x * 10) / 10).toFixed(1));
/* Output table: the basketball layout (owner order 17 Dec 2026): Pick | Projection | Edge | Model Grade | Prediction.
   Over / Player A picks are green, Under / Player B picks red; tap a prediction (or NO PLAY ⓘ) for its reason.
   No notes under the table. */
const TN_V2_SHORT = { tg: "Total Games", gh: "Game Handicap", sh: "Set Handicap", ft: "1st Set Total Games", fh: "1st Set Handicap" };
/* [LOCK-RANK-V1] tennis adapter: this match's plays and the tracked picks, in the shared module's terms */
function tnLockHistory() {
  let h = 0;
  const rows = ((typeof g_tracker !== "undefined" && g_tracker && g_tracker.picks) || []).map((r) => {
    if (!r || !r.marketKey || r.resultStatus === "void" || r.resultStatus === "superseded") return null;
    const match = String(r.leagueKey || r.league || "") + "|" + String(r.eventId || r.signature || "");
    const res = String(r.resultStatus || "pending").toLowerCase();
    const old = typeof r.lockOld === "boolean" && r.lockRule ? r.lockOld : r.lockRule ? null : !!r.isLock; /* before LOCK-RANK-V1 the shown lock was the current rule's */
    const k = match + "|" + r.marketKey + "|" + res + "|" + old;
    for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0;
    return { match: match, at: Number(r.eventDate) || Number(r.createdAt) || NaNv, league: r.leagueKey || r.league, market: r.marketKey, p: Number(r.prob), price: Number(r.odds), grade: r.grade, result: res, oldLock: old, ev: Number(r.ev) };
  }).filter(Boolean);
  return { rows: rows, sig: rows.length + ":" + h };
}
/* the current rule, for a tracked match that carries no lock flag: the highest expected value */
function tnLockOldChoose(g) { let best = -1; g.forEach((r, i) => { if (Number.isFinite(r.ev) && (best < 0 || r.ev > g[best].ev)) best = i; }); return best; }
function tnLockRankChoose(rows, oldLock, lg) {
  const elig = rows.filter((p) => p.pick !== "NO PLAY" && Number.isFinite(p.ev));
  elig.forEach((p) => { p.lockOld = p === oldLock; p.lockNew = false; p.lockRule = "current"; p.lockWhy = ""; });
  if (!oldLock || !window.LockRankV1) return oldLock;
  try {
    const hist = tnLockHistory(), lgKey = lg && (lg.key || lg.name) || "";
    const cands = elig.map((p) => ({ p: Number(p.pSide), price: Number(p.odds), grade: p.grade, market: p.marketKey, league: lgKey }));
    const res = window.LockRankV1.choose(cands, elig.indexOf(oldLock), hist.rows, { sig: hist.sig, oldChoose: tnLockOldChoose });
    elig.forEach((p, i) => { p.lockNew = i === res.newIdx; p.lockRule = res.rule; });
    const chosen = res.idx >= 0 ? elig[res.idx] : oldLock;
    chosen.lockWhy = window.LockRankV1.describe(res);
    return chosen;
  } catch (_e) { return oldLock; }
}
function tnV2RenderRows(table, rows, lg, nameA, nameB, model) {
  table.style.display = "table";
  table.innerHTML = "<tr><th>Pick</th><th>Projection</th><th>Edge</th><th>Model Grade</th><th>Prediction</th></tr>";
  const toTrack = [], sA = AppState.nameA || "Player A", sB = AppState.nameB || "Player B";
  let lock = null; rows.forEach((p) => { if (p.pick !== "NO PLAY" && Number.isFinite(p.ev) && (!lock || p.ev > lock.ev)) lock = p; }); /* the lock is a priced pick */
  lock = tnLockRankChoose(rows, lock, lg); /* [LOCK-RANK-V1] the line above is the current rule; the evidence rule may take over */
  rows.forEach((p) => {
    const e = p.eval, tr = table.insertRow(), isNo = p.pick === "NO PLAY"; p.isLock = p === lock;
    const k = p.marketKey, hcp = k === "gh" || k === "sh" || k === "fh";
    const name = k === "pa" ? sA + " Games" : k === "pb" ? sB + " Games" : TN_V2_SHORT[k] || p.name;
    const pr = Number(e.projection);
    const proj = !Number.isFinite(pr) ? "NaN" : hcp ? (pr === 0 ? "Even" : pr > 0 ? sA : sB) : tnV2F1(pr);
    const ed = Number(p.edge);
    const edge = !Number.isFinite(ed) ? "NaN" : (ed > 0 ? "+" : "") + ed.toFixed(1);
    const g = isNo ? "" : String(p.grade || "");
    [name, proj, edge].forEach((t) => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
    const tdG = document.createElement("td"); tdG.textContent = /^[ABC]$/.test(g) ? g : "NaN"; tdG.className = /^[ABC]$/.test(g) ? "conf-" + g.toLowerCase() : "conf-none"; tr.appendChild(tdG);
    const td = document.createElement("td"); td.style.whiteSpace = "nowrap"; td.style.fontSize = "11px";
    td.className = isNo ? "pred-noplay" : (p.side === "UNDER" || p.side === "B" || /\+UNDER$/.test(p.side)) ? "pred-under" : "pred-over";
    const sp = document.createElement("span"); sp.style.cursor = "pointer";
    sp.textContent = isNo ? "NO PLAY ⓘ" : p.pick; if (p.isLock && !isNo) { sp.appendChild(document.createTextNode(" ")); const l = document.createElement("span"); l.className = "lock"; l.textContent = "🔒"; sp.appendChild(l); }
    const det = tnV2Explain(p, model); sp.addEventListener("click", (ev) => { ev.stopPropagation(); det.open = !det.open; });
    td.appendChild(sp); td.appendChild(det); td.title = p.reason; tr.appendChild(td);
    if (!isNo) toTrack.push(p);
  });
  tnPublishPicks(rows.map((r) => Object.assign({}, r, { edge: Number.isFinite(r.edge) ? r.edge : NaNv, prob: Number.isFinite(r.pSide) ? r.pSide * (1 - (r.push || 0)) : null })), AppState.fixture, nameA, nameB);
  if (lg && (toTrack.length || AppState.fixture)) trackPicks(toTrack, lg, nameA, nameB);
}
function tnV2Explain(p, m) {
  /* TN-WHY-SHORT-V1 (owner 18 Dec 2026: "Only Grade, the h2h check and projection vs edge and Required alone is ok.
     Nothing else"): four lines, as in basketball. A NO PLAY row keeps its first reason after the grade. */
  const d = document.createElement("details"); d.className = "why-pick-details"; const s = document.createElement("summary"); s.style.display = "none"; d.appendChild(s);
  const ul = document.createElement("ul"); ul.className = "why-pick-list";
  const isNo = p.pick === "NO PLAY", facts = [];
  const why1 = String(p.reason || "").split(/(?<=[.])\s+(?=[A-Z])/)[0].trim();
  if (p.isLock && p.lockWhy && !isNo) facts.push(p.lockWhy); /* [LOCK-RANK-V1] which rule chose the lock, and why */
  facts.push("Grade: " + (isNo ? "NO PLAY" + (why1 ? " — " + why1.replace(/\.$/, "") : "") : (/^[ABC]$/.test(String(p.grade)) ? p.grade : "—")));
  const q = p.h2hQ;
  facts.push("H2H check: " + (!q ? "not checked" : q.status === "UNAVAILABLE" ? "no qualifying meetings" : q.hits + "/" + q.decided + " same-market meetings" + (q.required ? " (needed " + q.required + ")" : "") + " — " + (q.status === "PASS" ? "passed" : "failed")));
  const pr = Number(p.eval && p.eval.projection), ed = Number(p.edge), ab = p.marketKey === "gh" || p.marketKey === "sh" || p.marketKey === "fh", ln = Number(p.line);
  if (Number.isFinite(pr)) facts.push(ab ? "Projected margin " + (AppState.nameA || "Player A") + " " + (pr > 0 ? "+" : "") + pr.toFixed(1) + (p.line !== null && Number.isFinite(ln) ? " vs line " + (ln > 0 ? "+" : "") + ln : "") + (Number.isFinite(ed) ? " · edge " + (ed > 0 ? "+" : "") + ed.toFixed(1) + " games" : "")
    : "Projection " + pr.toFixed(1) + (p.line !== null && Number.isFinite(ln) ? " vs line " + ln : "") + (Number.isFinite(ed) ? " · edge " + (ed > 0 ? "+" : "") + ed.toFixed(1) + " games" : ""));
  facts.push("Required: edge " + ((Number.isFinite(Number(p.minEdge)) ? Number(p.minEdge) : TN_V2.minEdge) * 100).toFixed(1) + " pts over the fair price" + (Number.isFinite(Number(p.diff)) ? " (this pick " + (Number(p.diff) * 100).toFixed(1) + " pts)" : ""));
  facts.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  const b = document.createElement("div"); b.className = "why-pick-body"; b.appendChild(ul); d.appendChild(b); return d;
}

/* ---------------- SportyBet lines from the line snapshot [TN-SB-SNAP] ----------------
   The worker's cron keeps the whole tennis slate with all 7 SportyBet markets (one list page per SportyBet request, at least 10 min apart); this reads THAT file
   (shared with fixtures, Auto Parlay and booking), so selecting or predicting a match never sends a request to SportyBet.
   The fixture and its lines come from the same snapshot by SportyBet event id, so the match is always the right one.
   An old snapshot still fills the lines (the age is shown): a moved line shows up in the booking code and is fixed by hand. */
async function tnV2FetchLines() {
  const f = AppState.fixture; const lg = curLeague();
  if (!lg || !f) { marketStatus("Choose the matching fixture above.", true); return; }
  marketStatus("SportyBet lines: reading the line snapshot for " + f.home + " v " + f.away + "…");
  let snap = null, err = "";
  try { snap = await tnSbSnapshot(); } catch (e) { err = String(e && e.message || e); }
  if (AppState.fixture !== f) return;
  if (!snap) { marketStatus("SportyBet lines unavailable (" + err + "). Type the lines you have: a typed line gets a projection, edges need SportyBet prices.", true); return; }
  let c = tnSbEvent(snap, f.eventId);
  if (!c && Date.now() - g_sbSnapAt > 60000) { try { snap = await tnSbSnapshot(true); } catch (_e) {} if (AppState.fixture !== f) return; c = tnSbEvent(snap, f.eventId); }
  if (!c) { marketStatus("This match is not in the SportyBet line snapshot (it has started, or SportyBet took it off). Type lines manually if you have them.", true); return; }
  const lines = tnSbLines(c), main = lines.main, at = snap.at, age = tnSbAgeMin(snap);
  AppState.cloudbet = null;
  AppState.sportyEvent = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0 };
  window.__bbSportyRaw = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0, sbMain: main, sbAll: lines.all, at };
  AppState.lineMeta = {}; AppState.autoLines = {}; AppState.autoOdds = {};
  const filled = [], missing = [], susp = [];
  TN_V2_MARKETS.forEach((m) => {
    const L = main[m.k];
    if (!L) { missing.push(m.label); return; }
    if (m.line) { setVal(m.line, L.line); AppState.autoLines[m.k] = L.line; }
    setVal(m.k + "O1", L.s1.odds || ""); setVal(m.k + "O2", L.s2.odds || "");
    AppState.autoOdds[m.k] = [L.s1.odds || null, L.s2.odds || null];
    AppState.lineMeta[m.k] = { source: "SportyBet", at, verified: true, suspended: !!L.suspended, mainBy: L.mainBy, sb: { eventId: c.id, marketId: L.marketId, specifier: L.specifier, line: L.line, o1: L.s1.outcomeId, o2: L.s2.outcomeId } };
    if (L.suspended) susp.push(m.label);
    tnV2SetSrc(m.k); filled.push(m.label + (m.line ? " " + L.line : ""));
  });
  setTag("mAutoTag", filled.length > 0);
  const ageText = age === null ? "" : age > 15 ? " (snapshot " + age + " min old: lines may have moved, check the booking code)" : " (snapshot " + age + " min old)";
  /* the four visible line boxes only (owner order 17 Dec 2026); the hidden markets are still filled and predicted */
  const SHOWN = new Set(["tg", "ft", "pa", "pb"]), lab = (m) => ({ tg: "Total Games", ft: "1st Set Total Games", pa: "Player A Games", pb: "Player B Games" })[m.k];
  const shown = TN_V2_MARKETS.filter((m) => SHOWN.has(m.k)), got = shown.filter((m) => main[m.k]), gone = shown.filter((m) => !main[m.k]);
  marketStatus((filled.length ? "SportyBet lines loaded" + ageText + (got.length ? ": " + got.map((m) => lab(m) + " " + main[m.k].line).join(", ") : "") + "." : "SportyBet lists this match without any of the engine's markets.") + (gone.length ? " Not offered: " + gone.map(lab).join(", ") + "." : "") + (susp.length ? " Suspended: " + susp.length + "." : ""), !filled.length);
}

/* ---------------- Cloudbet lines (kept as a backup reader; not wired: SportyBet is the line source) ---------------- */
async function tnV2FetchLinesCloudbet() {
  const f = AppState.fixture; const lg = curLeague();
  if (!lg || !f) { marketStatus("Choose the matching fixture above.", true); return; }
  marketStatus("Cloudbet: looking up " + f.home + " v " + f.away + "…");
  let j = null, err = "";
  try { j = await fetchJson(TN_V2.cbUrl + "/tn-cb/match?home=" + encodeURIComponent(f.home) + "&away=" + encodeURIComponent(f.away) + "&start=" + Number(f.start), "Cloudbet(worker)", 60000, 20000); } catch (e) { err = String(e && e.message || e); }
  if (AppState.fixture !== f) return;
  if (!j || !j.ok) { marketStatus("Cloudbet lines unavailable (" + (err || (j && j.error) || "no response") + "). Type the lines and prices you have; edges only appear for priced lines.", true); return; }
  if (!j.found) { marketStatus("Cloudbet has no matching event for this fixture (" + (j.reason || "not listed") + "). Type lines manually if you have them.", true); return; }
  AppState.cloudbet = { id: j.cloudbetId, swapped: j.swapped, at: j.quoteFetchedAt, stale: j.stale };
  AppState.lineMeta = {}; AppState.autoLines = {}; AppState.autoOdds = {};
  const filled = [], missing = [];
  TN_V2_MARKETS.forEach((m) => {
    const L = j.main && j.main[m.k];
    if (!L) { missing.push(m.label); return; }
    if (m.line) { setVal(m.line, L.line); AppState.autoLines[m.k] = L.line; }
    setVal(m.k + "O1", L.s1 && L.s1.odds ? L.s1.odds : ""); setVal(m.k + "O2", L.s2 && L.s2.odds ? L.s2.odds : "");
    AppState.autoOdds[m.k] = [L.s1 && L.s1.odds || null, L.s2 && L.s2.odds || null];
    AppState.lineMeta[m.k] = { source: "Cloudbet" + (j.stale ? " (stale copy)" : ""), cbKey: L.cbKey, at: j.quoteFetchedAt, verified: !!L.verified, suspended: !!L.suspended };
    tnV2SetSrc(m.k); filled.push(m.label + (m.line ? " " + L.line : ""));
  });
  setTag("mAutoTag", filled.length > 0);
  marketStatus((filled.length ? "Cloudbet lines loaded at " + fmtT(j.quoteFetchedAt) + ": " + filled.join("; ") + "." : "Cloudbet lists this event but none of the 7 markets.") + (missing.length ? " Not offered: " + missing.join(", ") + "." : "") + (j.swapped ? " Cloudbet lists the players the other way round; lines were re-oriented to Player A." : ""), !filled.length);
}
function tnV2SetSrc(k) {
  const el = tnV2El(k + "Src"); if (!el) return; const m = (AppState.lineMeta || {})[k];
  el.textContent = m ? m.source + (m.at ? " · " + fmtT(m.at) : "") + (m.suspended ? " · suspended" : "") + (m.mainBy && m.mainBy !== "main" && !m.suspended ? " · " + (m.mainBy === "closest" ? "nearest open line" : m.mainBy) : "") + (m.verified === false && m.source.indexOf("Cloudbet") === 0 ? " · mapping unverified" : "") : "";
}
/* A typed change makes that market "manual" with its own time stamp; a Cloudbet price is never kept for a changed line. */
function tnV2BindInputs() {
  TN_V2_MARKETS.forEach((m) => {
    [m.line, m.k + "O1", m.k + "O2"].filter(Boolean).forEach((id) => {
      const el = tnV2El(id); if (!el || el.dataset.v2Bound) return; el.dataset.v2Bound = "1";
      el.addEventListener("input", () => {
        AppState.lineMeta = AppState.lineMeta || {};
        const auto = AppState.autoOdds && AppState.autoOdds[m.k];
        const sameLine = !m.line || (AppState.autoLines && Number(AppState.autoLines[m.k]) === tnV2Num(m.line, TN_V2_AB.has(m.k)));
        const sameOdds = auto && auto[0] === tnV2Odds(m.k + "O1") && auto[1] === tnV2Odds(m.k + "O2");
        if (!(sameLine && sameOdds)) {
          if (!sameLine && id === m.line && auto) { setVal(m.k + "O1", ""); setVal(m.k + "O2", ""); }
          AppState.lineMeta[m.k] = { source: "Manual", at: Date.now(), verified: true };
        }
        tnV2SetSrc(m.k);
      });
    });
  });
}

/* ---------------- settlement helpers for the engine markets ---------------- */
function tnV2Actual(mk, r) {
  if (!r) return NaNv;
  if (mk === "tg") return r.total; if (mk === "pa") return r.gA; if (mk === "pb") return r.gB;
  if (!Array.isArray(r.sets) || !r.sets.length) return NaNv;
  if (mk === "sh") return Number.isFinite(r.sa) ? r.sa - r.sb : NaNv;
  if (mk === "gh") return r.gA - r.gB;
  const f = r.sets[0]; if (!f || (r.mtb && r.sets.length === 1)) return NaNv;
  if (mk === "ft") return f[0] + f[1]; if (mk === "fh") return f[0] - f[1];
  return NaNv;
}
function tnV2Grade(p, actual) {
  if (!p || !TN_V2_KEYS.has(p.marketKey)) return null;
  if (!Number.isFinite(Number(actual))) return null;
  const a = Number(actual);
  if (p.side === "OVER" || p.side === "UNDER") return Math.abs(a - p.line) < 1e-9 ? "push" : (a > p.line) === (p.side === "OVER") ? "win" : "loss";
  const x = a + Number(p.line); if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (p.side === "A") ? "win" : "loss";
}

/* ---------------- prediction ledger: every prematch prediction, graded after the match ---------------- */
const TN_V2_LEDGER_KEY = "TN_V2_LEDGER";
function tnV2LedgerLoad() { try { return tnV2LedgerKeep(JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY) || "[]") || []); } catch (_e) { return []; } }
/* only engine markets: a removed market (Match Winner, 1st Set Winner, Total Sets) is dropped from old rows */
function tnV2LedgerKeep(L) {
  const keep = (q) => q && TN_V2_KEYS.has(q.k);
  (Array.isArray(L) ? L : []).forEach((r) => { if (!r) return; if (Array.isArray(r.markets)) r.markets = r.markets.filter(keep); if (r.windows) Object.keys(r.windows).forEach((w) => { if (Array.isArray(r.windows[w])) r.windows[w] = r.windows[w].filter(keep); }); });
  return Array.isArray(L) ? L : [];
}
/* This device keeps 180 days of the ledger and at most TN_V2_LEDGER_MAX_BYTES (a phone's storage for the whole site is
   about 5 MB; the full history stays on the worker, 365 days). Numbers are stored rounded (tnV2Round), about 2 KB a match.
   If the device copy is ever too big, the oldest SETTLED rows go first; open rows are kept. */
const TN_V2_LEDGER_MAX_BYTES = 1800000;
function tnV2Round(x) { return JSON.parse(JSON.stringify(x, (k, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1e4) / 1e4 : v))); }
function tnV2LedgerSave(a) {
  const cut = Date.now() - 180 * 864e5;
  let rows = a.filter((x) => !(Number(x && x.start) > 0 && Number(x.start) < cut)), txt = JSON.stringify(rows);
  if (txt.length > TN_V2_LEDGER_MAX_BYTES) { /* drop the oldest settled AND synced rows only: open or unsynced rows are never dropped */
    const size = rows.map((x) => JSON.stringify(x).length + 1), drop = new Set(); let total = txt.length;
    for (let i = 0; i < rows.length && total > TN_V2_LEDGER_MAX_BYTES && rows.length - drop.size > 50; i++) if (rows[i].result && rows[i].synced) { drop.add(i); total -= size[i]; }
    rows = rows.filter((_x, i) => !drop.has(i)); txt = JSON.stringify(rows);
    if (txt.length > TN_V2_LEDGER_MAX_BYTES) window.__tnV2LedgerSaveErr = "ledger over the device cap: only open or unsynced rows are left";
  }
  try { localStorage.setItem(TN_V2_LEDGER_KEY, txt); } catch (_e) { window.__tnV2LedgerSaveErr = String(_e && _e.message || _e); }
}
function tnV2LedgerRecord(lg, A, B, m, rows, inputs) {
  const f = AppState.fixture; if (TN_TEST_MODE || !f || !f.eventId || Number(f.start) <= Date.now()) return;
  const L = tnV2LedgerLoad(); const i = L.findIndex((x) => x.eventId === String(f.eventId));
  const rec = { eventId: String(f.eventId), start: Number(f.start), at: Date.now(), build: TN_V2.build, league: lg.name, cat: lg.cat, gender: m.C.gender, surface: (AppState.historyContext || {}).surface || "", ground: (AppState.serve && AppState.serve.ground && AppState.serve.ground.g) || "", indoor: AppState.serve && AppState.serve.ground ? /indoor/i.test(AppState.serve.ground.g) : null, model: m.use, bo: AppState.bo, format: m.format.mix, players: [A, B], conf: m.conf.level, src: m.st.src,
    markets: rows.map((r) => ({ k: r.marketKey, line: r.line, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj, o1: inputs[r.marketKey].o1, o2: inputs[r.marketKey].o2, fair1: r.eval.book ? r.eval.book.p1 : null, pick: r.pick, side: r.side, heldPick: r.heldPick || null,
      d: Number.isFinite(Number(r.diff)) ? Number(r.diff) : null, me: Number.isFinite(Number(r.minEdge)) ? Number(r.minEdge) : null, xb: (r.xb || (r.pick === "NO PLAY" && !r.heldPick && r.blockedPick)) ? 1 : 0 })), /* TN-EDGE-LM-V1: the edge, the minimum it needed, held back by anything else */ /* LEAGUE-TRUST-V1: heldPick = a paused league's pick, still graded */
    windows: Object.fromEntries(Object.entries(m.byWindow).map(([w, x]) => [w, x.probs])), result: null };
  const recR = tnV2Round(rec); /* 4 decimals: plenty for log loss and calibration, half the size */
  if (i >= 0 && L[i].result) return; if (i >= 0) L[i] = recR; else L.push(recR); tnV2LedgerSave(L);
}
/* Settle ledger rows from a validated final (same source the tracker uses). */
async function tnV2LedgerSettle() {
  const L = tnV2LedgerLoad(); let changed = false;
  /* [TN-FAST-SETTLE] like the basketball engine: ask Sportradar as soon as a match can be over (45 min after the start),
     every 5 min for the first 6 h, then every 30 min, and stop after 3 days. Sportradar shows "Ended" within ~1 min. */
  const now = Date.now();
  const due = (x) => !x.result && now > x.start + 45 * 60e3 && now < x.start + 3 * 86400e3 && !(x.checkedAt && now - x.checkedAt < (now - x.start > 6 * 3600e3 ? 30 : 5) * 60e3 - 15e3);
  for (const rec of L.filter(due).slice(0, 15)) {
    rec.checkedAt = now; changed = true;
    try { const f = await srFinal(rec.eventId); if (!f) continue; if (f.kind === "void") rec.result = { void: f.name }; else if (f.kind === "retired") rec.result = { retired: f.name }; else rec.result = { sets: f.r.sets, mtb: !!f.r.mtb, sa: f.r.sa, sb: f.r.sb }; changed = true; } catch (_e) {}
  }
  if (changed) { const done = new Map(L.filter((x) => x.checkedAt === now).map((x) => [x.eventId, x])); const L2 = tnV2LedgerLoad(); L2.forEach((x) => { const y = done.get(x.eventId); if (y && !x.result) { x.checkedAt = now; if (y.result) x.result = y.result; } }); tnV2LedgerSave(L2); } /* reload before saving: rows recorded or synced while srFinal was awaited are kept */
}
/* Out-of-sample scores per market and window (forward test). A market needs a line and a settled final. */
function tnV2LedgerReport() {
  const L = tnV2LedgerLoad().filter((x) => x.result && x.result.sets);
  const out = {};
  L.forEach((rec) => {
    const sets = rec.result.sets.map((s, i) => [s[0], s[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    Object.entries(rec.windows || {}).forEach(([w, probs]) => probs.forEach((q) => {
      const mk = rec.markets.find((x) => x.k === q.k); if (!mk || q.s1 === null) return;
      const side1 = TN_V2_AB.has(q.k) ? "A" : "OVER";
      const g = TNEngine.gradeMarket(q.k, side1, mk.line, sets); if (g === "push") return;
      const y = g === "win" ? 1 : 0, p = q.s1 / Math.max(1e-9, 1 - (q.push || 0));
      const key = q.k + "|" + w; const o = out[key] = out[key] || { k: q.k, w: /^\d+$/.test(w) ? Number(w) : w, ps: [], ys: [], book: [] };
      o.ps.push(p); o.ys.push(y); if (mk.fair1 !== null && Number(w) === TN_V2.window) o.book.push([mk.fair1, y, p]); /* the model on the same priced rows */
    }));
  });
  return Object.values(out).map((o) => ({ market: o.k, window: o.w, n: o.ps.length, logLoss: TNEngine.metrics.logLoss(o.ps, o.ys), brier: TNEngine.metrics.brier(o.ps, o.ys), bookN: o.book.length, bookLogLoss: o.book.length ? TNEngine.metrics.logLoss(o.book.map((x) => x[0]), o.book.map((x) => x[1])) : null, modelOnBookLogLoss: o.book.length ? TNEngine.metrics.logLoss(o.book.map((x) => x[2]), o.book.map((x) => x[1])) : null }));
}

/* bind the manual-entry listeners once the market grid exists */
if (typeof document !== "undefined") { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tnV2BindInputs); else tnV2BindInputs(); }

/* Model learner (last 10 only). The default "10" (game share / rating) stays in use until a candidate ("s10" serve & return,
   "f10" surface-weighted, "r10" recency-weighted, "h10" hold / break, "e10" pool Elo) has at least windowMinN settled predictions on the SAME matches and markets
   AND its log loss is lower by more than 2.77 times the match-clustered standard error of the paired difference (so noise cannot switch it).
   Among candidates that pass, the largest improvement wins. Old ledger rows with other windows (5/15/20) are ignored. */
const TN_V2_CANDIDATES = [["s", "Serve & return points"], ["f", "Surface-weighted game share"], ["r", "Recency-weighted game share"], ["h", "Service games held / broken"], ["e", "Pool Elo"], ["u", "Overall + surface Elo"], ["k", "Elo with fatigue"], ["b", "Blend of all models"]];
/* settled, non-push ledger predictions in date order: [{ rec, k, y, probs: {modelKey: no-push P(side 1)} }] */
let g_tnV2Cases = { raw: null, out: null };
function tnV2SettledCases() {
  let raw = null; try { raw = localStorage.getItem(TN_V2_LEDGER_KEY); } catch (_e) { raw = null; }
  if (raw !== null && g_tnV2Cases.raw === raw) return g_tnV2Cases.out; /* read-only use: the same stored ledger gives the same cases */
  const out = []; g_tnV2Cases = { raw, out };
  tnV2LedgerLoad().filter((rec) => rec.result && rec.result.sets && rec.windows).sort((a, b) => a.start - b.start).forEach((rec) => {
    const sets = rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    (rec.markets || []).forEach((mk) => {
      if (!TN_V2_KEYS.has(mk.k) || mk.line === null || mk.line === undefined) return;
      let res; try { res = TNEngine.gradeMarket(mk.k, TN_V2_AB.has(mk.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (res === "push") return;
      const probs = {}; Object.entries(rec.windows).forEach(([key, list]) => { const q = (list || []).find((x) => x.k === mk.k); if (q && Number.isFinite(q.s1)) probs[key] = Math.min(1 - 1e-6, Math.max(1e-6, q.s1 / Math.max(1e-9, 1 - (q.push || 0)))); });
      out.push({ rec, k: mk.k, mk, y: res === "win" ? 1 : 0, probs });
    });
  });
  return out;
}
/* [TN-BLEND] upgrade 1: blend weights by exponentiated gradient on the log loss of the linear pool, in date order over
   settled predictions (each step uses only the models logged for that prediction), then shrunk toward equal weights by
   n / (n + TN_V2.blendShrinkN). With no settled predictions every model counts the same. The blend itself is a
   candidate: it prices matches only after it beats the default in the same forward test as every other model. */
function tnV2BlendWeights() {
  const w = TN_V2.window, keys = [String(w)].concat(TN_V2_CANDIDATES.filter(([p]) => p !== "b").map(([p]) => p + w)), eta = 0.5;
  const W = Object.fromEntries(keys.map((k) => [k, 1 / keys.length])); let n = 0;
  tnV2SettledCases().forEach((c) => {
    const ks = keys.filter((k) => c.probs[k] !== undefined); if (ks.length < 2) return;
    const pk = Object.fromEntries(ks.map((k) => [k, c.y ? c.probs[k] : 1 - c.probs[k]])), mass = ks.reduce((s, k) => s + W[k], 0), mix = ks.reduce((s, k) => s + W[k] * pk[k], 0) / mass;
    ks.forEach((k) => { W[k] *= Math.exp(eta * pk[k] / mix); }); const m2 = ks.reduce((s, k) => s + W[k], 0); ks.forEach((k) => { W[k] *= mass / m2; }); n++;
  });
  const lam = n / (n + TN_V2.blendShrinkN), out = {}; keys.forEach((k) => { out[k] = lam * W[k] + (1 - lam) / keys.length; });
  return { w: out, n };
}
/* [TN-CALIB] upgrade 2: per market, a logistic recalibration sigm(a + b logit p) of the model in use, fitted on the first
   70% of its settled predictions (date order) and tested on the last 30%. It is used only with TN_V2.calibMinN settled
   predictions and a held-out log-loss gain above twice its standard error; then it is refitted on all of them. */
function tnV2FitPlatt(rows) {
  let a = 0, b = 1;
  for (let it = 0; it < 50; it++) {
    let ga = 0, gb = 0, haa = 1e-6, hab = 0, hbb = 1e-6;
    rows.forEach(([x, y]) => { const p = TNEngine.util.sigm(a + b * x), w = p * (1 - p); ga += y - p; gb += (y - p) * x; haa += w; hab += w * x; hbb += w * x * x; });
    const det = haa * hbb - hab * hab; if (!(det > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det; a += da; b += db; if (Math.abs(da) + Math.abs(db) < 1e-9) break;
  }
  return Number.isFinite(a) && Number.isFinite(b) ? { a, b } : null;
}
function tnV2Calibration(useKey) {
  const key = useKey || String(TN_V2.window), by = {}, report = {}, use = {};
  tnV2SettledCases().forEach((c) => { if (c.probs[key] === undefined) return; (by[c.k] = by[c.k] || []).push([logit(c.probs[key]), c.y]); });
  TN_V2_MARKETS.forEach((m) => {
    const R = by[m.k] || [], n = R.length, r = { n, gain: null, se: null, passes: false }; report[m.k] = r; if (n < TN_V2.calibMinN) return;
    const cut = Math.floor(n * 0.7), fit = tnV2FitPlatt(R.slice(0, cut)); if (!fit) return;
    const ll = (p, y) => -(y ? Math.log(p) : Math.log(1 - p)), d = R.slice(cut).map(([x, y]) => ll(TNEngine.util.sigm(x), y) - ll(Math.min(1 - 1e-9, Math.max(1e-9, TNEngine.util.sigm(fit.a + fit.b * x))), y));
    const k = d.length, mean = d.reduce((s, x) => s + x, 0) / k, se = k > 1 ? Math.sqrt(d.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (k - 1) / k) : null;
    Object.assign(r, { gain: mean, se, test: k, passes: se !== null && mean > 2 * se });
    if (r.passes) { const all = tnV2FitPlatt(R); if (all) { use[m.k] = Object.assign({ n }, all); Object.assign(r, all); } else r.passes = false; }
  });
  return { key, use, report };
}
/* [TN-DOG] upgrade 6: how often the handicap picks take the underdog (the side getting games), how they did, and whether
   the model or the bookmaker priced the handicap lines better (log loss on the same settled lines). */
function tnV2UnderdogLean() {
  const picks = { n: 0, dog: 0, won: 0, lost: 0, push: 0, dogWon: 0, dogLost: 0 }, mdl = [], book = [];
  tnV2LedgerLoad().forEach((rec) => (rec.markets || []).forEach((mk) => {
    if (!TN_V2_AB.has(mk.k) || !Number.isFinite(Number(mk.line)) || Number(mk.line) === 0) return;
    const sets = rec.result && rec.result.sets ? rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]) : null;
    let res = null; if (sets) { try { res = TNEngine.gradeMarket(mk.k, "A", mk.line, sets); } catch (_e) { res = null; } }
    if (mk.pick && mk.pick !== "NO PLAY" && (mk.side === "A" || mk.side === "B")) {
      const dog = (mk.side === "A") === (Number(mk.line) > 0); picks.n++; if (dog) picks.dog++;
      if (res) { const g = res === "push" ? "push" : (res === "win") === (mk.side === "A") ? "won" : "lost"; picks[g]++; if (dog && g === "won") picks.dogWon++; if (dog && g === "lost") picks.dogLost++; }
    }
    if (res && res !== "push" && Number.isFinite(mk.s1) && Number.isFinite(mk.fair1)) { const y = res === "win" ? 1 : 0, p = mk.s1 / Math.max(1e-9, 1 - (mk.push || 0)); mdl.push([p, y]); book.push([mk.fair1, y]); }
  }));
  const ll = (L) => (L.length ? TNEngine.metrics.logLoss(L.map((x) => x[0]), L.map((x) => x[1])) : null);
  return Object.assign(picks, { lines: mdl.length, modelLogLoss: ll(mdl), bookLogLoss: ll(book) });
}
function tnV2Paired(key) {
  const TN_V2_PASS_Z = 2.77; /* one-sided 2.3% shared by the 8 candidates (Bonferroni), on a match-clustered standard error */
  const g = String(TN_V2.window), diffs = [], per = new Map(); let llG = 0, llC = 0;
  tnV2LedgerLoad().forEach((rec) => {
    if (!rec.result || !rec.result.sets || !rec.windows || !rec.windows[g] || !rec.windows[key]) return;
    const sets = rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    rec.windows[key].forEach((qc) => {
      const qg = rec.windows[g].find((x) => x.k === qc.k), mk = (rec.markets || []).find((x) => x.k === qc.k);
      if (!qg || !mk || qc.s1 === null || qg.s1 === null) return;
      let res; try { res = TNEngine.gradeMarket(qc.k, TN_V2_AB.has(qc.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (res === "push") return;
      const y = res === "win" ? 1 : 0, ll = (q) => { const p = Math.min(1 - 1e-6, Math.max(1e-6, q.s1 / Math.max(1e-9, 1 - (q.push || 0)))); return -(y ? Math.log(p) : Math.log(1 - p)); };
      const a = ll(qg), c = ll(qc); llG += a; llC += c; diffs.push(a - c);
      const q = per.get(rec.eventId) || [0, 0]; q[0] += a - c; q[1] += 1; per.set(rec.eventId, q); /* rows of one match move together */
    });
  });
  const n = diffs.length, mean = n ? diffs.reduce((s, x) => s + x, 0) / n : 0, G = per.size;
  const se = G > 1 ? Math.sqrt([...per.values()].reduce((s, [sum, m]) => s + (sum - m * mean) ** 2, 0) * G / (G - 1)) / n : null;
  return { key, n, matches: G, llG: n ? llG / n : null, llC: n ? llC / n : null, gain: mean, se, passes: n >= TN_V2.windowMinN && se !== null && mean > TN_V2_PASS_Z * se };
}
/* [TN-LEARN-LOG-V1] owner order 19 Dec 2026 ("learners 100% automatic ... with a change log"): every learner here
   already changes by itself (strength model in use, calibration per market, blend weights, backtest parameters);
   each change is written to a log on this device, shown on the learner page as "Learner change log". */
const TN_LEARN_SNAP_KEY = "TN_LEARN_SNAP_V1", TN_LEARN_LOG_KEY = "TN_LEARN_LOG_V1";
function tnLearnState(W) {
  const st = { model: W ? String(W.use) : "", calib: [], params: { tau: tnV2P("tau"), n0: tnV2P("n0"), h2hK: tnV2P("h2hK") }, blend: "" };
  try { const CB = tnV2Calibration(W ? W.use : undefined); st.calib = Object.keys(CB.use || {}).sort(); } catch (_e) {}
  try { const BW = tnV2BlendWeights(); st.blend = Object.entries(BW.w || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + " " + Math.round(v * 100) + "%").join(", "); } catch (_e) {}
  return st;
}
function tnLearnLogLoad() { try { const v = JSON.parse(localStorage.getItem(TN_LEARN_LOG_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (_e) { return []; } }
function tnLearnNote(W) {
  try {
    if (typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE) return;
    const now = tnLearnState(W); let prev = null; try { prev = JSON.parse(localStorage.getItem(TN_LEARN_SNAP_KEY) || "null"); } catch (_e) { prev = null; }
    localStorage.setItem(TN_LEARN_SNAP_KEY, JSON.stringify(now));
    if (!prev) return;
    const ch = [], nm = (k) => k === String(TN_V2.window) ? "game share / rating" : ((TN_V2_CANDIDATES.find(([p]) => k === p + TN_V2.window) || [])[1] || k);
    if (prev.model !== now.model) ch.push("Strength model: " + nm(prev.model) + " → " + nm(now.model) + (W && W.why ? " (" + W.why + ")" : ""));
    const on = now.calib.filter((k) => prev.calib.indexOf(k) < 0), off = (prev.calib || []).filter((k) => now.calib.indexOf(k) < 0);
    if (on.length) ch.push("Calibration switched ON for " + on.map((k) => TN_V2_LABEL[k] || k).join(", ") + " (passed its held-out test)");
    if (off.length) ch.push("Calibration switched OFF for " + off.map((k) => TN_V2_LABEL[k] || k).join(", ") + " (no longer passes)");
    ["tau", "n0", "h2hK"].forEach((k) => { if (prev.params && prev.params[k] !== now.params[k]) ch.push("Backtest parameter " + k + ": " + prev.params[k] + " → " + now.params[k]); });
    if (prev.blend && now.blend && prev.blend !== now.blend) ch.push("Blend weights: " + prev.blend + " → " + now.blend);
    if (!ch.length) return;
    const log = tnLearnLogLoad(); ch.forEach((t) => log.unshift({ at: Date.now(), t })); localStorage.setItem(TN_LEARN_LOG_KEY, JSON.stringify(log.slice(0, 60)));
  } catch (_e) {}
}
function tnV2PickWindow() {
  const P = {}; TN_V2_CANDIDATES.forEach(([p]) => { const k = p + TN_V2.window; try { P[k] = tnV2Paired(k); } catch (_e) { P[k] = { key: k, n: 0, llG: null, llC: null, gain: 0, se: null, passes: false }; } });
  const best = Object.values(P).filter((x) => x.passes).sort((a, b) => b.gain - a.gain)[0];
  const most = Math.max(0, ...Object.values(P).map((x) => x.n));
  const base = { window: TN_V2.window, use: String(TN_V2.window), paired: P, n: most };
  if (best) { const nm = (TN_V2_CANDIDATES.find(([p]) => best.key === p + TN_V2.window) || [])[1] || best.key; return Object.assign(base, { use: best.key, why: `${nm}: log loss ${best.llC.toFixed(4)} vs ${best.llG.toFixed(4)} on ${best.n} settled predictions (gain ${best.gain.toFixed(4)}, more than 2.77 times its match-clustered standard error ${best.se.toFixed(4)})` }); }
  return Object.assign(base, { why: most < TN_V2.windowMinN ? `default; candidates have at most ${most} of ${TN_V2.windowMinN} settled predictions to compare` : "default kept: no candidate beats it by more than 2.77 times its match-clustered standard error" });
}
if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  window.TN_V2_REPORT = () => tnV2LedgerReport();
  setTimeout(() => { tnV2LedgerSettle().catch(() => {}); }, 20000);
  setInterval(() => { tnV2LedgerSettle().catch(() => {}); }, 5 * 60000);
}

/* ======================================================================================================
   v2 learning, money and closing-price views (replace the retired Tennis GOD pages)
   ====================================================================================================== */
const TN_V2_LABEL = Object.fromEntries(TN_V2_MARKETS.map((m) => [m.k, m.label.replace(/ \(A line\)$/, "")]));
const tnV2Esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tnV2Dash = (v, f) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : f(Number(v)));
const tnV2Pc = (v, d = 1) => tnV2Dash(v, (x) => (x * 100).toFixed(d) + "%");
const tnV2U = (v) => tnV2Dash(v, (x) => (x >= 0 ? "+" : "") + x.toFixed(2) + "u");

/* profit of one settled pick at the price actually taken (1 unit stake); null when no real price was recorded */
function tnV2Units(p) {
  const o = Number(p && p.odds); if (!(o > 1)) return null;
  if (p.resultStatus === "win") return o - 1; if (p.resultStatus === "loss") return -1; if (p.resultStatus === "push" || p.resultStatus === "void") return 0; return null;
}
function tnV2Money(list) {
  let n = 0, units = 0, w = 0, l = 0, pu = 0, oddsSum = 0;
  list.forEach((p) => { const u = tnV2Units(p); if (u === null) return; n++; units += u; oddsSum += Number(p.odds); if (p.resultStatus === "win") w++; else if (p.resultStatus === "loss") l++; else pu++; });
  const staked = w + l; /* pushes and voids return the stake */
  return { n, w, l, pu, units, roi: staked ? units / staked : null, avgOdds: n ? oddsSum / n : null, beWin: n ? 1 / (oddsSum / n) : null, winRate: w + l ? w / (w + l) : null };
}
function tnV2MoneyTable(groups, head) {
  const rows = groups.map(([label, list]) => { const m = tnV2Money(list); return m.n ? `<tr><td>${tnV2Esc(label)}</td><td class="num">${m.n}</td><td class="num">${m.w}-${m.l}-${m.pu}</td><td class="num">${tnV2Dash(m.avgOdds, (x) => x.toFixed(2))}</td><td class="num">${tnV2Pc(m.winRate)} / ${tnV2Pc(m.beWin)}</td><td class="num">${tnV2U(m.units)}</td><td class="rate">${tnV2Pc(m.roi)}</td></tr>` : ""; }).join("");
  return _table(`<th>${head}</th><th class="num">Priced</th><th class="num">W-L-P</th><th class="num">Avg odds</th><th class="num">Win % / needed</th><th class="num">Profit</th><th class="rate">ROI</th>`, rows, "No settled picks with a recorded price yet.", 7);
}
function tnV2Group(list, keyFn, order) { const g = new Map(); list.forEach((p) => { const k = keyFn(p); if (k == null) return; if (!g.has(k)) g.set(k, []); g.get(k).push(p); }); const out = [...g.entries()]; if (order) out.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])); return out; }
function tnV2Clv(list) {
  const xs = list.filter((p) => Number(p.odds) > 1 && Number(p.closeFair) > 0 && Number(p.closeFair) < 1).map((p) => Number(p.odds) * Number(p.closeFair) - 1);
  return { n: xs.length, avg: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null, beat: xs.length ? xs.filter((x) => x > 0).length / xs.length : null };
}
function tnV2Calib(rows) { /* rows: [p, y] */
  const b = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, p: 0, y: 0 }));
  rows.forEach(([p, y]) => { const i = Math.min(9, Math.max(0, Math.floor(p * 10))); b[i].n++; b[i].p += p; b[i].y += y; });
  const body = b.filter((x) => x.n).map((x) => `<tr><td>${Math.round(x.lo * 100)}–${Math.round(x.lo * 100) + 10}%</td><td class="num">${x.n}</td><td class="num">${tnV2Pc(x.p / x.n)}</td><td class="rate">${tnV2Pc(x.y / x.n)}</td></tr>`).join("");
  return _table('<th>Model said</th><th class="num">Cases</th><th class="num">Average model %</th><th class="rate">Actually happened</th>', body, "Needs settled predictions.", 4);
}
/* Engine Report additions: money at real prices, EV buckets, closing-line value, calibration of tracked picks */
function tnV2ReportCards(settledAll) {
  const priced = settledAll.filter((p) => tnV2Units(p) !== null), m = tnV2Money(priced), clv = tnV2Clv(settledAll.concat(g_tracker.picks.filter((p) => p.resultStatus === "pending")));
  const mk = tnV2Group(priced, (p) => (TN_V2_LABEL[p.marketKey] || p.market || p.marketKey) + " · " + (p.side === "A" || p.side === "B" ? "Player " + p.side : p.side));
  const gr = tnV2Group(priced, (p) => "Grade " + (p.grade || "—"), ["Grade A", "Grade B", "Grade C"]);
  const cal = settledAll.filter((p) => (p.resultStatus === "win" || p.resultStatus === "loss") && Number(p.prob) > 0 && Number(p.prob) < 1).map((p) => [Number(p.prob), p.resultStatus === "win" ? 1 : 0]);
  const tile = (l, v, s) => `<div class="tracker-kpi-card"><div class="tracker-kpi-label">${l}</div><div class="tracker-kpi-value">${v}</div><div class="tracker-kpi-sub">${s}</div></div>`;
  return `<div class="tracker-kpi-grid">${tile("Profit at real prices", tnV2U(m.units), m.n + " priced settled picks · 1 unit each")}${tile("ROI", tnV2Pc(m.roi), "profit ÷ units staked (pushes and voids return the stake)")}${tile("Win rate vs needed", tnV2Pc(m.winRate) + " / " + tnV2Pc(m.beWin), "needed = 1 ÷ average price taken (" + tnV2Dash(m.avgOdds, (x) => x.toFixed(2)) + ")")}${tile("Closing-line value", tnV2Pc(clv.avg), clv.n ? `${clv.n} picks with a closing price · ${tnV2Pc(clv.beat, 0)} beat the close` : "closing prices are recorded in the 30 minutes before each match")}</div>
    ${_card("Money by market", "Real prices only: picks without a recorded price are left out", tnV2MoneyTable(mk, "Market · side"))}
    <div class="tracker-analytics-grid two">${_card("Money by grade", "Grade A = edge 8+ pts, B = 5–8, C = 3–5", tnV2MoneyTable(gr, "Grade"))}</div>
    ${_card("Calibration of tracked picks", "When the model said 60%, did it happen 60% of the time? (pushes left out)", tnV2Calib(cal))}`;
}

/* ---------------- closing prices (CLV): the last SportyBet snapshot price before the start, for every pending priced pick ---------------- */
let g_tnV2ClvBusy = false;
async function tnV2ClosingSweep() { /* [TN-SB-SNAP] closing prices from the line snapshot: no request per pick */
  if (g_tnV2ClvBusy || typeof g_tracker === "undefined") return; g_tnV2ClvBusy = true;
  try {
    const now = Date.now(), due = g_tracker.picks.filter((p) => p.resultStatus === "pending" && p.eventId && Number(p.odds) > 1 && Number(p.eventDate) > now && Number(p.eventDate) - now < 30 * 60000 && !(now - (p.closeCheckedAt || 0) < 4 * 60000));
    if (!due.length) return;
    let snap = null; try { snap = await tnSbSnapshot(); } catch (_e) { return; }
    due.forEach((p) => {
      p.closeCheckedAt = Date.now();
      const c = tnSbEvent(snap, p.eventId); if (!c) { p.closeNote = "not in the SportyBet line snapshot (started or taken off)"; return; }
      const L = tnSbLines(c).all.find((x) => x.tnKey === p.marketKey && Math.abs(Number(x.line) - Number(p.line)) < 1e-9);
      const o1 = L && L.s1.odds, o2 = L && L.s2.odds, fair = L && !L.suspended ? TNEngine.noVig(o1, o2) : null;
      if (!fair) { p.closeNote = L ? "line listed without two live prices" : "this exact line is no longer offered"; return; }
      const first = p.side === "OVER" || p.side === "A";
      Object.assign(p, { closeOdds: first ? o1 : o2, closeFair: first ? fair.p1 : fair.p2, closeAt: snap.at || Date.now(), closeNote: "", synced: false });
    });
    try { trackerSave(); } catch (_e) {}
  } finally { g_tnV2ClvBusy = false; }
}

/* ---------------- Learning page (⚙️): basketball learning-page design (At a glance, OMEGA-style hero, KPI tiles,
   collapsible dark sections, ℹ️ info cards) filled with the tennis forward test. Nothing here changes a prediction
   except the history-window choice, which only the forward-test evidence can move. ---------------- */
const TN_V2_LEARN_CSS = ".bbom{--ink:#eaf0f8;--muted:#99a8ba;--surface:#101824;--surface2:#151f2e;--stroke:#2a3749;--cyan:#55d6ff;--green:#4bdd9a;--amber:#ffc66d;--red:#ff6d7a;color:var(--ink);font:14px/1.5 system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;display:grid;gap:12px;margin:0 0 12px;background:transparent;box-sizing:border-box;min-width:0}.bbom *{box-sizing:border-box;border-radius:0!important}.bbom .hero{position:relative;overflow:hidden;background:linear-gradient(135deg,#111a28,#172638 55%,#111723);color:var(--ink);border:1px solid #314256;border-top:2px solid var(--cyan);padding:16px 38px 16px 16px;box-shadow:none;min-width:0}.bbom h2{margin:0;font-size:22px;line-height:1.25;color:#f4f8ff;font-weight:900;letter-spacing:-.4px}.bbom .eyebrow{font-size:11px;letter-spacing:.14em;color:var(--cyan);text-transform:uppercase;font-weight:900;margin-bottom:5px}.bbom .hero>.muted{color:var(--muted);font-size:12px;overflow-wrap:anywhere}.bbom .hero p.muted{font-size:13px;line-height:1.55;color:#bdc9d8}.bbom .bar{height:8px;background:#080e16;border:1px solid #39485d;overflow:hidden;margin:9px 0}.bbom .bar i{display:block;height:100%;background:var(--cyan)}.bbom button{background:#1b2939;color:var(--ink);border:1px solid #39485d;padding:9px 12px;font:inherit;font-size:11px;font-weight:850;margin:4px 6px 0 0;cursor:pointer;box-shadow:none;touch-action:manipulation}.bbom button:hover{border-color:var(--cyan)}.bbom button:first-of-type{background:var(--cyan);color:#07121e;border-color:var(--cyan)}.bbom button.alt{background:#1b2939;color:var(--ink);border-color:#39485d}.bbom button.alt:hover{border-color:var(--cyan)}.bbom button:focus-visible,.bbom summary:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}.bbom .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.bbom .k{position:relative;min-width:0;background:linear-gradient(150deg,var(--surface2),var(--surface));color:var(--ink);border:1px solid var(--stroke);border-top:2px solid #314256;padding:12px;box-shadow:none;overflow-wrap:anywhere}.bbom .k:nth-child(1),.bbom .k:nth-child(3){border-top-color:var(--cyan)}.bbom .k:nth-child(2){border-top-color:var(--green)}.bbom .k:nth-child(4){border-top-color:var(--amber)}.bbom .k .k-label{display:block;padding-right:24px;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.08em;line-height:1.4;font-weight:850}.bbom .k b{display:block;margin-top:4px;color:var(--ink);font-size:22px;line-height:1.25;overflow-wrap:anywhere}.bbom .k:nth-child(1) b,.bbom .k:nth-child(3) b{color:var(--cyan)}.bbom .k:nth-child(2) b{color:var(--green)}.bbom .k:nth-child(4) b{color:var(--amber)}.bbom .k .tag{display:inline-block;margin-top:1px}.bbom .sec{position:relative;min-width:0;background:var(--surface);color:var(--ink);border:1px solid var(--stroke);border-top:2px solid #314256;padding:0;box-shadow:none;overflow:hidden}.bbom details.sec[open]{border-top-color:var(--cyan)}.bbom .sec-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;cursor:pointer;list-style:none;padding:12px 40px 12px 12px;background:#131d2a;color:var(--ink);font-weight:850}.bbom .sec-summary::-webkit-details-marker{display:none}.bbom .sec-summary::marker{content:\"\"}.bbom .sec-summary .sec-title{font-size:15px;line-height:1.35;overflow-wrap:anywhere}.bbom .sec-summary .sec-chevron{flex:0 0 auto;color:var(--cyan);font-size:14px;font-weight:900;line-height:1}.bbom details.sec:not([open]) .sec-chevron{transform:rotate(-90deg)}.bbom .sec-body{padding:5px 12px 12px;min-width:0;background:var(--surface)}.bbom .row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid #243143;font-size:12px;color:#d9e3ef;overflow-wrap:anywhere;min-width:0}.bbom .row>span:first-child{flex:1;min-width:0;overflow-wrap:anywhere}.bbom .row>span:last-child{text-align:right;max-width:58%;min-width:0;overflow-wrap:anywhere}.bbom .muted{color:var(--muted);font-size:12px}.bbom .watchdog-row>span:first-child{padding-right:4px}.bbom .watchdog-row strong{color:#f0f6ff;font-size:12px}.bbom .watchdog-fix{margin-top:5px;color:#a8e8fb;font-size:11px;line-height:1.45;overflow-wrap:anywhere}.bbom .watchdog-fix b{color:var(--cyan)}.bbom .tag{display:inline-block;background:#192536;color:#d9e3ef;border:1px solid #39485d;padding:2px 6px;font-size:10px;font-weight:900;white-space:nowrap;align-self:flex-start}.bbom .tag.ARMED,.bbom .tag.PROVEN{background:#123e48;color:#8feaff;border-color:#28758a}.bbom .tag.PROMISING{background:#3a3020;color:#ffd38f;border-color:#66502d}.bbom .tag.OFF,.bbom .tag.KEEP,.bbom .tag.GATHERING,.bbom .tag.INFO,.bbom .tag.LOW{background:#192536;color:#b7c6d8;border-color:#39485d}.bbom .tag.HIGH{background:#351c25;color:#ffabb1;border-color:#7a3541}.bbom .tag.MED{background:#3a3020;color:#ffd38f;border-color:#66502d}.bbom .bbom-info-btn{position:absolute;z-index:2;top:6px;right:6px;display:flex;align-items:center;justify-content:center;width:18px;height:18px;min-width:18px;padding:0;margin:0;background:#151f2e;color:var(--cyan);border:1px solid #39485d;font-size:10px;line-height:1;box-shadow:none}.bbom .bbom-info-btn:hover{background:#1b2939;border-color:var(--cyan)}.bbom details.bbom-details{position:relative;min-width:0;background:var(--surface);border:1px solid var(--stroke);border-top:2px solid #314256;padding:10px 12px 12px;color:var(--ink);overflow:hidden}.bbom details.bbom-details[open]{border-top-color:var(--cyan)}.bbom details.bbom-details summary{cursor:pointer;color:var(--ink);font-weight:850;padding:6px 28px 6px 0;list-style:none}.bbom details.bbom-details summary::-webkit-details-marker{display:none}.bbom details.bbom-details pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;color:#b7f0ff;background:#080e16;border:1px solid #34445a;padding:8px}.bbom .bbom-info-overlay{display:none;position:fixed;inset:0;z-index:20000;align-items:center;justify-content:center;padding:12px;background:rgba(3,8,15,.82);box-sizing:border-box}.bbom .bbom-info-overlay.open{display:flex}.bbom .bbom-info-card{position:relative;width:min(620px,100%);max-height:min(82dvh,760px);display:flex;flex-direction:column;overflow:hidden;background:#101824;color:var(--ink);border:1px solid #314256;border-top:2px solid var(--cyan);box-shadow:0 12px 36px rgba(0,0,0,.42)}.bbom .bbom-info-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 14px 10px;border-bottom:1px solid var(--stroke);flex-shrink:0;background:#131d2a}.bbom .bbom-info-head h3{font-size:17px;line-height:1.3;margin:0;color:#f4f8ff;padding-right:4px}.bbom .bbom-info-close{flex:0 0 auto;margin:0;padding:6px 9px;background:#1b2939;color:var(--ink);border:1px solid #39485d;font-size:12px}.bbom .bbom-info-body{padding:12px 16px 16px;overflow:auto;overscroll-behavior:contain;font-size:13px;line-height:1.55;color:#d9e3ef}.bbom .bbom-info-body p{margin:0 0 10px}.bbom .bbom-info-body ul{padding-left:20px;margin:5px 0 12px}.bbom .bbom-info-body li{margin:0 0 6px}.bbom .bbom-info-body strong{color:#f4f8ff}.bbom .bbom-info-note{padding:9px 10px;margin-top:10px;background:#152635;border-left:3px solid var(--cyan);color:#cfe8f3}@media(max-width:420px){.bbom .grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.bbom .hero{padding:14px 34px 14px 12px}.bbom h2{font-size:20px}.bbom .k{padding:10px}.bbom .sec-summary{padding:11px 36px 11px 10px}.bbom .sec-summary .sec-title{font-size:14px}.bbom .sec-body{padding:4px 10px 10px}.bbom .row{gap:7px}.bbom .row>span:last-child{max-width:54%}.bbom .bbom-info-overlay{padding:10px}.bbom .bbom-info-card{max-height:86dvh}}#bbLearnGlance{margin:10px 0 12px;padding:14px;border-radius:14px;background:#0f1724;border:1px solid #23324a;color:#e8eef7}#bbLearnGlance .bbg-h{font-size:12px;font-weight:900;letter-spacing:.6px;text-transform:uppercase;color:#55d6ff;margin-bottom:10px}#bbLearnGlance .bbg-g{display:grid;grid-template-columns:1fr 1fr;gap:8px}#bbLearnGlance .bbg-t{background:#151f2e;border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:2px}#bbLearnGlance .bbg-t span{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.4px;color:#99a8ba}#bbLearnGlance .bbg-t b{font-size:20px;font-weight:900}#bbLearnGlance .bbg-t i{font-style:normal;font-size:11px;color:#99a8ba}#bbLearnGlance .bbg-n{margin-top:10px;font-size:12px;color:#99a8ba;line-height:1.4}#trackerAnalyticsPanel details{border-radius:12px;margin:8px 0}#trackerAnalyticsPanel details>summary{cursor:pointer;padding-top:12px;padding-bottom:12px}";
const TN_V2_LEARN_INFO = {
  overview: ["Forward test", "<p>Every prematch run on this device saves one row per match with the prices of all 7 markets and the model's probabilities for every strength model on each player's last 10 matches: game share / opponent-adjusted rating (the default), serve &amp; return points won, surface-weighted and recency-weighted game share.</p><p>Rows are graded from the official final: on this device from 45 minutes after the start (rechecked every 5 minutes, every 30 minutes after 6 hours, for up to 3 days), and 24/7 by the tennis worker every 10 minutes from stored Sportradar finals.</p><div class=\"bbom-info-note\">Nothing on this page changes a live prediction except the strength model, and only once a candidate beats the default on enough settled predictions, by more than 2.77 times its standard error (a strict test, because 8 candidates are tried).</div>"],
  settled: ["Settled predictions tested", "<p>Matches in the forward test with an official final score. Void and retired matches are kept apart and never graded.</p>"],
  ahead: ["Markets where the model is ahead", "<p>Markets where the model's log loss is lower than the bookmaker's fair price (margin removed), counted only once a market has 30 or more priced, settled predictions.</p>"],
  window: ["Strength model in use", "<p>Every model uses each player's last 10 eligible matches. The default stays in use until a candidate has the required number of settled predictions on the same matches and beats it by more than 2.77 times its standard error (a strict test, because 8 candidates are tried).</p>"],
  changes: ["Live learned changes", "<p>How many live settings the learning has changed. This counts the strength-model switch only. The per-market calibration and the weekly backtest constants (tau, n0, h2hK) also change predictions when their own held-out tests pass. Edge, EV and confidence thresholds stay at their starting values until this page's evidence is used to set them.</p>"]
};
function tnV2LearnInfo(key) {
  const o = document.getElementById("tnLearnInfoOverlay"), x = TN_V2_LEARN_INFO[key]; if (!o || !x) return;
  document.getElementById("tnLearnInfoTitle").textContent = x[0]; document.getElementById("tnLearnInfoBody").innerHTML = x[1];
  o.classList.add("open"); o.setAttribute("aria-hidden", "false");
}
function tnV2LearnInfoClose() { const o = document.getElementById("tnLearnInfoOverlay"); if (o) { o.classList.remove("open"); o.setAttribute("aria-hidden", "true"); } }
function tnV2LearningHtml() {
  const L = tnV2LedgerLoad(), now = Date.now();
  const settled = L.filter((x) => x.result && x.result.sets), voided = L.filter((x) => x.result && !x.result.sets), waiting = L.filter((x) => !x.result && now > x.start + 45 * 60e3), upcoming = L.filter((x) => !x.result && now <= x.start + 45 * 60e3);
  const W = tnV2PickWindow(), rep = tnV2LedgerReport(), sync = (typeof window !== "undefined" && window.__tnV2LedgerSync) || null;
  tnLearnNote(W); const learnLog = tnLearnLogLoad();
  const priced = L.reduce((s, x) => s + (x.markets || []).filter((m) => m.o1 && m.o2).length, 0);
  const minN = W.n, progress = Math.max(0, Math.min(100, Math.round(100 * minN / TN_V2.windowMinN)));
  const changes = W.use === String(TN_V2.window) ? 0 : 1, modelName = changes ? ((TN_V2_CANDIDATES.find(([p]) => W.use === p + TN_V2.window) || [])[1] || W.use).toLowerCase() : "game share / rating";
  const info = (k, label) => `<button class="bbom-info-btn" type="button" aria-label="Information about ${label}" title="Information about ${label}" onclick="tnV2LearnInfo('${k}')">ℹ️</button>`;
  const row = (a, b) => `<div class="row"><span>${a}</span><span>${b}</span></div>`;
  const sec = (id, title, body) => `<details class="sec" data-section="${id}"><summary class="sec-summary"><span class="sec-title">${title}</span><span class="sec-chevron" aria-hidden="true">▾</span></summary><div class="sec-body">${body}</div></details>`;
  const muted = (t) => `<div class="muted">${t}</div>`;
  /* model vs bookmaker per market (window in use) */
  let ahead = 0;
  const byMk = TN_V2_MARKETS.map((m) => { const r = rep.find((x) => x.market === m.k && x.window === W.window); if (!r) return ""; const judged = r.bookN >= 30 && r.bookLogLoss !== null; const better = judged ? (r.modelOnBookLogLoss < r.bookLogLoss ? "model ahead" : "bookmaker ahead") : "too few priced"; if (judged && r.logLoss < r.bookLogLoss) ahead++; return row(`<b>${tnV2Esc(TN_V2_LABEL[m.k])}</b><br>${r.n} settled · Brier ${r.brier.toFixed(4)}`, `model ${r.logLoss.toFixed(4)} · book ${r.bookN ? r.bookLogLoss.toFixed(4) + " (" + r.bookN + ")" : "—"}<br><span class="tag ${judged ? (r.logLoss < r.bookLogLoss ? "PROVEN" : "HIGH") : "GATHERING"}">${better.toUpperCase()}</span>`); }).join("");
  const inUse = ' <span class="tag ARMED">IN USE</span>', f4 = (x) => (x === null || x === undefined ? "—" : x.toFixed(4));
  const byWin = row(`Game share / rating, last ${TN_V2.window}${changes ? "" : inUse}`, "the default") + TN_V2_CANDIDATES.map(([p, nm]) => { const q = W.paired[p + TN_V2.window] || {}; return row(`${nm}${W.use === p + TN_V2.window ? inUse : ""}`, `${q.n || 0} paired settled · log loss ${f4(q.llC)} vs default ${f4(q.llG)}${q.se ? " · gain " + f4(q.gain) + " ± " + f4(q.se) : ""}`); }).join("");
  const courts = {}; settled.forEach((rec) => { const k = rec.ground || "court not recorded"; courts[k] = (courts[k] || 0) + 1; });
  const courtHtml = Object.entries(courts).sort((a, b) => b[1] - a[1]).map(([k, n]) => row(tnV2Esc(k), n + " settled")).join("");
  const calRows = []; settled.forEach((rec) => { const sets = rec.result.sets.map((s, i) => [s[0], s[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]); ((rec.windows || {})[W.window] || []).forEach((q) => { const mk = (rec.markets || []).find((x) => x.k === q.k); if (!mk || q.s1 === null) return; let g; try { g = TNEngine.gradeMarket(q.k, TN_V2_AB.has(q.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (g === "push") return; calRows.push([q.s1 / Math.max(1e-9, 1 - (q.push || 0)), g === "win" ? 1 : 0]); }); });
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, p: 0, y: 0 })); calRows.forEach(([p, y]) => { const b = bins[Math.min(9, Math.max(0, Math.floor(p * 10)))]; b.n++; b.p += p; b.y += y; });
  const calHtml = bins.filter((b) => b.n).map((b) => row(`Model said ${Math.round(b.lo * 100)}–${Math.round(b.lo * 100) + 10}%`, `${b.n} cases · average ${tnV2Pc(b.p / b.n)} · happened ${tnV2Pc(b.y / b.n)}`)).join("");
  const settings = [["Pick needs edge of at least", (TN_V2.minEdge * 100).toFixed(0) + " points over the bookmaker's fair % (starting value; each league + market learns its own, see Minimum edge per league + market)"], ["Low confidence below", TN_V2.lowConfMatches + " eligible matches per player"], ["Match-day strength variation", String(tnV2P("tau")) + (tnV2P("tau") !== TN_V2.tau ? " (set by the weekly backtest)" : "")], ["Game-share prior / H2H shrinkage", tnV2P("n0") + " / " + tnV2P("h2hK") + (tnV2P("n0") !== TN_V2.n0 || tnV2P("h2hK") !== TN_V2.h2hK ? " (set by the weekly backtest)" : " (starting values; the weekly backtest changes them only on held-out evidence)")], ["Category prior", TN_V2.priorN + " matches"], ["History", "last " + TN_V2.window + " eligible matches per player"], ["A candidate model needs", TN_V2.windowMinN + " paired settled predictions and a gain above 2.77 times its standard error"], ["Serve & return needs", TN_V2.serveMinMatches + " matches with statistics per player"], ["Surface-weighted", "other surface counts " + TN_V2.surfaceOther], ["Recency-weighted", "half-life " + TN_V2.recencyHalfLifeDays + " days"]].map(([a, b]) => row(a, b)).join("");
  const H = tnV2LedgerHealth();
  const meLive = g_tnMinEdge && g_tnMinEdge.minEdge ? Object.values(g_tnMinEdge.minEdge).reduce((a, m) => a + Object.keys(m || {}).length, 0) : 0; /* TN-EDGE-LM-V1 */
  const settlerTxt = !sync ? ["arming…", "arms itself on the next sync"] : sync.err ? ["error", tnV2Esc(sync.err)] : ["running", "last sync " + fmtDT(sync.at)];
  const glance = `<div id="bbLearnGlance"><div class="bbg-h">At a glance</div><div class="bbg-g">
    <div class="bbg-t"><span>Predictions saved</span><b>${L.length}</b><i>${priced} market lines had both prices</i></div>
    <div class="bbg-t"><span>Settled</span><b>${settled.length}</b><i>graded from the official final · ${voided.length} void / retired kept apart</i></div>
    <div class="bbg-t"><span>Waiting for results</span><b>${waiting.length} matches</b><i>Sportradar final checked every 5 min from 45 min after the start</i></div>
    <div class="bbg-t"><span>Upcoming</span><b>${upcoming.length}</b><i>not started or still playing</i></div>
    <div class="bbg-t"><span>24/7 server settler</span><b>${settlerTxt[0]}</b><i>${settlerTxt[1]}</i></div>
    <div class="bbg-t"><span>Strength model in use</span><b>${modelName}</b><i>last ${W.window} · ${tnV2Esc(W.why)}</i></div>
    <div class="bbg-t"><span>Live learned changes</span><b>${changes + meLive}</b><i>strength-model switch ${changes} · league + market minimum edges ${meLive}; calibration and backtest constants can change predictions too</i></div>
  </div><div class="bbg-n">Everything here runs automatically: recording, settlement, the 24/7 worker sync and the strength-model choice. Nothing needs your permission. Tap any box below to open it.</div></div>`;
  const hero = `<section class="hero">${info("overview", "Forward test")}<div class="eyebrow">Tennis intelligence · forward test</div><h2>Forward test of engine ${tnV2Esc(TN_V2.build)}</h2>
    <p class="muted">Every prematch prediction from this device is saved with every strength model (game share / rating, serve &amp; return, surface- and recency-weighted; last 10), then graded from the official final. The model choice, the per-market calibration and the weekly backtest constants all change predictions, each only after its own held-out test passes. Thresholds stay at their starting values until there is enough evidence to set them.</p>
    <div class="bar"><i style="width:${progress}%"></i></div>
    <div class="muted">Model learner · ${minN} of ${TN_V2.windowMinN} paired settled predictions for the furthest candidate (${progress}%)</div>
    <div class="muted"><b>Worker</b> — settled 24/7 every 10 min from stored finals, else the Sportradar final · ${tnV2SyncText()}</div>
    <button type="button" onclick="Promise.all([tnV2LedgerSettle(), tnV2LedgerSync()]).then(()=>renderTracker())">Settle + sync now</button><button type="button" class="alt" onclick="tnV2ExportLedger()">Export ledger (.json)</button><button type="button" class="alt" onclick="copyText(tnV2LearningPageText())">Copy entire Learning page</button></section>`;
  const kpis = `<div class="grid">
    <div class="k">${info("settled", "Settled predictions tested")}<span class="k-label">Settled predictions tested</span><b>${settled.length}</b></div>
    <div class="k">${info("ahead", "Markets where the model is ahead")}<span class="k-label">Markets model ahead</span><b>${ahead} / ${TN_V2_MARKETS.length}</b></div>
    <div class="k">${info("window", "Strength model in use")}<span class="k-label">Strength model</span><b>${modelName}</b></div>
    <div class="k">${info("changes", "Live learned changes")}<span class="k-label">Policy</span><b><span class="tag ${changes ? "ARMED" : "OFF"}">${changes ? modelName.toUpperCase() : "DEFAULTS"}</span></b></div></div>`;
  const sections = sec("modelVsBook", "Model vs bookmaker, by market", muted("Log loss on settled predictions (lower is better). The bookmaker column uses its fair % with the margin removed.") + (byMk || muted("No settled predictions yet.")))
    + sec("windows", "Strength models (last 10)", muted("Each candidate is compared with the default on the same settled matches and markets; it is used only once it has enough and beats the default by more than 2.77 times its standard error (a strict test, because 8 candidates are tried).") + byWin)
    + sec("courts", "Courts of settled predictions", muted("From Sportradar (tournament ground). Recorded for every prediction so surface and indoor can be tested on their own.") + (courtHtml || muted("Needs settled predictions.")))
    + sec("upgrades", "Blend, calibration and underdog check", tnV2UpgradesHtml(W, row, muted))
    + sec("calibration", "Calibration, every market", muted("Window in use, side 1 of each market (Over / Player A).") + (calHtml || muted("Needs settled predictions.")))
    + sec("leagueTrust", "League trust (consistent, inconsistent, paused)", tnLeagueTrustHtml(row, muted)) /* LEAGUE-TRUST-V1 */
    + sec("minEdge", "Minimum edge per league + market", tnMinEdgeHtml(row, muted)) /* TN-EDGE-LM-V1 */
    + sec("learnLog", "Learner change log", muted("Every change a learner made by itself, newest first (blend weights are logged when they move by a whole percent).") + (learnLog.length ? learnLog.slice(0, 30).map((x) => row(fmtDT(x.at), tnV2Esc(x.t))).join("") : muted("No automatic change yet. The learners change settings only on held-out evidence; each change will be listed here.")))
    + sec("settings", "Settings in use", muted("Starting values: set them from this page's evidence, not by feel.") + settings)
    + sec("engineHealthLearner", "Engine health (live diagnostics)", row("Predictions saved", H.saved) + row("Settled", H.settled) + row("Waiting for a final", H.waiting) + row("Strength model", H.model) + '<button type="button" class="alt" onclick="typeof toggleTrackerHealthView===&quot;function&quot;&&toggleTrackerHealthView()">Open full Engine Health view</button>')
    + sec("retired", "Previous learner (Tennis GOD, retired)", muted("It was built for four markets and for gates that no longer exist. Its saved data stays on this device and is not used."));
  const overlay = `<div class="bbom-info-overlay" id="tnLearnInfoOverlay" aria-hidden="true" onclick="if(event.target===this)tnV2LearnInfoClose()"><section class="bbom-info-card" role="dialog" aria-modal="true" aria-labelledby="tnLearnInfoTitle"><div class="bbom-info-head"><h3 id="tnLearnInfoTitle">Information</h3><button type="button" class="bbom-info-close" onclick="tnV2LearnInfoClose()">Close ✕</button></div><div class="bbom-info-body" id="tnLearnInfoBody"></div></section></div>`;
  return `<style id="tnLearnCss">${TN_V2_LEARN_CSS}</style>${glance}<div class="bbom">${hero}${kpis}${sections}${overlay}</div>`;
}
/* learning-page section for upgrades 1, 2 and 6 (all read from this device's ledger; nothing is guessed) */
function tnV2UpgradesHtml(W, row, muted) {
  const f4 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(4)), pc = (a, b) => (b ? Math.round(100 * a / b) + "%" : "—");
  const BW = tnV2BlendWeights(), names = Object.fromEntries([[String(TN_V2.window), "Game share / rating"]].concat(TN_V2_CANDIDATES.map(([p, nm]) => [p + TN_V2.window, nm])));
  const blend = Object.entries(BW.w).sort((a, b) => b[1] - a[1]).map(([k, w]) => row(tnV2Esc(names[k] || k), Math.round(w * 1000) / 10 + "%")).join("");
  const CB = tnV2Calibration(W.use), cal = TN_V2_MARKETS.map((m) => { const r = CB.report[m.k] || {}; return row(tnV2Esc(TN_V2_LABEL[m.k] || m.k), r.passes ? `IN USE · a ${f4(r.a)}, b ${f4(r.b)} · held-out gain ${f4(r.gain)} ± ${f4(r.se)}` : r.n >= TN_V2.calibMinN ? `not used: held-out gain ${f4(r.gain)} ± ${f4(r.se)} is not above twice its standard error` : `${r.n || 0} of ${TN_V2.calibMinN} settled predictions`); }).join("");
  const D = tnV2UnderdogLean(), decided = D.won + D.lost;
  const dog = row("Handicap picks on the underdog", `${D.dog} of ${D.n} (${pc(D.dog, D.n)})`) + row("Handicap picks settled", `${D.won} won · ${D.lost} lost · ${D.push} push (hit rate ${pc(D.won, decided)})`)
    + row("Underdog picks settled", `${D.dogWon} won · ${D.dogLost} lost (hit rate ${pc(D.dogWon, D.dogWon + D.dogLost)})`)
    + row("Handicap lines priced: model vs bookmaker", `${D.lines} settled lines · model ${f4(D.modelLogLoss)} · book ${f4(D.bookLogLoss)}${D.lines >= 100 ? (D.modelLogLoss < D.bookLogLoss ? " · model ahead" : " · bookmaker ahead") : " · too few to judge (needs 100)"}`);
  return muted(`Blend: every strength model mixed into one scoreline distribution. Weights learned on ${BW.n} settled predictions (they start equal and move to the learned ones as the count grows). The blend prices matches only after it beats the default in the forward test above.`) + blend
    + muted(`Calibration of the model in use (${tnV2Esc(names[W.use] || W.use)}), per market: fitted on the first 70% of its settled predictions, tested on the last 30%. Used only with ${TN_V2.calibMinN}+ predictions and a held-out gain above twice its standard error.`) + cal
    + muted("Underdog check: a handicap pick is on the underdog when it is the side getting games.") + dog;
}
/* the 📋 button on the learning page: the whole page as text, collapsed sections included (basketball bbCopyEntireLearningPage) */
function tnV2LearningPageText() {
  const box = document.createElement("div"); box.innerHTML = tnV2LearningHtml();
  box.querySelectorAll("style,button,.bbom-info-overlay").forEach((e) => e.remove());
  box.querySelectorAll(".row").forEach((r) => { const sp = r.querySelectorAll(":scope > span"); if (sp.length === 2) r.textContent = sp[0].textContent + ": " + sp[1].textContent; });
  const out = []; box.querySelectorAll(".bbg-h,.bbg-t,.bbg-n,.eyebrow,h2,.hero p,.hero .muted,.k,.sec-title,.sec-body > .muted,.row").forEach((e) => { const t = e.textContent.replace(/\s+/g, " ").trim(); if (t) out.push(e.classList.contains("sec-title") ? "\n== " + t + " ==" : t); });
  return "TheBetCeo tennis · Self-Learning Engine · " + TN_V2.build + " · " + new Date().toISOString() + "\n\n" + out.join("\n");
}
function tnV2ExportLedger() {
  try { const blob = new Blob([JSON.stringify({ build: TN_V2.build, exportedAt: new Date().toISOString(), ledger: tnV2LedgerLoad(), report: tnV2LedgerReport() }, null, 1)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "tennis-ledger-" + new Date().toISOString().slice(0, 10) + ".json"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } catch (e) { addIssue("Ledger export failed: " + (e && e.message || e)); }
}
function tnV2LedgerHealth() {
  const L = tnV2LedgerLoad(), now = Date.now();
  return { saved: L.length, settled: L.filter((x) => x.result).length, waiting: L.filter((x) => !x.result && now > x.start + 45 * 60e3).length, window: TN_V2.window, model: (() => { const W = tnV2PickWindow(); return W.use === String(TN_V2.window) ? "game share / rating (last 10)" : W.use; })() };
}

/* ---------------- error page: copy everything / clear (as in the basketball app) ---------------- */
function tnV2CopyErrors(btn) {
  const txt = ["TheBetCeo tennis " + TN_V2.build + " · " + new Date().toISOString(), "", "ISSUES:", ...(g_issues.length ? g_issues : ["(none)"]), "", "ENGINE LOG:", ...g_engineDebugLog.slice(0, 80), "", "FETCH LOG:", ...g_fetchLog.slice(0, 60)].join("\n");
  const done = (ok) => { if (btn) { const t = btn.textContent; btn.textContent = ok ? "✅ COPIED" : "❌ COPY FAILED"; setTimeout(() => { btn.textContent = t; }, 1500); } };
  try { navigator.clipboard.writeText(txt).then(() => done(true), () => done(false)); } catch (_e) { done(false); }
}
function tnV2ClearErrors() { g_issues.length = 0; try { setEngineAlert(false); } catch (_e) {} try { renderEngineErrorPage(); } catch (_e) {} try { closeEngineErrorPage(); } catch (_e) {} }

if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  setTimeout(() => { tnV2ClosingSweep().catch(() => {}); }, 30000);
  setInterval(() => { tnV2ClosingSweep().catch(() => {}); }, 5 * 60000);
}


/* ================= [TN-V2-BACKEND] worker-backed extras ================= */
function tnV2SyncText() {
  const x = window.__tnV2LedgerSync; if (!x) return "Worker sync: not run yet.";
  return "Worker sync " + fmtDT(x.at) + ": " + (x.err ? "error (" + tnV2Esc(x.err) + ")" : `${x.pushed} sent, ${x.results} results and ${x.pulled} new rows received`) + ".";
}
/* Settled-status text under a tracked pick: margins carry a sign, totals say what they count. */
function tnV2ActualText(p) {
  const a = Number(p.actual), k = p.marketKey; if (!Number.isFinite(a)) return "";
  if (k === "sh") return (a > 0 ? "+" : "") + a + " sets (A)";
  if (k === "gh" || k === "fh") return (a > 0 ? "+" : "") + a + " games (A)";
  return a + " games";
}
/* Tracked Picks: All / My picks / Auto (whole-slate run) */
function tnV2SrcFilterHtml(all) { /* basketball BB-AUTO-PICKS-V1 filter bar: rounded pills under the counts */
  const src = window.__tnTrkSrc || "all";
  const b = (k, t) => `<button type="button" data-tn-src="${k}" style="font-size:11px;font-weight:800;padding:3px 10px;border-radius:12px;border:1px solid var(--muted);cursor:pointer;${src === k ? "background:var(--tracker-strong, #333);color:#fff;" : "background:transparent;color:inherit;"}">${t}</button>`;
  return `<div id="bbAutoFilterBar" style="display:flex;gap:6px;margin:6px 0 2px;flex-wrap:wrap;">${b("all", "All")}${b("my", "My picks")}${b("auto", "Auto")}</div>`;
}
if (typeof document !== "undefined") document.addEventListener("click", (e) => { const t = e.target && e.target.closest && e.target.closest("[data-tn-src]"); if (!t) return; window.__tnTrkSrc = t.getAttribute("data-tn-src"); try { renderTracker(); } catch (_e) {} });

/* Prediction ledger sync: rows go to the worker (which settles them 24/7 from stored finals); settled
   results and rows recorded on other devices or by the whole-slate run come back. */
let g_tnV2LedgerSyncBusy = false;
async function tnV2LedgerSync() {
  if (TN_TEST_MODE || g_tnV2LedgerSyncBusy) return { skipped: true }; g_tnV2LedgerSyncBusy = true;
  const out = { pushed: 0, pulled: 0, results: 0, err: "" };
  try {
    const L = tnV2LedgerLoad(); const todo = L.filter((x) => !x.synced).slice(0, 200);
    if (todo.length) {
      const r = await fetch(TN_V2.cbUrl + "/tn/ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: todo }) });
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok) { const sent = new Map(todo.map((x) => [x.eventId, JSON.stringify(x)])); const L2 = tnV2LedgerLoad(); L2.forEach((x) => { if (sent.get(x.eventId) === JSON.stringify(x)) x.synced = true; }); /* only rows unchanged since they were sent: a row re-recorded meanwhile goes in the next sync */ tnV2LedgerSave(L2); out.pushed = todo.length; }
      else out.err = "push: " + (j && (j.error || j.message) || "HTTP " + r.status);
    }
    /* [TN-CF-BUDGET] 45 days once per page load (rows from other devices and the whole-slate run), then the last 8 days */
    const since = Date.now() - (window.__tnV2LedgerFull ? 8 : 45) * 864e5;
    const r2 = await fetch(TN_V2.cbUrl + "/tn/ledger?since=" + since, { cache: "no-store" }); const j2 = await r2.json().catch(() => null);
    if (j2 && j2.ok && Array.isArray(j2.rows)) {
      const L3 = tnV2LedgerLoad(); const byId = new Map(L3.map((x) => [x.eventId, x])); let changed = false;
      j2.rows.forEach((w) => { if (!w || !w.eventId) return; const mine = byId.get(w.eventId);
        if (!mine) { L3.push(Object.assign({}, w, { synced: true })); out.pulled++; changed = true; }
        else if (!mine.result && w.result) { mine.result = w.result; out.results++; changed = true; } });
      const got = new Set(j2.rows.map((w) => w && w.eventId)); /* a synced row the worker does not hold (worker/store.js first write) is sent again */
      L3.forEach((x) => { if (x.synced && Number(x.start) >= since && Number(x.start) < Date.now() + 7 * 864e5 && !got.has(x.eventId)) { x.synced = false; changed = true; } });
      if (changed) { L3.sort((a, b) => a.start - b.start); tnV2LedgerSave(L3); }
      window.__tnV2LedgerFull = true;
    } else if (!out.err) out.err = "pull: " + (j2 && (j2.error || j2.message) || "HTTP " + r2.status);
  } catch (e) { out.err = String(e && e.message || e); }
  finally { g_tnV2LedgerSyncBusy = false; }
  window.__tnV2LedgerSync = Object.assign({ at: Date.now() }, out);
  return out;
}

/* PIN lock: ENGINE-LOCK-V3 (tools/engine-lock.client.js, inlined at the top of index.html): the basketball lock, checked by
   the worker, which refuses its data without the token. The token rides on every worker request as lk=. */
if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  setTimeout(() => { tnV2LedgerSync().catch(() => {}); }, 25000);
  setInterval(() => { tnV2LedgerSync().catch(() => {}); }, 10 * 60000);
  /* home-screen app: the service worker only caches the page shell; worker API calls always go to the network */
  if ("serviceWorker" in navigator && /^https:/.test(location.protocol)) { try { navigator.serviceWorker.register("sw-app.js?v=20261219a").catch(() => {}); } catch (_e) {} }
}
