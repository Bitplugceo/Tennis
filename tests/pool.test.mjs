/* Ratings / category pool (tools/pool-fit.mjs): page history rows -> pool rows -> ratings, Elo, categories. */
import { poolRowOf, mergePool, fitPool, POOL_KEEP_DAYS } from "../tools/pool-fit.mjs";
let pass = 0, fail = 0; const failures = [];
const ok = (name, cond, detail) => { if (cond) pass++; else { fail++; failures.push(name + (detail ? " — " + detail : "")); } };
const D = 864e5, now = Date.UTC(2026, 11, 17);

/* a page history row as fromGismo / finishMatch leave it */
const pr = (id, daysAgo, h, a, sets, extra) => Object.assign({ id: "sr:match:" + id, t: now - daysAgo * D, h, a, hid: 100 + id, aid: 200 + id, sets, lg: "ATP Challenger Test, Country Men Singles", tourCat: "Challenger", gender: "men", ground: "Hardcourt outdoor" }, extra || {});
const r1 = poolRowOf(pr(1, 3, "Strong, Sam", "Weak, Will", [[6, 2], [6, 3]]));
ok("pool row: page row -> finals shape (Ended, set score, competitor ids)", r1 && r1.st === "Ended" && r1.ss === "2:0" && r1.hid === "sr:competitor:101" && r1.cat === "Challenger" && / men$/.test(r1.tn), JSON.stringify(r1));
ok("pool row: doubles, broken scores and rows without players are dropped", poolRowOf(pr(2, 3, "A / B", "C / D", [[6, 2], [6, 3]])) === null && poolRowOf(pr(3, 3, "X", "Y", [[6, 6]])) === null && poolRowOf({ id: "x" }) === null);

const merged = mergePool([Object.assign({}, r1, { ss: "old" }), poolRowOf(pr(4, POOL_KEEP_DAYS + 2, "Old, Ole", "Gone, Gus", [[6, 1], [6, 1]]))], [r1, poolRowOf(pr(5, 1, "New, Nia", "Weak, Will", [[6, 4], [3, 6], [6, 4]]))], now);
ok("merge: one row per match (newer copy wins), nothing older than a year, oldest first", merged.length === 2 && merged[0].id === "sr:match:1" && merged[0].ss === "2:0" && merged[1].id === "sr:match:5", JSON.stringify(merged.map((r) => r.id + r.ss)));

/* a small league: Strong beats everyone easily, Mid beats Weak, Weak loses to all; 6 rounds */
const rows = []; let id = 10;
for (let k = 0; k < 6; k++) {
  rows.push(poolRowOf(pr(id++, 5 + k, "Strong, Sam", "Mid, Max", [[6, 2], [6, 3]])));
  rows.push(poolRowOf(pr(id++, 5 + k, "Mid, Max", "Weak, Will", k === 0 ? [[6, 4], [4, 6], [6, 3]] : [[6, 4], [7, 5]])));
  rows.push(poolRowOf(pr(id++, 5 + k, "Strong, Sam", "Weak, Will", [[6, 0], [6, 1]])));
}
const F = fitPool(mergePool([], rows, now), now);
const r = (n) => F.ratings[n][0];
ok("fit: opponent-adjusted ratings order the players and count their matches", r("sam strong") > r("max mid") && r("max mid") > r("weak will") && F.ratings["sam strong"][1] === 12, JSON.stringify(F.ratings));
ok("fit: competitor ids point at the rated name", F.ids["sr:competitor:110"] === "sam strong" && F.ids["sr:competitor:210"] === "max mid");
ok("fit: Elo per gender, strongest on top", F.elo["sam strong"][0] > F.elo["weak will"][0] && F.elo["sam strong"][1] === 12, JSON.stringify(F.elo));
ok("fit: category stats from the last 60 days, labelled as the pool", F.cats.Challenger && F.cats.Challenger.n === 18 && F.cats.Challenger.src === "Sportradar pool" && F.matches === 18 && F.from === "2026-12-07", JSON.stringify(F.cats));

