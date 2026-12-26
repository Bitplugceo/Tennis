
export const MARKET_KEYS = ["tg", "gh", "pa", "pb", "sh", "ft", "fh"];
/* Design: The removed markets are never stored or settled. */
export const REMOVED_MARKETS = new Set(["mw", "fw", "ts", "wt"]);

/* LOCKED NOTE #570: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function normName(n) { return String(n || "").replace(/[øæœßłđðþı]/gi, (c) => ({ "ø": "o", "æ": "ae", "œ": "oe", "ß": "ss", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ı": "i" })[c.toLowerCase()]).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
export function nameKey(n) { return normName(n).split(" ").filter(Boolean).sort().join(" "); }
export const isDoubles = (h, a) => /\//.test(String(h || "") + String(a || ""));
export const isSimulated = (cat) => /simulated/i.test(String(cat || ""));
export function genderOf(cat, tour) {
  const s = String(cat || "") + " " + String(tour || "");
  if (/women|ladies|girls|\bwta\b|\bw\d{2,3}\b|billie jean/i.test(s)) return "women";
  if (/\bmen\b|\batp\b|challenger|\bm\d{2,3}\b|boys|davis cup/i.test(s)) return "men";
  return "";
}

export function compactEvent(e, t) {
  e = e && typeof e === "object" ? e : {}; const c = (e && e.sport && e.sport.category) || {}; const tour = c.tournament || {};
  const cat = String(c.name || (t && t.categoryName) || ""), tn = String(tour.name || (t && t.name) || "");
  return {
    id: String(e.eventId || ""), t: Number(e.estimateStartTime) || 0, cat, tn, tid: String(tour.id || (t && t.id) || ""),
    h: String(e.homeTeamName || ""), a: String(e.awayTeamName || ""), hid: e.homeTeamId || null, aid: e.awayTeamId || null,
    st: String(e.matchStatus || ""), code: Number(e.status), ss: String(e.setScore || ""),
    g: (Array.isArray(e.gameScore) ? e.gameScore : []).map((x) => String(x).split(":").map(Number)),
  };
}

export const isEnded = (row) => row && row.st === "Ended";
/* LOCKED NOTE #183: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const isVoidStatus = (st) => /cancel|walkover|forfeit|no contest|abandon/i.test(String(st || ""));
export const isRetiredStatus = (st) => /retired|defaulted/i.test(String(st || ""));
export const isTerminal = (row) => row && (isEnded(row) || isVoidStatus(row.st) || isRetiredStatus(row.st));

export function finalOf(row) {
  if (!isEnded(row)) return null;
  const sets = (row.g || []).map((s) => (Array.isArray(s) ? [Number(s[0]), Number(s[1])] : [NaN, NaN]));
  if (!sets.length || sets.some((s) => s.length !== 2 || !s.every((x) => Number.isInteger(x) && x >= 0) || s[0] === s[1])) return null;
  const ss = String(row.ss || "").split(":").map(Number);
  let sa = 0, sb = 0; sets.forEach((s) => { if (s[0] > s[1]) sa++; else sb++; });
  if (sa !== ss[0] || sb !== ss[1]) return null;
  const W = Math.max(sa, sb), n = sets.length;
  if ((W !== 2 && W !== 3) || Math.min(sa, sb) >= W) return null;
  let ra = 0, rb = 0, lastMtb = false;
  for (let i = 0; i < n; i++) {
    const [x, y] = sets[i], w = Math.max(x, y), l = Math.min(x, y), last = i === n - 1;
    if (ra === W || rb === W) return null;
    /* LOCKED NOTE #568: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const decider = last && (n === 3 || n === 5) && ra === rb, mtb = decider && n === 3 && (w >= 10 && w - l >= 2 || (w === 1 && l === 0)); if (last) lastMtb = mtb;
    const ok = (w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)) || (mtb && (w === 1 || (w - l >= 2 && (w === 10 || w - l === 2)))) || (decider && !mtb && ((w >= 8 && w - l === 2) || (w === 13 && l === 12)));
    if (!ok) return null;
    if (x > y) ra++; else rb++;
  }
  const mtb = lastMtb;
  let gA = 0, gB = 0;
  sets.forEach((s, i) => { if (mtb && i === n - 1) { if (s[0] > s[1]) gA++; else gB++; } else { gA += s[0]; gB += s[1]; } });
  return { sets, sa, sb, gA, gB, total: gA + gB, nsets: n, mtb, bestOf: W * 2 - 1 };
}

export function actualOf(mk, f) {
  if (!f) return null;
  if (mk === "tg") return f.total; if (mk === "pa") return f.gA; if (mk === "pb") return f.gB;
  if (mk === "sh") return f.sa - f.sb;
  if (mk === "gh") return f.gA - f.gB;
  const s = f.sets[0]; if (!s || (f.mtb && f.sets.length === 1)) return null;
  if (mk === "ft") return s[0] + s[1]; if (mk === "fh") return s[0] - s[1];
  return null;
}
/* the score of the part a market is about, player A first: games, sets for the set handicap, the first set for its own markets */
/* LOCKED NOTE #118: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function scoreOf(mk, f) {
  const s = f && f.sets && f.sets[0], two = (a, b) => (Number.isInteger(a) && Number.isInteger(b) ? a + " - " + b : undefined);
  return !f ? undefined : mk === "ft" || mk === "fh" ? (s ? two(s[0], s[1]) : undefined) : mk === "sh" ? two(f.sa, f.sb) : two(f.gA, f.gB);
}
/* the sides of each market: a handicap has two players, a total goes over or under */
const SIDES = { tg: "OU", ft: "OU", pa: "OU", pb: "OU", gh: "AB", sh: "AB", fh: "AB" };
export const sideFits = (k, side) => { const s = Object.prototype.hasOwnProperty.call(SIDES, String(k)) ? SIDES[k] : ""; return s === "OU" ? side === "OVER" || side === "UNDER" : s === "AB" ? side === "A" || side === "B" : false; };
export function gradeOf(p, actual) {
  if (!p || REMOVED_MARKETS.has(p.marketKey)) return null;
  /* LOCKED NOTE #15: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #778: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (actual == null || actual === "" || typeof actual === "boolean" || !Number.isFinite(Number(actual))) return null; const a = Number(actual), line = typeof p.line === "number" || typeof p.line === "string" && p.line.trim() !== "" ? Number(p.line) : NaN; /* a true, a list or an empty text is no line */
  if (p.side === "OVER" || p.side === "UNDER") { if (!Number.isFinite(line)) return null; return Math.abs(a - line) < 1e-9 ? "push" : (a > line) === (p.side === "OVER") ? "win" : "loss"; }
  if (p.side !== "A" && p.side !== "B") return null;
  if (!Number.isFinite(line)) return null;
  const x = a + line; if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (p.side === "A") ? "win" : "loss";
}

