/* Tennis finals: parse SportyBet result rows, validate scores, grade picks, and derive category stats,
   opponent-adjusted ratings and per-player history. Pure functions (no I/O) so they can be tested in Node.

   Counting rule (the same one the page uses in tnCountSets / tnV2Actual):
     a match tiebreak (last set of a 2- or 3-set match, winner on 10+ points) counts as ONE game. */

export const MARKET_KEYS = ["tg", "gh", "pa", "pb", "sh", "ft", "fh"];
/* removed for good (owner orders 17 Dec 2026): Match Winner, 1st Set Winner, Total Sets, Winner & Total Games.
   Never stored, never settled; old rows are purged once (backend purgeRemovedMarkets). */
export const REMOVED_MARKETS = new Set(["mw", "fw", "ts", "wt"]);

export function normName(n) { return String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
/* Order-insensitive name key: "Djokovic, Novak" and "Novak Djokovic" give the same key ("djokovic novak"). */
export function nameKey(n) { return normName(n).split(" ").filter(Boolean).sort().join(" "); }
export const isDoubles = (h, a) => /\//.test(String(h || "") + String(a || ""));
export const isSimulated = (cat) => /simulated/i.test(String(cat || ""));
export function genderOf(cat, tour) {
  const s = String(cat || "") + " " + String(tour || "");
  if (/women|ladies|girls|\bwta\b|\bw\d{2,3}\b|billie jean/i.test(s)) return "women";
  if (/\bmen\b|\batp\b|challenger|\bm\d{2,3}\b|boys|davis cup/i.test(s)) return "men";
  return "";
}

/* SportyBet event (+ its tournament) -> compact stored row. */
export function compactEvent(e, t) {
  const c = (e && e.sport && e.sport.category) || {}; const tour = c.tournament || {};
  const cat = String(c.name || (t && t.categoryName) || ""), tn = String(tour.name || (t && t.name) || "");
  return {
    id: String(e.eventId || ""), t: Number(e.estimateStartTime) || 0, cat, tn, tid: String(tour.id || (t && t.id) || ""),
    h: String(e.homeTeamName || ""), a: String(e.awayTeamName || ""), hid: e.homeTeamId || null, aid: e.awayTeamId || null,
    st: String(e.matchStatus || ""), code: Number(e.status), ss: String(e.setScore || ""),
    g: (Array.isArray(e.gameScore) ? e.gameScore : []).map((x) => String(x).split(":").map(Number)),
  };
}

export const isEnded = (row) => row && row.st === "Ended";
export const isVoidStatus = (st) => /cancel|walkover|forfeit|no contest|postpon|abandon/i.test(String(st || ""));
export const isRetiredStatus = (st) => /retired|defaulted/i.test(String(st || ""));
export const isTerminal = (row) => row && (isEnded(row) || isVoidStatus(row.st) || isRetiredStatus(row.st));

/* A validated final or null. Never guesses: any set that is not a legal tennis set, or a set count that does
   not agree with the reported set score, returns null (the pick then stays pending). */
export function finalOf(row) {
  if (!isEnded(row)) return null;
  const sets = (row.g || []).map((s) => [Number(s[0]), Number(s[1])]);
  if (!sets.length || sets.some((s) => s.length !== 2 || !s.every((x) => Number.isInteger(x) && x >= 0) || s[0] === s[1])) return null;
  const ss = String(row.ss || "").split(":").map(Number);
  let sa = 0, sb = 0; sets.forEach((s) => { if (s[0] > s[1]) sa++; else sb++; });
  if (sa !== ss[0] || sb !== ss[1]) return null;
  const W = Math.max(sa, sb), n = sets.length;
  if ((W !== 2 && W !== 3) || Math.min(sa, sb) >= W) return null;
  let ra = 0, rb = 0, lastMtb = false;
  for (let i = 0; i < n; i++) {
    const [x, y] = sets[i], w = Math.max(x, y), l = Math.min(x, y), last = i === n - 1;
    if (ra === W || rb === W) return null; /* sets after the match was already decided */
    const decider = last && (n === 3 || n === 5) && ra === rb, mtb = decider && n === 3 && (w >= 10 || (w === 1 && l === 0)); if (last) lastMtb = mtb; /* the same rule as the page's setKind / finishMatch */
    const ok = (w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)) || (mtb && (w === 1 || (w - l >= 2 && (w === 10 || w - l === 2)))) || (decider && !mtb && ((w >= 8 && w - l === 2) || (n === 5 && w === 13 && l === 12)));
    if (!ok) return null;
    if (x > y) ra++; else rb++;
  }
  const mtb = lastMtb;
  let gA = 0, gB = 0;
  sets.forEach((s, i) => { if (mtb && i === n - 1) { if (s[0] > s[1]) gA++; else gB++; } else { gA += s[0]; gB += s[1]; } });
  return { sets, sa, sb, gA, gB, total: gA + gB, nsets: n, mtb, bestOf: W * 2 - 1 };
}

