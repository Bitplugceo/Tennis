/* Browser regression: nothing on the page waits for anything it does not need. Lines show while the stats are still
   loading, Run pressed early starts by itself once, a saved prediction (NO PLAY included) fills Auto Parlay without a
   request or a new prediction, it is dropped as soon as something it was made from changes, the page downloads only what is
   new, and the tracker keeps one match's picks together. Synthetic data only, nothing leaves the page. */
import { createRequire } from "module"; const require = createRequire(import.meta.url); const { chromium } = require("playwright");
import fs from "fs"; import path from "path"; import { fileURLToPath } from "url";
import * as L from "../worker/sb-lines.js";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 900))); } };
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sb-event-77651972.json"), "utf8")), ev = raw.data || raw;
const endToday = (Math.floor((Date.now() + 36e5) / 864e5) + 1) * 864e5 - 36e5; /* the end of the app's day, Nigerian time */
const today = Object.assign({}, ev, { estimateStartTime: Date.now() + Math.min(3 * 3600e3, (endToday - Date.now()) / 2) });
const SNAP = L.buildSnapshot([{ bizCode: 10000, data: { totalNum: 1, tournaments: [{ events: [today] }] } }], { pages: 1, totalNum: 1 });
let calls = [], snapDelay = 0;
const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.addInitScript(() => { try { if (!localStorage.getItem("TN_LEAGUE_TRUST_V1")) localStorage.setItem("TN_LEAGUE_TRUST_V1", JSON.stringify({ ok: true, leagues: {}, fetchedAt: Date.now() })); } catch (_e) {} }); /* the league records are there, as on a phone that has asked the learner; without them every pick is held (tests/league-hold-page.test.mjs) */
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
const json = (r, b, status = 200) => r.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(b) });
await page.route("**/*", async (r) => {
  const u = r.request().url(); if (u.startsWith("file:")) return r.continue();
  const q = new URL(u), p = q.pathname; calls.push(p + q.search);
  if (p.includes("/lock/v1/")) return json(r, { ok: true, configured: false });
  if (p === "/sporty/snapshot") { if (snapDelay) await new Promise((s) => setTimeout(s, snapDelay)); return json(r, Number(q.searchParams.get("have")) >= SNAP.at ? { ok: true, same: true, at: SNAP.at } : SNAP); }
  if (p === "/tn/picks" || p === "/tn/ledger" || p === "/tn/predictions") return json(r, { ok: true, rows: [], stored: 1, at: Date.now() });
  if (p === "/tn/fast") return json(r, { ok: true, rows: {} });
  return r.abort();
});
await page.goto("file://" + path.join(__dirname, "..", "index.html"));
await page.waitForFunction(() => window.BBAutoParlay && window.tnRequestRun && AppState.fixtures && AppState.fixtures.length, { timeout: 40000 }).catch(() => {}); await page.waitForTimeout(2500);
const firstPulls = calls.filter((x) => /^\/tn\/(picks|ledger)\?/.test(x));

/* 1. lines at once, stats still loading, Run queued */
const A = await page.evaluate(async () => {
  engineRule.setMode("normal");
  const mk = (w, l, i) => ({ gW: w, gL: l, t: Date.now() - (i + 1) * 5 * 864e5, home: true, m: { id: "h" + i } });
  window.__stats = 0; window.__slow = 2000;
  fetchStats = async function () { window.__stats++; const f = AppState.fixture, lg = curLeague(); await new Promise((r) => setTimeout(r, window.__slow)); if (AppState.fixture !== f) return;
    AppState.hist = { A: Array.from({ length: 10 }, (_, i) => mk(13, 7, i)), B: Array.from({ length: 10 }, (_, i) => mk(9, 12, i)) }; AppState.histFull = AppState.hist; AppState.h2h = []; AppState.ratings = null;
    AppState.lastFetch = { league: lg.key, A: f.home, B: f.away, nA: 10, nB: 10 }; };
  window.__runs = 0; const real = runEngine; runEngine = function () { window.__runs++; window.__hist = !!(AppState.hist && AppState.hist.A && AppState.hist.A.length); return real.apply(this, arguments); };
  await loadFixtures(0); const s = document.getElementById("fixtureSelect"); s.value = AppState.fixtures[0].eventId;
  document.getElementById("tgMarket").value = ""; const t0 = performance.now(); onFixtureSelect();
  while (!document.getElementById("tgMarket").value && performance.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 10));
  const line = document.getElementById("tgMarket").value, lineMs = performance.now() - t0;
  const p = [tnRequestRun(), tnRequestRun(), tnRequestRun()], early = window.__runs, note = document.getElementById("results").textContent;
  const done = await Promise.all(p);
  return { n: AppState.fixtures.length, line, lineMs, early, note, runs: window.__runs, done, hist: window.__hist, text: document.getElementById("results").textContent };
});
ok("the line is on screen while the stats still load", A.line === "22.5" && A.lineMs < 800, A);
ok("Run pressed early is remembered, not refused", A.early === 0 && /Predicting as soon as/.test(A.note) && A.runs === 1 && A.hist === true, A);
ok("only the last press runs", JSON.stringify(A.done) === "[false,false,true]", A.done);
ok("the result is on screen", /Total Games/.test(A.text) && !/Predicting as soon/.test(A.text), A.text);

