/* TN-EDGE-LM-V1 (owner order #111, 21 Dec 2026: "the learner must require each market for each league separately, e.g. 120
   for one league's 1H alone, not 120 1H from all leagues ... test many configurations ... what would have made this lost game
   won? if that setting works better than the current one, that's it"). The tennis minimum edge ("Pick needs edge of at
   least 3 points over the fair %") was one fixed value for every league and market. This learner gives each league + market
   its own value, from the settled prediction ledger the worker already keeps:

     rows       one per settled match and market with a line: the side the engine chose, its edge (model no-push % minus the
                bookmaker's fair %, or minus 50% when the line had no price), the price of that side (1.80 when there was none,
                LEARN-NOPRICE-V1) and the result. NO PLAY rows count: a winning NO PLAY is "won" by a lower minimum.
                Rows a lower minimum could not have played anyway are left out: low or very low confidence, a price under the
                1.55 floor, and NO PLAY rows held back by anything else than the edge (mode, H2H, mapping; field xb, or an
                edge already at the minimum it needed).
     needs      120 settled rows in THAT league + market inside the last 120 days.
     search     every minimum from 0.5 to 12 points in 0.25-point steps (47 values) replayed on every row. The best on the
                older 70% (at least 15 plays) must beat the current value on the newest 30% (at least 8 plays) by >= 0.02
                units a row with a one-sided p <= 0.05 (paired per-row gain). Ties go to the value nearest the current one.
     rollback   after a change, once 20 plays are made at the new value: if they lost units and the old value would have done
                better on the same games, the old value comes back.
   Every change and rollback goes to the change log the learner page shows. Pure functions here; the pass is in backend.js. */
export const EDGE_RULES = Object.freeze({ minRows: 120, lo: 0.005, hi: 0.12, step: 0.0025, start: 0.03, trainShare: 0.7, minTrainPlays: 15, minTestPlays: 8,
  minGain: 0.02, alpha: 0.05, rollbackAfter: 20, windowDays: 120, defaultOdds: 1.80, priceFloor: 1.55 });
const R0 = EDGE_RULES;
const round4 = (x) => Math.round(x * 10000) / 10000;

/* one learner row per settled market of a ledger record; grade(q, rec) returns "win" | "loss" | "push" | null */
export function edgeRowsOfRecord(rec, grade) {
  const out = [];
  if (!rec || !rec.league || !Array.isArray(rec.markets)) return out;
  const lowConf = rec.conf === "Low" || rec.conf === "Very low";
  rec.markets.forEach((q) => {
    if (!q || !q.k || !q.side || q.line === null || q.line === undefined || !Number.isFinite(Number(q.line))) return;
    const s1 = Number(q.s1), push = Number(q.push) || 0; if (!Number.isFinite(s1) || !(1 - push > 0)) return;
    const first = q.side === "OVER" || q.side === "A", pS1 = s1 / (1 - push), pSide = first ? pS1 : 1 - pS1;
    const o1 = Number(q.o1), o2 = Number(q.o2), priced = o1 > 1 && o2 > 1 && Number.isFinite(Number(q.fair1));
    const fairSide = priced ? (first ? Number(q.fair1) : 1 - Number(q.fair1)) : 0.5;
    const diff = Number.isFinite(Number(q.d)) ? Number(q.d) : pSide - fairSide;
    const price = priced ? (first ? o1 : o2) : null;
    const played = !!((q.pick && q.pick !== "NO PLAY") || q.heldPick);
    const me = Number.isFinite(Number(q.me)) ? Number(q.me) : R0.start;
    if (lowConf || q.xb) return;                                   /* blocked for another reason at any minimum */
    if (price !== null && price < R0.priceFloor) return;            /* under the price floor at any minimum */
    if (!played && diff >= me - 1e-9) return;                       /* NO PLAY with enough edge: held back by something else */
    const g = grade(q, rec); if (g !== "win" && g !== "loss") return;
    out.push({ lg: String(rec.league), mk: String(q.k), t: Number(rec.start), id: String(rec.eventId || ""), diff: round4(diff), price, play: played, win: g === "win" });
  });
  return out;
}