/* Same numbers as tnV2Actual on the page. */
export function actualOf(mk, f) {
  if (!f) return null;
  if (mk === "tg") return f.total; if (mk === "pa") return f.gA; if (mk === "pb") return f.gB;
  if (mk === "sh") return f.sa - f.sb;
  if (mk === "gh") return f.gA - f.gB;
  const s = f.sets[0]; if (!s || (f.mtb && f.sets.length === 1)) return null;
  if (mk === "ft") return s[0] + s[1]; if (mk === "fh") return s[0] - s[1];
  return null;
}
/* Same rule as tnV2Grade: OVER/UNDER against the line; A/B handicaps use Player A's line. */
export function gradeOf(p, actual) {
  if (!p || REMOVED_MARKETS.has(p.marketKey)) return null;
  if (!Number.isFinite(Number(actual))) return null; const a = Number(actual), line = Number(p.line);
  if (p.side === "OVER" || p.side === "UNDER") { if (!Number.isFinite(line)) return null; return Math.abs(a - line) < 1e-9 ? "push" : (a > line) === (p.side === "OVER") ? "win" : "loss"; }
  if (p.side !== "A" && p.side !== "B") return null;
  if (!Number.isFinite(line)) return null;
  const x = a + line; if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (p.side === "A") ? "win" : "loss";
}

/* Retirement (audit 3, Issue 7): the page's settleRetired rule, ported line for line so a retired match settles with the
   app closed and the push goes out. Bets stand only if already decided: an OVER whose line was passed wins, an UNDER whose
   line was passed loses; fh stands once the first set is complete, sh once every final the match could still reach gives
   the same grade; gh is voided; everything else is VOID. Games are counted like the page's tnLivePart: a deciding set that
   may be a match tiebreak (its category has match tiebreaks, or an ITF qualifying draw) is left out, because the feed
   sends tiebreak POINTS there. opt.mtbPossible(p) answers that question from the worker's category stats. */
const AB = new Set(["gh", "sh", "fh"]);
export function settleRetiredRow(p, row, opt) {
  if (!p || !row || REMOVED_MARKETS.has(p.marketKey)) return null;
  const S = (row.g || []).map((s) => [Number(s[0]), Number(s[1])]).filter((s) => s.length === 2 && s.every((x) => Number.isInteger(x) && x >= 0));
  const score = S.map((s) => s.join("-")).join(" ") || "no games";
  const voidIt = (why) => ({ status: "void", actual: null, note: "retired (" + score + "): " + why });
  if (AB.has(p.marketKey)) {
    if (p.side !== "A" && p.side !== "B") return null;
    const bo = Number(p.bo || p.bestOf);
    const done = (x) => !!x && ((Math.max(x[0], x[1]) === 6 && Math.min(x[0], x[1]) <= 4) || (Math.max(x[0], x[1]) === 7 && Math.min(x[0], x[1]) >= 5));
    let lo = NaN, hi = NaN, now = NaN;
    if (p.marketKey === "fh" && S[0] && (S.length >= 2 || done(S[0]))) { lo = hi = now = S[0][0] - S[0][1]; }
    if (p.marketKey === "sh" && (bo === 3 || bo === 5)) {
      const need = (bo + 1) / 2, full = S.filter((x, i) => i < S.length - 1 || done(x));
      const wa = full.filter((x) => x[0] > x[1]).length, wb = full.filter((x) => x[1] > x[0]).length;
      lo = wa - need; hi = need - wb; now = wa - wb;
    }
    const g = Number.isFinite(lo) ? gradeOf(p, lo) : null;
    if (g && g === gradeOf(p, hi)) return { status: g, actual: now, note: "retired (" + score + "): handicap already decided" };
    return voidIt("handicap not decided");
  }
  if (p.side !== "OVER" && p.side !== "UNDER") return null;
  const line = Number(p.line); if (!Number.isFinite(line)) return null;
  let a, decided;
  if (p.marketKey === "ft") {
    const s = S[0] || null, w = s ? Math.max(s[0], s[1]) : 0, l = s ? Math.min(s[0], s[1]) : 0;
    const done = !!s && (S.length >= 2 || (w === 6 && l <= 4) || (w === 7 && (l === 5 || l === 6)));
    a = s ? s[0] + s[1] : NaN; decided = Number.isFinite(a) && (done || a > line);
  } else if (p.marketKey === "tg" || p.marketKey === "pa" || p.marketKey === "pb") {
    const dec = Number(p.bo) || 3, mtbPossible = !!(opt && typeof opt.mtbPossible === "function" && opt.mtbPossible(p));
    const g = S.filter((x, i) => !(mtbPossible && i + 1 === dec));
    const gA = g.reduce((t, x) => t + x[0], 0), gB = g.reduce((t, x) => t + x[1], 0);
    a = p.marketKey === "tg" ? gA + gB : p.marketKey === "pa" ? gA : gB; decided = a > line;
  } else return null;
  if (!decided) return voidIt("line not passed");
  const status = gradeOf(p, a); if (!status) return null;
  return { status, actual: a, note: "retired (" + score + "): line already passed" };
}
/* The page's mtbRateOf: ITF qualifying draws (M15/W15/M25/W35) play a match tiebreak instead of a third set. */
/* Categories whose built-in stats (the page's TN_DATA.cats) show match tiebreaks; the worker's own derived.json stats override them, as on the page. */
export const STATIC_MTB_CATS = { "ITF": 0.2158, "Davis Cup": 0.0345, "ITF Men": 0.2941 };
export function mtbPossibleOf(derivedCats) {
  return (p) => { if (!p) return false; if (mtbLeague(p.league)) return true; const d = derivedCats && derivedCats[p.cat]; const m = d ? Number(d.mtb) : Number(STATIC_MTB_CATS[p.cat]); return m > 0; };
}
export const mtbLeague = (name) => /qualif/i.test(String(name || "")) && /\bITF (?:M15|W15|M25|W35)(?:\+H)?\b/i.test(String(name || ""));

