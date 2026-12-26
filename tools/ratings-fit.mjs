/* Design: Looks for the numbers of the ratings (tools/ratings-core.mjs) that come nearest to the results. They are chosen on the matches before July 2025 only; what
   they are worth on the matches since is printed beside it, never used. Reads only. CF_TOKEN=... R2_BUCKET=... node tools/ratings-fit.mjs [--minutes=20] [--start='{"luck":0.2}'] */
import { Worker, isMainThread, parentPort, workerData } from "worker_threads"; import { fileURLToPath } from "url"; import { openStore } from "./r2-store.mjs"; import { openSeasons } from "./season-store.mjs"; import { MARKETS, LATER_FROM, actual, DAY } from "./backtest-core.mjs"; import { RATING, prepare, through } from "./ratings-core.mjs"; import { table, chance } from "./tn-fast.mjs"; import { start } from "./backtest-core.mjs";
const FROM = Date.UTC(2023, 3, 1) / 1000, low = (p) => -Math.log(Math.max(1e-9, p));
/* the loss of every market, before and since; matches the app would have had, both players with seven earlier ones */
export function score(all, cfg) {
  const L = [0, 1].map(() => new Float64Array(8)), n = [0, 0];
  through(all, cfg, (m, S) => { if (!m.app || m.t < FROM) return; const r = S.rate(m); if (r.nA < 7 || r.nB < 7) return; const b = m.t >= LATER_FROM ? 1 : 0, t = table(r.c, r.d, r.s, S.mix(m)), act = actual(m); n[b]++; MARKETS.forEach((k, i) => { const l = low(chance(t, k, act[i])); L[b][i] += l; L[b][7] += l; }); });
  return { n, before: [...L[0]].map((x) => x / n[0]), since: [...L[1]].map((x) => (n[1] ? x / n[1] : 0)) };
}
if (!isMainThread) { const S = await openSeasons(openStore()), all = prepare(S.all(), S.tours); parentPort.postMessage({ ready: all.length }); parentPort.on("message", (m) => parentPort.postMessage({ id: m.id, r: score(all, m.cfg) })); }
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  /* LOCKED NOTE #828: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  { const a = process.argv.find((x) => x.startsWith("--minutes=")); if (a && !(Number(a.slice(10)) > 0)) { console.log("::error::--minutes must be a number above 0"); process.exit(1); } } /* else it ends green without having looked at anything */
  const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith("--" + n + "=")); return a ? a.slice(n.length + 3) : d; }, late = Date.now() + Number(arg("minutes", 20)) * 60e3, N = 4, W = Array.from({ length: N }, () => new Worker(fileURLToPath(import.meta.url))), wait = new Map(), free = [], jobs = []; let id = 0;
  const next = () => { while (free.length && jobs.length) free.pop().postMessage(jobs.shift()); }, run = (cfg) => new Promise((ok) => { const k = ++id; wait.set(k, ok); jobs.push({ id: k, cfg }); next(); });
  W.forEach((w) => { w.on("error", (e) => { console.log("::error::" + e.stack); process.exit(1); }); w.on("message", (m) => { if (m.ready) console.log("matches: " + m.ready); else { wait.get(m.id)(m.r); wait.delete(m.id); } free.push(w); next(); }); });
  /* LOCKED NOTE #623: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let best = Object.assign({}, RATING, JSON.parse(arg("start", "") || "{}")), t0 = Date.now(), r0 = await run(best), r = r0, step = 0.6; if (!r0.n[0] || !r0.before.every(Number.isFinite)) { console.log("::error::there are no earlier matches to fit the numbers on"); process.exit(1); } const say = (x) => "before " + x.before.map((y) => y.toFixed(4)).join(" ") + " | since " + x.since.map((y) => y.toFixed(4)).join(" ");
  console.log("one try takes " + Math.round((Date.now() - t0) / 1000) + " s; matches " + r0.n.join(" and ") + "\n" + MARKETS.join(" ") + " all\nstart: " + say(r0));
  const plus = { debut: 0.08, win: 0.08 };
  for (let round = 0; Date.now() < late && step > 0.04; round++) {
    let moved = 0; const keys = Object.keys(best);
    for (let i = 0; i < keys.length && Date.now() < late; i += 2) {
      const tries = keys.slice(i, i + 2).flatMap((k) => [1, -1].map((s) => [k, Object.assign({}, best, { [k]: plus[k] ? best[k] + s * plus[k] * step : best[k] * Math.exp(s * step) })])), R = await Promise.all(tries.map((x) => run(x[1]))), good = tries.map((x, j) => [x[0], x[1][x[0]], R[j].before[7], R[j]]).filter((x) => x[2] < r.before[7] - 1e-5).sort((x, y) => x[2] - y[2]);
      if (!good.length) continue; const one = Object.assign({}, best, { [good[0][0]]: good[0][1] }); let c = one, rc = good[0][3]; const other = good.find((x) => x[0] !== good[0][0]); if (other) { const two = Object.assign({}, one, { [other[0]]: other[1] }), r2 = await run(two); if (r2.before[7] < rc.before[7]) { c = two; rc = r2; } } best = c; r = rc; moved++;
    }
    console.log("round " + (round + 1) + " step " + step.toFixed(2) + ": " + r.before[7].toFixed(5) + " | " + r.since[7].toFixed(5) + "  " + Object.entries(best).map(([k, v]) => k + " " + +v.toPrecision(3)).join(", ")); if (moved < 2) step *= 0.55;
  }
  console.log("end: " + say(r)); process.exit(0);
}
