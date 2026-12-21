/* Whole-slate shadow run: opens the real page headless, loads today's upcoming fixtures from the worker,
   and for each one does exactly what a user does (select fixture -> Sportradar stats + lines -> Run).
   Each match's fetched stats are saved to the worker (/tn/fast) so the page can predict it instantly later
   (fast predict, like basketball).
   Design: a match is run again only when its saved prediction is missing, over 4 h old or made from a line that has
   moved since; a match without enough history is tried again every 2 h.
   Every prediction lands in the prediction ledger; any pick the page would make is tracked as AUTO
   (its own signature prefix, so it never overwrites a pick you made yourself). Both are synced to the worker,
   which settles them 24/7. Nothing is invented: a fixture with no history or no lines is simply skipped
   by the page's own rules.

     node tools/shadow-run.js                 run against the live worker
     SHADOW_MAX=10 node tools/shadow-run.js   limit the number of fixtures
     SHADOW_DRY=1 node tools/shadow-run.js    run, but do not sync anything to the worker
   Used by .github/workflows/shadow-run.yml (scheduled). */
"use strict";
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const ROOT = path.join(__dirname, ".."), MAX = Number(process.env.SHADOW_MAX) || 120, DRY = !!process.env.SHADOW_DRY;
const HORIZON_H = Number(process.env.SHADOW_HORIZON_H) || 48, RESAVE_MS = (Number(process.env.SHADOW_RESAVE_MIN) || 120) * 60e3;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "") || "index.html";
      const file = path.join(ROOT, rel); if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" }); fs.createReadStream(file).pipe(res);
    }).listen(0, "127.0.0.1", () => resolve(srv));
  });
}

