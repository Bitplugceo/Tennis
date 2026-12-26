/* Regression checks for the audit fixes that need the loaded page (Issues 3, 4, 5, 7, 10, 20, 25, 28, 29, 30, 32, 39, 43,
   45, 63, 67, 68, 69, 71, 74). Every network request is blocked or answered here; test rows only, the page's own
   storage is a fresh profile. Each check drives the real page function and fails on the code before the fix.
   node tests/page-audit.test.js */
"use strict";
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const json = (r, o, status) => r.fulfill({ status: status || 200, contentType: "application/json", body: JSON.stringify(o) });
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
(async () => {
  const L = await import(path.join(__dirname, "..", "worker", "sb-lines.js"));
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sb-event-77651972.json"), "utf8")); const ev = raw.data || raw;
  const endToday = (Math.floor((Date.now() + 36e5) / 864e5) + 1) * 864e5 - 36e5; /* the end of the app's day, Nigerian time */
  const today = Object.assign({}, ev, { estimateStartTime: Date.now() + Math.min(3 * 3600e3, (endToday - Date.now()) / 2) });
  const SNAP = L.buildSnapshot([{ bizCode: 10000, data: { totalNum: 1, tournaments: [{ events: [today] }] } }], { pages: 1, totalNum: 1 });
  SNAP.at = Date.now() - 2 * 60000;
  /* Issue 71: an event id with markup in it */
  const BAD_ID = 'sr:match:71"><img id="x71" src="x">';
  SNAP.events.push(Object.assign({}, SNAP.events[0], { id: BAD_ID, h: "Quote, Quinn", a: "Mark, Up" }));

  /* the worker as far as these checks need it */
  const W = { picksRows: [], picksPosts: [], picksDelay: 0, ledger: new Map(), ledgerDelay: 0, liveReqs: [], liveEvents: new Map(), history: [], urls: [] };
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/*", async (r) => { const u = r.request().url(), m = r.request().method();
    if (u.startsWith("file:")) return r.continue();
    W.urls.push(u);
    if (u.includes("/sporty/snapshot")) return json(r, SNAP);
    if (u.includes("/lock/v1/check")) return json(r, { ok: true, configured: false });
    if (u.includes("/sporty/live")) { const ids = (new URL(u).searchParams.get("ids") || "").split(",").filter(Boolean); W.liveReqs.push(ids.length);
      return json(r, { bizCode: 10000, data: { tournaments: [{ id: "sportradar", events: ids.map((x) => W.liveEvents.get(x)).filter(Boolean) }] } }); }
    if (u.includes("/tn/picks")) {
      if (m === "POST") { const body = JSON.parse(r.request().postData() || "{}"); W.picksPosts.push(body.picks || []); if (W.picksDelay) await sleep(W.picksDelay); return json(r, { ok: true, stored: (body.picks || []).length }); }
      return json(r, { ok: true, rows: W.picksRows }); }
    if (u.includes("/tn/ledger")) {
      if (m === "POST") { const body = JSON.parse(r.request().postData() || "{}"); if (W.ledgerDelay) await sleep(W.ledgerDelay); (body.rows || []).forEach((x) => W.ledger.set(x.eventId, x)); return json(r, { ok: true, stored: (body.rows || []).length }); }
      return json(r, { ok: true, rows: [...W.ledger.values()] }); }
    if (u.includes("/tn/history")) return json(r, { ok: true, rows: W.history });
    return r.abort(); });
  await page.goto("file://" + path.join(__dirname, "..", "index.html"));
  await page.waitForTimeout(2500);
  ok(errors.length === 0, "page errors on load: " + errors.join(" | "));
  /* the background timers must not touch the test rows while a check runs */
  await page.evaluate(() => { window.__keepTracker = g_tracker.picks.slice(); window.__keepLedger = localStorage.getItem(TN_V2_LEDGER_KEY); });

  /* Issue 3: 220 rows that look better are not enough to switch the model (they passed the old per-row bar) */
  const r3 = await page.evaluate(() => {
    const mk = (sG, sS, n, per) => { const L = []; for (let i = 0; i < n; i++) { const aWins = i % 10 < 7;
      L.push({ eventId: "t" + Math.floor(i / (per || 1)), start: Date.now() - 5 * 864e5, result: { sets: aWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]], mtb: false }, markets: [{ k: "gh", line: -0.5, fair1: 0.6 }],
        windows: { p10: [{ k: "gh", s1: sG, push: 0 }], s10: [{ k: "gh", s1: sS, push: 0 }] } }); } return L; };
    const run = (L) => { localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify(L)); const w = tnV2PickWindow(); return w; };
    const out = { n220: run(mk(0.55, 0.69, 220)), n400: run(mk(0.55, 0.69, 400)) };
    localStorage.setItem(TN_V2_LEDGER_KEY, window.__keepLedger || "[]"); return out;
  });
  ok(r3.n220.use === "p10" && r3.n220.paired.s10.n === 220 && !r3.n220.paired.s10.passes && r3.n400.use === "s10", "the learner needs the clustered 2.77 SE bar: 220 rows keep the default, 400 switch (Issue 3): " + JSON.stringify([r3.n220.use, r3.n220.paired.s10, r3.n400.use]));

  /* Issue 4: no bookmaker price is left in the comparison: the model is scored on every settled line, against a coin flip */
  const r4 = await page.evaluate(() => {
    const L = []; for (let i = 0; i < 80; i++) { const aWins = i % 10 < 7;
      L.push({ eventId: "b" + i, start: Date.now() - 5 * 864e5, result: { sets: aWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]], mtb: false }, markets: [{ k: "gh", line: -0.5 }], windows: { 10: [{ k: "gh", s1: 0.62, push: 0 }] } }); }
    localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify(L)); const rep = tnV2LedgerReport().find((x) => String(x.window) === "10" && x.market === "gh"), html = tnV2LearningHtml();
    localStorage.setItem(TN_V2_LEDGER_KEY, window.__keepLedger || "[]");
    const ys = L.map((x) => (x.result.sets[0][0] > 3 ? 1 : 0)), want = TNEngine.metrics.logLoss(ys.map(() => 0.62), ys);
    return { rep, want, text: /bookmaker'?s? fair|both prices|no-vig|closing/i.test(html) };
  });
  ok(r4.rep && r4.rep.n === 80 && Math.abs(r4.rep.logLoss - r4.want) < 1e-9 && !Object.keys(r4.rep).some((k) => /book/i.test(k)) && !r4.text,
    "the model is scored on every settled line and no bookmaker price is used (Issue 4): " + JSON.stringify([r4.rep, r4.want, r4.text]));

  /* Issue 5: over the device cap, only settled AND synced rows are dropped; open or unsynced rows stay */
  const r5 = await page.evaluate(() => {
    const pad = "x".repeat(20000), now = Date.now(), rows = [];
    for (let i = 0; i < 100; i++) rows.push({ eventId: "c" + i, start: now - (100 - i) * 3600e3, markets: [], pad, result: i % 2 ? { sets: [[6, 3], [6, 4]] } : null, synced: i % 4 === 1 });
    delete window.__tnV2LedgerSaveErr; tnV2LedgerSave(rows); const kept = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY) || "[]");
    const out = { n: kept.length, size: JSON.stringify(kept).length, lostOpen: rows.filter((x) => !(x.result && x.synced) && !kept.some((k) => k.eventId === x.eventId)).length };
    const open = []; for (let i = 0; i < 100; i++) open.push({ eventId: "o" + i, start: now + i * 3600e3, markets: [], pad });
    delete window.__tnV2LedgerSaveErr; tnV2LedgerSave(open); out.openKept = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY) || "[]").length; out.err = window.__tnV2LedgerSaveErr || "";
    localStorage.setItem(TN_V2_LEDGER_KEY, window.__keepLedger || "[]"); delete window.__tnV2LedgerSaveErr; return out;
  });
  ok(r5.lostOpen === 0 && r5.size <= 1800000 && r5.n < 100, "ledger cap drops only settled and synced rows (Issue 5): " + JSON.stringify(r5));
  ok(r5.openKept === 100 && /device cap/.test(r5.err), "ledger cap never drops open rows and says so (Issue 5): " + JSON.stringify(r5));

  /* Issue 68: a prediction recorded while the settle pass waits on Sportradar is kept */
  const r68 = await page.evaluate(async () => {
    const now = Date.now(), keep = window.srFinal;
    localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify([{ eventId: "sr:match:6801", start: now - 2 * 3600e3, markets: [] }]));
    window.srFinal = async () => { const L = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY)); L.push({ eventId: "sr:match:6802", start: now + 3600e3, markets: [] }); localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify(L));
      return { kind: "final", r: { sets: [[6, 3], [6, 4]], mtb: false, sa: 2, sb: 0 }, name: "Ended" }; };
    try { await tnV2LedgerSettle(); } finally { window.srFinal = keep; }
    const L = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY)); localStorage.setItem(TN_V2_LEDGER_KEY, window.__keepLedger || "[]");
    return { ids: L.map((x) => x.eventId), settled: !!(L.find((x) => x.eventId === "sr:match:6801") || {}).result };
  });
  ok(r68.ids.includes("sr:match:6802") && r68.settled, "the ledger settle pass keeps rows recorded while it waited (Issue 68): " + JSON.stringify(r68));

  /* Issue 69: a ledger row recorded again while its upload is open stays unsent; Issue 45: a synced row the worker lost is sent again */
  W.ledger.clear(); W.ledgerDelay = 400;
  const r69 = await page.evaluate(async () => {
    const now = Date.now(); while (g_tnV2LedgerSyncBusy) await new Promise((r) => setTimeout(r, 50));
    localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify([{ eventId: "sr:match:6901", start: now + 3 * 3600e3, markets: [], v: 1 }, { eventId: "sr:match:6902", start: now + 3 * 3600e3, markets: [], v: 1 }]));
    window.__tnV2LedgerFull = false; const p = tnV2LedgerSync();
    await new Promise((r) => setTimeout(r, 150));
    const L = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY)); L[0] = { eventId: "sr:match:6901", start: now + 3 * 3600e3, markets: [], v: 2 }; localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify(L));
    await p; return JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY)).map((x) => [x.eventId, x.v, !!x.synced]);
  });
  W.ledgerDelay = 0;
  ok(JSON.stringify(r69) === JSON.stringify([["sr:match:6901", 2, false], ["sr:match:6902", 1, true]]), "a ledger row changed during its upload is not marked as sent (Issue 69): " + JSON.stringify(r69));
  W.ledger.delete("sr:match:6902");
  const r45l = await page.evaluate(async () => { const s = tnSyncState("ledger"); tnSyncState("ledger", { full: s.full, day: 0, at: s.at }); /* the daily comparison is due */ await tnV2LedgerSync(); const L = JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY));
    localStorage.setItem(TN_V2_LEDGER_KEY, window.__keepLedger || "[]"); return L.map((x) => [x.eventId, !!x.synced]); });
  ok(JSON.stringify(r45l.find((x) => x[0] === "sr:match:6902")) === JSON.stringify(["sr:match:6902", false]), "a synced ledger row the worker does not hold is sent again (Issue 45): " + JSON.stringify(r45l));

  /* Issue 67: a pick changed while its POST is open keeps synced false and is sent again */
  W.picksPosts = []; W.picksDelay = 400;
  const r67 = await page.evaluate(async () => {
    while (g_tnPushBusy) await new Promise((r) => setTimeout(r, 50));
    const now = Date.now(), pk = { signature: "sig67", eventId: "sr:match:6701", marketKey: "tg", side: "OVER", line: 20.5, eventDate: now + 3 * 3600e3, createdAt: now, resultStatus: "pending", synced: false };
    g_tracker.picks = [pk]; const p = syncPicksToWorker();
    await new Promise((r) => setTimeout(r, 150)); pk.line = 21.5; pk.synced = false;
    await p; const after = pk.synced; await new Promise((r) => setTimeout(r, 900));
    return { after, later: pk.synced };
  });
  W.picksDelay = 0;
  ok(r67.after === false && W.picksPosts.length >= 2 && W.picksPosts[1][0] && W.picksPosts[1][0].line === 21.5 && r67.later === true, "a pick changed during its upload stays unsynced and is sent again (Issue 67): " + JSON.stringify([r67, W.picksPosts.map((x) => x.map((p) => p.line))]));

  /* Issue 45: a synced pick the worker does not hold is sent again on the full pull */
  W.picksRows = [];
  const r45 = await page.evaluate(async () => {
    while (g_tnPushBusy) await new Promise((r) => setTimeout(r, 50));
    const now = Date.now(), mk = (sig, id) => ({ signature: sig, eventId: id, marketKey: "tg", side: "OVER", line: 20.5, eventDate: now - 864e5, createdAt: now - 2 * 864e5, resultStatus: "pending", synced: true });
    g_tracker.picks = [mk("sig45a", "sr:match:4501"), mk("sig45b", "sr:match:4502")];
    window.__holdSync = syncPicksToWorker; window.syncPicksToWorker = async () => {}; /* only the pull is under test */
    tnSyncState("picks", { full: 0, day: 0, at: 0 }); await pullWorkerPicks(); const out = g_tracker.picks.map((p) => [p.signature, !!p.synced]);
    window.syncPicksToWorker = window.__holdSync; return out;
  }).catch((e) => "error " + e.message);
  W.picksRows = [];
  ok(Array.isArray(r45) && JSON.stringify(r45.filter((x) => /^sig45/.test(x[0]))) === JSON.stringify([["sig45a", false], ["sig45b", false]]), "synced picks missing from a full pull are marked to send again (Issue 45): " + JSON.stringify(r45));
  W.picksRows = [{ sig: "sig45c", p: { signature: "sig45c", eventId: "sr:match:4503", marketKey: "tg", side: "OVER", line: 20.5, eventDate: Date.now() - 864e5, createdAt: Date.now() - 2 * 864e5 }, status: "pending" }];
  const r45c = await page.evaluate(async () => { const now = Date.now();
    g_tracker.picks = [{ signature: "sig45c", eventId: "sr:match:4503", marketKey: "tg", side: "OVER", line: 20.5, eventDate: now - 864e5, createdAt: now - 2 * 864e5, resultStatus: "pending", synced: true }];
    window.syncPicksToWorker = async () => {}; tnSyncState("picks", { full: 0, day: 0, at: 0 }); await pullWorkerPicks(); window.syncPicksToWorker = window.__holdSync; return g_tracker.picks.map((p) => [p.signature, !!p.synced]); });
  W.picksRows = [];
  ok(JSON.stringify(r45c) === JSON.stringify([["sig45c", true]]), "a synced pick the worker holds stays synced (Issue 45): " + JSON.stringify(r45c));

  /* Issue 20: a pick more than 7 days past its start is not retried by autoSettle */
  const r20 = await page.evaluate(() => {
    const now = Date.now(), mk = (age) => ({ signature: "s20" + age, eventId: "sr:match:20" + age, marketKey: "tg", side: "OVER", line: 20.5, eventDate: now - age * 864e5, createdAt: now - age * 864e5, resultStatus: "pending", synced: true });
    const keepFetch = window.fetch, calls = []; window.fetch = function (u) { calls.push(String(u)); return Promise.reject(new Error("test")); };
    const count = (age) => { g_tracker.picks = [mk(age)]; calls.length = 0; autoSettle(true).catch(() => {}); return calls.length; };
    let out; try { out = { old: count(8), recent: count(2) }; } finally { window.fetch = keepFetch; }
    return out;
  });
  ok(r20.old === 0 && r20.recent > 0, "autoSettle leaves picks older than 7 days for a manual check (Issue 20): " + JSON.stringify(r20));
  await page.waitForTimeout(200);

  /* Issue 32: 30 live picks are asked for in batches of 25, and all 30 get a status */
  W.liveReqs = []; W.liveEvents.clear();
  const ids32 = Array.from({ length: 30 }, (_x, i) => "sr:match:32" + String(i).padStart(3, "0"));
  ids32.forEach((id) => W.liveEvents.set(id, { eventId: id, status: 1, matchStatus: "1st set", setScore: "0:0", gameScore: ["1:0"] }));
  const r32 = await page.evaluate(async (ids) => {
    const now = Date.now(); g_tracker.picks = ids.map((id, i) => ({ signature: "s32" + i, eventId: id, marketKey: "tg", side: "OVER", line: 20.5, eventDate: now - 30 * 60e3, createdAt: now - 864e5, resultStatus: "pending", synced: true }));
    while (_liveClockPollInFlight) await new Promise((r) => setTimeout(r, 50));
    g_liveGameStatus.clear(); await _pollLiveGameClocksImpl(); return ids.filter((id) => g_liveGameStatus.has(id)).length;
  }, ids32);
  ok(r32 === 30 && W.liveReqs.length === 2 && W.liveReqs[0] === 25 && W.liveReqs[1] === 5, "the live poll asks for every pending event in batches of 25 (Issue 32): " + JSON.stringify([r32, W.liveReqs]));
  W.liveEvents.clear();
  await page.evaluate(() => { g_tracker.picks = window.__keepTracker; g_liveGameStatus.clear(); });

  /* Issue 28: a future row does not take one of the ten history slots */
  const now = Date.now();
  W.history = Array.from({ length: 12 }, (_x, i) => ({ id: "sr:match:28" + i, t: i === 0 ? now + 3600e3 : now - i * 864e5, lg: "ATP Doha", tourCategory: "ATP", bo: 3, h: "Twenty, Eight", a: "Other " + i, s: [[6, 3], [6, 4]] }));
  const r28 = await page.evaluate(async () => { const r = await loadPlayerHistory("Twenty, Eight", "", { bo: 3, cat: "ATP", gender: "", surface: "" }); return { n: r.list.length, future: r.list.filter((m) => !(m.t < Date.now())).length, raw: r.rawCount, el: r.eligibleCount, errs: r.errs, src: r.src, ex: r.excluded }; });
  W.history = [];
  ok(r28.n === 10 && r28.future === 0, "the ten history rows are all finished matches, even with a future row in the feed (Issue 28): " + JSON.stringify(r28));

  /* Issue 29: H2H finds meetings with the names in either word order */
  const r29 = await page.evaluate(async () => {
    const m = finishMatch({ id: "sr:match:2901", t: Date.now() - 864e5, lg: "ATP Doha", tourCat: "ATP", h: "Djokovic, Novak", a: "Nadal, Rafael", sets: [[6, 3], [6, 4]], bo: 3 }); m.bo = 3;
    const r = await loadH2H(null, "Novak Djokovic", "Rafael Nadal", { list: [m] }, { list: [] }, { bo: 3, cat: "ATP", gender: "", surface: "" });
    return { n: r.length, won: r[0] && r[0].won };
  });
  ok(r29.n === 1 && r29.won === 2, "H2H matches names in either order, like the history lookup (Issue 29): " + JSON.stringify(r29));

  /* Issue 63: the fetch notes reach the Debug view without the removed notes panel */
  const r63 = await page.evaluate(() => { AppState.fetchNotes = []; tnRenderFetchNotes(["note 63"], "warning"); return { panel: !!document.getElementById("tnFetchNotes"), notes: AppState.fetchNotes }; });
  ok(!r63.panel && JSON.stringify(r63.notes) === JSON.stringify(["note 63"]), "fetch notes are stored for the Debug view (Issue 63): " + JSON.stringify(r63));

  /* Issue 25: an H2H box with one meeting reads USED (engine v2 uses H2H from the first meeting) */
  await page.evaluate(() => { const el = document.getElementById("aGH2H"); el.value = "7"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.waitForTimeout(300);
  const r25 = await page.evaluate(() => { const t = document.querySelector('.last5-label-note[data-count-for="aGH2H"]').textContent; const el = document.getElementById("aGH2H"); el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); return t; });
  ok(r25 === "1/10 USED", "one H2H meeting reads 1/10 USED (Issue 25): " + r25);

  /* Issue 10: the Policy tag names the model in use */
  const r10 = await page.evaluate(() => {
    const keep = window.tnV2PickWindow, logKeep = localStorage.getItem(TN_LEARN_LOG_KEY);
    window.tnV2PickWindow = () => Object.assign(keep(), { use: "e10" });
    let html = ""; try { html = tnV2LearningHtml(); } finally { window.tnV2PickWindow = keep; if (logKeep === null) localStorage.removeItem(TN_LEARN_LOG_KEY); else localStorage.setItem(TN_LEARN_LOG_KEY, logKeep); }
    const tag = (html.match(/<span class="k-label">Policy<\/span><b><span class="tag [^"]*">([^<]*)</) || [])[1];
    return { tag, want: TN_V2_CANDIDATES.find((c) => c[0] === "e")[1].toUpperCase() };
  });
  ok(r10.tag === r10.want, "the Policy tag names the model in use, not always the serve model (Issue 10): " + JSON.stringify(r10));

  /* Issue 7: typing a player name after choosing a fixture clears that fixture's lines */
  const r7 = await page.evaluate(() => {
    const ids = TN_V2_MARKETS.flatMap((m) => [m.line]).filter(Boolean).filter((id) => document.getElementById(id));
    ids.forEach((id) => setVal(id, "1.5")); AppState.fixture = { eventId: "sr:match:7001", home: "A", away: "B" }; AppState.lineMeta = { gh: { src: "test" } };
    const el = document.getElementById("teamAName"), keepName = el.value; el.value = "Someone Else"; el.dispatchEvent(new Event("input", { bubbles: true }));
    const out = { n: ids.length, left: ids.filter((id) => document.getElementById(id).value !== "").length, meta: Object.keys(AppState.lineMeta || {}).length };
    el.value = keepName; el.dispatchEvent(new Event("input", { bubbles: true })); return out;
  });
  ok(r7.n === 7 && r7.left === 0 && r7.meta === 0, "editing a player name clears the chosen fixture's lines (Issue 7): " + JSON.stringify(r7));

  /* Issue 43: Auto Parlay drops old per-day scan data on load */
  const r43 = await page.evaluate(() => {
    const P = window.BBAutoParlay, keep = localStorage.getItem("TN_AUTOPARLAY_V1"), old = "20200101", cur = P._t.dayKeyOf(0);
    const s = JSON.parse(keep || "null") || { v: 1 }; s.v = 1;
    s.run = { info: { ["ATP Doha|" + old]: "x", ["ATP Doha|" + cur]: "y" }, available: { [old]: {}, [cur]: {} }, discovered: { ["ATP Doha|" + old]: true, ["ATP Doha|" + cur]: true } };
    localStorage.setItem("TN_AUTOPARLAY_V1", JSON.stringify(s)); const S = P._t.load();
    const out = { info: Object.keys(S.run.info), available: Object.keys(S.run.available), discovered: Object.keys(S.run.discovered), cur };
    if (keep === null) localStorage.removeItem("TN_AUTOPARLAY_V1"); else localStorage.setItem("TN_AUTOPARLAY_V1", keep); P._t.load(); return out;
  });
  ok(JSON.stringify([r43.info, r43.available, r43.discovered]) === JSON.stringify([["ATP Doha|" + r43.cur], [r43.cur], ["ATP Doha|" + r43.cur]]), "Auto Parlay trims old scan notes, scans and flags on load (Issue 43): " + JSON.stringify(r43));

  /* Issue 74: a refused clipboard write falls back to the textarea copy */
  const r74 = await page.evaluate(async () => {
    const keepExec = document.execCommand, keepAlert = window.alert, used = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) } });
    document.execCommand = (c) => { used.push(c); return true; }; window.alert = () => used.push("alert");
    try { copyText("issue 74"); await new Promise((r) => setTimeout(r, 100)); } finally { document.execCommand = keepExec; window.alert = keepAlert; delete navigator.clipboard; }
    return used;
  });
  ok(JSON.stringify(r74) === JSON.stringify(["copy"]), "copyText falls back when writeText rejects (Issue 74): " + JSON.stringify(r74));

  /* Issue 71: an event id with markup stays text in the match list */
  const r71 = await page.evaluate(async (bad) => { await loadFixtures(0); const sel = document.getElementById("fixtureSelect") || document.querySelector("select option[data-home]").parentElement;
    return { injected: !!document.getElementById("x71"), listed: Array.from(sel.options).some((o) => o.value === bad) }; }, BAD_ID);
  ok(!r71.injected && r71.listed, "the match list escapes the event id (Issue 71): " + JSON.stringify(r71));

  /* Issue 39: a ReferenceError after start-up is logged, not shown as the fatal screen */
  errors.length = 0;
  await page.evaluate(() => { setTimeout(() => { window.__issue39NotDefined(); }, 0); setTimeout(() => { undefinedNameForIssue39 + 1; }, 0); });
  await page.waitForTimeout(500);
  const r39 = await page.evaluate(() => ({ boot: window.__BETCEO_ENGINE_BOOT_SEEN === true, fatal: !!document.getElementById("fatalGodModeTerminal") }));
  ok(r39.boot && !r39.fatal && errors.length === 2, "a ReferenceError after start-up does not lock the page (Issue 39): " + JSON.stringify(r39) + " " + errors.length);

  /* Issue 30: "today (WAT)" is the WAT day (UTC+1) on a device in another time zone */
  const ctx2 = await browser.newContext({ timezoneId: "America/New_York" }); const p2 = await ctx2.newPage();
  await p2.route("**/*", (r) => (r.request().url().startsWith("file:") ? r.continue() : r.abort()));
  await p2.goto("file://" + path.join(__dirname, "..", "index.html")); await p2.waitForTimeout(1500);
  const r30 = await p2.evaluate(() => { const [s, e] = watDayBounds(0), d = new Date(s + 3600000);
    return { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, wat: (s + 3600000) % 864e5 === 0 && e - s === 864e5 && Date.now() >= s && Date.now() < e,
      ap: window.BBAutoParlay._t.dayKeyOf(0) === "" + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, "0") + String(d.getUTCDate()).padStart(2, "0") }; });
  await ctx2.close();
  ok(r30.tz === "America/New_York" && r30.wat && r30.ap, "the fixture day and the Auto Parlay day are the WAT day in any device time zone (Issue 30): " + JSON.stringify(r30));

  await browser.close();
  console.log(`page audit tests: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