/* 2. Auto Parlay fills from the saved prediction */
calls = [];
const G = `(() => { const f = AppState.fixtures[0], T = BBAutoParlay._t; return { key: "k", value: f.eventId, home: f.home, away: f.away, eventDate: new Date(f.start).toISOString(), dayKey: T.dayKeyOf(0), league: f.lkey, status: "pending" }; })()`;
const one = (prep) => page.evaluate(async ({ G, prep }) => {
  const T = BBAutoParlay._t; T.load(); T.ctx.want = true; if (prep) (0, eval)(prep); const g = (0, eval)(G), s0 = window.__stats; await T.predictOne(g);
  return { status: g.status, src: g.src || "", err: g.err, best: g.best && { mk: g.best.marketKey, pick: g.best.pick, line: g.best.line, grade: g.best.grade, win: g.best.win, book: !!g.best.book }, n: (g.alts || []).length, sig: !!g.sig, stats: window.__stats - s0, keys: Object.keys(g.best || {}).filter((k) => /odds|price|^ev$/i.test(k)) };
}, { G, prep });
const wipe = "g_tracker.picks.length = 0; ";
const again = await one(wipe);
ok("it comes from the saved prediction, without stats, requests or a new run", again.src === "saved" && again.status === "play" && again.stats === 0 && calls.filter((x) => !/^\/tn\/(picks|ledger)|[?&]brain=1/.test(x)).length === 0, { again, calls });
ok("the leg can be booked and carries no price", again.best && again.best.book && again.keys.length === 0 && again.sig, again);
await page.evaluate(() => { window.__slow = 0; });
const saved = await page.evaluate(() => JSON.stringify(tnSavedMap()));
const drop = "g_tnSaved = {}; localStorage.removeItem(TN_SAVED_KEY); ";
const fresh = await one(wipe + drop), r3 = (b) => b && Object.assign({}, b, { win: Math.round(b.win * 1000) / 1000 });
ok("the same match predicted again gives the same leg", fresh.src === "" && fresh.stats === 1 && JSON.stringify(r3(fresh.best)) === JSON.stringify(r3(again.best)) && fresh.n === again.n, [again, fresh]);
const restore = "g_tnSaved = " + saved + "; " + wipe;
const np = await one(restore + "Object.values(g_tnSaved).forEach((x) => x.r.forEach((z) => { z.pk = ''; z.g = ''; }))");
ok("a match that is all NO PLAY is not predicted again either", np.src === "saved" && np.status === "noplay" && np.stats === 0, np);

/* 3. anything it was made from changed: predicted again */
const used = (prep) => page.evaluate(({ restore, prep }) => { (0, eval)(restore); (0, eval)(prep || "0"); const f = AppState.fixtures[0]; return !!tnSavedRows(tnSbEvent(__tnSbSnap, f.eventId), TN_LEAGUES[f.lkey]); }, { restore, prep });
const all = (s) => "Object.values(g_tnSaved).forEach((x) => { " + s + " })";
ok("unchanged: used", await used() === true);
ok("main line moved: not used", await used(all("x.r.find((z) => z.k === 'tg').ln = 23.5")) === false);
ok("other mode: not used", await used(all("x.m = 'meetings-form-1'")) === false);
ok("other model build: not used", await used(all("x.b = 'old'")) === false);
ok("minimum edge changed: not used", await used(all("x.r.forEach((z) => { z.nd += 0.005; })")) === false);
ok("league pause changed: not used", await used(all("x.p = 1")) === false);
ok("too old: not used", await used(all("x.at = Date.now() - TN_SAVED_MAX_AGE_MS - 1")) === false);
ok("one listed market without a saved prediction: not used", await used(all("x.r = x.r.filter((z) => z.k !== 'gh')")) === false);