const AB = new Set(["gh", "sh", "fh"]);
const wonText = (S) => S.filter((x) => x[0] > x[1]).length + " - " + S.filter((x) => x[1] > x[0]).length;
/* the smallest and the largest games difference a match that was given up could still have ended with, counted with the rules of a set */
export function gamesLeft(S, bo, mtb) {
  const need = (bo + 1) / 2, ENDS = [[6, 0], [6, 1], [6, 2], [6, 3], [6, 4], [7, 5], [7, 6]], full = (x) => ENDS.some((e) => (e[0] === x[0] && e[1] === x[1]) || (e[0] === x[1] && e[1] === x[0])); if (bo !== 3 && bo !== 5) return null;
  let wa = 0, wb = 0, d = 0, i = 0; const last = (n) => n === bo - 1;
  for (; i < S.length && full(S[i]) && !(last(i) && mtb); i++) { d += S[i][0] - S[i][1]; if (S[i][0] > S[i][1]) wa++; else wb++; }
  /* LOCKED NOTE #484: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (i < S.length - 1) return null; /* a set that is not over with another one after it: the score is not to be trusted */
  if (wa >= need || wb >= need) return [d, d];
  let lo = Infinity, hi = -Infinity; const cur = S[i] || null, any = [[6, 0], [7, 6], [6, 7], [0, 6]];
  const open = cur ? ENDS.concat(ENDS.map((e) => [e[1], e[0]])).filter((e) => e[0] >= cur[0] && e[1] >= cur[1]) : any, ends = last(i) && mtb ? open.concat([[1, 0], [0, 1]]) : open; if (!ends.length) return null;
  const go = (a, b, x, first) => { if (a >= need || b >= need) { lo = Math.min(lo, x); hi = Math.max(hi, x); return; } (first ? ends : any).forEach((e) => go(a + (e[0] > e[1] ? 1 : 0), b + (e[0] < e[1] ? 1 : 0), x + e[0] - e[1], false)); };
  go(wa, wb, d, true); return Number.isFinite(lo) ? [lo, hi] : null;
}
export function settleRetiredRow(p, row, opt) {
  if (!p || !row || REMOVED_MARKETS.has(p.marketKey)) return null;
  const _rawS = (row.g || []).map((s) => (Array.isArray(s) ? [Number(s[0]), Number(s[1])] : [NaN, NaN])), _okS = (s) => s.length === 2 && s.every((x) => Number.isInteger(x) && x >= 0) && !(s[0] === 0 && s[1] === 0), _badS = _rawS.findIndex((s) => !_okS(s)); const S = _badS < 0 ? _rawS : _rawS.slice(_badS + 1).some(_okS) ? [] : _rawS.slice(0, _badS);
  /* LOCKED NOTE #360: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!_rawS.length) return null; /* without a score nothing can be said yet: the second source is asked, and a pick without any result is dropped after seven days */
  const score = S.map((s) => s.join("-")).join(" ") || "no games";
  const voidIt = (why) => ({ status: "void", actual: null, note: "retired (" + score + "): " + why });
  if (AB.has(p.marketKey)) {
    if (p.side !== "A" && p.side !== "B") return null;
    const bo = Number(p.bo || p.bestOf);
    /* LOCKED NOTE #569: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const done = (x) => !!x && ((Math.max(x[0], x[1]) === 6 && Math.min(x[0], x[1]) <= 4) || (Math.max(x[0], x[1]) === 7 && (Math.min(x[0], x[1]) === 5 || Math.min(x[0], x[1]) === 6))), sound = S.every((x, i) => i === S.length - 1 || done(x)); /* a set that can not be over with another one after it: the score is not to be trusted */
    let lo = NaN, hi = NaN, now = NaN, whole = "";
    if (p.marketKey === "fh" && sound && S[0] && done(S[0])) { lo = hi = now = S[0][0] - S[0][1]; }
    if (p.marketKey === "sh" && sound && (bo === 3 || bo === 5)) {
      const need = (bo + 1) / 2, full = S.filter((x, i) => i < S.length - 1 || done(x));
      const wa = full.filter((x) => x[0] > x[1]).length, wb = full.filter((x) => x[1] > x[0]).length;
      lo = wa - need; hi = need - wb; now = wa - wb;
    }
    if (p.marketKey === "gh") { const mtb = !!(opt && typeof opt.mtbPossible === "function" && opt.mtbPossible(p)), r = S.length ? gamesLeft(S, bo, mtb) : null; const C = mtb && bo === 3 ? S.slice(0, 2) : S; /* points are not games */ if (r) { lo = r[0]; hi = r[1]; now = C.reduce((t, x) => t + x[0] - x[1], 0); whole = C.reduce((t, x) => t + x[0], 0) + " - " + C.reduce((t, x) => t + x[1], 0); } }
    const g = Number.isFinite(lo) ? gradeOf(p, lo) : null;
    if (g && g !== "push" && g === gradeOf(p, hi)) return { status: g, actual: now, score: p.marketKey === "gh" ? whole : p.marketKey === "fh" ? S[0].join(" - ") : wonText(S.filter((x, i) => i < S.length - 1 || done(x))), note: "retired (" + score + "): handicap already decided" };
    return voidIt("handicap not decided");
  }
  if (p.side !== "OVER" && p.side !== "UNDER") return null;
  const line = Number(p.line); if (!Number.isFinite(line)) return null;
  let a, decided;
  if (p.marketKey === "ft") {
    const s = S[0] || null, w = s ? Math.max(s[0], s[1]) : 0, l = s ? Math.min(s[0], s[1]) : 0;
    const done = !!s && ((w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)));
    a = s ? s[0] + s[1] : NaN; decided = Number.isFinite(a) && (done || a > line);
  } else if (p.marketKey === "tg" || p.marketKey === "pa" || p.marketKey === "pb") {
    const dec = Number(p.bo) || 3, mtbPossible = !!(opt && typeof opt.mtbPossible === "function" && opt.mtbPossible(p));
    /* LOCKED NOTE #323: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const g = S.filter((x, i) => !(mtbPossible && dec === 3 && i === 2)); /* only the third set of a best of three can be a match tiebreak */
    const gA = g.reduce((t, x) => t + x[0], 0), gB = g.reduce((t, x) => t + x[1], 0);
    a = p.marketKey === "tg" ? gA + gB : p.marketKey === "pa" ? gA : gB; decided = a > line;
  } else return null;
  if (!decided) return voidIt("line not passed");
  const status = gradeOf(p, a); if (!status) return null;
  /* LOCKED NOTE #446: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { status, actual: a, score: p.marketKey === "ft" ? S[0].join(" - ") : S.reduce((t, x) => t + x[0], 0) + " - " + S.reduce((t, x) => t + x[1], 0), note: "retired (" + score + "): line already passed" };
}
export const STATIC_MTB_CATS = { "ITF": 0.2158, "Davis Cup": 0.0345, "ITF Men": 0.2941 };
export function mtbPossibleOf(derivedCats) {
  /* LOCKED NOTE #314: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return (p) => { if (!p) return false; const d = derivedCats && derivedCats[p.cat]; return Number(d && d.mtb) > 0 || STATIC_MTB_CATS[p.cat] > 0; }; /* a small sample without one does not prove that there are none */
}