const qualifies = (r, c) => r.diff >= c - 1e-9;
const rowRet = (r, c) => (!qualifies(r, c) ? 0 : r.win ? (r.price || R0.defaultOdds) - 1 : -1);
export function unitsAt(rows, c) {
  let k = 0, w = 0, u = 0;
  rows.forEach((r) => { if (!qualifies(r, c)) return; k++; if (r.win) { w++; u += (r.price || R0.defaultOdds) - 1; } else u -= 1; });
  return { k, w, u: Math.round(u * 100) / 100 };
}
function erfc(x) { const t = 1 / (1 + 0.5 * Math.abs(x)), y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? y : 2 - y; }
/* paired per-row gain of minimum b over minimum a on the same rows (units) and its one-sided p (normal approximation) */
export function pairedGain(rows, b, a) {
  const d = rows.map((r) => rowRet(r, b) - rowRet(r, a)), n = d.length;
  if (!n) return { n: 0, mean: 0, p: 1 };
  const m = d.reduce((x, y) => x + y, 0) / n, v = n > 1 ? d.reduce((x, y) => x + (y - m) * (y - m), 0) / (n - 1) : 0, se = Math.sqrt(v / n);
  const z = se > 0 ? m / se : (m > 0 ? Infinity : 0), p = 0.5 * erfc(z / Math.SQRT2);
  return { n, mean: round4(m), p: round4(p) };
}
export function edgeGrid(R) {
  R = R || R0; const out = [];
  for (let i = 0; ; i++) { const c = round4(R.lo + i * R.step); if (c > R.hi + 1e-9) break; out.push(c); }
  return out;
}
const pts = (c) => (Math.round(c * 1000) / 10) + " pts";
/* one league + market: { state, log | null, n } */
export function tuneEdge(rows, prev, now, R) {
  R = R || R0;
  const set = rows.slice().sort((a, b) => a.t - b.t), n = set.length, plays = set.filter((r) => r.play).length;
  const cur = prev && Number.isFinite(prev.v) ? prev.v : R.start;
  const state = Object.assign({}, prev || {}, { v: cur, n, plays, noPlays: n - plays, checkedAt: now });
  if (n < R.minRows) return { state: Object.assign(state, { status: "waiting " + n + "/" + R.minRows }), log: null, n };
  if (prev && Number.isFinite(prev.prev) && prev.changedAt && !prev.rolledBack) {
    const after = set.filter((r) => r.t > prev.changedAt), nw = unitsAt(after, cur), old = unitsAt(after, prev.prev);
    if (nw.k >= R.rollbackAfter) {
      if (nw.u < 0 && nw.u < old.u) {
        return { state: Object.assign(state, { v: prev.prev, prev: cur, changedAt: now, rolledBack: true, status: "rolled back" }), n,
          log: { action: "rollback", from: cur, to: prev.prev, reason: `next ${nw.k} plays at ${pts(cur)}: ${nw.w}W ${nw.k - nw.w}L (${nw.u} units); ${pts(prev.prev)} would have made ${old.u} units on the same games` } };
      }
      state.prev = undefined; state.changedAt = undefined;
    } else return { state: Object.assign(state, { status: "checking the last change (" + nw.k + "/" + R.rollbackAfter + " plays)" }), log: null, n };
  }
  const cut = Math.floor(n * R.trainShare), train = set.slice(0, cut), test = set.slice(cut), cands = edgeGrid(R);
  let best = cur, bestU = unitsAt(train, cur);
  cands.forEach((c) => { if (Math.abs(c - cur) < 1e-9) return; const u = unitsAt(train, c); if (u.k < R.minTrainPlays) return;
    if (u.u > bestU.u + 1e-9 || (best !== cur && Math.abs(u.u - bestU.u) <= 1e-9 && Math.abs(c - cur) < Math.abs(best - cur))) { best = c; bestU = u; } });
  state.searched = cands.length;
  if (best === cur) return { state: Object.assign(state, { status: "kept (none of " + cands.length + " values beat " + pts(cur) + " on the older 70%)" }), log: null, n };
  const tb = unitsAt(test, best), tc = unitsAt(test, cur), g = pairedGain(test, best, cur);
  if (tb.k < R.minTestPlays || !(tb.u > tc.u)) return { state: Object.assign(state, { status: "kept (" + pts(best) + " did not beat " + pts(cur) + " on the newest 30%)" }), log: null, n };
  if (!(g.mean >= R.minGain) || !(g.p <= R.alpha)) return { state: Object.assign(state, { status: "kept (" + pts(best) + " beat " + pts(cur) + " on the newest 30% by " + g.mean + " units a row, p=" + g.p + ": not proven; needs >= " + R.minGain + " and p <= " + R.alpha + ")" }), log: null, n };
  return { state: Object.assign(state, { v: best, prev: cur, changedAt: now, rolledBack: false, status: best > cur ? "raised" : "lowered" }), n,
    log: { action: best > cur ? "raised" : "lowered", from: cur, to: best, reason: `${n} settled rows (${n - plays} NO PLAY), ${cands.length} values tried. Older 70%: ${bestU.u} units at ${pts(best)} vs ${unitsAt(train, cur).u} at ${pts(cur)}. Newest 30%: ${tb.u} vs ${tc.u} (gain ${g.mean} a row, p=${g.p})` } };
}
/* every league + market of the ledger rows; prev = the stored document */
export function tuneAll(rows, prev, now, R) {
  R = R || R0; const groups = new Map(), seen = new Set();
  rows.forEach((r) => { const k = r.lg + "|" + r.mk + "|" + r.id; if (r.id && seen.has(k)) return; seen.add(k); const g = r.lg + "\u0001" + r.mk; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
  const old = (prev && prev.leagues) || {}, leagues = {}, counts = {}, log = ((prev && prev.changelog) || []).slice();
  groups.forEach((list, g) => {
    const [lg, mk] = g.split("\u0001"), p = old[lg] && old[lg][mk], res = tuneEdge(list, p, now, R);
    (counts[lg] = counts[lg] || {})[mk] = { n: res.n, plays: res.state.plays, noPlays: res.state.noPlays, status: res.state.status };
    if (res.n >= R.minRows || p) (leagues[lg] = leagues[lg] || {})[mk] = res.state;
    if (res.log) log.unshift(Object.assign({ at: now, league: lg, market: mk }, res.log));
  });
  /* a league + market whose rows aged out keeps its learnt value (it is not pooled with anything) */
  Object.keys(old).forEach((lg) => Object.keys(old[lg] || {}).forEach((mk) => { if (!(leagues[lg] && leagues[lg][mk])) (leagues[lg] = leagues[lg] || {})[mk] = old[lg][mk]; }));
  return { ok: true, at: now, leagues, counts, changelog: log.slice(0, 100), rows: rows.length, rules: R };
}
/* what the page reads: only values that are learnt (120+ rows) and differ from the starting value */
export function edgePublic(doc) {
  const out = {};
  Object.entries((doc && doc.leagues) || {}).forEach(([lg, ms]) => Object.entries(ms || {}).forEach(([mk, s]) => {
    if (s && Number.isFinite(s.v) && s.v >= R0.lo - 1e-9 && s.v <= R0.hi + 1e-9 && Math.abs(s.v - R0.start) > 1e-9) (out[lg] = out[lg] || {})[mk] = { v: s.v, n: s.n, status: s.status };
  }));
  return out;
}
export default { EDGE_RULES, edgeRowsOfRecord, unitsAt, pairedGain, edgeGrid, tuneEdge, tuneAll, edgePublic };