/* 4. a pick tracked earlier fills the table while its line is still listed */
const track = (line) => one(wipe + drop + "g_tracker.picks.push({ signature: 'auto|x', eventId: AppState.fixtures[0].eventId, eventDate: AppState.fixtures[0].start, createdAt: Date.now(), marketKey: 'tg', market: 'Total Games', side: 'UNDER', pick: 'UNDER " + line + "', line: " + line + ", displayLineUsed: " + line + ", grade: 'A', prob: 0.7, auto: true, resultStatus: 'pending' })");
const T1 = await track(22.5), T2 = await track(40.5);
ok("an automatic pick reaches Auto Parlay with its win chance", T1.src === "tracked" && T1.status === "play" && Math.abs(T1.best.win - 0.7) < 1e-9 && T1.stats === 0, T1);
ok("a pick on a line that is no longer listed is predicted again", T2.src === "" && T2.stats === 1, T2);

/* 5. a match that moved: only that one goes back to pending */
const M = await page.evaluate(async ({ G }) => { const T = BBAutoParlay._t, S = T.state(), g = (0, eval)(G), dk = g.dayKey; S.cfg.leagues = [g.league]; S.games = { k: g }; T.ctx.want = true; await T.predictOne(g); const a = g.status; await T.recheckSaved(dk); const b = g.status; g.sig.tg = [99]; await T.recheckSaved(dk); return [a, b, g.status]; }, { G });
ok("an unmoved line keeps the saved result, a moved line predicts again", M[0] === M[1] && M[2] === "pending", M);

/* 6. the line list answers from memory while it is renewed */
snapDelay = 1500; calls = [];
const R = await page.evaluate(async () => { g_sbSnapAt = Date.now() - 5 * 60000; const t0 = performance.now(), s = await tnSbSnapshot(); const ms = performance.now() - t0; await new Promise((r) => setTimeout(r, 2200)); return { ms, n: s.events.length }; });
ok("a renewal never makes the page wait", R.ms < 200 && R.n === 1, R);
ok("a renewal asks only whether anything is newer", calls.filter((x) => x.startsWith("/sporty/snapshot")).every((x) => /have=\d+/.test(x)), calls);
snapDelay = 0;

/* 7. small downloads: everything once, then only what is new */
ok("the first sync reads the whole range", firstPulls.length > 0 && firstPulls.filter((x) => !/after=/.test(x)).length > 0, firstPulls);
calls = []; await page.evaluate(async () => { g_tracker.picks = [{ signature: "z", eventId: "sr:match:1", eventDate: Date.now() + 36e5, createdAt: Date.now(), marketKey: "tg", side: "OVER", line: 20.5, pick: "OVER 20.5", resultStatus: "pending", synced: true }]; await pullWorkerPicks(); await pullWorkerPicks(); });
const later = calls.filter((x) => x.startsWith("/tn/picks?"));
ok("later syncs ask only for what was stored or settled since", later.length === 2 && /after=\d+/.test(later[1]), later);

/* 8. tracker: picks of one match stay together, newest kickoff first in each group; a pick with no result after a week goes */
const K = await page.evaluate(async () => { const H = 36e5, now = Date.now(), mk = (id, mkk, t, st, at) => ({ signature: id + mkk, eventId: "sr:match:" + id, homeTeam: "H" + id, awayTeam: "A" + id, league: "L", marketKey: mkk, market: mkk, side: "OVER", line: 20.5, pick: "OVER 20.5", grade: "B", prob: 0.6, eventDate: t, createdAt: at, resultStatus: st });
  g_tracker.picks = [mk(1, "tg", now + H, "pending", 1), mk(2, "tg", now + 2 * H, "pending", 2), mk(1, "ft", now + H, "pending", 3), mk(2, "pa", now + 2 * H, "pending", 4), mk(3, "tg", now - 8 * 24 * H, "pending", 5)];
  const n = tnPruneOldPicks(); document.getElementById("trackerToggleBtn").click(); renderTracker(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))); const txt = document.getElementById("trackerModal").innerText; const ids = (txt.match(/\bH[12]\b/g) || []).join(""); document.getElementById("trackerCloseBtn").click();
  return { n, left: g_tracker.picks.length, ids, icon: getComputedStyle(document.getElementById("trackerResultsBtn")).fontSize }; });
ok("a pick with no result a week after its match is dropped", K.n === 1 && K.left === 4, K);
ok("the picks of one match are listed together", /^(H1H1H2H2|H2H2H1H1)$/.test(K.ids), K);
ok("the results icon is smaller than the others", K.icon === "15px", K);
ok("no page errors", errors.length === 0, errors.slice(0, 3));
await browser.close();
console.log((fail ? "FAIL" : "PASS") + " tennis instant page: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