export function settleFromRow(p, row, opt) {
  if (!p || !row || REMOVED_MARKETS.has(p.marketKey)) return null; /* a market that is gone is not settled any more, not even as void */
  if (isVoidStatus(row.st)) return { status: "void", actual: null, note: row.st };
  if (isRetiredStatus(row.st)) return settleRetiredRow(p, row, opt);
  const f = finalOf(row); if (!f) return null;
  const bo = Number(p.bo || p.bestOf); if ((bo === 3 || bo === 5) && bo !== f.bestOf) return null;
  const actual = actualOf(p.marketKey, f); if (actual === null) return { status: "void", actual: null, note: "market not defined for this score" };
  const status = gradeOf(p, actual); if (!status) return null;
  return { status, actual, score: scoreOf(p.marketKey, f), note: "final " + f.sets.map((s) => s.join("-")).join(" ") };
}
export function ledgerResultOf(row) {
  if (!row) return null;
  if (isVoidStatus(row.st)) return { void: row.st, by: "worker" };
  if (isRetiredStatus(row.st)) return { retired: row.st, by: "worker" };
  const f = finalOf(row); if (!f) return null;
  return { sets: f.sets, mtb: f.mtb, sa: f.sa, sb: f.sb, by: "worker" };
}

export function historyRow(row) {
  const f = finalOf(row); if (!f) return null;
  return { id: row.id, t: row.t, lg: row.cat + " - " + row.tn, category: row.cat, h: row.h, a: row.a, hid: row.hid || null, aid: row.aid || null, s: f.sets, gender: genderOf(row.cat, row.tn), bestOf: f.bestOf };
}

