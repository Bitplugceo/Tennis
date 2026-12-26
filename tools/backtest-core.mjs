/* Design: The replay. Every past match is worked out again as the app would have done it that day: only from matches that had ended before it began, with the
   live formula of shared/tn-formula.js. Beside it stand the app's other strength models, other settings, and plain averages. The formula's two inputs are a
   level c (how strongly serving rules in such a match) and a gap d between the players; all seven markets follow from them. */
import { createRequire } from "module"; const require = createRequire(import.meta.url), E = require("../engine/tn-engine.js"), F = require("../shared/tn-formula.js");
import { table, chance, mean, over as overAt, gapForWin, speedUp } from "./tn-fast.mjs"; import { scoreboard, newCalls, call } from "./scoreboard.mjs"; import { catStats, fitRatings } from "../worker/results.js"; import { scoreRow, offered } from "./season-store.mjs";
export const MARKETS = ["tg", "gh", "pa", "pb", "sh", "ft", "fh"], LATER_FROM = Date.UTC(2025, 6, 1) / 1000, DAY = 86400; /* a setting is chosen on the matches before this day and proved on those since */
speedUp(); const K = MARKETS.length, logit = (p) => Math.log(p / (1 - p)), SURF = ["", "hard", "clay", "grass", "carpet"], GENDER = ["", "men", "women"], low = (p) => -Math.log(Math.max(1e-9, p));
export const surf = (code) => SURF[code & 7] || "";
/* a match counts as known four hours after its start, a long one after six; a match that says midnight counts from the next day on */
export const knownAt = (r, bo) => (r[1] % DAY === 0 ? r[1] + DAY : r[1] + (bo === 5 ? 6 : 4) * 3600);

/* one played match in plain numbers */
export function plain(r, tours) {
  /* LOCKED NOTE #324: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const T = tours[r[2]] || ["", "", 0, 0, 3], n = r[5].length, a = r[5], b = r[6], over = (x, y) => r[7] !== 1 || (x >= 6 && x - y >= 2) || (x === 7 && y === 6), sa = a.filter((x, i) => x > b[i] && over(x, b[i])).length, sb = r[7] === 1 ? b.filter((x, i) => x > a[i] && over(x, a[i])).length : n - sa, mtb = n === 3 && sa !== sb && Math.max(sa, sb) === 2 && (Math.max(a[2], b[2]) >= 10 || Math.max(a[2], b[2]) === 1); let gA = 0, gB = 0;
  for (let i = 0; i < n; i++) if (mtb && i === 2) { if (a[i] > b[i]) gA++; else gB++; } else { gA += a[i]; gB += b[i]; }
  return { id: r[0], t: r[1], tour: T, cat: T[0], name: T[1], surface: T[2], gender: T[3], bo: Math.max(sa, sb) === 3 || (r[7] === 1 && Number(T[4]) === 5) ? 5 : 3, h: r[3], a: r[4], sets: a.map((x, i) => [x, b[i]]), sa, sb, gA, gB, mtb, retired: r[7] === 1, app: offered(T), row: r };
}

export const actual = (m) => [m.gA + m.gB, m.gA - m.gB, m.gA, m.gB, m.sa - m.sb, m.sets[0][0] + m.sets[0][1], m.sets[0][0] - m.sets[0][1]];

/* the settings that belong to a match before anything is known about the players */
export function start(m, cats, gen) {
  const own = cats[m.cat], pool = gen[m.gender] || gen[0]; if (!pool) return null; const C = Object.assign({ cat: "" }, F.category(own, pool)); C.avgTotal = Math.round(C.avgTotal * 20) / 20; C.p3 = Math.round(C.p3 * 200) / 200;
  return { C, cal: F.calibrate(C), format: F.format(m.cat + " - " + m.name, m.bo, C, false) };
}

/* the app's ways, as [name, (x) => { c, d, s }]; the first one played until 23 Dec 2026, the player ratings, which play now, are put in front by backtest-job.mjs */
const same = (x, y) => Object.assign({}, x, y), way = (name, params, fn) => [name, (x) => fn(same(x, { params }))];
const st = (x, wf, win) => { const r = F.strength(x, win || F.CFG.window, x.cal, wf), tau = F.par(x, "tau"); return { c: x.cal.c, d: r.d, s: Math.sqrt(r.seD * r.seD + tau * tau) }; };
const age = (half) => (x) => (v) => Math.pow(0.5, Math.max(0, x.now - v.t) / (half * 864e5)), floor = (w) => (x) => (v) => (surf(v.g) === surf(x.ground) && (v.g & 8) === (x.ground & 8) ? 1 : w);
/* LOCKED NOTE #401: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const elo = (x, r) => { if (!r) return null; const d = gapForWin(x.cal.c, E.eloExpected(r[0], r[1]), x.base.s, x.format.mix.slice().sort((a, b) => b.w - a.w)[0].fmt); /* in the format that is played */ return d === null ? null : { c: x.cal.c, d, s: x.base.s }; };
export const WAYS = [
  ["last ten and the old ratings, as before 23 Dec 2026", (x) => st(x)], ["last ten only", (x) => st(same(x, { ratings: null }))], ["category average alone", (x) => ({ c: x.cal.c, d: 0, s: 0.6 })],
  ["surface weighted", (x) => (surf(x.ground) ? st(x, floor(F.CFG.surfaceOther)(x)) : x.base)], ["recency weighted", (x) => st(x, age(F.CFG.recencyHalfLifeDays)(x))], ["Elo", (x) => elo(x, x.elo) || x.base], ["Elo with surface", (x) => elo(x, x.eloS) || x.base],
  ["half ratings, half Elo", (x) => { const e = elo(x, x.elo); return e ? { c: x.cal.c, d: (e.d + x.base.d) / 2, s: x.base.s } : x.base; }],
  way("tau 0.2", { tau: 0.2 }, st), way("tau 0.5", { tau: 0.5 }, st), way("tau 0.65", { tau: 0.65 }, st), way("n0 2", { n0: 2 }, st), way("n0 8", { n0: 8 }, st), way("h2hK 4", { h2hK: 4 }, st), way("h2hK 16", { h2hK: 16 }, st), ["no head-to-head", (x) => st(same(x, { h2h: [] }))],
  ["last five", (x) => st(same(x, { ratings: null }), null, 5)], ["last twenty", (x) => st(same(x, { ratings: null }), null, 20)],
  ["only the newest five meetings", (x) => st(same(x, { h2h: (x.h2h || []).slice(0, 5) }))],
].map(([name, make]) => ({ name, make }));

