/* Chronological backtest of the strength constants (audit issue 5, 17 Dec 2026).

   Replays the ratings / category pool (tools/pool-fit.mjs; GET /tn/pool) in date order. For every match, each player's
   last 10 matches BEFORE it (nothing after it is ever used) give the game share, H2H comes from earlier meetings, the
   gap is converted exactly (TNEngine.gapForShareLogit) and the one scoreline distribution is scored on what happened:
   log-likelihood of the actual total games, game margin, first-set score and winner (lower "loss" is better).
   Held-out matches use the rating gap instead, with ratings fitted on the training days only, once both players have
   5 rated matches (the page's ratingMinN, engine/tn-app-v2.js); the grid fit on the training days keeps the game share.

   Grid: tau (match-day variation), n0 (game-share prior), h2hK (H2H shrinkage). The grid is fitted on every match
   except the last 30 days, then the best setting and the current constants are both scored on those held-out 30 days.
   A constant changes only when the held-out score improves by more than twice the standard error of the paired
   per-match difference (and with 100+ held-out matches); with BACKTEST_APPLY=1 such a setting is sent to the worker
   (POST /tn/pool?part=params) and the page reads it with the ratings. Otherwise this tool only reports.

     node tools/backtest.mjs                    reads the pool from the tennis worker
     node tools/backtest.mjs pool.json          reads a saved pool ({ rows: [...] })
     BACKTEST_OUT=docs/BACKTEST.md node tools/backtest.mjs   also writes the report */
import fs from "fs";
import TNEngine from "../engine/tn-engine.js";
import { finalOf, catStats, nameKey, fitRatings } from "../worker/results.js";

export const DEFAULTS = { tau: 0.35, n0: 4, h2hK: 8 }, CURRENT = DEFAULTS; /* the engine's starting values (TN_V2) */
export const GRID = { tau: [0.2, 0.35, 0.5, 0.65], n0: [2, 4, 8], h2hK: [4, 8, 16] };
const DAY = 864e5, HOLDOUT_DAYS = 30, MIN_PRIOR = 5, WIN = 10;
const logit = (p) => Math.log(p / (1 - p));

/* per match: what the model needs from the past (computed once, used by every grid point) */
export function prepare(rows, cut) {
  const done = rows.map((r) => ({ r, f: finalOf(r) })).filter((x) => x.f && !x.f.mtb).sort((a, b) => a.r.t - b.r.t);
  const past = new Map(), cases = [];
  const cats = catStats(done.filter((x) => !(x.r.t >= cut)).map((x) => x.r)); /* category centres from matches before the held-out window only */
  for (const { r, f } of done) {
    const ka = nameKey(r.h), kb = nameKey(r.a), pa = past.get(ka) || [], pb = past.get(kb) || [];
    const C = cats[r.cat] && cats[r.cat].n >= 30 ? cats[r.cat] : null; /* a thin category has no reliable centre */
    if (pa.length >= MIN_PRIOR && pb.length >= MIN_PRIOR && C) {
      const last = (list) => list.slice(-WIN);
      const sum = (list) => list.reduce((s, m) => [s[0] + m.w, s[1] + m.l], [0, 0]);
      const h2h = pa.filter((m) => m.opp === kb).slice(-5).map((m) => Math.log((m.w + 0.5) / (m.l + 0.5)));
      cases.push({ t: r.t, cat: r.cat, C, bo: f.bestOf, A: sum(last(pa)), B: sum(last(pb)), h2h, f, ka, kb });
    }
    const add = (k, w, l, opp) => { const L = past.get(k) || []; L.push({ w, l, opp }); past.set(k, L); };
    add(ka, f.gA, f.gB, kb); add(kb, f.gB, f.gA, ka);
  }
  return cases;
}

