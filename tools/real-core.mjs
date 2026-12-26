/* Design: The backtest at real lines. The line recorder keeps what both bookmakers showed for every match, from the first line to the last. Here each of these matches is
   worked out again, twice: as it stood at the moment of the first line and at the moment of the last one, only from matches that were over by then. So the backtest does not wait
   for the engine's own predictions, and every rule of the engine is judged on the same matches: its two modes, the meetings, the last ten matches, each market, early and late.
   SportyBet's line counts, Cloudbet's where SportyBet had none. A stake that comes back (a whole number hit exactly) counts for nothing. */
import { createRequire } from "module"; import { look } from "./lines-core.mjs"; import { RATING, follow } from "./ratings-core.mjs"; import { knownAt, actual, MARKETS } from "./backtest-core.mjs"; import { table, over, WIN, ALL } from "./tn-fast.mjs"; import { AB, tally } from "./own-core.mjs";
const need = createRequire(import.meta.url), F = need("../shared/tn-formula.js"); need("../shared/one-rule.js"); const RULE = globalThis.engineRule;
export const NUMBER = { tg: "189", gh: "187", pa: "190", pb: "191", sh: "188", ft: "204.1", fh: "203.1" }, WHEN = ["first", "last"], EDGE = F.CFG.minEdge, FEW = 300, BREAK_EVEN = 0.524;
/* one match of the recorder: { first: { market: { at, line, q, prices, book } }, last: {...} }; q: the bookmaker's own chance for the first side */
/* the lines of one market at one bookmaker: which of the two ends can be read */
const endsOf = (g, src, id) => { const x = g[src] && g[src].m && g[src].m[id]; return !x || !x.p ? 0 : ["o", "c"].filter((f) => x[f] && x[f][1] && x[f][1].length && x[f][0] < g.t && look(x[f][0], x[f][1])[4] === 0).length; };
export function linesOf(g) {
  /* LOCKED NOTE #864: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const out = { first: {}, last: {} }; for (const [k, id] of [...Object.entries(NUMBER), ["win", "186"]]) for (const [w, f] of [["first", "o"], ["last", "c"]]) for (const src of [endsOf(g, "cb", id) > endsOf(g, "sb", id) ? "cb" : "sb"] /* one bookmaker for both ends: the one that has more of them, else SportyBet */) {
    const x = g[src] && g[src].m && g[src].m[id], y = x && x.p && x[f]; if (!y || !y[1] || !y[1].length || !(y[0] < g.t)) continue; const v = look(y[0], y[1]); if (v[4] !== 0) continue; const r = y[1].find((z) => z[0] === v[1] && !(z[2] & 6)) || []; out[w][k] = { at: y[0], line: v[1], q: v[2] === null ? null : v[2] / 1e4, prices: r.length > 4 ? [r[3] / 100, r[4] / 100] : null, book: src };
  } return out;
}
/* did the first side (over, first player) win at this line; null: the stake came back */
export const wonAt = (k, line, act) => { const x = AB.has(k) ? act + line : act - line; return Math.abs(x) < 1e-9 ? null : x > 0 ? 1 : 0; };
/* the rule on the meetings, as the app has it (up to 10, 60%, shared/one-rule.js); true when it is met, false when not, null with fewer than two that decide */
export function meetings(list, k, line, first) { let hits = 0, n = 0; for (const x of list) { const w = wonAt(k, line, x[MARKETS.indexOf(k)]); if (w === null) continue; n++; if ((w === 1) === first) hits++; } return n < 2 ? null : hits >= RULE.need(n); }
/* the rule on the last ten matches: of both players, or of the one a player market is about. A, B: their matches seen from the first and from the second player of this one */
export function formOf(A, B, k, line, first) { const v = (l) => l.map((x) => { const w = wonAt(k, line, x[MARKETS.indexOf(k)]); return w === null ? 0 : (w === 1) === first ? 1 : -1; }); return RULE.form(k === "pa" ? { A: v(A) } : k === "pb" ? { B: v(B) } : { A: v(A), B: v(B) }, 0, "OVER").status === "PASS"; }
const turned = (a) => [a[0], -a[1], a[3], a[2], -a[4], a[5], -a[6]];
/* all: every stored match in plain numbers, in order of time; games: { "<match>": what the recorder has } */
export function replayLines(all, games, cfg = RATING) {
  const S = follow(cfg), out = { bets: [], wins: [], seen: Object.keys(games).length, matched: 0, turned: 0, stopped: 0, bare: 0, unrated: 0, games: 0, small: 0 }, todo = [], late = all.map((m) => [knownAt(m.row, m.bo) * 1000, m]).sort((x, y) => x[0] - y[0]), pairs = new Map(), pair = (m) => Math.min(m.h, m.a) + "," + Math.max(m.h, m.a);
  for (const m of all) { const g = games[m.id]; if (!g) continue; out.matched++; if (m.retired || g.void) { out.stopped++; continue; } if (g.hi && Number(g.hi) !== m.h) { out.turned++; continue; } const L = linesOf(Object.assign({}, g, { t: Math.min(g.t || Infinity, m.t % 86400 ? m.t * 1000 : Infinity) })); if (!WHEN.some((w) => Object.keys(L[w]).length)) { out.bare++; continue; }
    for (const w of WHEN) { const by = new Map(); for (const [k, x] of Object.entries(L[w])) { if (!by.has(x.at)) by.set(x.at, []); by.get(x.at).push([k, x]); } for (const [at, list] of by) todo.push({ at, w, m, list }); } }
  todo.sort((x, y) => x.at - y.at); let n = 0;
  /* newest played first, and as many as the rule reads of each kind of match (tour, length): one kind never pushes out another */
  /* LOCKED NOTE #347: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const put = (l, x, of, most) => { const m = of(x); let i = 0; while (i < l.length && of(l[i]).t > m.t) i++; l.splice(i, 0, x); let k = 0; for (let j = 0; j < l.length; j++) { const v = of(l[j]); if (v.bo === m.bo && v.cat === m.cat && ++k > most) { l.splice(j, 1); break; } } };
  const learn = (m) => { S.learn(m); if (!m.retired) { const p = pair(m), l = pairs.get(p) || (pairs.set(p, []), pairs.get(p)); put(l, m, (v) => v, RULE.MEETINGS); for (const [id, home] of [[m.h, 1], [m.a, 0]]) { const o = own.get(id) || (own.set(id, []), own.get(id)); put(o, [m, home], (v) => v[0], RULE.FORM); } } }, own = new Map(), judged = new Set(), none = new Set();
  for (const { at, w, m, list } of todo) {
    while (n < late.length && late[n][0] <= at) learn(late[n++][1]); const r = S.rate(m); if (!(r.nA >= 7 && r.nB >= 7)) { none.add(m.id); continue; }
    /* LOCKED NOTE #752: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const D = table(r.c, r.d, r.s, S.mix(m)), act = actual(m), met = (pairs.get(pair(m)) || []).filter((v) => v.bo === m.bo && v.cat === m.cat).slice(0, RULE.MEETINGS).map((v) => (v.h === m.h ? actual(v) : turned(actual(v)))), ten = (id, side) => (own.get(id) || []).filter(([v]) => v.bo === m.bo && v.cat === m.cat).slice(0, RULE.FORM).map(([v, home]) => (home === side ? actual(v) : turned(actual(v)))), fA = ten(m.h, 1), fB = ten(m.a, 0); if (!m.app && !judged.has(m.id)) out.small++; judged.add(m.id);
    for (const [k, x] of list) { const base = { match: m.id, w, k, t: m.t, app: m.app, tour: m.cat, at: x.at, line: x.line, q: x.q }; if (k === "win") { out.wins.push(Object.assign(base, { p: D[WIN] / D[ALL], won: m.sa > m.sb ? 1 : 0 })); continue; }
      const p = over(D, k, AB.has(k) ? -x.line : x.line), y = wonAt(k, x.line, act[MARKETS.indexOf(k)]); if (!(p > 0 && p < 1)) continue; const first = p >= 0.5; out.bets.push(Object.assign(base, { p: first ? p : 1 - p, first, won: y === null ? null : (y === 1) === first ? 1 : 0, price: x.prices ? x.prices[first ? 0 : 1] : null, met: meetings(met, k, x.line, first), form: formOf(fA, fB, k, x.line, first) })); } }
  out.games = judged.size; for (const id of judged) none.delete(id); out.unrated = none.size; return out;
}
/* the ways of the engine: which bets it would have made */
const plays = (b) => b.p >= 0.5 + EDGE;
export const WAYS = [["every market, no rule", () => true], ["Normal", plays], ["Hard (meetings and form)", (b) => plays(b) && b.met !== false && b.form], ["the meetings alone", (b) => plays(b) && b.met !== false], ["both, players who met twice or more", (b) => plays(b) && b.met === true && b.form], ["form, players who met less", (b) => plays(b) && b.met === null && b.form],
  ["from 55%", (b) => b.p >= 0.55], ["from 58%", (b) => b.p >= 0.58], ["from 61%", (b) => b.p >= 0.61], ["meetings met", (b) => plays(b) && b.met === true], ["meetings not met", (b) => plays(b) && b.met === false]];
/* the share of wins that the prices really taken ask for; without a price that of 1.91 */
export const asked = (bets) => { const l = bets.filter((b) => b.won !== null && b.price > 1); return Math.max(BREAK_EVEN, l.length ? l.reduce((s, b) => s + 1 / b.price, 0) / l.length : 0); };
/* a way is proven when it wins clearly more than the price asks, before and since: 300 matches, at least 60 of them in each part, and twice its uncertainty above in both parts */
/* LOCKED NOTE #398: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* LOCKED NOTE #426: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function verdict(bets, cut) { const parts = [bets.filter((b) => b.t < cut), bets.filter((b) => b.t >= cut)].map(tally), all = tally(bets); if (all.matches < FEW) return { state: "too few", all, parts }; return { state: parts.every((t) => t.matches >= FEW / 5 && t.share - 2 * t.se > 0.5) && all.share - 2 * all.se > asked(bets) ? "PROVEN" : all.share + 2 * all.se < 0.5 ? "worse than a coin toss" : "not proven", all, parts }; }
/* does the line come our way after we chose a side at the first one? In games for the totals and handicaps, from the side we took */
export function follows(bets) { const last = new Map(bets.filter((b) => b.w === "last").map((b) => [b.match + b.k, b])), l = []; for (const b of bets) { if (b.w !== "first" || !plays(b)) continue; const e = last.get(b.match + b.k); if (!e || !(e.at > b.at)) continue; const by = (AB.has(b.k) ? b.line - e.line : e.line - b.line) * (b.first ? 1 : -1), q = b.q !== null && e.q !== null ? (e.q - b.q) * (b.first ? 1 : -1) : 0; l.push({ match: b.match, d: Math.abs(by) > 1e-9 ? Math.sign(by) : Math.abs(q) >= 0.01 ? Math.sign(q) : 0 }); } const t = tally(l.filter((x) => x.d).map((x) => ({ match: x.match, won: x.d > 0 ? 1 : 0 }))); return { n: l.length, still: l.length - t.n, toward: t }; }
/* the bookmaker's winner price against our own win chance: how far each was off */
export function winners(wins) { const loss = (p, y) => -Math.log(Math.max(1e-6, y ? p : 1 - p)), l = wins.filter((x) => x.q > 0 && x.q < 1); if (!l.length) return null; const d = l.map((x) => loss(x.p, x.won) - loss(x.q, x.won)), a = d.reduce((s, x) => s + x, 0) / d.length; return { n: l.length, ours: l.reduce((s, x) => s + loss(x.p, x.won), 0) / l.length, theirs: l.reduce((s, x) => s + loss(x.q, x.won), 0) / l.length, more: a, se: Math.sqrt(d.reduce((s, x) => s + (x - a) ** 2, 0)) / d.length }; }
/* what 100 on each brought back, at the price of the moment */
export function money(bets) { const l = bets.filter((b) => b.won !== null && b.price > 1), by = new Map(); if (!l.length) return null; const back = l.reduce((s, b) => s + b.won * b.price, 0) / l.length; for (const b of l) by.set(b.match, (by.get(b.match) || 0) + b.won * b.price - back); let v = 0; for (const x of by.values()) v += x * x; return { n: l.length, back: 100 * back, se: 100 * Math.sqrt(v) / l.length }; }