/* walks through all matches in order of time and hands over each one the app would have had, with everything it would have known */
export function* walk(rows, tours, opt = {}) {
  const all = rows.map((r) => plain(r, tours)), hist = new Map(), pairs = new Map(), get = (m, k) => m.get(k) || (m.set(k, []), m.get(k)), late = all.map((m) => [knownAt(m.row, m.bo), m]).sort((x, y) => x[0] - y[0]); let n = 0, week = null, ratings = {}, cats = {}, gen = {}, catDay = null; const elos = [0, 1, 2].map(() => E.createEloPool()), done = [];
  const level = (c) => (/^(atp|wta)$/i.test(c) ? "main" : /challenger|125k/i.test(c) ? "challenger" : /itf/i.test(c) ? "itf" : "other");
  const learn = (m) => {
    for (const [me, op, w, l, home] of [[m.h, m.a, m.gA, m.gB, true], [m.a, m.h, m.gB, m.gA, false]]) { const L = get(hist, me); L.unshift({ id: m.id, t: m.t * 1000, gW: w - (m.mtb && (home ? m.sa > m.sb : m.sb > m.sa) ? 1 : 0), gL: l - (m.mtb && (home ? m.sb > m.sa : m.sa > m.sb) ? 1 : 0), op, cat: m.cat, gender: m.gender, bo: m.bo, g: m.surface, retired: m.retired, home }); if (L.length > 1 && L[0].t < L[1].t) L.sort((x, y) => y.t - x.t); if (L.length > 50) L.length = 50; }
    if (m.retired) return; done.push(m); if (m.app) try { const pool = elos[m.gender], at = Math.max(m.t * 1000, pool.last || 0); pool.update({ t: at, a: m.h, b: m.a, winner: m.sa > m.sb ? "a" : "b", surface: surf(m.surface) === "carpet" ? "hard" : surf(m.surface) || null, level: level(m.cat), slam: /\b(australian open|french open|roland garros|us open|wimbledon)\b/i.test(m.name) && !/qualif/i.test(m.name) }); pool.last = at; } catch (_e) { /* out of order: left out */ }
  };
  for (const m of all) {
    while (n < late.length && late[n][0] <= m.t) learn(late[n++][1]);
    if (m.retired || !m.app || m.t < (opt.from || 0)) continue;
    const w = Math.floor(m.t / (7 * DAY)), d = Math.floor(m.t / DAY);
    if (d !== catDay) { catDay = d; const L = []; for (let i = done.length - 1; i >= 0 && done[i].t >= m.t - 75 * DAY; i--) if (done[i].app && done[i].t >= m.t - 60 * DAY) L.push(done[i]); const shape = (f) => L.map((x) => Object.assign(scoreRow(x.row), { h: "a", a: "b", cat: f(x) })), by = catStats(shape((x) => x.cat)), g = catStats(shape((x) => String(x.gender))); cats = by; gen = { 0: Object.values(catStats(shape(() => "all")))[0], 1: g[1], 2: g[2] }; }
    if (w !== week) { week = w; const L = []; for (let i = done.length - 1; i >= 0 && done[i].t >= m.t - 380 * DAY; i--) if (done[i].app && done[i].t >= m.t - 365 * DAY) L.push(Object.assign(scoreRow(done[i].row), { h: String(done[i].h), a: String(done[i].a), cat: done[i].cat, tn: GENDER[done[i].gender] })); ratings = fitRatings(L); }
    const S = start(m, cats, gen); if (!S) continue;
    const fits = (v) => !v.retired && v.bo === m.bo && v.cat === m.cat && v.gender === m.gender, A = (hist.get(m.h) || []).filter(fits), B = (hist.get(m.a) || []).filter(fits), pool = elos[m.gender], eA = pool.players.get(m.h), eB = pool.players.get(m.a), sk = { 1: "hard", 2: "clay", 3: "grass", 4: "hard" }[m.surface & 7];
    yield { m, all: { A: hist.get(m.h) || [], B: hist.get(m.a) || [] }, X: { cal: S.cal, C: S.C, format: S.format, now: m.t * 1000, ground: m.surface, histFull: { A: A.slice(0, 20), B: B.slice(0, 20) }, h2h: A.filter((v) => v.op === m.a).slice(0, 10), ratings: ratings[String(m.h)] && ratings[String(m.a)] ? { A: ratings[String(m.h)], B: ratings[String(m.a)] } : null,
      elo: eA && eB && eA.n >= 10 && eB.n >= 10 ? [eA.r, eB.r] : null, eloS: eA && eB && eA.n >= 10 && eB.n >= 10 && sk && eA.ns[sk] >= 5 && eB.ns[sk] >= 5 ? [(eA.r + eA.surf[sk]) / 2, (eB.r + eB.surf[sk]) / 2] : null } };
  }
}
/* plays the past again. part of parts: this thread works out only its share of the matches, all threads walk the same way */
/* extra(m): numbers of a match worked out beforehand, handed to the ways as x.rate */
export function replay(rows, tours, ways = WAYS, part = 0, parts = 1, opt = {}) {
  const W = ways.length, board = scoreboard(K, W), two = () => [0, 1].map(() => MARKETS.map(newCalls)), out = { judged: 0, thin: 0, rated: 0, first: 0, last: 0, by: {}, calls: [two(), two()] }, loss = new Float64Array(K * W), miss = new Float64Array(K * W);
  for (const x of walk(rows, tours, opt)) {
    const { m, X } = x; if (Math.min(X.histFull.A.length, X.histFull.B.length) < 7) { out.thin += part ? 0 : 1; if (!opt.thin) continue; }
    /* LOCKED NOTE #400: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (Math.floor(m.t / (7 * DAY)) % parts !== part) continue; /* a whole week stays with one thread: its matches count as one group */ const block = m.t >= LATER_FROM ? 1 : 0, act = actual(m); X.base = st(X); X.more = x.all; X.m = m; X.rate = opt.rates ? opt.rates.get(m.id) : null;
    for (let w = 0; w < W; w++) { const y = ways[w].make(X), D = table(y.c, y.d, y.s, y.mix || X.format.mix); for (let k = 0; k < K; k++) { const name = MARKETS[k]; loss[k * W + w] = low(chance(D, name, act[k])); miss[k * W + w] = Math.abs(act[k] - mean(D, name)); if (w < 2) { for (const l of lines(k, X)) { const o = overAt(D, name, l), over = o >= 0.5; call(out.calls[block][w][k], over ? o : 1 - o, act[k] > l === over); } } } }
    board.add(Math.floor(m.t / (7 * DAY)), block, loss, miss); out.judged++; if (X.ratings && X.ratings.A[1] >= 5 && X.ratings.B[1] >= 5) out.rated++; out.first = out.first || m.t; out.last = m.t;
    for (const part of [m.cat, m.gender === 2 ? "women" : "men", ["", "hard", "clay", "grass", "carpet"][m.surface & 7] || "ground not known"]) { const b = (out.by[part] = out.by[part] || { n: 0, d: new Float64Array(W), dd: new Float64Array(W) }); b.n++; for (let w = 1; w < W; w++) { let s = 0; for (let k = 0; k < K; k++) s += loss[k * W + w] - loss[k * W]; b.d[w] += s; b.dd[w] += s * s; } }
  }
  board.done(); out.cells = board.cells; return out;
}
/* a plain line for each market: the .5 line that an average match of the category goes over and under about equally often; handicaps at fixed steps */
const evens = new Map(); function lines(k, X) {
  if (k === 1) return [-5.5, -3.5, -1.5, 1.5, 3.5, 5.5]; if (k === 4) return [-1.5, 1.5]; if (k === 6) return [-2.5, -1.5, 1.5, 2.5];
  /* LOCKED NOTE #326: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const key = k + "," + Math.round(X.cal.c * 20) + "," + X.format.mix.map((f) => f.fmt + ":" + Math.round(f.w * 50)).join("+"); if (!evens.has(key)) { const t = table(X.cal.c, 0, 0.6, X.format.mix); let best = 0.5, gap = 1; for (let l = 0.5; l < 60; l++) { const g = Math.abs(overAt(t, MARKETS[k], l) - 0.5); if (g < gap) { gap = g; best = l; } } evens.set(key, best); } return [evens.get(key)];
}
export { K, st, logit };