const calCache = new Map(), distCache = new Map();
const cal = (C) => { const k = C.avgTotal + "|" + C.p3; if (!calCache.has(k)) calCache.set(k, TNEngine.calibrateCategory(C.avgTotal, C.p3, "bo3-tb7")); return calCache.get(k); };
function dist(c, d, s, bo) {
  const q = (x) => Math.round(x * 50) / 50, k = [q(c), q(d), q(s), bo].join("|"); /* 0.02 grid: far below the model's own uncertainty */
  if (!distCache.has(k)) {
    if (distCache.size > 20000) distCache.clear();
    const D = TNEngine.gapDistribution(q(c), q(d), q(s), bo === 5 ? "bo5-tb7" : "bo3-tb7", null), first = new Map();
    D.first.forEach((p, key) => { const [a, b] = key.split(","); first.set(a + "," + b, (first.get(a + "," + b) || 0) + p); }); /* exact joint first-set score */
    distCache.set(k, { M: TNEngine.marginals(D), first });
  }
  return distCache.get(k);
}
/* mean negative log-likelihood of the four outcomes, per match */
export function score(cases, P) { const L = losses(cases, P); return L.length ? L.reduce((s, x) => s + x, 0) / L.length : null; }
export function losses(cases, P) {
  const out = [];
  for (const x of cases) {
    const share = (g) => (g[0] + P.n0 * 6) / (g[0] + g[1] + P.n0 * 12), sA = share(x.A), sB = share(x.B);
    let xg = x.rg !== undefined ? x.rg : logit(sA) - logit(sB); /* the page's input: the rating gap once both players are rated (engine/tn-app-v2.js lines 113-115) */
    if (x.h2h.length) xg += x.h2h.reduce((s, y) => s + (y - xg), 0) / (x.h2h.length + P.h2hK);
    const v = (g, s) => 1 / ((g[0] + g[1] + P.n0 * 12) * s * (1 - s)), seX = Math.sqrt(v(x.A, sA) + v(x.B, sB));
    const c = cal(x.C).c, d = TNEngine.gapForShareLogit(c, xg), seD = seX / Math.max(0.2, TNEngine.shareSlope(c, d));
    const { M, first } = dist(c, d, Math.sqrt(seD * seD + P.tau * P.tau), x.bo), f = x.f, s0 = f.sets[0];
    const pr = (m, k) => Math.max(1e-9, m.get(k) || 0);
    out.push(-Math.log(pr(M.T, f.total)) - Math.log(pr(M.M, f.gA - f.gB)) - Math.log(pr(first, s0[0] + "," + s0[1])) - Math.log(Math.max(1e-9, f.sa > f.sb ? M.win : 1 - M.win)));
  }
  return out;
}
/* paired held-out gain (current minus best, per match) with its standard error: a change needs gain > 2 SE */
export function paired(cases, A, B) {
  const a = losses(cases, A), b = losses(cases, B), d = a.map((x, i) => x - b[i]), n = d.length; if (n < 2) return { n, gain: null, se: null };
  const m = d.reduce((s, x) => s + x, 0) / n, se = Math.sqrt(d.reduce((s, x) => s + (x - m) * (x - m), 0) / (n - 1) / n);
  return { n, gain: m, se };
}
export function run(rows, now, currentIn) {
  const CURRENT = currentIn || DEFAULTS;
  const cut = (now || Date.now()) - HOLDOUT_DAYS * DAY, cases = prepare(rows, cut);
  const train = cases.filter((x) => x.t < cut), hold = cases.filter((x) => x.t >= cut);
  const RT = {}; Object.entries(fitRatings(rows.filter((r) => r.t < cut))).forEach(([nm, v]) => { RT[nameKey(nm)] = v; }); /* ratings from the training days only, keyed as tools/pool-fit.mjs keys them */
  hold.forEach((x) => { const a = RT[x.ka], b = RT[x.kb]; if (a && b && a[1] >= 5 && b[1] >= 5) x.rg = a[0] - b[0]; }); /* ratingMinN 5, as the page */
  const grid = []; GRID.tau.forEach((tau) => GRID.n0.forEach((n0) => GRID.h2hK.forEach((h2hK) => grid.push({ tau, n0, h2hK }))));
  const fitted = grid.map((P) => ({ P, train: score(train, P) })).filter((x) => x.train !== null).sort((a, b) => a.train - b.train);
  const best = fitted[0] ? fitted[0].P : null;
  const res = { at: new Date(now || Date.now()).toISOString(), cases: cases.length, train: train.length, holdout: hold.length, current: CURRENT, best,
    trainCurrent: score(train, CURRENT), trainBest: fitted[0] ? fitted[0].train : null, holdCurrent: best ? score(hold, CURRENT) : null, holdBest: best ? score(hold, best) : null };
  const same = best && best.tau === CURRENT.tau && best.n0 === CURRENT.n0 && best.h2hK === CURRENT.h2hK;
  const pd = best && !same ? paired(hold, CURRENT, best) : { n: hold.length, gain: null, se: null }; res.gain = pd.gain; res.se = pd.se;
  res.change = !!(best && !same && res.holdCurrent !== null && res.holdBest !== null && hold.length >= 100 && pd.se !== null && pd.gain > 2 * pd.se);
  res.verdict = !best ? "not enough matches yet" : hold.length < 100 ? `keep the current constants: only ${hold.length} held-out matches (needs 100)` : same ? "keep the current constants: they are already the best training setting"
    : res.change ? `change to tau ${best.tau}, n0 ${best.n0}, h2hK ${best.h2hK}: held-out ${res.holdBest.toFixed(4)} vs ${res.holdCurrent.toFixed(4)} (gain ${pd.gain.toFixed(4)} per match, more than twice its standard error ${pd.se.toFixed(4)})`
    : `keep the current constants: the best training setting does not beat them on the held-out days by more than twice the standard error${pd.gain !== null ? ` (gain ${pd.gain.toFixed(4)}, SE ${pd.se.toFixed(4)})` : ""}`;
  return res;
}
export function report(res) {
  const f = (x) => (x === null || x === undefined ? "—" : x.toFixed(4));
  return `# Tennis strength backtest\n\nGenerated ${res.at} by tools/backtest.mjs from the Sportradar pool (player form and H2H use only earlier matches; category centres use only matches before the held-out ${HOLDOUT_DAYS} days).\n\n` +
    `Matches scored: ${res.cases} (training ${res.train}, held-out last ${HOLDOUT_DAYS} days ${res.holdout}).\n` +
    `Score: mean negative log-likelihood of total games, game margin, first-set score and winner (lower is better).\n` +
    `Not modelled: the page's optional surface and recency weighting (engine/tn-app-v2.js tnV2Strength).\n\n` +
    `| Setting | tau | n0 | h2hK | training | held-out |\n|---|---|---|---|---|---|\n` +
    `| current${res.current === DEFAULTS ? "" : " (applied earlier)"} | ${res.current.tau} | ${res.current.n0} | ${res.current.h2hK} | ${f(res.trainCurrent)} | ${f(res.holdCurrent)} |\n` +
    (res.best ? `| best on training | ${res.best.tau} | ${res.best.n0} | ${res.best.h2hK} | ${f(res.trainBest)} | ${f(res.holdBest)} |\n` : "") +
    `\n**Verdict:** ${res.verdict}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    let rows, live = null; const W = process.env.TN_WORKER_URL || "https://thebetceo-tennis.dianatiaseca6.workers.dev";
    /* ENGINE-LOCK-V3: the workflow's unlock token (masked) rides on every worker request */
    const LOCK = String(process.env.ENGINE_LOCK_TOKEN || "").trim(), nf = globalThis.fetch;
    const fetch = (u, o) => nf(LOCK && u.indexOf("/lock/v1/") < 0 ? u + (u.indexOf("?") >= 0 ? "&" : "?") + "lk=" + encodeURIComponent(LOCK) : u, o);
    if (process.argv[2]) rows = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).rows;
    else {
      const r = await fetch(W + "/tn/pool"), j = await r.json().catch(() => null);
      if (!r.ok || !j || !Array.isArray(j.rows)) throw new Error("pool read failed: HTTP " + r.status + (j && j.error ? " " + j.error : "")); /* exit 1: no report is written or committed */
      rows = j.rows;
      /* the constants the page uses now (a setting applied by an earlier run, else the engine's starting values) */
      try { const j = await (await fetch(W + "/tn/ratings?names=")).json(); if (j && j.params) live = { tau: j.params.tau, n0: j.params.n0, h2hK: j.params.h2hK }; } catch (_e) { live = null; }
    }
    const t = Date.now(), res = run(rows, Date.now(), live); res.seconds = Math.round((Date.now() - t) / 1000);
    /* upgrade 5 (18 Dec 2026): a setting that passed (100+ held-out matches, paired gain > 2 SE) is sent to the worker
       and the page uses it from its next ratings read. Nothing is sent otherwise. */
    if (res.change && process.env.BACKTEST_APPLY === "1" && !process.argv[2]) {
      const r = await fetch(W + "/tn/pool?part=params", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({}, res.best, { gain: res.gain, se: res.se, n: res.holdout })) });
      res.applied = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
      res.verdict += res.applied && res.applied.ok ? " — applied: the page uses it from its next ratings read" : " — NOT applied: " + JSON.stringify(res.applied);
    }
    console.log(JSON.stringify(res)); const md = report(res); console.log(md);
    if (process.env.BACKTEST_OUT) fs.writeFileSync(process.env.BACKTEST_OUT, md);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  })().catch((e) => { console.error(e); process.exit(1); });
}
