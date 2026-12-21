/* TN-EDGE-LM-V1 (owner order #111): the tennis minimum edge is learnt per league + market from the settled ledger. 120 rows
   in that league and market, 47 minimums tried, the best on the older 70% must beat the current one on the newest 30%.
   Synthetic rows only. Run: node tests/edge-learn.test.mjs */
import { EDGE_RULES as R, edgeRowsOfRecord, edgeGrid, tuneEdge, tuneAll, edgePublic, unitsAt } from "../worker/edge-learn.js";
import { edgeLearnPass, edgeLearnGet, edgeRowsOfLedger } from "../worker/backend.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const DAY = 864e5, now = Date.parse("2026-12-21T12:00:00Z");
let seed = 11; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

/* the grid */
const G = edgeGrid();
ok(G.length === 47 && G[0] === 0.005 && G[46] === 0.12, "47 minimums from 0.5 to 12 points (" + G.length + ", " + G[0] + "-" + G[G.length - 1] + ")");

/* ledger -> learner rows */
const grade = (q) => q.res;
const rec = { league: "ATP Challenger Lima", start: now - DAY, eventId: "sr:match:1", conf: "High", markets: [
  { k: "tg", line: 20.5, side: "OVER", s1: 0.55, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "Over 20.5", res: "win" },          /* played, edge 5 pts */
  { k: "gh", line: -2.5, side: "A", s1: 0.52, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "NO PLAY", res: "win" },               /* NO PLAY on the edge (2 pts < 3) */
  { k: "pa", line: 11.5, side: "UNDER", s1: 0.40, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "NO PLAY", res: "loss" },          /* NO PLAY with 10 pts: held back by something else */
  { k: "pb", line: 9.5, side: "OVER", s1: 0.60, push: 0, o1: 1.4, o2: 2.9, fair1: 0.66, pick: "NO PLAY", res: "win" },            /* price under 1.55 */
  { k: "sh", line: -1.5, side: "B", s1: 0.40, push: 0, o1: null, o2: null, fair1: null, pick: "B -1.5", res: "loss" },           /* no price: vs 50%, 1.80 */
  { k: "ft", line: 9.5, side: "OVER", s1: 0.51, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "NO PLAY", xb: 1, res: "win" },       /* xb: mode / H2H */
  { k: "fh", line: -1.5, side: "A", s1: 0.6, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "NO PLAY", heldPick: "A -1.5", res: "loss" } /* paused league: a play */
] };
const rows = edgeRowsOfRecord(rec, grade), by = Object.fromEntries(rows.map((r) => [r.mk, r]));
ok(by.tg && by.tg.play && Math.abs(by.tg.diff - 0.05) < 1e-9 && by.tg.price === 1.9, "a played pick: edge 5 pts at 1.90 " + JSON.stringify(by.tg));
ok(by.gh && !by.gh.play && Math.abs(by.gh.diff - 0.02) < 1e-9 && by.gh.win, "a winning NO PLAY under the minimum counts (a lower minimum would have won it) " + JSON.stringify(by.gh));
ok(!by.pa, "NO PLAY with enough edge (held back by something else) is left out");
ok(!by.pb, "a side priced under 1.55 is left out (blocked at any minimum)");
ok(by.sh && by.sh.price === null && Math.abs(by.sh.diff - 0.1) < 1e-9, "no price: edge vs 50%, price left for the 1.80 reference " + JSON.stringify(by.sh));
ok(!by.ft, "held back by mode / H2H (xb) is left out");
ok(by.fh && by.fh.play, "a paused league's held pick counts as a play");
ok(edgeRowsOfRecord(Object.assign({}, rec, { conf: "Low" }), grade).length === 0, "low confidence: nothing counts (blocked at any minimum)");
ok(edgeRowsOfRecord({ league: "L", start: now, markets: [{ k: "tg", line: 20.5, side: "OVER", s1: 0.5, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, d: 0.07, me: 0.08, pick: "NO PLAY", res: "win" }] }, grade)[0].diff === 0.07, "the stored edge (d) and its minimum (me) are used when present");
ok(unitsAt([{ diff: 0.04, win: true, price: null }], 0.03).u === 0.8, "no price counts at 1.80");