export function catStats(rows, minN) {
  const by = new Map();
  rows.forEach((row) => {
    if (isDoubles(row.h, row.a)) return; const f = finalOf(row); if (!f || f.bestOf !== 3) return;
    const o = by.get(row.cat) || { n: 0, two: [], three: [], firstTwo: [], setGames: [], deciders: 0, mtbDeciders: 0 }; by.set(row.cat, o);
    o.n++;
    f.sets.forEach((s, i) => { if (!(f.mtb && i === f.nsets - 1)) o.setGames.push(s[0] + s[1]); });
    if (f.nsets === 2) o.two.push(f.total);
    else { o.deciders++; o.firstTwo.push(f.sets[0][0] + f.sets[0][1] + f.sets[1][0] + f.sets[1][1]); if (f.mtb) o.mtbDeciders++; else o.three.push(f.total); }
  });
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const out = {};
  by.forEach((o, cat) => {
    if (o.n < (minN || 1) || !o.two.length || !o.deciders) return;
    const p3 = o.deciders / o.n;
    const t3 = o.three.length ? mean(o.three) : mean(o.firstTwo) + mean(o.setGames);
    out[cat] = { n: o.n, avgTotal: +((1 - p3) * mean(o.two) + p3 * t3).toFixed(3), p3: +p3.toFixed(4), mtb: +(o.mtbDeciders / o.deciders).toFixed(4), src: "worker finals" };
  });
  return out;
}

export function fitRatings(rows, opt) {
  const lambda = (opt && opt.lambda) || 3, iters = (opt && opt.iters) || 40;
  const pools = new Map();
  rows.forEach((row) => {
    if (isDoubles(row.h, row.a) || isSimulated(row.cat)) return; const f = finalOf(row); if (!f) return;
    const g = genderOf(row.cat, row.tn) || "x"; const P = pools.get(g) || { m: [], idx: new Map(), names: [] }; pools.set(g, P);
    const id = (nm) => { const k = nameKey(nm); if (!P.idx.has(k)) { P.idx.set(k, P.names.length); P.names.push(nm); } return P.idx.get(k); };
    P.m.push([id(row.h), id(row.a), Math.log((f.gA + 0.5) / (f.gB + 0.5))]);
  });
  const out = {};
  pools.forEach((P) => {
    const N = P.names.length, r = new Float64Array(N), adj = Array.from({ length: N }, () => []);
    P.m.forEach(([i, j, y]) => { adj[i].push([j, y]); adj[j].push([i, -y]); });
    for (let it = 0; it < iters; it++) for (let i = 0; i < N; i++) { let s = 0; for (const [j, y] of adj[i]) s += y + r[j]; r[i] = s / (adj[i].length + lambda); }
    /* a player who stands in two pools (also in a mixed team cup) keeps the numbers of the one with the most matches */
    /* LOCKED NOTE #322: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    for (let i = 0; i < N; i++) { const had = out[P.names[i]]; if (!had || adj[i].length > had[1]) out[P.names[i]] = [+r[i].toFixed(4), adj[i].length]; }
  });
  return out;
}

export function shardOf(name) { const k = /^id:/.test(String(name)) ? String(name) : nameKey(name); let h = 2166136261; for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 32).toString().padStart(2, "0"); }