/* backtest (audit issue 5): chronological, nothing after a match is used for it; tiny samples never change constants */
{ const BT = await import("../tools/backtest.mjs");
  const big = []; let j = 1000; const names = ["A, a", "B, b", "C, c", "D, d"];
  for (let k = 0; k < 40; k++) { const h = names[k % 4], a = names[(k + 1) % 4]; big.push(poolRowOf(pr(j++, 80 - k, h, a, k % 5 === 0 ? [[6, 4], [3, 6], [6, 2]] : [[6, 3], [7, 5]]))); }
  const cases = BT.prepare(big.filter(Boolean));
  const firstCase = cases[0], before = big.filter((r) => r && r.t < firstCase.t);
  const gamesOf = (nm) => before.filter((r) => r.h === nm || r.a === nm).slice(-10).reduce((s, r) => { const f = r.g.reduce((x, g) => [x[0] + g[0], x[1] + g[1]], [0, 0]); return s + f[0] + f[1]; }, 0);
  const caseRow = big.find((r) => r && r.t === firstCase.t);
  ok("backtest: each match only sees the matches before it", cases.length > 0 && firstCase.A[0] + firstCase.A[1] === gamesOf(caseRow.h) && firstCase.B[0] + firstCase.B[1] === gamesOf(caseRow.a), JSON.stringify(firstCase && { A: firstCase.A, B: firstCase.B }));
  const res = BT.run(big.filter(Boolean), now);
  ok("backtest: with under 100 held-out matches it never recommends a change", res.change === false && /keep the current constants/.test(res.verdict) && Number.isFinite(res.trainCurrent), res.verdict); }

/* upgrade 3: surface Elo from the pool's court; upgrade 4: the fatigue fit finds a planted effect and refuses thin data */
{ const PF = await import("../tools/pool-fit.mjs");
  ok("surface: Sportradar grounds map to hard / clay / grass", PF.surfaceOf("Clay") === "clay" && PF.surfaceOf("Hardcourt indoor") === "hard" && PF.surfaceOf("Grass") === "grass" && PF.surfaceOf("") === null);
  const sr = []; let q = 5000; for (let k = 0; k < 8; k++) { sr.push(poolRowOf(pr(q++, 40 - k, "Clay, Carl", "Hard, Hank", [[6, 2], [6, 2]], { ground: "Clay" }))); sr.push(poolRowOf(pr(q++, 40 - k, "Hard, Hank", "Clay, Carl", [[6, 2], [6, 2]], { ground: "Hardcourt outdoor" }))); }
  const S = fitPool(mergePool([], sr, now), now).eloS, c = S["carl clay"], h = S["hank hard"];
  ok("surface Elo: each player is stronger on the surface he wins on, with his match counts per surface", c && h && c[2] > h[2] && h[0] > c[0] && c[3] === 8 && c[1] === 8 && c[5] === 0, JSON.stringify(S));
  ok("fatigue: games and matches before a match are counted from the days before it only", JSON.stringify(PF.loadOf([{ t: now - 2 * D, games: 20 }, { t: now - 5 * D, games: 30 }, { t: now - 9 * D, games: 25 }, { t: now + D, games: 99 }], now)) === JSON.stringify({ g7: 50, m3: 1 }) && PF.gamesOf([[6, 4], [4, 6], [10, 8]]) === 20);
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const sim = []; for (let i = 0; i < 4000; i++) { const off = (rnd() - 0.5) * 2, g = Math.round((rnd() - 0.5) * 8), m = Math.round((rnd() - 0.5) * 3), z = off - 0.3 * g; sim.push({ off, g, m, y: rnd() < 1 / (1 + Math.exp(-z)) ? 1 : 0 }); }
  const Fg = PF.fitFatigue(sim);
  ok("fatigue fit: recovers a planted -0.3 per 10 games (used) and no match-count effect (not used)", Fg.g && Math.abs(Fg.g.b + 0.3) < 3 * Fg.g.se && Fg.g.use === true && Fg.m && Fg.m.use === false, JSON.stringify(Fg));
  const thin = PF.fitFatigue(sim.slice(0, 120));
  ok("fatigue fit: under 300 matches nothing is marked usable", thin.n === 120 && !(thin.g && thin.g.use) && !(thin.m && thin.m.use), JSON.stringify(thin)); }

/* upgrade 5: the backtest's paired held-out gain is current minus best per match */
{ const BT = await import("../tools/backtest.mjs");
  ok("backtest: paired gain of a setting against itself is zero", (() => { const big = []; let j = 7000; const names = ["A, a", "B, b", "C, c", "D, d"]; for (let k = 0; k < 40; k++) big.push(poolRowOf(pr(j++, 80 - k, names[k % 4], names[(k + 1) % 4], k % 5 === 0 ? [[6, 4], [3, 6], [6, 2]] : [[6, 3], [7, 5]]))); const cs = BT.prepare(big.filter(Boolean)); const p = BT.paired(cs, BT.DEFAULTS, BT.DEFAULTS); return cs.length > 0 && p.n === cs.length && p.gain === 0; })()); }

console.log(`pool tests: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((f) => console.log("  FAIL " + f)); process.exitCode = 1; }