/* Settle one stored pick from a stored final row. Returns the new worker row fields, or null to leave it pending.
   A retirement goes through settleRetiredRow (the page's settleRetired rule). */
export function settleFromRow(p, row, opt) {
  if (!row) return null;
  if (isVoidStatus(row.st)) return { status: "void", actual: null, note: row.st };
  if (isRetiredStatus(row.st)) return settleRetiredRow(p, row, opt);
  const f = finalOf(row); if (!f) return null;
  const bo = Number(p.bo || p.bestOf); if ((bo === 3 || bo === 5) && bo !== f.bestOf) return null; /* the same best-of guard as settlePick */
  const actual = actualOf(p.marketKey, f); if (actual === null) return { status: "void", actual: null, note: "market not defined for this score" };
  const status = gradeOf(p, actual); if (!status) return null;
  return { status, actual, note: "final " + f.sets.map((s) => s.join("-")).join(" ") };
}
/* Ledger result in the page's format (tnV2LedgerSettle). */
export function ledgerResultOf(row) {
  if (!row) return null;
  if (isVoidStatus(row.st)) return { void: row.st, by: "worker" };
  if (isRetiredStatus(row.st)) return { retired: row.st, by: "worker" };
  const f = finalOf(row); if (!f) return null;
  return { sets: f.sets, mtb: f.mtb, sa: f.sa, sb: f.sb, by: "worker" };
}

/* History row in the shape the page's loadPlayerHistory reads from /tn/history. */
export function historyRow(row) {
  const f = finalOf(row); if (!f) return null;
  return { id: row.id, t: row.t, lg: row.cat + " - " + row.tn, category: row.cat, h: row.h, a: row.a, hid: row.hid || null, aid: row.aid || null, s: f.sets, gender: genderOf(row.cat, row.tn), bestOf: f.bestOf };
}

/* Category stats in the TN_DATA.cats shape, on the best-of-3 tiebreak-set basis the page calibrates on
   (calibrateCategory(avgTotal, p3, "bo3-tb7")):
     p3       = share of best-of-3 matches that needed a deciding set (any kind)
     avgTotal = (1 - p3) * mean(2-set totals) + p3 * mean(full 3-set totals); a match-tiebreak decider is not
                a full set, so those matches count towards p3 and mtb only. If a category has no full deciders,
                mean(first two sets of 3-set matches) + mean games per full set stands in for the third set.
     mtb      = share of deciders that were match tiebreaks. */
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

/* Opponent-adjusted game-share rating, one pool per gender (ridge least squares, Gauss-Seidel):
     y = log((games won + 0.5) / (games lost + 0.5)) for each match, model y_ij = r_i - r_j,
     r_i = sum_j (y_ij + r_j) / (n_i + lambda).
   Same scale as the page's game-share logit: rA - rB is a game-share log-odds gap, and TNEngine.gapForShareLogit turns it into the hold-logit gap.
   Simulated Reality matches and doubles are excluded. Returns { name: [rating, matches] }. */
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
    for (let i = 0; i < N; i++) out[P.names[i]] = [+r[i].toFixed(4), adj[i].length];
  });
  return out;
}

/* Player history shard: 32 shards keyed by a hash of the order-insensitive name key (or an "id:<competitor id>" key). */
export function shardOf(name) { const k = /^id:/.test(String(name)) ? String(name) : nameKey(name); let h = 2166136261; for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 32).toString().padStart(2, "0"); }