/* the tuner on synthetic rows: edge 0-10 pts; below 5 pts the pick wins 40% at 1.90, from 5 pts 70% */
const mkRows = (n, lg, mk, fn, t0) => Array.from({ length: n }, (_, i) => { const diff = Math.round(rnd() * 0.10 * 10000) / 10000; return { lg, mk, id: lg + mk + i, t: (t0 || now - 100 * DAY) + i * 3600e3, diff, price: 1.9, play: diff >= 0.03, win: fn(diff) }; });
const real = (d) => rnd() < (d < 0.05 ? 0.30 : 0.75), noise = () => rnd() < 1 / 1.9; /* noise: break-even at 1.90, no minimum helps */
seed = 3; let res = tuneEdge(mkRows(119, "A", "tg", real), null, now);
ok(/^waiting 119\/120/.test(res.state.status) && res.state.v === 0.03 && !res.log, "119 rows: waiting, 3 pts kept (" + res.state.status + ")");
seed = 3; res = tuneEdge(mkRows(120, "A", "tg", real), null, now);
ok(!/^waiting/.test(res.state.status) && res.state.searched === 47, "120 rows: all 47 minimums tried (" + res.state.status + ")");
seed = 4; res = tuneEdge(mkRows(500, "A", "tg", real), null, now);
ok(res.log && res.log.action === "raised" && res.state.v >= 0.045 && res.state.v <= 0.055, "a real pattern: raised to about 5 pts (" + res.state.v + ", " + (res.log && res.log.reason) + ")");
/* lowering: winning NO PLAYs between 1 and 3 pts */
const low = (d) => rnd() < (d < 0.01 ? 0.3 : 0.72);
seed = 5; const resL = tuneEdge(mkRows(500, "A", "gh", low), null, now);
ok(resL.log && resL.log.action === "lowered" && resL.state.v <= 0.0125, "winning NO PLAYs at 1-3 pts: lowered (" + resL.state.v + ")");
/* noise never proven */
let noisy = 0; for (let s = 1; s <= 20; s++) { seed = s * 977; if (tuneEdge(mkRows(300, "A", "tg", noise), null, now).log) noisy++; }
ok(noisy <= 1, "pure noise (break-even): at most 1 change in 20 seeds (" + noisy + ")");
/* rollback: the next 20+ plays at the new value lose and the old value did better */
const prev = { v: 0.05, prev: 0.03, changedAt: now - 10 * DAY, rolledBack: false };
seed = 6; const base = mkRows(200, "A", "tg", real, now - 110 * DAY), lose = Array.from({ length: 40 }, (_, i) => ({ lg: "A", mk: "tg", id: "x" + i, t: now - 9 * DAY + i * 3600e3, diff: i % 2 ? 0.06 : 0.035, price: 1.9, play: true, win: i % 2 === 0 || i % 4 === 1 }));
res = tuneEdge(base.concat(lose), prev, now);
ok(res.log && res.log.action === "rollback" && res.state.v === 0.03, "a losing change is rolled back (" + JSON.stringify(res.log) + ")");

/* never pooled: league B (noise) is not moved by league A's pattern; 60 + 60 rows of one market do not reach 120 */
seed = 8; const all = mkRows(600, "League A", "tg", real).concat(mkRows(500, "League B", "tg", noise)).concat(mkRows(60, "League C", "ft", real)).concat(mkRows(60, "League D", "ft", real));
const doc = tuneAll(all, null, now), pub = edgePublic(doc);
ok(pub["League A"] && pub["League A"].tg && pub["League A"].tg.v >= 0.045, "League A tg learnt on its own rows (" + JSON.stringify(pub["League A"]) + ")");
ok(!(pub["League B"] && pub["League B"].tg), "League B tg is not moved by League A (" + JSON.stringify(doc.counts["League B"]) + ")");
ok(/waiting 60\/120/.test(doc.counts["League C"].ft.status) && /waiting 60\/120/.test(doc.counts["League D"].ft.status), "60 + 60 rows of one market in two leagues: both still waiting");
ok(doc.changelog[0] && doc.changelog[0].league === "League A" && doc.changelog[0].market === "tg", "the change is logged with its league and market");
/* a second pass with no new rows changes nothing */
const doc2 = tuneAll(all, doc, now + DAY);
ok(doc2.leagues["League A"].tg.v === doc.leagues["League A"].tg.v, "a second pass keeps the learnt value");

/* the worker pass on the stored ledger */
const store = new Map(); const env = { BRAIN_BUCKET: { get: async (k) => store.has(k) ? { text: async () => store.get(k), json: async () => JSON.parse(store.get(k)), etag: "e", httpEtag: "e" } : null, put: async (k, v) => { store.set(k, String(v)); return {}; }, list: async ({ prefix }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }) } };
const recOf = (i) => ({ eventId: "sr:match:" + i, start: now - DAY + i * 60e3, at: now - DAY, league: "ATP Challenger Lima", conf: "High", result: { sets: [[6, 4], [6, 3]], mtb: false, sa: 2, sb: 0 },
  markets: [{ k: "tg", line: 18.5, side: "UNDER", s1: 0.46, push: 0, o1: 1.9, o2: 1.9, fair1: 0.5, pick: "NO PLAY" }] }); /* 19 games: Under 18.5 loses; edge 4 pts, NO PLAY held back by something else -> left out */
const recs = {}; for (let i = 0; i < 5; i++) { const r = recOf(i); if (i % 2) { r.markets[0].s1 = 0.48; } recs[r.eventId] = r; }
ok(edgeRowsOfLedger(Object.values(recs)).length === 2, "ledger rows: NO PLAY with 2 pts counted (graded loss), with 4 pts left out (" + edgeRowsOfLedger(Object.values(recs)).length + ")");
store.set("tennis/v2/ledger/" + new Date(now - DAY).toISOString().slice(0, 10) + ".json", JSON.stringify({ rows: recs }));
const before = await edgeLearnGet(env);
ok(before.ok && before.at === 0 && Object.keys(before.minEdge).length === 0, "before the first pass: no learnt values, the page keeps 3 pts");
const pr = await edgeLearnPass(env, now), got = await edgeLearnGet(env);
ok(pr.rows === 2 && got.ok && got.counts["ATP Challenger Lima"].tg.n === 2 && Object.keys(got.minEdge).length === 0, "worker pass: counts per league + market, nothing learnt below 120 (" + JSON.stringify(pr) + ")");
console.log("edge learner tests: " + pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
