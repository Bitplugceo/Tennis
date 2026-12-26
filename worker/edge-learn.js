/* Design: 120 settled games per league and market, never pooled across leagues; every setting is tried and the winner
   must also win on the newest games. */
import { sideFits } from "./results.js";
export const EDGE_RULES = Object.freeze({ minRows: 120, lo: 0.005, hi: 0.12, step: 0.0025, start: 0.03, trainShare: 0.7, minTrainPlays: 15, minTestPlays: 8,
  minGain: 0.02, alpha: 0.05, rollbackAfter: 20, windowDays: 120, minWinRate: 0.55 });
const R0 = EDGE_RULES, WIN_SCORE = (1 - R0.minWinRate) / R0.minWinRate;
const round4 = (x) => Math.round(x * 10000) / 10000;

export function edgeRowsOfRecord(rec, grade) {
  const out = [];
  if (!rec || !rec.league || !Array.isArray(rec.markets)) return out;
  const lowConf = rec.conf === "Low" || rec.conf === "Very low";
  const seen = new Set(); /* a market that stands twice counts once */
  rec.markets.forEach((q) => {
    if (!q || seen.has(q.k)) return; seen.add(q.k);
    /* LOCKED NOTE #779: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!q.k || !sideFits(q.k, q.side) || q.line === null || q.line === undefined || !Number.isFinite(Number(q.line))) return;
    const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v)); /* no number is not nought */
    /* LOCKED NOTE #554: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const s1 = num(q.s1), push = Number(q.push) || 0; if (!(s1 >= 0) || !(push >= 0 && push < 1) || s1 + push > 1 + 1e-6) return;
    const first = q.side === "OVER" || q.side === "A", pS1 = s1 / (1 - push), pSide = first ? pS1 : 1 - pS1;
    const diff = pSide - 0.5;
    const played = !!((q.pick && q.pick !== "NO PLAY") || q.heldPick);
    const me = Number.isFinite(num(q.me)) ? num(q.me) : R0.start;
    if (lowConf || q.xb) return;
    const own = num(q.d), byEdge = q.xb === 0 && Number.isFinite(own) && own < me - 1e-9;
    if (!played && diff >= me - 1e-9 && !byEdge) return;
    const g = grade(q, rec); if (g !== "win" && g !== "loss") return;
    out.push({ lg: String(rec.league), mk: String(q.k), t: Number(rec.start), id: String(rec.eventId || ""), diff: round4(diff), play: played, win: g === "win" });
  });
  return out;
}

const qualifies = (r, c) => r.diff >= c - 1e-9;
const rowRet = (r, c) => (!qualifies(r, c) ? 0 : r.win ? WIN_SCORE : -1);
export function scoreAt(rows, c) {
  let k = 0, w = 0, u = 0;
  rows.forEach((r) => { if (!qualifies(r, c)) return; k++; if (r.win) { w++; u += WIN_SCORE; } else u -= 1; });
  return { k, w, u: Math.round(u * 100) / 100 };
}
function erfc(x) { const t = 1 / (1 + 0.5 * Math.abs(x)), y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? y : 2 - y; }
export function pairedGain(rows, b, a) {
  const d = rows.map((r) => rowRet(r, b) - rowRet(r, a)), n = d.length;
  if (!n) return { n: 0, mean: 0, p: 1 };
  const m = d.reduce((x, y) => x + y, 0) / n, v = n > 1 ? d.reduce((x, y) => x + (y - m) * (y - m), 0) / (n - 1) : 0, se = Math.sqrt(v / n);
  /* LOCKED NOTE #557: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const z = se > 0 ? m / se : m > 0 ? Infinity : m < 0 ? -Infinity : 0, p = 0.5 * erfc(z / Math.SQRT2);
  /* LOCKED NOTE #711: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { n, mean: m, p }; /* the real numbers: the rules look at these, only the text is rounded */
}
export function edgeGrid(R) {
  R = R || R0; const out = [];
  for (let i = 0; ; i++) { const c = round4(R.lo + i * R.step); if (c > R.hi + 1e-9) break; out.push(c); }
  return out;
}
const pts = (c) => (Math.round(c * 1e4) / 100) + " pts";
/* the value that was taken back: it is not tried again on the same games, only after as many new plays as it took to take it back */
/* LOCKED NOTE #482: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const backed = (set, prev, R) => (prev && prev.rolledBack === true && Number.isFinite(prev.prev) && scoreAt(set.filter((r) => r.t > Number(prev.changedAt)), prev.prev).k < R.rollbackAfter ? prev.prev : null);
export function tuneEdge(rows, prev, now, R) {
  R = R || R0;
  const set = rows.slice().sort((a, b) => a.t - b.t), n = set.length, plays = set.filter((r) => r.play).length;
  const within = (v) => Number.isFinite(v) && v >= R.lo && v <= R.hi; /* a stored number that can not have been learnt is not used */
  const cur = prev && within(prev.v) ? prev.v : R.start;
  const state = Object.assign({}, prev || {}, { v: cur, n, plays, noPlays: n - plays, checkedAt: now });
  /* LOCKED NOTE #170: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #606: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (prev && typeof prev === "object" && within(prev.v) && within(prev.prev) && Number(prev.changedAt) > 0 && !prev.rolledBack) {
    const after = set.filter((r) => r.t > prev.changedAt), nw = scoreAt(after, cur), old = scoreAt(after, prev.prev);
    if (nw.k >= R.rollbackAfter) {
      if (nw.u < 0 && nw.u < old.u) {
        return { state: Object.assign(state, { v: prev.prev, prev: cur, changedAt: now, rolledBack: true, status: "rolled back" }), n,
          log: { action: "rollback", from: cur, to: prev.prev, reason: `next ${nw.k} plays at ${pts(cur)}: ${nw.w}W ${nw.k - nw.w}L (${nw.u} points); ${pts(prev.prev)} would have scored ${old.u} on the same games` } };
      }
      state.prev = undefined; state.changedAt = undefined;
    /* LOCKED NOTE #343: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    } else if (!(prev.changedAt <= now && now - prev.changedAt <= R.windowDays * 864e5)) { state.prev = undefined; state.changedAt = undefined; /* hardly a game passes it: the waiting ends with the window, and it is learnt again */
    } else return { state: Object.assign(state, { status: "checking the last change (" + nw.k + "/" + R.rollbackAfter + " plays)" }), log: null, n };
  }
  /* the last change was looked at first: a bad one is taken back also when there are too few games to learn anew */
  if (n < R.minRows) return { state: Object.assign(state, { status: "waiting " + n + "/" + R.minRows }), log: null, n };
  const cut = Math.floor(n * R.trainShare), train = set.slice(0, cut), test = set.slice(cut), bad = backed(set, prev, R), cands = edgeGrid(R).filter((c) => bad === null || Math.abs(c - bad) > 1e-9);
  let best = cur, bestU = scoreAt(train, cur);
  cands.forEach((c) => { if (Math.abs(c - cur) < 1e-9) return; const u = scoreAt(train, c); if (u.k < R.minTrainPlays) return;
    if (u.u > bestU.u + 1e-9 || (best !== cur && Math.abs(u.u - bestU.u) <= 1e-9 && Math.abs(c - cur) < Math.abs(best - cur))) { best = c; bestU = u; } });
  state.searched = cands.length;
  if (best === cur) return { state: Object.assign(state, { status: "kept (none of " + cands.length + " values beat " + pts(cur) + " on the older 70%)" }), log: null, n };
  const tb = scoreAt(test, best), tc = scoreAt(test, cur), g = pairedGain(test, best, cur);
  if (tb.k < R.minTestPlays || !(tb.u > tc.u)) return { state: Object.assign(state, { status: "kept (" + pts(best) + " did not beat " + pts(cur) + " on the newest 30%)" }), log: null, n };
  if (!(g.mean >= R.minGain) || !(g.p <= R.alpha)) return { state: Object.assign(state, { status: "kept (" + pts(best) + " beat " + pts(cur) + " on the newest 30% by " + round4(g.mean) + " points a row, p=" + round4(g.p) + ": not proven; needs >= " + R.minGain + " and p <= " + R.alpha + ")" }), log: null, n };
  return { state: Object.assign(state, { v: best, prev: cur, changedAt: now, rolledBack: false, status: best > cur ? "raised" : "lowered" }), n,
    log: { action: best > cur ? "raised" : "lowered", from: cur, to: best, reason: `${n} settled rows (${n - plays} NO PLAY), ${cands.length} values tried. Older 70%: ${bestU.u} points at ${pts(best)} vs ${scoreAt(train, cur).u} at ${pts(cur)}. Newest 30%: ${tb.u} vs ${tc.u} (gain ${round4(g.mean)} a row, p=${round4(g.p)})` } };
}
export function tuneAll(rows, prev, now, R) {
  R = R || R0; const groups = new Map(), seen = new Set();
  /* LOCKED NOTE #879: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  rows.forEach((r) => { const k = r.lg + "|" + r.mk + "|" + (r.id || JSON.stringify(r)); /* a row without a number is known by all it says */ if (seen.has(k)) return; seen.add(k); const g = r.lg + "\u0001" + r.mk; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
  const old = (prev && prev.leagues) || {}, leagues = Object.create(null), counts = Object.create(null), log = ((prev && prev.changelog) || []).slice();
  groups.forEach((list, g) => {
    const [lg, mk] = g.split("\u0001"), p = old[lg] && old[lg][mk], res = tuneEdge(list, p, now, R);
    (counts[lg] = counts[lg] || {})[mk] = { n: res.n, plays: res.state.plays, noPlays: res.state.noPlays, status: res.state.status };
    if (res.n >= R.minRows || p) (leagues[lg] = leagues[lg] || {})[mk] = res.state;
    if (res.log) log.unshift(Object.assign({ at: now, league: lg, market: mk }, res.log));
  });
  /* LOCKED NOTE #555: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  Object.keys(old).forEach((lg) => Object.keys(old[lg] || {}).forEach((mk) => { if (now - Number(old[lg][mk] && old[lg][mk].checkedAt) > R.windowDays * 864e5) return; /* its last game is over the window: forgotten */ if (!(leagues[lg] && leagues[lg][mk])) (leagues[lg] = leagues[lg] || {})[mk] = Object.assign({}, old[lg][mk], { n: 0, plays: 0, noPlays: 0, status: "waiting 0/" + R.minRows }); /* kept for when its matches come back, but it does not play without any */ }));
  return { ok: true, at: now, leagues, counts, changelog: log.slice(0, 100), rows: rows.length, rules: R };
}
export function edgePublic(doc) {
  /* LOCKED NOTE #558: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const out = Object.create(null);
  Object.entries((doc && doc.leagues) || {}).forEach(([lg, ms]) => Object.entries(ms || {}).forEach(([mk, s]) => {
    /* LOCKED NOTE #483: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (s && Number.isFinite(s.v) && Number(s.n) >= R0.minRows && s.v >= R0.lo - 1e-9 && s.v <= R0.hi + 1e-9 && Math.abs(s.v - R0.start) > 1e-9) (out[lg] = out[lg] || Object.create(null))[mk] = { v: s.v, n: s.n, status: s.status };
  }));
  return out;
}
export default { EDGE_RULES, edgeRowsOfRecord, scoreAt, pairedGain, edgeGrid, tuneEdge, tuneAll, edgePublic };