(async () => {
  const srv = await serve(); const port = srv.address().port;
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(String(e && e.message || e)));
  /* every request this run makes to the tennis worker, by route: the run's own cost against Cloudflare's 100k/day */
  const wk = { n: 0, by: {} }; page.on("request", (q) => { const u = q.url(); if (!/workers\.dev/.test(u)) return; wk.n++; const k = new URL(u).pathname.replace(/\/sr:match:\d+/g, "/:id"); wk.by[k] = (wk.by[k] || 0) + 1; });
  await page.addInitScript(() => { window.TN_SHADOW = true; /* picks made here are AUTO picks with "auto|" signatures */ });
  /* ENGINE-LOCK-V3: with a PIN on the worker, the workflow unlocks it first (ENGINE_LOCK_TOKEN, masked) and the run
     uses that token like the page does: in the page's storage, and as lk= on this script's own worker requests */
  const LOCK = String(process.env.ENGINE_LOCK_TOKEN || "").trim();
  if (LOCK) {
    await page.addInitScript((t) => { try { localStorage.setItem("TN_LOCK_TOKEN_V3", JSON.stringify({ token: t, exp: Date.now() + 11 * 3600e3 })); } catch (_e) { /* storage off */ } }, LOCK);
    const nf = global.fetch; global.fetch = (u, o) => { if (typeof u === "string" && /\.workers\.dev\//.test(u) && u.indexOf("/lock/v1/") < 0) u += (u.indexOf("?") >= 0 ? "&" : "?") + "lk=" + encodeURIComponent(LOCK); return nf(u, o); };
  }
  await page.goto(`http://127.0.0.1:${port}/index.html`); await page.waitForTimeout(4000);
  /* APP-SETTINGS-V1: predict in the mode the app saved on the worker (normal / hard / strong; Hard when none is saved) */
  { const ms = await page.evaluate(() => (window.appSettings ? window.appSettings.loadForShadow() : { ok: false, mode: "hard", error: "no appSettings" })).catch((e) => ({ ok: false, mode: "hard", error: String(e && e.message || e) }));
    console.log("Prediction mode saved by the app: " + ms.mode + (ms.ok ? "" : " (default; " + ms.error + ")")); }
  /* today AND tomorrow: late in the evening the next 6 hours are mostly tomorrow's matches (17 Dec 2026: at 21:30 UTC
     "today" listed 1 match and the run predicted nothing) */
  const out = [], slates = []; let left = MAX;
  for (const day of [0, 1]) {
    if (left <= 0) break;
    const slate = await page.evaluate(async ({ day, max, horizonH, resaveMs }) => {
      if (!window.__shadowStart) window.__shadowStart = Date.now();
      await refreshLeagues(); const ls = document.getElementById("leagueSelect"); if (ls) ls.value = "";
      const r = await loadFixtures(day);
      let saved = {}; try { saved = (await (await fetch(TN_WORKER_URL + "/tn/fast")).json()).rows || {}; } catch (_e) {}
      const now = Date.now(), all = (AppState.fixtures || []).filter((f) => Number(f.start) > now + 30 * 60e3 && Number(f.start) < now + horizonH * 3600e3);
      await tnPullSaved(true);
      const good = (f) => { const lg = TN_LEAGUES[f.lkey], x = tnSavedMap()[f.eventId]; if (x && lg) return !!tnSavedRows(f.ev, lg) && now - Number(x.at) < 4 * 3600e3; return !!(saved[f.eventId] && now - Number(saved[f.eventId].at) < resaveMs); };
      const fresh = all.filter((f) => !good(f));
      const list = fresh.sort((a, b) => a.start - b.start).slice(0, max);
      return { day, status: r || "", n: (AppState.fixtures || []).length, due: all.length, alreadySaved: all.length - fresh.length, list: list.map((f) => ({ eventId: f.eventId, home: f.home, away: f.away, start: f.start })) };
    }, { day, max: left, horizonH: HORIZON_H, resaveMs: RESAVE_MS });
    slates.push(slate); left -= slate.list.length;
    console.log(`${day ? "tomorrow" : "today"}: fixtures listed: ${slate.n}; starting within ${HORIZON_H} h: ${slate.due}; already predicted: ${slate.alreadySaved}; running ${slate.list.length}`);
    for (const f of slate.list) {
      const r = await page.evaluate(async (id) => {
        const sel = document.getElementById("fixtureSelect"); sel.value = id; await onFixtureSelect();
        try { await window.__bbFixtureFetchP; } catch (_e) {}
        if (!AppState.fixture || String(AppState.fixture.eventId) !== String(id)) return { id, skipped: "fixture not selected" };
        try { runEngine(); } catch (e) { return { id, error: String(e && e.message || e) }; }
        const picks = (window.__lastRunFinalPicks || []).filter((p) => p.pick && p.pick !== "NO PLAY");
        return { id, lines: Object.keys(AppState.lineMeta || {}).length, statsA: AppState.lastFetch && AppState.lastFetch.nA, statsB: AppState.lastFetch && AppState.lastFetch.nB, serve: (() => { const m = g_tnV2Last && g_tnV2Last.model, sv = m && m.serve; return sv ? sv.n.join("/") + " matches with serve stats" + (m.useServe ? " (in use)" : " (logged)") : "no serve model"; })(), court: (AppState.serve && AppState.serve.ground && AppState.serve.ground.g) || null, models: (() => { const m = g_tnV2Last && g_tnV2Last.model; return m && m.byWindow ? Object.keys(m.byWindow).join(",") + " (in use: " + m.use + ")" : null; })(), picks: picks.map((p) => (p.name || p.market || p.marketKey) + ": " + p.pick + (p.line != null && Number.isFinite(Number(p.line)) ? " " + p.line : "")) };
      }, f.eventId).catch((e) => ({ id: f.eventId, error: String(e && e.message || e) }));
      out.push(Object.assign({ match: f.home + " v " + f.away }, r));
      console.log(JSON.stringify(out[out.length - 1]));
    }
  }
  const slate = { n: slates.reduce((s, x) => s + x.n, 0), due: slates.reduce((s, x) => s + x.due, 0), alreadySaved: slates.reduce((s, x) => s + x.alreadySaved, 0), list: out, status: slates.map((x) => x.status).join(" ") };
  let sync = { skipped: true };
  if (!DRY) sync = await page.evaluate(async () => {
    let rounds = 0; while (rounds++ < 10 && g_tracker.picks.some((p) => !p.synced && p.eventId)) { const before = g_tracker.picks.filter((p) => !p.synced).length; await syncPicksToWorker(); if (g_tracker.picks.filter((p) => !p.synced).length >= before) break; }
    const led = await tnV2LedgerSync();
    const snaps = window.__tnFastCaptured || []; const fast = { captured: snaps.length, saved: 0, refused: 0, error: null };
    for (let i = 0; i < snaps.length; i += 50) { try { const r = await fetch(TN_WORKER_URL + "/tn/fast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snaps: snaps.slice(i, i + 50) }) }); const j = await r.json(); fast.saved += j.saved || 0; fast.refused += j.refused || 0; if (!j.ok) fast.error = j.error || ("HTTP " + r.status); } catch (e) { fast.error = String(e && e.message || e); } }
    return { fast, picksUnsynced: g_tracker.picks.filter((p) => !p.synced).length, picks: g_tracker.picks.length, ledger: led, ledgerRows: tnV2LedgerLoad().length };
  });
  /* [TN-POOL] ratings / category pool (audit issues 2 + 3): every finished match the page read this run, merged into the
     worker's pool (365 days), then ratings, Elo and category stats fitted here in Node and stored by the worker.
     3 worker requests a run (read the pool, store it, store the fit); a dry run fits and reports but stores nothing. */
  let pool = { skipped: true };
  try {
    const got = await page.evaluate(() => ({ url: TN_WORKER_URL, rows: [...(window.__tnPoolRows || new Map()).values()] }));
    if (got.rows.length) {
      const PF = await import(require("url").pathToFileURL(path.join(ROOT, "tools/pool-fit.mjs")).href);
      const fresh = got.rows.map(PF.poolRowOf).filter(Boolean);
      let old = []; const g = await fetch(got.url + "/tn/pool"); wk.n++; wk.by["/tn/pool"] = (wk.by["/tn/pool"] || 0) + 1;
      if (g.ok) { const j = await g.json().catch(() => null); old = (j && Array.isArray(j.rows)) ? j.rows : []; }
      const rows = PF.mergePool(old, fresh, Date.now()), fit = PF.fitPool(rows, Date.now());
      if (process.env.SHADOW_POOL_OUT) fs.writeFileSync(process.env.SHADOW_POOL_OUT, JSON.stringify({ rows }));
      const rated = Object.values(fit.ratings).filter((v) => v[1] >= 5).length;
      pool = { read: got.rows.length, usable: fresh.length, before: old.length, after: rows.length, matches: fit.matches, from: fit.from, players: Object.keys(fit.ratings).length, ratedFivePlus: rated, cats: Object.fromEntries(Object.entries(fit.cats).map(([k, v]) => [k, v.n])) };
      if (!DRY) {
        const post = async (part, body) => { wk.n++; wk.by["/tn/pool"] = (wk.by["/tn/pool"] || 0) + 1; const r = await fetch(got.url + "/tn/pool?part=" + part, { method: "POST", headers: { "Content-Type": "application/json" }, body }); return r.json().catch(() => ({ ok: false, error: "HTTP " + r.status })); };
        pool.storedRows = await post("rows", JSON.stringify({ rows }));
        pool.storedFit = await post("derived", JSON.stringify(fit));
      }
    }
  } catch (e) { pool = { error: String(e && e.message || e) }; }
  console.log("POOL " + JSON.stringify(pool));
  sync.pool = pool;
  const summary = { workerRequests: wk.n, workerByRoute: wk.by, at: new Date().toISOString(), fixtures: slate.n, ran: out.length, due: slate.due, alreadySaved: slate.alreadySaved, withLines: out.filter((x) => x.lines).length, picks: out.reduce((s, x) => s + (x.picks ? x.picks.length : 0), 0), errors: out.filter((x) => x.error).length, pageErrors: errors.slice(0, 10), sync };
  console.log("SUMMARY " + JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "## Tennis whole-slate run\n\n```json\n" + JSON.stringify(summary, null, 1) + "\n```\n\n" + out.map((x) => `- ${x.match}: ${x.error ? "error " + x.error : x.skipped ? "skipped (" + x.skipped + ")" : (x.lines ? "markets: " + x.lines : "no lines") + "; stats " + (x.statsA ?? "?") + "/" + (x.statsB ?? "?") + (x.picks && x.picks.length ? "; AUTO picks: " + x.picks.join(", ") : "; no pick")}`).join("\n") + "\n");
  await browser.close(); srv.close();
  if (!slate.list.length && /error|fail/i.test(String(slate.status))) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
