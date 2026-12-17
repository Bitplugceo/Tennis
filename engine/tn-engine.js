/* TN-ENGINE v2 — tennis match model, one exact scoreline distribution for every market.
   Source of truth for the model. tools/build.js copies this file (and engine/tn-app-v2.js) into
   index.html between the TN-V2 markers; `node tools/build.js --check` confirms the copy is current.

   Layers
     1. Scoring:  point -> game -> tiebreak -> set -> match. Exact dynamic programming over every
                  reachable score, with the service order carried across sets (a tiebreak counts
                  as one game for the rotation) and every supported format.
     2. Markets:  all 10 markets are read from the same final-scoreline distribution.
     3. Strength: point probabilities from a hold-logit gap (game share, rating or Elo routes),
                  Elo engine, serve/return model, form/fatigue/H2H/layoff/age features and a
                  symmetric logistic blender. Every constant is a starting value to be tuned. */
(function (root) {
  "use strict";
  const VERSION = "tn-model-v2.0.0";

  /* ------------------------------------------------------------------ helpers */
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const logit = (p) => Math.log(p / (1 - p));
  const sigm = (x) => 1 / (1 + Math.exp(-x));
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  function bisect(f, lo, hi, iters) { /* f increasing; returns x with f(x)=0 */
    let a = lo, b = hi;
    for (let i = 0; i < (iters || 80); i++) { const m = (a + b) / 2; if (f(m) < 0) a = m; else b = m; }
    return (a + b) / 2;
  }

  /* ------------------------------------------------------------------ 1. scoring */
  /* Match formats. setType: "tb7" = tiebreak to 7 at 6-6, "tb10" = tiebreak to 10 at 6-6,
     "adv" = advantage set (no tiebreak), "mtb10" = the deciding set is replaced by a match
     tiebreak to 10. mtbGames: how a match tiebreak counts in game totals ("one" = 1 game to the
     winner, the convention the existing tracker and most books use; "none" = 0 games). */
  const FORMATS = {
    "bo3-tb7":    { bestOf: 3, setType: "tb7", finalSet: "tb7",   noAd: false, label: "Best of 3, tiebreak in every set" },
    "bo3-tb10":   { bestOf: 3, setType: "tb7", finalSet: "tb10",  noAd: false, label: "Best of 3, 10-point tiebreak at 6-6 in the final set" },
    "bo3-mtb":    { bestOf: 3, setType: "tb7", finalSet: "mtb10", noAd: false, label: "Best of 3, match tiebreak to 10 instead of a third set" },
    "bo3-adv":    { bestOf: 3, setType: "tb7", finalSet: "adv",   noAd: false, label: "Best of 3, advantage final set" },
    "bo5-tb7":    { bestOf: 5, setType: "tb7", finalSet: "tb7",   noAd: false, label: "Best of 5, tiebreak in every set" },
    "bo5-tb10":   { bestOf: 5, setType: "tb7", finalSet: "tb10",  noAd: false, label: "Best of 5, 10-point tiebreak at 6-6 in the final set" },
    "bo5-adv":    { bestOf: 5, setType: "tb7", finalSet: "adv",   noAd: false, label: "Best of 5, advantage final set" },
  };
  function getFormat(f) {
    if (!f) return Object.assign({ key: "bo3-tb7", mtbGames: "one" }, FORMATS["bo3-tb7"]);
    if (typeof f === "string") { if (!FORMATS[f]) throw new Error("Unknown match format " + f); return Object.assign({ key: f, mtbGames: "one" }, FORMATS[f]); }
    const key = f.key || ("bo" + f.bestOf + "-" + (f.finalSet === "mtb10" ? "mtb" : f.finalSet === "adv" ? "adv" : f.finalSet === "tb10" ? "tb10" : "tb7"));
    return Object.assign({ key, setType: "tb7", finalSet: "tb7", noAd: false, mtbGames: "one", bestOf: 3 }, f);
  }

  /* P(server holds) given p = P(server wins a point on serve). Closed form, checked against recursion. */
  function holdProb(p, noAd) {
    if (p <= 0) return 0; if (p >= 1) return 1;
    const q = 1 - p;
    const toDeuce = 20 * p * p * p * q * q * q;
    const fromDeuce = noAd ? p : (p * p) / (p * p + q * q);
    return p ** 4 * (1 + 4 * q + 10 * q * q) + toDeuce * fromDeuce;
  }
  /* P(server holds) from a point score inside the game (i = server points, j = receiver points). */
  function holdFrom(i, j, p, noAd) {
    const q = 1 - p, memo = new Map();
    const f = (a, b) => {
      if (a >= 4 && a - b >= 2) return 1; if (b >= 4 && b - a >= 2) return 0;
      if (noAd && a === 3 && b === 3) return p;
      if (!noAd && a >= 3 && b >= 3) { if (a === b) return (p * p) / (p * p + q * q); return a > b ? p + q * (p * p) / (p * p + q * q) : p * (p * p) / (p * p + q * q); }
      if (noAd && (a === 4 || b === 4)) return a > b ? 1 : 0;
      const k = a * 16 + b; if (memo.has(k)) return memo.get(k);
      const v = p * f(a + 1, b) + q * f(a, b + 1); memo.set(k, v); return v;
    };
    return f(i, j);
  }
  /* Inverse of holdProb: the point probability that gives hold probability h. */
  function pointFromHold(h, noAd) {
    if (!(h > 0 && h < 1)) throw new Error("hold probability must be strictly between 0 and 1");
    return bisect((p) => holdProb(p, noAd) - h, 1e-6, 1 - 1e-6, 70);
  }
  /* Server of point n (0-based) in a tiebreak: first server serves point 0, then each player serves two. */
  function tbServerIsFirst(n) { return Math.floor((n + 1) / 2) % 2 === 0; }
  /* P(A wins a tiebreak to `target` from (a, b)), pA = A wins a point on A's serve, pB = B wins a point on B's serve. */
  function tiebreakProb(pA, pB, aServesFirst, target, a0, b0) {
    const T = target || 7, memo = new Map();
    const f = (a, b) => {
      if (a >= T && a - b >= 2) return 1; if (b >= T && b - a >= 2) return 0;
      if (a === b && a >= T - 1) { /* each pair of points from here has one serve each */
        const w = pA * (1 - pB), l = (1 - pA) * pB; return w + l > 0 ? w / (w + l) : 0.5;
      }
      const k = a * 64 + b; if (memo.has(k)) return memo.get(k);
      const firstServes = tbServerIsFirst(a + b);
      const aServes = firstServes === aServesFirst;
      const pw = aServes ? pA : 1 - pB;
      const v = pw * f(a + 1, b) + (1 - pw) * f(a, b + 1); memo.set(k, v); return v;
    };
    return f(a0 || 0, b0 || 0);
  }

  /* Distribution of one set's final score.
     Returns [{a, b, tb, mtb, aNext, p}] where aNext = A serves the first game of the next set.
     A tiebreak counts as one game for the service rotation, so the player who served first in it
     receives first in the next set. `lost` reports probability mass truncated in advantage sets. */
  const SET_CAP = 160; /* advantage sets: stop after 160 games a side; the (vanishing) remaining mass is reported as `lost` */
  function setOutcomes(pA, pB, aServesFirst, type, noAd) {
    if (type === "mtb10") {
      const w = tiebreakProb(pA, pB, aServesFirst, 10);
      return { list: [{ a: 1, b: 0, tb: false, mtb: true, aNext: !aServesFirst, p: w }, { a: 0, b: 1, tb: false, mtb: true, aNext: !aServesFirst, p: 1 - w }], lost: 0 };
    }
    const hA = holdProb(pA, noAd), hB = holdProb(pB, noAd);
    const out = []; let lost = 0;
    let cur = new Map([[0, 1]]);
    for (let g = 0; cur.size; g++) {
      const aServes = (g % 2 === 0) === aServesFirst;
      const pw = aServes ? hA : 1 - hB;
      const nxt = new Map();
      const nextServerA = ((g + 1) % 2 === 0) === aServesFirst;
      const put = (a, b, pr) => {
        if (pr <= 0) return;
        if (a >= 6 && a - b >= 2) { out.push({ a, b, tb: false, mtb: false, aNext: nextServerA, p: pr }); return; }
        if (b >= 6 && b - a >= 2) { out.push({ a, b, tb: false, mtb: false, aNext: nextServerA, p: pr }); return; }
        if (a === 6 && b === 6 && (type === "tb7" || type === "tb10")) {
          const tbFirstA = nextServerA; /* the next server in rotation serves first in the tiebreak */
          const w = tiebreakProb(pA, pB, tbFirstA, type === "tb10" ? 10 : 7);
          out.push({ a: 7, b: 6, tb: true, mtb: false, aNext: !tbFirstA, p: pr * w });
          out.push({ a: 6, b: 7, tb: true, mtb: false, aNext: !tbFirstA, p: pr * (1 - w) });
          return;
        }
        if (a > SET_CAP || b > SET_CAP) { lost += pr; return; }
        const k = a * 256 + b; nxt.set(k, (nxt.get(k) || 0) + pr); /* 256 > SET_CAP + 1, so no two scores share a key */
      };
      cur.forEach((pr, k) => { const a = Math.floor(k / 256), b = k % 256; put(a + 1, b, pr * pw); put(a, b + 1, pr * (1 - pw)); });
      cur = nxt;
    }
    return { list: out, lost };
  }

  /* Exact final-scoreline distribution of a match.
     aServesFirst: true / false, or null when unknown (then both are weighted 50/50).
     Returns { final: Map("sA,sB,gA,gB" -> p), first: Map("a,b,tb" -> p), lost, fmt }. */
  function matchDistribution(pA, pB, fmtIn, aServesFirst) {
    const fmt = getFormat(fmtIn);
    if (!(pA > 0 && pA < 1 && pB > 0 && pB < 1)) throw new Error("point probabilities must be strictly between 0 and 1 (got " + pA + ", " + pB + ")");
    const need = (fmt.bestOf + 1) / 2;
    const starts = aServesFirst === true ? [[true, 1]] : aServesFirst === false ? [[false, 1]] : [[true, 0.5], [false, 0.5]];
    const setCache = new Map();
    const setDist = (aFirst, type) => { const k = (aFirst ? 1 : 0) + type; if (!setCache.has(k)) setCache.set(k, setOutcomes(pA, pB, aFirst, type, fmt.noAd)); return setCache.get(k); };
    const final = new Map(), first = new Map(); let lost = 0;
    const add = (m, k, p) => m.set(k, (m.get(k) || 0) + p);
    starts.forEach(([aFirst, w0]) => {
      /* state: sA, sB, aNext, gA, gB */
      let states = new Map([["0,0," + (aFirst ? 1 : 0) + ",0,0", w0]]);
      for (let s = 0; s < fmt.bestOf && states.size; s++) {
        const nxt = new Map();
        states.forEach((pr, key) => {
          const [sA, sB, an, gA, gB] = key.split(",").map(Number);
          const deciding = sA === need - 1 && sB === need - 1;
          const type = deciding ? fmt.finalSet : fmt.setType;
          const sd = setDist(an === 1, type); lost += pr * sd.lost;
          sd.list.forEach((o) => {
            const p = pr * o.p; if (p <= 0) return;
            if (s === 0) add(first, o.a + "," + o.b + "," + (o.tb ? 1 : 0), p);
            const aWon = o.a > o.b;
            const nA = sA + (aWon ? 1 : 0), nB = sB + (aWon ? 0 : 1);
            let ga = gA, gb = gB;
            if (o.mtb) { if (fmt.mtbGames === "one") { if (aWon) ga++; else gb++; } }
            else { ga += o.a; gb += o.b; }
            const k2 = nA + "," + nB + "," + (o.aNext ? 1 : 0) + "," + ga + "," + gb;
            if (nA === need || nB === need) add(final, nA + "," + nB + "," + ga + "," + gb, p);
            else add(nxt, k2, p);
          });
        });
        states = nxt;
      }
    });
    return { final, first, lost, fmt };
  }

  /* Weighted mixture of several distributions (e.g. strength uncertainty). */
  function mixDistributions(parts) {
    const final = new Map(), first = new Map(); let lost = 0, fmt = null;
    parts.forEach(({ d, w }) => {
      fmt = fmt || d.fmt; lost += w * d.lost;
      d.final.forEach((p, k) => final.set(k, (final.get(k) || 0) + w * p));
      d.first.forEach((p, k) => first.set(k, (first.get(k) || 0) + w * p));
    });
    return { final, first, lost, fmt };
  }

  /* Seeded Monte Carlo simulator, used to cross-check the exact distribution. */
  function rng32(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function simulateMatch(pA, pB, fmtIn, aServesFirst, rnd) {
    const fmt = getFormat(fmtIn), need = (fmt.bestOf + 1) / 2;
    let aServe = aServesFirst === null || aServesFirst === undefined ? rnd() < 0.5 : aServesFirst;
    const sets = []; let sA = 0, sB = 0;
    const playGame = (aSrv) => { const p = aSrv ? pA : pB; let i = 0, j = 0; for (;;) { if (rnd() < p) i++; else j++; if (fmt.noAd && i === 4 && j <= 3) return aSrv; if (fmt.noAd && j === 4 && i <= 3) return !aSrv; if (i >= 4 && i - j >= 2) return aSrv; if (j >= 4 && j - i >= 2) return !aSrv; } };
    const playTB = (aFirst, T) => { let a = 0, b = 0, n = 0; for (;;) { const aSrv = tbServerIsFirst(n) === aFirst; const pw = aSrv ? pA : 1 - pB; if (rnd() < pw) a++; else b++; n++; if (a >= T && a - b >= 2) return true; if (b >= T && b - a >= 2) return false; } };
    while (sA < need && sB < need) {
      const type = sA === need - 1 && sB === need - 1 ? fmt.finalSet : fmt.setType;
      if (type === "mtb10") { const w = playTB(aServe, 10); sets.push([w ? 1 : 0, w ? 0 : 1, "mtb"]); aServe = !aServe; if (w) sA++; else sB++; continue; }
      let a = 0, b = 0, tb = false;
      for (;;) {
        if (a === 6 && b === 6 && (type === "tb7" || type === "tb10")) { const w = playTB(aServe, type === "tb10" ? 10 : 7); if (w) a++; else b++; tb = true; aServe = !aServe; break; }
        const aWonGame = playGame(aServe); if (aWonGame) a++; else b++; aServe = !aServe;
        if ((a >= 6 && a - b >= 2) || (b >= 6 && b - a >= 2)) break;
      }
      sets.push([a, b, tb ? "tb" : ""]); if (a > b) sA++; else sB++;
    }
    return sets;
  }
  /* Convert a list of set scores into the same summary the markets use. */
  function summarizeSets(sets, mtbGames) {
    let sA = 0, sB = 0, gA = 0, gB = 0;
    sets.forEach((s) => { const aWon = s[0] > s[1]; if (aWon) sA++; else sB++;
      if (s[2] === "mtb") { if ((mtbGames || "one") === "one") { if (aWon) gA++; else gB++; } } else { gA += s[0]; gB += s[1]; } });
    const f = sets[0] || [0, 0];
    return { sA, sB, gA, gB, first: { a: f[2] === "mtb" ? (f[0] > f[1] ? 1 : 0) : f[0], b: f[2] === "mtb" ? (f[1] > f[0] ? 1 : 0) : f[1] } };
  }

  /* ------------------------------------------------------------------ 2. markets */
  const MARKETS = [
    { key: "mw", label: "Match winner",              kind: "winner" },
    { key: "tg", label: "Total match games",         kind: "total",    of: "T" },
    { key: "gh", label: "Match game handicap",       kind: "handicap", of: "M" },
    { key: "pa", label: "Player A total games",      kind: "total",    of: "A" },
    { key: "pb", label: "Player B total games",      kind: "total",    of: "B" },
    { key: "sh", label: "Set handicap",              kind: "handicap", of: "SM" },
    { key: "ts", label: "Total sets",                kind: "total",    of: "S" },
    { key: "fw", label: "First set winner",          kind: "winner1" },
    { key: "ft", label: "First set total games",     kind: "total",    of: "FT" },
    { key: "fh", label: "First set game handicap",   kind: "handicap", of: "FM" },
  ];
  /* Marginal distributions (Map value -> probability) read from ONE scoreline distribution. */
  function marginals(dist) {
    const M = { T: new Map(), A: new Map(), B: new Map(), M: new Map(), S: new Map(), SM: new Map(), FT: new Map(), FM: new Map(), win: 0, win1: 0, total: 0, total1: 0 };
    const add = (m, k, p) => m.set(k, (m.get(k) || 0) + p);
    dist.final.forEach((p, key) => {
      const [sA, sB, gA, gB] = key.split(",").map(Number);
      add(M.T, gA + gB, p); add(M.A, gA, p); add(M.B, gB, p); add(M.M, gA - gB, p);
      add(M.S, sA + sB, p); add(M.SM, sA - sB, p); if (sA > sB) M.win += p; M.total += p;
    });
    dist.first.forEach((p, key) => {
      const [a, b] = key.split(",").map(Number);
      add(M.FT, a + b, p); add(M.FM, a - b, p); if (a > b) M.win1 += p; M.total1 += p;
    });
    return M;
  }
  const meanOf = (m) => { let s = 0, w = 0; m.forEach((p, v) => { s += v * p; w += p; }); return w ? s / w : NaN; };
  const sdOf = (m) => { const mu = meanOf(m); let s = 0, w = 0; m.forEach((p, v) => { s += (v - mu) ** 2 * p; w += p; }); return w ? Math.sqrt(s / w) : NaN; };
  function medianOf(m) { const arr = [...m.entries()].sort((a, b) => a[0] - b[0]); let c = 0; const tot = arr.reduce((s, x) => s + x[1], 0); for (const [v, p] of arr) { c += p; if (c >= tot / 2) return v; } return NaN; }
  /* Over / under / push for line L on a discrete distribution. */
  function ouProbs(m, L) { let over = 0, under = 0, push = 0; m.forEach((p, v) => { if (Math.abs(v - L) < 1e-9) push += p; else if (v > L) over += p; else under += p; }); return { over, under, push }; }
  /* Handicap from Player A's side: A gets `h` added to their margin (h = -3.5 means A gives 3.5).
     A covers if margin + h > 0; push if = 0; B (who gets -h) covers if margin + h < 0. */
  function hcpProbs(m, hA) { let a = 0, b = 0, push = 0; m.forEach((p, v) => { const x = v + hA; if (Math.abs(x) < 1e-9) push += p; else if (x > 0) a += p; else b += p; }); return { a, b, push }; }

  /* Two-sided price helpers. All odds are decimal. */
  function validOdds(o) { return isNum(o) && o > 1.0 && o < 1000; }
  function noVig(o1, o2) { if (!validOdds(o1) || !validOdds(o2)) return null; const i1 = 1 / o1, i2 = 1 / o2; return { p1: i1 / (i1 + i2), p2: i2 / (i1 + i2), overround: i1 + i2 - 1 }; }

  /* Evaluate one market. `line` = bookmaker line (null when missing; winner markets have none),
     `odds` = { s1, s2 } decimal prices for side 1 (A / Over) and side 2 (B / Under), each null when missing.
     The model projection and probabilities are always produced; an edge only when both prices are valid. */
  function evaluateMarket(key, M, line, odds) {
    const def = MARKETS.find((x) => x.key === key); if (!def) throw new Error("unknown market " + key);
    const res = { key, label: def.label, kind: def.kind, line: isNum(line) ? line : null, sides: null, projection: null, fairLine: null, sd: null, notes: [] };
    let pr = null;
    if (def.kind === "winner") { res.projection = M.win; pr = { s1: M.win, s2: 1 - M.win, push: 0 }; res.sides = ["Player A", "Player B"]; }
    else if (def.kind === "winner1") { res.projection = M.win1; pr = { s1: M.win1, s2: 1 - M.win1, push: 0 }; res.sides = ["Player A", "Player B"]; }
    else {
      const m = M[def.of]; res.projection = meanOf(m); res.fairLine = medianOf(m); res.sd = sdOf(m);
      res.sides = def.kind === "total" ? ["Over", "Under"] : ["Player A", "Player B"];
      if (isNum(line)) {
        if (def.kind === "total") { const x = ouProbs(m, line); pr = { s1: x.over, s2: x.under, push: x.push }; }
        else { const x = hcpProbs(m, line); pr = { s1: x.a, s2: x.b, push: x.push }; }
      } else res.notes.push("No bookmaker line: projection only, no market probability or edge.");
    }
    res.model = pr; /* unconditional probabilities: s1 + s2 + push = 1 */
    if (pr) {
      const nv = 1 - pr.push;
      res.modelNoPush = nv > 0 ? { s1: pr.s1 / nv, s2: pr.s2 / nv } : null;
    }
    const o1 = odds && odds.s1, o2 = odds && odds.s2;
    res.odds = { s1: validOdds(o1) ? o1 : null, s2: validOdds(o2) ? o2 : null };
    const fair = noVig(o1, o2); res.book = fair;
    if (!pr) { res.edge = null; return res; }
    if (!fair) { res.edge = null; res.notes.push(validOdds(o1) || validOdds(o2) ? "Only one side priced: no fair probability, no edge." : "No prices: no fair probability, no edge."); return res; }
    /* A two-sided book on a line that can push prices the no-push outcome; compare like with like. */
    const mp = res.modelNoPush;
    const side = (s, p, o, fp) => ({ side: s, pModel: p, pFair: fp, diff: p - fp, ev: (p * (1 - pr.push)) * (o - 1) - ((1 - p) * (1 - pr.push)), odds: o });
    const e1 = side(res.sides[0], mp.s1, o1, fair.p1), e2 = side(res.sides[1], mp.s2, o2, fair.p2);
    res.edge = { s1: e1, s2: e2, best: e1.ev >= e2.ev ? e1 : e2 };
    return res;
  }
  /* Grade one settled market against a final score. Returns "win" | "loss" | "push". */
  function gradeMarket(key, side, line, sets, mtbGames) {
    const s = summarizeSets(sets, mtbGames);
    const val = { mw: s.sA - s.sB, tg: s.gA + s.gB, gh: s.gA - s.gB, pa: s.gA, pb: s.gB, sh: s.sA - s.sB, ts: s.sA + s.sB, fw: s.first.a - s.first.b, ft: s.first.a + s.first.b, fh: s.first.a - s.first.b }[key];
    if (!isNum(val)) throw new Error("unknown market " + key);
    if (key === "mw" || key === "fw") return (val > 0) === (side === "A") ? "win" : "loss";
    if (key === "tg" || key === "pa" || key === "pb" || key === "ts" || key === "ft") { if (Math.abs(val - line) < 1e-9) return "push"; return (val > line) === (side === "OVER") ? "win" : "loss"; }
    /* handicaps: `line` is Player A's handicap */
    const x = val + line; if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (side === "A") ? "win" : "loss";
  }

  /* ------------------------------------------------------------------ 3. strength */
  /* Hold-logit route: logit(hold A) = c + d, logit(hold B) = c - d (c = category centre, d = strength gap). */
  function pointsFromGap(c, d, noAd) { return { pA: pointFromHold(sigm(c + d), noAd), pB: pointFromHold(sigm(c - d), noAd) }; }
  /* 9-point Gauss-Hermite rule for a standard normal (probabilists' nodes, weights summing to 1): the mixture has exactly
     the spread asked for. The earlier equally spaced nodes stopped at +-2 and gave only 0.926 of it (audit 17 Dec 2026). */
  const QZ = [-4.512746, -3.205429, -2.076848, -1.023256, 0, 1.023256, 2.076848, 3.205429, 4.512746];
  const QW = [2.23458e-5, 0.00278914, 0.0499164, 0.244098, 0.406349, 0.244098, 0.0499164, 0.00278914, 2.23458e-5];
  /* Distribution for a strength gap d with residual uncertainty sigR (both in hold-logit units). */
  function gapDistribution(c, d, sigR, fmtIn, aServesFirst) {
    const fmt = getFormat(fmtIn);
    if (!(sigR > 0)) { const pp = pointsFromGap(c, d, fmt.noAd); return matchDistribution(pp.pA, pp.pB, fmt, aServesFirst); }
    return mixDistributions(QZ.map((z, i) => { const pp = pointsFromGap(c, d + z * sigR, fmt.noAd); return { d: matchDistribution(pp.pA, pp.pB, fmt, aServesFirst), w: QW[i] }; }));
  }
  function matchWinFromGap(c, d, sigR, fmtIn) { let w = 0; marginalsWin(gapDistribution(c, d, sigR, fmtIn, null)); function marginalsWin(D) { D.final.forEach((p, k) => { const [a, b] = k.split(",").map(Number); if (a > b) w += p; }); } return w; }
  /* The gap d that reproduces a target match-win probability (Elo / blended route). */
  function gapForMatchWin(c, target, sigR, fmtIn) {
    if (!(target > 0 && target < 1)) throw new Error("target probability must be strictly between 0 and 1");
    return bisect((d) => matchWinFromGap(c, d, sigR, fmtIn) - target, -4, 4, 40);
  }

  /* Game-share log-odds <-> hold-logit gap. Ratings, game share and H2H are measured as log(games won / games lost);
     the scoring model's gap d is in hold-logit units. They are not the same unit (one unit of d moves the game-share
     log-odds by about 4 h (1 - h)), so the conversion is solved exactly on the engine itself (audit 17 Dec 2026). */
  function shareLogitFromGap(c, d, fmtIn) { const M = marginals(gapDistribution(c, d, 0, fmtIn || "bo3-tb7", null)); return Math.log(meanOf(M.A) / meanOf(M.B)); }
  const SHARE_GAP = new Map();
  function gapForShareLogit(c, x, fmtIn) {
    if (!isNum(c) || !isNum(x)) throw new Error("gapForShareLogit needs numbers");
    const f = getFormat(fmtIn || "bo3-tb7").key, k = c.toFixed(3) + "|" + x.toFixed(4) + "|" + f;
    if (!SHARE_GAP.has(k)) { if (SHARE_GAP.size > 4000) SHARE_GAP.clear(); SHARE_GAP.set(k, bisect((d) => shareLogitFromGap(c, d, f) - x, -4, 4, 34)); }
    return SHARE_GAP.get(k);
  }
  /* d(share log-odds) / d(gap) at d: converts a standard error from share units into gap units */
  function shareSlope(c, d, fmtIn) { return (shareLogitFromGap(c, d + 0.05, fmtIn) - shareLogitFromGap(c, d - 0.05, fmtIn)) / 0.1; }

  /* Elo, one pool per gender. Constants are starting values (tune by backtest). */
  const ELO_DEFAULTS = { kNum: 250, kOff: 5, kPow: 0.4, slamWeight: 1.1, retiredWeight: 0.5, debut: { main: 1500, challenger: 1350, itf: 1200, other: 1350 }, surfaceBlend: 0.5, layoffDays: 90, layoffK: 1.5, layoffMatches: 20 };
  function eloExpected(rA, rB) { return 1 / (1 + Math.pow(10, (rB - rA) / 400)); }
  function eloK(n, cfg) { const c = cfg || ELO_DEFAULTS; return c.kNum / Math.pow(n + c.kOff, c.kPow); }
  function createEloPool(cfgIn) {
    const cfg = Object.assign({}, ELO_DEFAULTS, cfgIn || {}); const players = new Map(); let lastT = -Infinity;
    const get = (id, level, t) => { if (!players.has(id)) { const r0 = cfg.debut[level] || cfg.debut.other; players.set(id, { id, r: r0, n: 0, surf: { hard: r0, clay: r0, grass: r0 }, ns: { hard: 0, clay: 0, grass: 0 }, last: t, boost: 0 }); } return players.get(id); };
    const blended = (pl, surface) => (cfg.surfaceBlend > 0 && pl.surf[surface] !== undefined ? cfg.surfaceBlend * pl.surf[surface] + (1 - cfg.surfaceBlend) * pl.r : pl.r);
    return {
      cfg, players,
      /* Rating the pool holds NOW for a player (before any match not yet processed). */
      rating(id, surface) { const pl = players.get(id); return pl ? { r: blended(pl, surface), overall: pl.r, surface: pl.surf[surface], n: pl.n, ns: pl.ns[surface] || 0, last: pl.last } : null; },
      predict(idA, idB, surface) { const a = this.rating(idA, surface), b = this.rating(idB, surface); if (!a || !b) return null; return { p: eloExpected(a.r, b.r), a, b }; },
      /* m = { t, a, b, winner: "a"|"b", surface, level, slam, retired, walkover }. Must be fed in date order.
         Returns the PRE-match prediction so it can be logged without leakage. */
      update(m) {
        if (!(m.t >= lastT)) throw new Error("Elo updates must be chronological (got " + m.t + " after " + lastT + ")");
        lastT = m.t; if (m.walkover) return null;
        const A = get(m.a, m.level, m.t), B = get(m.b, m.level, m.t);
        [A, B].forEach((pl) => { if (pl.n > 0 && (m.t - pl.last) / 864e5 > cfg.layoffDays) pl.boost = cfg.layoffMatches; });
        const sf = m.surface in A.surf ? m.surface : null;
        const pre = { p: eloExpected(blended(A, sf), blended(B, sf)), rA: blended(A, sf), rB: blended(B, sf), nA: A.n, nB: B.n };
        const sA = m.winner === "a" ? 1 : 0, w = (m.slam ? cfg.slamWeight : 1) * (m.retired ? cfg.retiredWeight : 1);
        const step = (pl, opp, s, useSurf) => {
          const n = useSurf ? pl.ns[sf] : pl.n, r = useSurf ? pl.surf[sf] : pl.r, ro = useSurf ? opp.surf[sf] : opp.r;
          return eloK(n) * (pl.boost > 0 ? cfg.layoffK : 1) * w * (s - eloExpected(r, ro));
        };
        const dA = step(A, B, sA, false), dB = step(B, A, 1 - sA, false);
        let dAs = 0, dBs = 0; if (sf) { dAs = step(A, B, sA, true); dBs = step(B, A, 1 - sA, true); }
        A.r += dA; B.r += dB; if (sf) { A.surf[sf] += dAs; B.surf[sf] += dBs; A.ns[sf]++; B.ns[sf]++; }
        [A, B].forEach((pl) => { pl.n++; pl.last = m.t; if (pl.boost > 0) pl.boost--; });
        return pre;
      },
    };
  }

  /* Serve / return. rates are shrunk to a baseline: (won + k * avg) / (played + k).
     p_A = base + (serve_A - avgServe) - (return_B - avgReturn), avgReturn = 1 - avgServe.
     Inputs are point COUNTS (time-weighted allowed), never percentages; a missing count returns null. */
  function shrinkRate(won, played, avg, k) { if (!isNum(won) || !isNum(played) || played < 0 || won < 0 || won > played + 1e-9) return null; return (won + k * avg) / (played + k); }
  function serveReturnPoints(A, B, base, k) {
    const kk = isNum(k) ? k : 300;
    const sA = A && shrinkRate(A.serveWon, A.servePlayed, base, kk), rA = A && shrinkRate(A.returnWon, A.returnPlayed, 1 - base, kk);
    const sB = B && shrinkRate(B.serveWon, B.servePlayed, base, kk), rB = B && shrinkRate(B.returnWon, B.returnPlayed, 1 - base, kk);
    if ([sA, rA, sB, rB].some((x) => x === null || x === undefined)) return null;
    const pA = base + (sA - base) - (rB - (1 - base)), pB = base + (sB - base) - (rA - (1 - base));
    const issues = []; if (!(pA > 0.2 && pA < 0.97)) issues.push("pA out of range " + pA.toFixed(3)); if (!(pB > 0.2 && pB < 0.97)) issues.push("pB out of range " + pB.toFixed(3));
    return { pA: clamp(pA, 0.2, 0.97), pB: clamp(pB, 0.2, 0.97), issues, rates: { sA, rA, sB, rB } };
  }

  /* Features: each returns a number for one player; the model uses A minus B. Missing input -> null, never 0. */
  const FEATURES = {
    /* form: sum(w (S - E)) / (sum(w) + 5), w = 0.5^(days / halfLife); rows need S (1/0) and E (pre-match expectation) */
    form(rows, now, halfLife) { const hl = halfLife || 90; let sw = 0, s = 0, n = 0; (rows || []).forEach((r) => { if (!isNum(r.E) || !isNum(r.S) || !isNum(r.t)) return; const w = Math.pow(0.5, (now - r.t) / 864e5 / hl); sw += w; s += w * (r.S - r.E); n++; }); return n ? s / (sw + 5) : null; },
    fatigue(rows, now) { let m = 0, known = 0; (rows || []).forEach((r) => { if (r.t < now && now - r.t <= 7 * 864e5) { if (isNum(r.minutes)) { m += r.minutes; known++; } else known = -Infinity; } }); return known < 0 ? null : m; },
    h2h(meetings) { if (!meetings) return null; let s = 0, n = 0; meetings.forEach((r) => { if (isNum(r.S) && isNum(r.E)) { s += r.S - r.E; n++; } }); return s / (n + 5); },
    layoff(lastT, now) { return isNum(lastT) && now >= lastT ? Math.log(1 + (now - lastT) / 864e5) : null; },
    age(birthT, now) { return isNum(birthT) ? Math.abs((now - birthT) / (365.25 * 864e5) - 26) : null; },
  };

  /* Symmetric logistic blender: z = sum b_i x_i with NO intercept, x_i = (feature A - feature B) or logit(P).
     Swapping players negates every x_i, so P becomes exactly 1 - P. */
  function blendPredict(coef, x) { let z = 0, used = 0; Object.keys(coef).forEach((k) => { if (isNum(x[k])) { z += coef[k] * x[k]; used++; } }); return used ? sigm(z) : null; }
  function fitLogistic(rows, keys, l2, iters) { /* rows: [{x:{}, y:0|1}] ; Newton-free gradient descent, L2 regularised */
    const lam = isNum(l2) ? l2 : 1, b = {}; keys.forEach((k) => (b[k] = keys.length === 1 ? 1 : 0));
    const X = rows.filter((r) => keys.every((k) => isNum(r.x[k])));
    if (!X.length) return { coef: b, n: 0 };
    for (let it = 0; it < (iters || 400); it++) {
      const g = {}; keys.forEach((k) => (g[k] = lam * b[k]));
      X.forEach((r) => { const p = sigm(keys.reduce((s, k) => s + b[k] * r.x[k], 0)); keys.forEach((k) => (g[k] += (p - r.y) * r.x[k])); });
      keys.forEach((k) => (b[k] -= (0.5 / X.length) * g[k]));
    }
    return { coef: b, n: X.length };
  }
  /* Scores for evaluation */
  const metrics = {
    logLoss(ps, ys) { let s = 0; ps.forEach((p, i) => { const q = clamp(p, 1e-9, 1 - 1e-9); s += ys[i] ? -Math.log(q) : -Math.log(1 - q); }); return s / ps.length; },
    brier(ps, ys) { let s = 0; ps.forEach((p, i) => { s += (p - ys[i]) ** 2; }); return s / ps.length; },
    calibration(ps, ys, bins) { const B = bins || 10, out = []; for (let i = 0; i < B; i++) out.push({ lo: i / B, hi: (i + 1) / B, n: 0, pred: 0, obs: 0 }); ps.forEach((p, i) => { const k = Math.min(B - 1, Math.floor(p * B)); out[k].n++; out[k].pred += p; out[k].obs += ys[i]; }); return out.map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, pred: b.n ? b.pred / b.n : null, obs: b.n ? b.obs / b.n : null })); },
  };

  /* Calibrate the category centre c and spread sig so the model reproduces the category's real
     average total games and deciding-set rate (best of 3). Grid then refine; returns the fit error. */
  function calibrateCategory(avgTotal, p3, fmtIn) {
    const fmt = getFormat(fmtIn || "bo3-tb7");
    const stats = (c, s) => { const D = gapDistribution(c, 0, s, fmt, null), M = marginals(D); return { eT: meanOf(M.T), p3: M.S.get(3) || 0 }; };
    const err = (c, s) => { const q = stats(c, s); return ((q.eT - avgTotal) / 0.3) ** 2 + ((q.p3 - p3) / 0.02) ** 2; };
    let best = { c: 1, s: 0.6, e: Infinity };
    for (let c = -0.2; c <= 2.2001; c += 0.3) for (let s = 0.1; s <= 1.5001; s += 0.35) { const e = err(c, s); if (e < best.e) best = { c, s, e }; }
    for (const st of [0.12, 0.05, 0.02]) { const b0 = best; for (let c = b0.c - st; c <= b0.c + st + 1e-9; c += st) for (let s = Math.max(0.01, b0.s - st); s <= b0.s + st + 1e-9; s += st) { const e = err(c, s); if (e < best.e) best = { c, s, e }; } }
    const fit = stats(best.c, best.s);
    return { c: best.c, sig: best.s, fitTotal: fit.eT, fitP3: fit.p3, err: best.e };
  }

  const API = {
    VERSION, FORMATS, MARKETS, ELO_DEFAULTS, getFormat,
    holdProb, holdFrom, pointFromHold, tiebreakProb, tbServerIsFirst, setOutcomes, matchDistribution, mixDistributions,
    rng32, simulateMatch, summarizeSets,
    marginals, meanOf, sdOf, medianOf, ouProbs, hcpProbs, validOdds, noVig, evaluateMarket, gradeMarket,
    pointsFromGap, gapDistribution, matchWinFromGap, gapForMatchWin, shareLogitFromGap, gapForShareLogit, shareSlope, QZ, QW,
    eloExpected, eloK, createEloPool, shrinkRate, serveReturnPoints, FEATURES, blendPredict, fitLogistic, metrics, calibrateCategory,
    util: { clamp, logit, sigm, bisect },
  };
  if (typeof module === "object" && module.exports) module.exports = API; else root.TNEngine = API;
})(typeof self !== "undefined" ? self : this);
