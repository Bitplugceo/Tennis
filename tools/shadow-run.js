/* Design: a match is run again only when its saved prediction is missing, over 4 h old or made from a line that has
   moved since; a match without enough history is tried again every 2 h. Every prediction lands in the prediction ledger;
   any pick the page would make is tracked as AUTO (its own signature prefix, so it never overwrites a pick you made
   yourself). Both are synced to the worker, which settles them 24/7. Nothing is invented: a fixture with no history or
   no lines is simply skipped by the page's own rules. node tools/shadow-run.js run against the live worker SHADOW_MAX=10
   node tools/shadow-run.js limit the number of fixtures SHADOW_DRY=1 node tools/shadow-run.js run, but do not sync
   anything to the worker Used by .github/workflows/shadow-run.yml (scheduled). */
"use strict";
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { endRun } = require("./run-end.js");
/* no request may wait without end */
/* LOCKED NOTE #252: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const fetch = (url, opt) => globalThis.fetch(url, Object.assign({ signal: AbortSignal.timeout(120000) }, opt));
/* a number from the start form: left empty it is the usual one, anything else that is no whole number ends the run */
const numberOf = (name, usual, least) => { const v = String(process.env[name] == null ? "" : process.env[name]).trim(); if (v === "") return usual; if (!/^\d{1,6}$/.test(v) || Number(v) < least) { console.log("::error::" + name + " must be a whole number from " + least + " up, not: " + v.slice(0, 20)); process.exit(1); } return Number(v); };
/* only reading: SHADOW_DRY=1 or true, or --dry. 0, false or nothing is a real run; anything else ends it before a question */
function dryOf() {
  const v = String(process.env.SHADOW_DRY == null ? "" : process.env.SHADOW_DRY).trim().toLowerCase(), odd = process.argv.slice(2).filter((x) => x !== "--dry");
  if (odd.length || !["", "0", "false", "1", "true"].includes(v)) { console.log("::error::Not understood: " + (odd.length ? odd.join(" ") : "SHADOW_DRY=" + v).slice(0, 60) + ". Known are --dry and SHADOW_DRY=1 (only reads)."); process.exit(2); }
  /* LOCKED NOTE #874: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return v === "1" || v === "true" || process.argv.includes("--dry");
}
/* LOCKED NOTE #628: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const ROOT = path.join(__dirname, ".."), MAX = numberOf("SHADOW_MAX", 120, 0), DRY = dryOf();
const HORIZON_H = numberOf("SHADOW_HORIZON_H", 48, 1), RESAVE_MS = (Number(process.env.SHADOW_RESAVE_MIN) || 120) * 60e3;
/* today and tomorrow, not the day after: the end is midnight in Lagos (one hour ahead of UTC, all year) */
const untilOf = (now) => Math.min(now + HORIZON_H * 3600e3, (Math.floor((now + 36e5) / 864e5) + 2) * 864e5 - 36e5);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };

/* Design: the moment of the last fix that changes predictions. Every game still to start whose prediction is older is predicted once more, by the owner's order. After another such fix this time is set to the moment of that fix. */
const FIXED_AT_MS = Date.UTC(2026, 11, 24, 19, 30);
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let rel = ""; try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "") || "index.html"; } catch (_e) { res.writeHead(400); return res.end(); }
      /* LOCKED NOTE #591: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const file = path.join(ROOT, rel); if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" }); fs.createReadStream(file).pipe(res);
    }).listen(0, "127.0.0.1", () => resolve(srv));
  });
}

(async () => {
  const srv = await serve(); const port = srv.address().port;
  const browser = await chromium.launch(); const page = await browser.newPage();
  /* no step in the page may wait without end: after ten minutes it counts as failed and the run goes on or ends with its report */
  /* LOCKED NOTE #875: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  { const ask = page.evaluate.bind(page); page.evaluate = (fn, arg) => { let timer = 0; return Promise.race([ask(fn, arg), new Promise((_y, no) => { timer = setTimeout(() => no(new Error("no answer from the page within ten minutes")), 600e3); })]).finally(() => clearTimeout(timer)); }; }
  /* a dry run only reads: the page saves by itself, so nothing that is sent leaves this machine */
  if (DRY) await page.route(/workers\.dev/, (r) => (r.request().method() === "POST" ? r.abort() : r.fallback()));
  const errors = []; page.on("pageerror", (e) => errors.push(String(e && e.message || e)));
  const wk = { n: 0, by: {} }; page.on("request", (q) => { const u = q.url(); if (!/workers\.dev/.test(u)) return; wk.n++; const k = new URL(u).pathname.replace(/\/sr:match:\d+/g, "/:id"); wk.by[k] = (wk.by[k] || 0) + 1; });
  await page.addInitScript(() => { window.TN_SHADOW = true; });
  const LOCK = String(process.env.ENGINE_LOCK_TOKEN || "").trim();
  if (LOCK) {
    await page.addInitScript((t) => { try { localStorage.setItem("TN_LOCK_TOKEN_V3", JSON.stringify({ token: t, exp: Date.now() + 11 * 3600e3 })); } catch (_e) { } }, LOCK);
    const nf = global.fetch; global.fetch = (u, o) => { if (typeof u === "string" && /\.workers\.dev\//.test(u) && u.indexOf("/lock/v1/") < 0) u += (u.indexOf("?") >= 0 ? "&" : "?") + "lk=" + encodeURIComponent(LOCK); return nf(u, o); };
  }
  await page.goto(`http://127.0.0.1:${port}/index.html`); await page.waitForTimeout(4000);
  /* without the league records every pick is held as NO PLAY, so the run waits for them first */
  const known = () => page.evaluate(async () => { for (let i = 0; i < 4; i++) if (await window.tnTrustReady(15000)) return true; return false; }).catch(() => false);
  /* Design: a page that stays locked answers nothing: every request would wait for the PIN and the run would end green without a game. It stops at once with a red sign */
  /* LOCKED NOTE #777: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (await page.evaluate(() => { const L = window.__engineLock; return !L || L.mode() !== "legacy" && !L.token(); })) { console.log("::error::The worker is locked for this run, so no game can be predicted."); await browser.close(); srv.close(); process.exit(1); }
  if (!await known()) console.log("::warning::The league records did not arrive, so every pick of this run is held as NO PLAY.");
  /* the player ratings of the day; without them a match is predicted from the last ten matches, so they are asked for until they are there */
  console.log("Player ratings: " + await page.evaluate(async () => { for (let i = 0; i < 3 && !tnForm.state.file; i++) await tnForm.pull(true); const F = tnForm.state.file; return F ? Object.keys(F.p).length + " players, made " + new Date(F.at).toISOString().slice(0, 16) : "not loaded (" + tnForm.state.error + ")"; }).catch((e) => "not loaded (" + String((e && e.message) || e).slice(0, 120) + ")"));
  const out = [], slates = [], ready = []; let left = MAX;
  for (const day of [0, 1]) {
    if (left <= 0) break;
    const slate = await page.evaluate(async ({ day, max, until, resaveMs, fixedAt }) => {
      if (!window.__shadowStart) window.__shadowStart = Date.now();
      await refreshLeagues(); const ls = document.getElementById("leagueSelect"); if (ls) ls.value = "";
      const r = await loadFixtures(day); const box = document.getElementById("fetchStatus"), said = box && box.className === "err" ? String(box.textContent || "").trim().slice(0, 160) : "";
      let saved = {}; try { saved = (await (await fetch(TN_WORKER_URL + "/tn/fast")).json()).rows || {}; } catch (_e) {}
      await tnPullSaved(true);
      const now = Date.now(), all = (AppState.fixtures || []).filter((f) => Number(f.start) > now + 30 * 60e3 && Number(f.start) < until);
      /* LOCKED NOTE #871: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const young = (at, ms) => now - Number(at) >= -60e3 && now - Number(at) < ms; /* a time that is still to come is no proof */
      /* LOCKED NOTE #870: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      /* LOCKED NOTE #872: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const good = (f) => { const lg = TN_LEAGUES[f.lkey], x = tnSavedMap()[f.eventId]; if (x && Number(x.at) < fixedAt && now >= fixedAt) return false; if (x && x.nr && tnForm.state.file) return false; /* the ratings are there now */ if (x && lg && (x.r || []).length) return !!tnSavedRows(f.ev, lg) && young(x.at, 4 * 3600e3); /* nothing to play was found: again after the usual time, not every hour */ return !!(saved[f.eventId] && young(saved[f.eventId].at, resaveMs)); };
      const fresh = all.filter((f) => !good(f));
      const list = fresh.sort((a, b) => a.start - b.start).slice(0, max);
      return { day, status: r || "", unread: said && !(AppState.fixtures || []).length && / Partial: /.test(said) ? said : "", n: (AppState.fixtures || []).length, due: all.length, alreadySaved: all.length - fresh.length,
        ready: all.filter((f) => !fresh.includes(f)).map((f) => ({ l: (TN_LEAGUES[f.lkey] || {}).name || "other", t: Number(f.start), at: Number((tnSavedMap()[f.eventId] || {}).at) || 0, names: [f.home, f.away], failed: "", m: ((tnSavedMap()[f.eventId] || {}).r || []).map((z) => ({ p: z.pk ? 1 : 0, w: z.wy })) })), list: list.map((f) => ({ eventId: f.eventId, home: f.home, away: f.away, start: f.start, l: (TN_LEAGUES[f.lkey] || {}).name || "other" })) };
    }, { day, max: left, until: untilOf(Date.now()), resaveMs: RESAVE_MS, fixedAt: FIXED_AT_MS });
    slates.push(slate); left -= slate.list.length; ready.push(...slate.ready);
    console.log(`${day ? "tomorrow" : "today"}: fixtures listed: ${slate.n}; starting by the end of tomorrow: ${slate.due}; already predicted: ${slate.alreadySaved}; running ${slate.list.length}`);
    for (const f of slate.list) {
      /* LOCKED NOTE #178: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (!(Number(f.start) > Date.now() + 30 * 60e3)) { out.push({ match: f.home + " v " + f.away, id: f.eventId, skipped: "starts within 30 minutes" }); console.log(JSON.stringify(out[out.length - 1])); continue; }
      const r = await page.evaluate(async (id) => {
        /* LOCKED NOTE #434: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        window.__lastRunFinalPicks = []; window.__lastRunFixtureMeta = null; try { g_tnV2Last = null; } catch (_e) {} /* a match without a prediction must not show those of the one before */
        const sel = document.getElementById("fixtureSelect"); sel.value = id; await onFixtureSelect();
        try { await window.__bbFixtureFetchP; } catch (_e) {}
        if (!AppState.fixture || String(AppState.fixture.eventId) !== String(id)) return { id, skipped: "fixture not selected" };
        try { runEngine(); } catch (e) { return { id, error: String(e && e.message || e) }; }
        const picks = (window.__lastRunFinalPicks || []).filter((p) => p.pick && p.pick !== "NO PLAY");
        return { m: (window.__lastRunFinalPicks || []).filter((p) => p.line !== null && Number.isFinite(Number(p.line))).map((p) => ({ p: p.pick && p.pick !== "NO PLAY" ? 1 : 0, w: String(p.reason || "") })), id, lines: Object.keys(AppState.lineMeta || {}).length, statsA: AppState.lastFetch && AppState.lastFetch.nA, statsB: AppState.lastFetch && AppState.lastFetch.nB, serve: (() => { const m = g_tnV2Last && g_tnV2Last.model, sv = m && m.serve; return sv ? sv.n.join("/") + " matches with serve stats" + (m.useServe ? " (in use)" : " (logged)") : "no serve model"; })(), court: (AppState.serve && AppState.serve.ground && AppState.serve.ground.g) || null, models: (() => { const m = g_tnV2Last && g_tnV2Last.model; return m && m.byWindow ? Object.keys(m.byWindow).join(",") + " (in use: " + m.use + ")" : null; })(), picks: picks.map((p) => (p.name || p.market || p.marketKey) + ": " + p.pick + (p.line != null && Number.isFinite(Number(p.line)) ? " " + p.line : "")) };
      }, f.eventId).catch((e) => ({ id: f.eventId, error: String(e && e.message || e) }));
      ready.push({ l: f.l, t: Number(f.start), at: Date.now(), names: [f.home, f.away], failed: r.error ? "broke: " + r.error : r.skipped || "", m: r.m || [] }); delete r.m;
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
    /* LOCKED NOTE #335: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    return { fast, picksUnsynced: g_tracker.picks.filter((p) => !p.synced && Number(p.createdAt) >= performance.timeOrigin).length, /* of this run: an older one that still waits is no fault of it */ picks: g_tracker.picks.length, ledger: led, ledgerRows: tnV2LedgerLoad().length };
  }).catch((e) => ({ error: String((e && e.message) || e).slice(0, 200) })); /* what was read already is still stored and the summary still told; the run ends red */
  /* LOCKED NOTE #836: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (sync.error) { console.log("::error::Sending the picks broke off: " + sync.error); process.exitCode = 1; }
  let pool = { skipped: true };
  try {
    const got = await page.evaluate(() => ({ url: TN_WORKER_URL, rows: [...(window.__tnPoolRows || new Map()).values()] }));
    if (got.rows.length) {
      const PF = await import(require("url").pathToFileURL(path.join(ROOT, "tools/pool-fit.mjs")).href);
      const fresh = got.rows.map(PF.poolRowOf).filter(Boolean);
      let old = []; const g = await fetch(got.url + "/tn/pool"); wk.n++; wk.by["/tn/pool"] = (wk.by["/tn/pool"] || 0) + 1;
      /* LOCKED NOTE #399: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      { const j = g.ok ? await g.json().catch(() => null) : null; if (!j || !Array.isArray(j.rows)) throw new Error("the stored matches could not be read (HTTP " + g.status + "): nothing is written over them"); old = j.rows; }
      const rows = PF.mergePool(old, fresh, Date.now()), fit = PF.fitPool(rows, Date.now());
      if (process.env.SHADOW_POOL_OUT) fs.writeFileSync(process.env.SHADOW_POOL_OUT, JSON.stringify({ rows }));
      const rated = Object.values(fit.ratings).filter((v) => v[1] >= 5).length;
      pool = { read: got.rows.length, usable: fresh.length, before: old.length, after: rows.length, matches: fit.matches, from: fit.from, players: Object.keys(fit.ratings).length, ratedFivePlus: rated, cats: Object.fromEntries(Object.entries(fit.cats).map(([k, v]) => [k, v.n])) };
      if (!DRY) {
        const post = async (part, body) => { wk.n++; wk.by["/tn/pool"] = (wk.by["/tn/pool"] || 0) + 1; const r = await fetch(got.url + "/tn/pool?part=" + part, { method: "POST", headers: { "Content-Type": "application/json" }, body }); return r.json().catch(() => ({ ok: false, error: "HTTP " + r.status })); };
        pool.storedRows = await post("rows", JSON.stringify({ rows }));
        if (pool.storedRows && pool.storedRows.ok === true) pool.storedFit = await post("derived", JSON.stringify(fit)); /* numbers whose matches were not stored are not stored either */
      }
    }
  } catch (e) { pool = { error: String(e && e.message || e) }; }
  console.log("POOL " + JSON.stringify(pool));
  sync.pool = pool;
  const summary = { workerRequests: wk.n, workerByRoute: wk.by, at: new Date().toISOString(), fixtures: slate.n, ran: out.length, due: slate.due, alreadySaved: slate.alreadySaved, withLines: out.filter((x) => x.lines).length, picks: out.reduce((s, x) => s + (x.picks ? x.picks.length : 0), 0), errors: out.filter((x) => x.error).length, pageErrors: errors.slice(0, 10), sync };
  console.log("SUMMARY " + JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "## Tennis whole-slate run\n\n```json\n" + JSON.stringify(summary, null, 1) + "\n```\n\n" + out.map((x) => `- ${x.match}: ${x.error ? "error " + x.error : x.skipped ? "skipped (" + x.skipped + ")" : (x.lines ? "markets: " + x.lines : "no lines") + "; stats " + (x.statsA ?? "?") + "/" + (x.statsB ?? "?") + (x.picks && x.picks.length ? "; AUTO picks: " + x.picks.join(", ") : "; no pick")}`).join("\n") + "\n");
  /* what lies ready now, for tools/slate-report.mjs: only on this machine, never printed */
  /* LOCKED NOTE #234: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (process.env.SLATE_FILE) fs.writeFileSync(process.env.SLATE_FILE, JSON.stringify(ready));
  await browser.close(); srv.close();
  if (!slate.list.length && /error|fail/i.test(String(slate.status))) process.exitCode = 1;
  /* LOCKED NOTE #334: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #336: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const fast = sync.fast || {}; if (endRun({ dry: DRY, unread: slates.length && slates.every((x) => x.unread) ? slates[0].unread : "", games: out.filter((x) => !/^starts within/.test(x.skipped || "")).length, errors: out.filter((x) => x.error || /not selected/.test(x.skipped || "")).length, saves: [{ what: "learning rows", made: (sync.ledger || {}).err ? 1 : 0, kept: 0, why: (sync.ledger || {}).err }, { what: "past matches of the players", made: !DRY && pool.error || pool.storedRows && pool.storedRows.ok !== true || pool.storedFit && pool.storedFit.ok !== true ? 1 : 0, kept: 0, why: pool.error || (pool.storedRows || {}).error || (pool.storedFit || {}).error }, { what: "loaded statistics", made: fast.captured, kept: fast.saved, why: fast.error }, { what: "new picks", made: summary.picks, kept: summary.picks - (sync.picksUnsynced || 0), why: "the worker did not take them" }] })) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
