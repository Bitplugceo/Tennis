/* Headless check of index.html: loads with every network request blocked (or mocked), then drives one
   prediction end to end through the v2 engine with SportyBet lines from a line snapshot built from a REAL
   SportyBet reply (tests/fixtures/sb-event-77651972.json, moved to today), and checks booking + Auto Parlay.
   node tests/page.test.js */
"use strict";
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const CB = {
  ok: true, found: true, cloudbetId: "999", swapped: false, status: "TRADING", quoteFetchedAt: Date.now(), stale: false,
  main: {
    mw: { line: null, s1: { odds: 1.55 }, s2: { odds: 2.45 }, cbKey: "tennis.winner", verified: false },
    tg: { line: 22.5, s1: { odds: 1.9 }, s2: { odds: 1.9 }, cbKey: "tennis.total_games", verified: false },
    gh: { line: -2.5, s1: { odds: 1.95 }, s2: { odds: 1.85 }, cbKey: "tennis.game_handicap", verified: false },
    ts: { line: 2.5, s1: { odds: 2.6 }, s2: { odds: 1.47 }, cbKey: "tennis.total_sets", verified: false },
  },
};
(async () => {
  /* the snapshot the worker would serve: built by the worker's own code from the real event reply */
  const L = await import(path.join(__dirname, "..", "worker", "sb-lines.js"));
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sb-event-77651972.json"), "utf8")); const ev = raw.data || raw;
  const d = new Date(), endToday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  const today = Object.assign({}, ev, { estimateStartTime: Date.now() + Math.min(3 * 3600e3, (endToday - Date.now()) / 2) }); /* stays today late in the evening */ const tomorrowNoon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12).getTime();
  const tomorrow = Object.assign(JSON.parse(JSON.stringify(ev)), { eventId: "sr:match:500", estimateStartTime: tomorrowNoon, homeTeamName: "Gamma, Gus", awayTeamName: "Delta, Dan" });
  tomorrow.sport.category = { id: "sr:category:3", name: "ATP", tournament: { id: "sr:tournament:3085", name: "ATP Shanghai, China Men Singles" } };
  const SNAP = L.buildSnapshot([{ bizCode: 10000, data: { totalNum: 2, tournaments: [{ events: [today, tomorrow] }] } }], { pages: 1, totalNum: 2 });
  SNAP.at = Date.now() - 2 * 60000;
  /* a blocked league that slipped into the file must still never reach the page */
  /* a match with winner lines only (77 of 94 live on 17 Dec, mostly UTR) is never listed */
  SNAP.events.push(Object.assign({}, SNAP.events[0], { id: "sr:match:901", h: "Winneronly, Ann", a: "Winneronly, Bea", L: [["mw", null, "186", "", "4", 3.5, "5", 1.27, 1, null], ["fw", null, "202", "setnr=1", "4", 2.9, "5", 1.36, 1, null]], M: {} })); /* winner prices as an older snapshot stored them */
  SNAP.events.push(Object.assign({}, SNAP.events[0], { id: "sr:match:900", cat: "ITF", tn: "ITF M15 Antalya", tid: "sr:tournament:9", h: "Itf, One", a: "Itf, Two" }));
  globalThis.__books = []; let bookReply = null;
  const browser = await chromium.launch(); const page = await browser.newPage(); await page.exposeFunction("__lockOnPage", (v) => { globalThis.__lockOn = !!v; });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/*", (r) => { const u = r.request().url();
    if (u.startsWith("file:")) return r.continue();
    if (u.includes("/tn-cb/match")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CB) });
    if (u.includes("/tn-cb/event")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, quoteFetchedAt: Date.now(), all: [{ tnKey: "gh", line: -1.5, s1: { odds: 1.9 }, s2: { odds: 1.9 } }] }) });
    if (u.includes("/sporty/snapshot")) { globalThis.__snapCalls = (globalThis.__snapCalls || 0) + 1; return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SNAP) }); }
    if (u.includes("/sporty/book")) { globalThis.__books.push({ lock: new URL(r.request().url()).searchParams.get("lk") || "", body: JSON.parse(r.request().postData()) }); return r.fulfill({ status: bookReply ? 429 : 200, contentType: "application/json", body: JSON.stringify(bookReply || { ok: true, bizCode: 10000, data: { shareCode: "TN7Q2X", shareURL: "" } }) }); }
    if (u.includes("www.sportybet.com") || u.includes("thebetceo-engine")) { globalThis.__direct = (globalThis.__direct || 0) + 1; return r.abort(); }
    if (u.includes("/tn/fast")) { globalThis.__fastCalls = (globalThis.__fastCalls || 0) + 1; return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: globalThis.__fastRows || {} }) }); }
    if (u.includes("/sporty/live")) { globalThis.__liveCalls = (globalThis.__liveCalls || 0) + 1; return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bizCode: 10000, data: { tournaments: globalThis.__liveEvents ? [{ id: "sportradar", events: globalThis.__liveEvents }] : [] } }) }); }
    if (u.includes("/sr/gismo") || u.includes("sportradar")) { globalThis.__gismoCalls = (globalThis.__gismoCalls || 0) + 1; }
    if (u.includes("/rate-limited")) return r.fulfill({ status: 429, contentType: "application/json", body: "{}" });
    if (u.includes("/lock/v1/check")) { const q = new URL(u).searchParams; return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(globalThis.__lockOn ? { ok: true, configured: true, valid: q.get("token") === globalThis.__lockTok } : { ok: true, configured: false }) }); }
    if (u.includes("/lock/v1/unlock")) { const pin = JSON.parse(r.request().postData() || "{}").pin; globalThis.__lockTok = "v3." + (Date.now() + 864e5) + "." + "a".repeat(64); return r.fulfill({ status: pin === "1234" ? 200 : 403, contentType: "application/json", body: JSON.stringify(pin === "1234" ? { ok: true, configured: true, token: globalThis.__lockTok, exp: Date.now() + 864e5 } : { ok: false, configured: true, wrong: true, triesLeft: 3 }) }); }
    if (u.includes("/tn/ledger")) { const req = r.request(); if (req.method() === "POST") { globalThis.__ledgerPosts = (globalThis.__ledgerPosts || []).concat([{ lock: new URL(req.url()).searchParams.get("lk") || "", n: JSON.parse(req.postData()).rows.length }]); return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, stored: 1 }) }); }
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [{ eventId: "led-1", start: Date.now() - 5 * 3600e3, at: 1, markets: [], result: { sets: [[6, 2], [6, 4]], mtb: false, sa: 2, sb: 0, by: "worker" } }, { eventId: "led-2", start: Date.now() - 4 * 3600e3, at: 1, markets: [], result: null, auto: true }] }) }); }
    return r.abort(); });
  await page.goto("file://" + path.join(__dirname, "..", "index.html"));
  await page.waitForTimeout(2500);
  ok(errors.length === 0, "page errors on load: " + errors.join(" | "));
  ok(await page.evaluate(() => typeof TNEngine === "object" && typeof tnV2RunEngine === "function" && runEngine.toString().includes("tnV2RunEngine")), "engine v2 wired");
  ok(await page.evaluate(() => document.querySelectorAll("#marketCoreGrid input").length === 21 && !document.getElementById("tsMarket") && !document.getElementById("tsO1") && !document.getElementById("mwO1") && !document.getElementById("fwO1")), "21 market inputs (7 lines + 14 prices); Total Sets, Match Winner and 1st Set Winner inputs removed");
  ok(await page.evaluate(() => { const g = document.getElementById("marketCoreGrid"); const shown = (el) => { for (let n = el; n && n !== g; n = n.parentElement) if (getComputedStyle(n).display === "none") return false; return true; }; const vis = Array.from(g.querySelectorAll("input")).filter(shown); return vis.map((i) => i.id).join() === "tgMarket,paMarket,pbMarket,ftMarket" && getComputedStyle(g).gridTemplateAreas.replace(/\s+/g, " ") === '"tg ft" "pa pb"' && !document.getElementById("tnFetchNotes"); }), "market lines: four line boxes (Game Handicap hidden), no prices, basketball order; no fetch notes box");

  /* league dropdown: only leagues with matches on the chosen day; ITF never */
  const lgs = await page.evaluate(async () => {
    await loadFixtures(0); const t = Array.from(document.getElementById("leagueSelect").options).map((o) => o.textContent).filter((x) => !/Select League/.test(x));
    const fx0 = AppState.fixtures.map((f) => [f.eventId, f.home, f.away]);
    await loadFixtures(1); const m = Array.from(document.getElementById("leagueSelect").options).map((o) => o.textContent).filter((x) => !/Select League/.test(x));
    const fx1 = AppState.fixtures.map((f) => [f.eventId, f.home, f.away]);
    await loadFixtures(0);
    return { t, m, fx0, fx1, itf: Object.values(TN_LEAGUES).filter((l) => /^ITF/i.test(l.name) || /doubles/i.test(l.name) || /simulated/i.test(l.name)).length };
  });
  ok(JSON.stringify(lgs.t) === JSON.stringify(["Challenger - ATP Challenger La Paz 2, Bolivia Men Singles"]), "today: only the league with a match today, exact SportyBet name: " + JSON.stringify(lgs.t));
  ok(JSON.stringify(lgs.m) === JSON.stringify(["ATP - ATP Shanghai, China Men Singles"]), "tomorrow: only tomorrow's league: " + JSON.stringify(lgs.m));
  ok(JSON.stringify(lgs.fx0) === JSON.stringify([["sr:match:77651972", "Fernandez, Bruno", "Ambrogi, Luciano Emanuel"]]) && lgs.fx1.length === 1 && lgs.fx1[0][0] === "sr:match:500", "fixtures per day with exact SportyBet names: " + JSON.stringify(lgs));
  ok(lgs.itf === 0, "no ITF / doubles / simulated league anywhere (seeds included)");

  /* fast predict: stats saved by the whole-slate run are reused (no stats fetch), like basketball */
  { const f0 = await page.evaluate(() => { const f = AppState.fixtures[0]; return { id: f.eventId, start: f.start, h: f.home, a: f.away, lkey: f.lkey }; });
    globalThis.__fastRows = { [f0.id]: { v: 1, id: f0.id, at: Date.now() - 20 * 60e3, start: f0.start, lg: f0.lkey, A: f0.h, B: f0.a, nA: 10, nB: 8, inputs: { aGWon: "6,7,6", bGWon: "4,6,3" }, h2h: [], hist: { A: [], B: [] }, lastFetch: { league: f0.lkey, A: f0.h, B: f0.a, nA: 10, nB: 8 } } };
    globalThis.__gismoCalls = 0;
    const fr = await page.evaluate(async (id) => { const sel = document.getElementById("fixtureSelect"); sel.value = id; await onFixtureSelect(); try { await window.__bbFixtureFetchP; } catch (_e) {} return { a: document.getElementById("aGWon").value, b: document.getElementById("bGWon").value, status: document.getElementById("fetchStatus").textContent, fast: !!(AppState.lastFetch && AppState.lastFetch.fast), btn: !!document.getElementById("tnFastRefreshBtn") }; }, f0.id);
    ok(fr.fast && fr.a === "6,7,6" && fr.b === "4,6,3" && /automatic prediction 20 min ago/.test(fr.status) && fr.btn && globalThis.__gismoCalls === 0, "fast predict: saved stats applied, no stats fetch: " + JSON.stringify(fr) + " gismo " + globalThis.__gismoCalls);
    globalThis.__fastRows = {}; await page.evaluate(() => { g_tnFast.rows = null; g_tnFast.at = 0; clearInputs(); AppState.fixture = null; }); }

  /* drive one prediction with synthetic history (test data only, never stored) and SportyBet lines from the snapshot */
  const res = await page.evaluate(async () => {
    const sel = document.getElementById("leagueSelect"); sel.value = sel.options[1].value; const lg = curLeague();
    await loadFixtures(0); const f = AppState.fixtures[0];
    AppState.fixture = f; AppState.bo = 3; setVal("teamAName", f.home); setVal("teamBName", f.away);
    const mk = (w, l) => ({ gW: w, gL: l });
    AppState.hist = { A: Array.from({ length: 10 }, () => mk(13, 9)), B: Array.from({ length: 10 }, () => mk(11, 11)) };
    AppState.histFull = { A: Array.from({ length: 20 }, () => mk(13, 9)), B: Array.from({ length: 20 }, () => mk(11, 11)) };
    AppState.lastFetch = { league: lg.key, A: f.home, B: f.away }; AppState.h2h = []; AppState.ratings = null;
    await tnV2FetchLines();
    const v = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
    const filled = { tg: v("tgMarket"), gh: v("ghMarket"), sh: v("shMarket"), pa: v("paMarket"), pb: v("pbMarket"), ft: v("ftMarket"), fh: v("fhMarket"), tgO1: v("tgO1"), ghO2: v("ghO2"), tsO2: v("tsO2"), ts: v("tsMarket"), src: document.getElementById("tgSrc").textContent };
    const t0 = performance.now(); runEngine(); const ms = performance.now() - t0;
    const rows = Array.from(document.querySelectorAll("#results tr")).map((tr) => Array.from(tr.cells).map((c) => c.textContent));
    return { filled, ms, rows, picks: window.__lastRunFinalPicks, status: document.getElementById("marketAutoStatus").textContent, meta: AppState.lineMeta };
  });
  ok(errors.length === 0, "page errors during run: " + errors.join(" | "));
  ok(JSON.stringify(res.filled).includes('"tg":"22.5","gh":"3.5","sh":"1.5","pa":"9.5","pb":"12.5","ft":"9.5","fh":"1.5","tgO1":"2","ghO2":"1.65","tsO2":null,"ts":null'), "all 7 SportyBet markets filled from the snapshot (no Total Sets box): " + JSON.stringify(res.filled));
  ok(/^SportyBet/.test(res.filled.src), "source label shows SportyBet: " + res.filled.src);
  ok(/snapshot 2 min old/.test(res.status) && /Total Games 22.5/.test(res.status) && !/Game Handicap|Total Sets|Match winner|odds|price/i.test(res.status), "status shows snapshot age and only the four visible lines: " + res.status);
  ok(res.meta.gh.sb.marketId === "187" && res.meta.gh.sb.specifier === "hcp=3.5" && res.meta.gh.sb.o1 === "1714" && res.meta.gh.sb.o2 === "1715", "selection ids kept for booking");
  ok(res.rows.length === 8 && res.rows[0].join("|") === "Pick|Projection|Edge|Model Grade|Prediction" && !res.rows.some((r) => /^(Match Winner|1st Set Winner|Winner & Total|Total Sets)$/.test(r[0])) && res.rows.some((r) => r[0] === "Game Handicap"), "basketball table: 5 columns, 7 markets (no winner, Winner & Total or Total Sets rows; Game Handicap still predicted), no notes row, got " + res.rows.length + " " + res.rows[0].join("|"));
  const by = Object.fromEntries(res.rows.slice(1, 11).map((r) => [r[0], r]));
  ok(by["Player A Games"] === undefined && Object.keys(by).some((k) => /Fernandez Games/.test(k)), "player names in market labels");
  ok(!res.picks.some((p) => p.marketKey === "ts"), "no Total Sets pick");
  ok(res.rows[1][0] === "Total Games", "first row is Total Games: " + res.rows[1].join(" | "));
  ok(!res.picks.some((p) => p.marketKey === "mw" || p.marketKey === "fw"), "no plain winner pick is published or tracked");
  ok(res.picks.every((p) => p.pick === "NO PLAY" || p.marketPrice > 1), "every pick carries a real price");
  const played = res.picks.filter((p) => p.pick !== "NO PLAY");
  ok(played.every((p) => p.sportyBook && p.sportyBook.eventId === "sr:match:77651972" && p.sportyBook.marketId === res.meta[p.marketKey].sb.marketId && p.sportyBook.outcomeId === ((p.side === "OVER" || p.side === "A") ? res.meta[p.marketKey].sb.o1 : res.meta[p.marketKey].sb.o2)), "every pick carries its exact SportyBet selection: " + JSON.stringify(played.map((p) => [p.marketKey, p.side, p.sportyBook])));
  ok(res.ms < 2000, "run time " + res.ms.toFixed(0) + " ms");

  /* a typed line + prices is a "Manual" source: a pick can be made, tracked and then settled from a validated final */
  const r2 = await page.evaluate(() => {
    const put = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
    put("ghMarket", "-1.5"); put("ghO1", "2.10"); put("ghO2", "1.75");
    const ghBook = () => (window.__lastRunFinalPicks || []).find((p) => p.marketKey === "gh");
    const src = document.getElementById("ghSrc").textContent;
    runEngine();
    const picks = window.__lastRunFinalPicks.filter((p) => p.pick !== "NO PLAY" && p.marketKey === "gh");
    const tracked = g_tracker.picks.filter((p) => p.eventId === "sr:match:77651972" && p.lineSrc === "Manual");
    const r = finishMatch({ sets: [[6, 3], [4, 6], [6, 4]] }); /* A wins 2-1, games 16-13 */
    const out = tracked.map((p) => { const q = Object.assign({}, p, { resultStatus: "pending" }); settlePick(q, r); return [q.marketKey, q.side, q.line, q.actual, q.resultStatus]; });
    const r3 = finishMatch({ sets: [[3, 6], [6, 3], [10, 8]] }); /* match tiebreak decider: 10-8 counts as one game */
    const g = [tnV2Grade({ marketKey: "gh", side: "A", line: -1.5 }, tnV2Actual("gh", r3)), tnV2Actual("tg", r3), tnV2Actual("ft", r3), tnV2Grade({ marketKey: "sh", side: "B", line: -1.5 }, tnV2Actual("sh", r3)), tnV2Grade({ marketKey: "ts", side: "OVER", line: 2.5 }, 3), tnV2Grade({ marketKey: "mw", side: "A", line: null }, 1)];
    return { src, picks: picks.map((p) => [p.marketKey, p.pick, p.marketPrice, p.winProbability, p.pushProbability]), out, g, ghBook: ghBook() && ghBook().sportyBook || null };
  });
  console.log("manual picks", JSON.stringify(r2.picks), "settled", JSON.stringify(r2.out));
  ok(/^Manual/.test(r2.src), "typed line becomes source Manual: " + r2.src);
  ok(!r2.ghBook, "a typed line is never booked as the SportyBet selection: " + JSON.stringify(r2.ghBook));
  ok(r2.picks.length >= 1 && r2.picks.every((p) => p[2] > 1), "manual priced line can produce a pick: " + JSON.stringify(r2.picks));
  ok(r2.picks.every((p) => p[3] > 0 && p[3] < 1), "published win probability is unconditional");
  ok(r2.out.length === r2.picks.length && r2.out.every((x) => ["win", "loss", "push"].includes(x[4])), "tracked A/B picks settle from the final: " + JSON.stringify(r2.out));
  const ghRow = r2.out.find((x) => x[0] === "gh"); if (ghRow) ok(ghRow[3] === 3 && ghRow[4] === (ghRow[1] === "A" ? "win" : "loss"), "game handicap A -1.5 with margin +3 graded correctly: " + JSON.stringify(ghRow));
  ok(JSON.stringify(r2.g) === JSON.stringify(["loss", 19, 9, "win", null, null]), "MTB decider grading (gh A-1.5 loses at a +1 margin, total 19, first set 9, sets B +1.5 (A line -1.5) wins; removed markets Total Sets and Match Winner are never graded): " + JSON.stringify(r2.g));
  ok(errors.length === 0, "page errors after manual run: " + errors.join(" | "));

  /* basketball-parity pages: real-price money report, closing price capture, v2 learning page, health, error page, Auto Parlay grade C, 429 cool-down */
  const r5 = await page.evaluate(async () => {
    const gh = g_tracker.picks.find((p) => p.marketKey === "gh" && p.eventId === "sr:match:77651972" && p.lineSrc === "Manual");
    const fields = gh ? [gh.odds, gh.ev > 0, gh.pFair > 0, gh.cbId, gh.lineSrc, gh.build === TN_BUILD] : null;
    if (gh) { gh.eventDate = Date.now() + 10 * 60000; gh.line = 3.5; } /* the closing price is read for the SportyBet line of the pick */
    await tnV2ClosingSweep();
    const close = gh ? [gh.closeOdds, gh.closeFair, gh.side] : null;
    gh.resultStatus = "win";
    const units = tnV2Units(gh), money = tnV2Money([gh, Object.assign({}, gh, { resultStatus: "loss" }), Object.assign({}, gh, { resultStatus: "push" })]);
    document.getElementById("trackerToggleBtn").click();
    setTrackerModalView("report"); const rep = document.getElementById("trackerModal").innerText;
    setTrackerModalView("config"); const learn = document.getElementById("trackerModal").innerText;
    setTrackerModalView("health"); const health = document.getElementById("trackerModal").innerText;
    document.getElementById("trackerCloseBtn").click();
    let e429 = ""; try { await fetchJson("https://x.workers.dev/rate-limited", "t", 1, 5000); } catch (e) { } try { await fetchJson("https://x.workers.dev/other", "t", 1, 5000); } catch (e) { e429 = e.message; }
    window.__tnRate429Until = 0;
    return { fields, close, units, money, rep, learn, health, gradeC: !!document.querySelector('#apGradeSeg button[data-g="C"]'), copyBtn: /COPY ALL ERRORS/.test(document.getElementById("engineErrorOverlay").innerText), god: typeof window.TennisGOD, e429 };
  });
  ok(r5.fields && (r5.fields[0] === 2.1 || r5.fields[0] === 1.75) && r5.fields[1] && r5.fields[2] && r5.fields[3] === null && r5.fields[4] === "Manual" && r5.fields[5], "tracked pick keeps price, EV, fair %, source, build: " + JSON.stringify(r5.fields));
  { const p1 = (1 / 2.1) / (1 / 2.1 + 1 / 1.65); const A = r5.close && r5.close[2] === "A";
    ok(r5.close && r5.close[0] === (A ? 2.1 : 1.65) && Math.abs(r5.close[1] - (A ? p1 : 1 - p1)) < 1e-9, "closing price from the snapshot for the same line: " + JSON.stringify(r5.close)); }
  ok(Math.abs(r5.units - 1.1) < 1e-9 && Math.abs(r5.money.units - 0.1) < 1e-9 && Math.abs(r5.money.roi - 0.05) < 1e-9, "profit at the real price (win +1.10, loss -1, push 0; ROI over staked): " + JSON.stringify(r5.money));
  ok(/PROFIT AT REAL PRICES/i.test(r5.rep) && /CLOSING-LINE VALUE/i.test(r5.rep) && !/GOD signal needs|1\.85 = 54\.05/.test(r5.rep), "report shows money/CLV and no retired text");
  ok(/Forward test of engine tn-engine-v2/.test(r5.learn) && /At a glance/i.test(r5.learn) && !/7\/10\/H2H/.test(r5.learn), "learning page is the v2 forward test");
  ok(/PREDICTION LEDGER/i.test(r5.health) && !/TENNIS GOD LEARNING/i.test(r5.health), "health shows the ledger, not the retired learner");
  ok(r5.god === "undefined", "Tennis GOD learner no longer installed");
  ok(r5.gradeC && r5.copyBtn, "Auto Parlay grade C and Copy all errors present");
  ok(/HTTP 429/.test(r5.e429), "a worker 429 pauses the next worker call: " + r5.e429);

  /* worker backend wiring: A/B settlement from worker rows, AUTO filter, margin text, Elo cross-check, ledger sync, PIN gate */
  const r6 = await page.evaluate(async () => {
    const mk = (o) => Object.assign({ signature: "t|" + Math.random(), eventId: "sr:match:77", eventDate: Date.now() - 4 * 3600e3, createdAt: Date.now(), resultStatus: "pending", actual: NaN, homeTeam: "Alpha, A", awayTeam: "Beta, B", league: "Test", market: "Game handicap", pick: "A -1.5" }, o);
    const a = mk({ marketKey: "gh", side: "A", line: -1.5 }), b = mk({ marketKey: "gh", side: "A", line: -1.5 }), c = mk({ marketKey: "sh", side: "A", line: -1.5 }), d = mk({ marketKey: "tg", side: "OVER", line: 22.5 });
    const ap = [tnApplyWorkerRow(a, { status: "win", actual: 3 }, 1), tnApplyWorkerRow(b, { status: "loss", actual: 1 }, 1), tnApplyWorkerRow(c, { status: "loss", actual: 1 }, 1), tnApplyWorkerRow(d, { status: "pending", actual: null })];
    const st = [a.resultStatus, a.actual, b.resultStatus, c.resultStatus, d.resultStatus];
    const txt = [tnV2ActualText(a), tnV2ActualText(Object.assign({}, c, { actual: -2 })), tnV2ActualText({ marketKey: "tg", actual: 21 })];
    AppState.elo = null;
    const auto = mk({ marketKey: "tg", side: "OVER", line: 20.5, auto: true, signature: "auto|sr:match:78|tg", eventDate: Date.now() + 3600e3, eventId: "sr:match:78" });
    g_tracker.picks.unshift(auto);
    document.getElementById("trackerToggleBtn").click(); setTrackerModalView("picks"); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const allRows = document.querySelectorAll("#trackedPicksBody tr").length;
    document.querySelector('[data-tn-src="auto"]').click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const autoRows = document.querySelectorAll("#trackedPicksBody tr").length, badge = !!document.querySelector("#trackedPicksBody .bb-auto-badge");
    document.querySelector('[data-tn-src="my"]').click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const myBadge = !!document.querySelector("#trackedPicksBody .bb-auto-badge"); window.__tnTrkSrc = "all";
    document.getElementById("trackerCloseBtn").click(); g_tracker.picks = g_tracker.picks.filter((p) => p !== auto);
    /* PIN gate: locked worker -> gate shown -> right PIN stores the token -> writes carry it */
    const ovUp = () => { const o = document.getElementById("engineLockOverlay"); return !!o && !o.classList.contains("hidden"); };
    window.__lockOnPage(true); localStorage.removeItem("TN_LOCK_TOKEN_V3"); window.__engineLock.check(); await new Promise((r) => setTimeout(r, 300)); const gate = ovUp();
    /* a request made while locked waits instead of failing */
    let held = "waiting"; fetch(TN_WORKER_URL + "/rate-limited").then(() => { held = "done"; }, () => { held = "failed"; }); await new Promise((r) => setTimeout(r, 600)); const heldBefore = held;
    document.getElementById("engineLockInput").value = "12"; window.__engineLock.show("Your unlock expired — enter your PIN"); const keptTyping = document.getElementById("engineLockInput").value === "12";
    document.getElementById("engineLockInput").value = "1234"; document.getElementById("engineLockBtn").click(); await new Promise((r) => setTimeout(r, 1200));
    const tokNow = JSON.parse(localStorage.getItem("TN_LOCK_TOKEN_V3") || "null");
    const unlocked = !ovUp() && tokNow && /^v3\./.test(tokNow.token) && heldBefore === "waiting" && held === "done" && keptTyping;
    const lockDbg = { ov: ovUp(), tok: !!tokNow, heldBefore, held, keptTyping, mode: window.__engineLock.mode() };
    /* ledger sync: local row pushed, worker result merged, a worker-only (AUTO) row added */
    const L0 = [{ eventId: "led-1", start: Date.now() - 5 * 3600e3, at: 2, markets: [], result: null }]; localStorage.setItem("TN_V2_LEDGER", JSON.stringify(L0));
    const sync = await tnV2LedgerSync(); const L1 = tnV2LedgerLoad(); localStorage.removeItem("TN_V2_LEDGER");
    return { ap, st, txt, allRows, autoRows, badge, myBadge, gate, unlocked, lockDbg, sync, L1: L1.map((x) => [x.eventId, !!x.result, !!x.synced]) };
  });
  const posts = globalThis.__ledgerPosts || [];
  ok(JSON.stringify(r6.ap) === "[true,true,true,false]" && JSON.stringify(r6.st) === JSON.stringify(["win", 3, "loss", "loss", "pending"]), "worker rows settle A/B markets with the local line and side: " + JSON.stringify(r6));
  ok(r6.txt[0] === "+3 games (A)" && r6.txt[1] === "-2 sets (A)" && r6.txt[2] === "21 games", "settled score text: " + JSON.stringify(r6.txt));
    /* (the Elo cross-check text was removed: Elo is a learner candidate, e10 and u10) */
  ok(r6.autoRows === 1 && r6.badge && !r6.myBadge && r6.allRows >= 1, "All / My picks / Auto filter and AUTO badge: " + JSON.stringify([r6.allRows, r6.autoRows, r6.badge, r6.myBadge]));
  ok(r6.gate && r6.unlocked, "PIN lock (basketball lock): shown when the worker is locked, held requests wait and run after the unlock, typing is never cleared, the token is stored: " + JSON.stringify({ gate: r6.gate, d: r6.lockDbg }));
  ok(r6.sync.pushed === 1 && r6.sync.results === 1 && r6.sync.pulled === 1 && !r6.sync.err, "ledger sync pushes, merges results, adds worker rows: " + JSON.stringify(r6.sync));
  ok(posts.length === 1 && /^v3\..*a{64}$/.test(posts[0].lock), "ledger write carries the PIN token (lk=): " + JSON.stringify(posts));
  ok(JSON.stringify(r6.L1) === JSON.stringify([["led-1", true, true], ["led-2", false, true]]), "local ledger after sync: " + JSON.stringify(r6.L1));
  ok(errors.length === 0, "page errors after backend wiring checks: " + errors.join(" | "));

  /* Auto Parlay on the snapshot: day leagues without loading each league, booking check, one booking POST */
  const r7 = await page.evaluate(async () => {
    const T = window.BBAutoParlay._t; T.load(); const S = T.state();
    const lo = T.leagueOptions().map((x) => [x.t, x.n]);
    const dk = T.dayKeyOf(S.cfg.day); await T.probeAvailableLeagues(dk, { showProgress: false }); const avail = Object.assign({}, T.availableMap(dk));
    const g = (o) => Object.assign({ home: "Fernandez, Bruno", away: "Ambrogi, Luciano Emanuel", eventDate: new Date(Date.now() + 3 * 3600e3).toISOString(), key: "k" + Math.random() }, o);
    const legOk = g({ best: { marketKey: "tg", side: "OVER", pick: "OVER 22.5", odds: 2.0, line: 22.5, book: { eventId: "sr:match:77651972", marketId: "189", specifier: "total=22.5", outcomeId: "12" } } });
    const legMoved = g({ best: { marketKey: "gh", side: "B", pick: "Ambrogi -3.5", odds: 1.70, line: 3.5, book: { eventId: "sr:match:77651972", marketId: "187", specifier: "hcp=3.5", outcomeId: "1715" } } });
    const legGone = g({ best: { marketKey: "tg", side: "OVER", pick: "OVER 30.5", odds: 2.0, line: 30.5, book: { eventId: "sr:match:77651972", marketId: "189", specifier: "total=30.5", outcomeId: "12" } } });
    const legNeg = g({ best: { marketKey: "sh", side: "A", pick: "Fernandez -1.5", odds: 5.9, line: -1.5, book: { eventId: "sr:match:77651972", marketId: "188", specifier: "hcp=-1.5", outcomeId: "1714" } } });
    const legStarted = g({ best: { marketKey: "tg", side: "OVER", pick: "X", odds: 2, line: 20.5, book: { eventId: "sr:match:404", marketId: "189", specifier: "total=20.5", outcomeId: "12" } } });
    const before = window.__snapCallsSeen || 0;
    const pf = T.preflightLegs([legOk, legMoved, legGone, legNeg, legStarted]); const skipped = pf.skipped.slice();
    const acc = await T.validateLegs(pf.candidates, skipped);
    const warn = (T.ctx.bookWarn || []).slice();
    const tokNow = window.__engineLock && window.__engineLock.token();
    const code = await T.postBook(acc);
    return { lo, avail, acc: acc.map((v) => v.book), skipped, warn, code, tokNow };
  });
  ok(JSON.stringify(r7.lo) === JSON.stringify([["Challenger - ATP Challenger La Paz 2, Bolivia Men Singles", 1]]), "Auto Parlay league list = today's leagues with counts: " + JSON.stringify(r7.lo));
  ok(Object.keys(r7.avail).length === 1, "available-league scan comes from the snapshot: " + JSON.stringify(r7.avail));
  ok(r7.acc.length === 3 && r7.acc.some((b) => b.specifier === "hcp=-1.5"), "valid legs kept (negative set handicap included): " + JSON.stringify(r7.acc));
  ok(r7.skipped.length === 2 && r7.skipped.some((x) => /no longer offered \(main line is now 22\.5/.test(x)) && r7.skipped.some((x) => /not in the SportyBet line snapshot/.test(x)), "gone line and unknown match skipped with the reason: " + JSON.stringify(r7.skipped));
  ok(r7.warn.length === 1 && /price 1\.7 → 1\.65/.test(r7.warn[0]), "a moved price is booked and reported: " + JSON.stringify(r7.warn));
  const bk = globalThis.__books;
  ok(r7.code === "TN7Q2X" && bk.length === 1 && bk[0].body.selections.length === 3 && /^v3\./.test(String(r7.tokNow)) && bk[0].lock === r7.tokNow, "one booking POST to the tennis worker with the PIN token: " + JSON.stringify(bk));
  ok(!globalThis.__direct, "the page never called SportyBet or another worker directly");
  /* a play whose engine lock was filtered out still gets a slip leg and the Book on SportyBet button (phone report 17 Dec) */
  const r9 = await page.evaluate(() => { const T = window.BBAutoParlay._t, S = T.state(), dk = T.dayKeyOf(S.cfg.day), lg = "test-league";
    const keepLg = S.cfg.leagues.slice(); S.cfg.leagues = [lg];
    S.games.tbook = { key: "tbook", league: lg, leagueLabel: lg, home: "Boscardin Dias, Pedro", away: "Schenekenberg, Gabriel", eventDate: new Date(Date.now() + 3 * 3600e3).toISOString(), dayKey: dk, status: "play", at: Date.now(),
      best: { marketKey: "pb", market: "Player B Games", pick: "OVER 5.5", line: 5.5, grade: "A", win: 0.95, lock: false, odds: 1.8, book: { eventId: "sr:match:1", marketId: "191", specifier: "total=5.5", outcomeId: "12" } } };
    S.games.tbook.alts = [S.games.tbook.best];
    window.BBAutoParlay.open(); const out = { sel: T.ctx.tableSel.length, btn: !!document.getElementById("apBook"), txt: (document.getElementById("apBookBar") || {}).textContent || "" };
    delete S.games.tbook; S.cfg.leagues = keepLg; document.getElementById("apClose").click(); return out; });
  ok(r9.sel === 1 && r9.btn && /Book on SportyBet/.test(r9.txt), "a play without the engine lock is still a slip leg with the Book on SportyBet button: " + JSON.stringify(r9));
  ok((globalThis.__snapCalls || 0) <= 3, "snapshot downloaded at most 3 times in the whole run (shared 4-minute copy): " + globalThis.__snapCalls);
  ok(errors.length === 0, "page errors after Auto Parlay checks: " + errors.join(" | "));

  /* [TN-START-MOVED] start time passed but Sportradar says "Not started": no LIVE, the new start is followed, Run stays open */
  { const T = Date.now();
    globalThis.__liveEvents = [{ eventId: "sr:match:777001", status: 0, matchStatus: "Not started", setScore: "", gameScore: [], startTime: T + 15 * 60e3 }];
    const m1 = await page.evaluate(async () => { const f = { eventId: "sr:match:777001", home: "Hannig, A", away: "Shirur, B", start: Date.now() - 4 * 60e3 };
      const before = tnStartedNow(f), r = await tnConfirmStart(f); return { before, started: r.started, after: tnStartedNow(f), startAhead: f.start - Date.now() }; });
    ok(m1.before === true && m1.started === false && m1.after === false && m1.startAhead > 14 * 60e3, "moved start: Sportradar 'Not started' keeps the match open and takes the new start: " + JSON.stringify(m1));
    globalThis.__liveEvents = [{ eventId: "sr:match:777001", status: 1, matchStatus: "1st set", setScore: "0:0", gameScore: ["1:0"] }];
    const m2 = await page.evaluate(async () => { const f = { eventId: "sr:match:777001", home: "Hannig, A", away: "Shirur, B", start: Date.now() - 4 * 60e3 }; const r = await tnConfirmStart(f); return { started: r.started, why: r.why, now: tnStartedNow(f) }; });
    ok(m2.started === true && /1st set/.test(m2.why) && m2.now === true, "really started: Run stays refused: " + JSON.stringify(m2));
    globalThis.__liveEvents = [{ eventId: "sr:match:777001", status: 0, matchStatus: "Not started", setScore: "", gameScore: [], startTime: T + 10 * 60e3 }];
    const m3 = await page.evaluate(async () => { const keep = g_tracker.picks.slice();
      g_tracker.picks.unshift({ signature: "t-moved", eventId: "sr:match:777001", homeTeam: "Hannig, A", awayTeam: "Shirur, B", league: "x", marketKey: "tg", side: "OVER", line: 20.5, resultStatus: "pending", eventDate: Date.now() - 4 * 60e3, createdAt: Date.now() - 3600e3 });
      await _pollLiveGameClocksImpl(); const p = g_tracker.picks[0]; const out = { ahead: p.eventDate - Date.now(), live: g_liveGameStatus.has("sr:match:777001"), status: p.resultStatus };
      g_tracker.picks = keep; trackerSave(); g_liveGameStatus.clear(); return out; });
    ok(m3.live === false && m3.ahead > 9 * 60e3 && m3.status === "pending", "tracked pick before kickoff: no LIVE, pick follows the new start time: " + JSON.stringify(m3));
    globalThis.__liveEvents = null; }
  ok(await page.evaluate(() => { const keep = g_tracker.picks.slice(); const mk = (k, sig) => ({ signature: sig, eventId: "sr:match:5", marketKey: k, side: "A", line: k === "mw" || k === "fw" ? null : 2.5, resultStatus: "loss", eventDate: Date.now() - 864e5, createdAt: Date.now() - 864e5 });
    g_tracker.picks = [mk("mw", "r1"), mk("fw", "r2"), mk("wt", "r3"), mk("ts", "r4"), mk("gh", "r5")]; const n = tnPruneOldPicks(); const left = g_tracker.picks.map((p) => p.signature).join(); g_tracker.picks = keep;
    const notGraded = ["mw", "fw", "ts", "wt"].every((k) => tnV2Grade({ marketKey: k, side: "A", line: 2.5 }, 1) === null && !TN_V2_MARKETS.some((m) => m.k === k));
    localStorage.setItem("TN_V2_LEDGER", JSON.stringify([{ eventId: "lx", start: 1, at: 1, markets: [{ k: "mw" }, { k: "tg", line: 20.5 }], windows: { 10: [{ k: "fw", s1: 0.5 }, { k: "tg", s1: 0.5 }] }, result: null }]));
    const L = tnV2LedgerLoad(); localStorage.removeItem("TN_V2_LEDGER");
    return n === 4 && left === "r5" && notGraded && L[0].markets.length === 1 && L[0].windows["10"].length === 1; }), "Match Winner, 1st Set Winner, Total Sets and Winner & Total are deleted from this device and never graded or scored");
  ok(errors.length === 0, "page errors after moved-start checks: " + errors.join(" | "));

  /* model learner on a synthetic settled ledger (test data only; the key is cleared afterwards): game share "10" vs serve & return "s10" */
  const r4 = await page.evaluate(() => {
    const mk = (sG, sS, n) => { const L = []; for (let i = 0; i < n; i++) { const aWins = i % 10 < 7;
      L.push({ eventId: "t" + i, start: 0, result: { sets: aWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]], mtb: false }, markets: [{ k: "gh", line: -0.5, fair1: 0.6 }],
        windows: { 10: [{ k: "gh", s1: sG, push: 0 }], s10: [{ k: "gh", s1: sS, push: 0 }] } }); } return L; };
    const run = (L) => { localStorage.setItem("TN_V2_LEDGER", JSON.stringify(L)); const w = tnV2PickWindow(), rep = tnV2LedgerReport(); localStorage.removeItem("TN_V2_LEDGER"); return { w, rep }; };
    return { better: run(mk(0.55, 0.69, 400)), /* 400: clearly above the 2.77 x match-clustered standard error bar */ worse: run(mk(0.69, 0.9, 220)), few: run(mk(0.55, 0.69, 150)) };
  });
  ok(r4.better.w.window === 10 && r4.better.w.use === "s10" && r4.better.w.paired.s10.n === 400 && r4.better.w.paired.s10.passes, "learner switches to serve & return when it is clearly better on the same matches: " + JSON.stringify(r4.better.w.paired.s10));
  ok(r4.worse.w.use === "10" && r4.few.w.use === "10" && /150 of 200/.test(r4.few.w.why), "learner keeps the default when the candidate is worse or has too few: " + r4.worse.w.why + " | " + r4.few.w.why);
  ok(r4.better.rep.length === 2 && r4.better.rep.some((r) => r.window === "s10" && r.bookN === 0) && r4.better.rep.some((r) => r.window === 10 && r.bookN === 400), "report has a row per model with the bookmaker baseline on the default");
  /* noise must not switch: the candidate is the default plus +-1.2 pt noise that does not depend on the result */
  const r4n = await page.evaluate(() => { const L = []; for (let i = 0; i < 400; i++) { const aWins = i % 10 < 7; const j = (i * 7919) % 13 / 1000;
      L.push({ eventId: "n" + i, start: 0, result: { sets: aWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]], mtb: false }, markets: [{ k: "gh", line: -0.5, fair1: 0.6 }], windows: { 10: [{ k: "gh", s1: 0.69, push: 0 }], r10: [{ k: "gh", s1: 0.69 + (((i * 2654435761) >>> 0) % 1000 < 500 ? 1 : -1) * j, push: 0 }] } }); }
    localStorage.setItem("TN_V2_LEDGER", JSON.stringify(L)); const w = tnV2PickWindow(); localStorage.removeItem("TN_V2_LEDGER"); return w; });
  ok(r4n.use === "10" && r4n.paired.r10.n === 400 && !r4n.paired.r10.passes, "a tiny lucky gain within the noise does not switch the model: " + JSON.stringify(r4n.paired.r10));
  /* audit fixes: strength in share units converted exactly; 7 matches is enough; surface and recency candidates */
  const au = await page.evaluate(() => { const keep = { h: AppState.hist, hf: AppState.histFull, r: AppState.ratings, h2: AppState.h2h, sv: AppState.serve };
    const D = 864e5, now = Date.now(), mk = (gW, gL, i, surface, ground) => ({ gW, gL, t: now - (i + 1) * 20 * D, home: true, m: { id: "x" + i, surface, ground } });
    AppState.hist = AppState.histFull = { A: Array.from({ length: 10 }, (_, i) => i < 5 ? mk(12, 6, i, "clay", "Red clay") : mk(7, 11, i, "hard", "Hardcourt outdoor")), B: Array.from({ length: 8 }, (_, i) => mk(9, 9, i, "clay", "Red clay")) };
    AppState.ratings = null; AppState.h2h = []; AppState.serve = { rows: {}, ground: { g: "Red clay", main: "Clay" } };
    const cal = tnV2Calibrate({ cat: "ATP", avgTotal: 23.95, p3: 0.375 }), st = tnV2Strength(10, cal);
    const back = TNEngine.shareLogitFromGap(cal.c, st.d), C = tnV2Candidates(cal);
    const conf8 = tnV2Confidence(st, { n: 500 }, { known: true }).level;
    AppState.ratings = { A: [0.3, 30], B: [-0.1, 30] }; const sr = tnV2Strength(10, cal);
    AppState.hist = keep.h; AppState.histFull = keep.hf; AppState.ratings = keep.r; AppState.h2h = keep.h2; AppState.serve = keep.sv;
    return { x: st.x, d: st.d, back, keys: Object.keys(C).sort().join(","), f: C.f10.d, r: C.r10.d, base: C["10"].d, conf8, rx: sr.x, rd: sr.d, rback: TNEngine.shareLogitFromGap(cal.c, sr.d) }; });
  ok(Math.abs(au.back - au.x) < 0.003 && au.d > au.x, "strength: the game-share gap is converted to the hold-logit gap that reproduces it (" + JSON.stringify(au) + ")");
  ok(Math.abs(au.rx - 0.4) < 1e-9 && Math.abs(au.rback - 0.4) < 0.003 && au.rd > 0.55, "strength: a 0.40 rating gap becomes the ATP gap that predicts 0.40 game-share log-odds");
  ok(au.conf8 === "Medium", "confidence: a player with 8 of 10 eligible matches is not low confidence (the 7/10 rule)");
  ok(au.keys === "10,f10,r10" && au.f > au.base && au.r > au.base, "candidates: clay fixture weights A's clay wins up (f10) and recent clay wins count more (r10): " + [au.base, au.f, au.r].map((x) => x.toFixed(3)).join(" / "));
  /* serve & return model from stored Sportradar serve statistics (real 17 Dec 2026 figures of match 77653320, both sides) */
  const sv = await page.evaluate(() => { const keepH = AppState.hist, keepS = AppState.serve;
    const row = (id, home) => ({ home, m: { id: "sr:match:" + id } });
    AppState.hist = { A: [1, 2, 3, 4].map((i) => row(i, true)), B: [5, 6, 7].map((i) => row(i, false)).concat([{ m: { id: "sr:match:8" } }]) };
    const st = { h: [49, 78, 52, 108, 53, 78, 37, 53, 12, 25, 9, 12], a: [56, 108, 29, 78, 58, 108, 39, 58, 17, 50, 7, 13] };
    AppState.serve = { rows: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((i) => [String(i), st])), ground: { g: "Hardcourt outdoor", main: "Hardcourt" } };
    const cal = { c: 1.2 }; const m = tnV2ServeModel(cal);
    const h = tnV2HoldModel(cal);
    AppState.serve = { rows: { 1: st, 2: st, 5: st } }; const few = tnV2ServeModel(cal), hFew = tnV2HoldModel(cal);
    const keepE = AppState.elo; AppState.elo = { A: [1600, 30], B: [1500, 25] }; const e = tnV2EloModel(cal, 0.45, "bo3-tb7"); const eWin = e && TNEngine.matchWinFromGap(1.2, e.d, 0.45, "bo3-tb7");
    AppState.elo = { A: [1600, 30], B: [1500, 4] }; const eFew = tnV2EloModel(cal, 0.45, "bo3-tb7"); AppState.elo = keepE;
    AppState.hist = keepH; AppState.serve = keepS; return { m, few, h, hFew, e, eWin, eFew }; });
  /* A (home side) won 49/78 on serve and 52/108 on return in each of 4 matches; B (away side) 56/108 and 29/78 in each of 3, so A is stronger; the untagged 4th row is skipped */
  ok(sv.m && sv.m.n[0] === 4 && sv.m.n[1] === 3 && sv.m.pA > sv.m.pB && sv.m.rates.sA > sv.m.rates.sB && sv.m.rates.rA > sv.m.rates.rB && Number.isFinite(sv.m.c) && sv.m.d > 0, "serve & return model reads each player's own side of the stored statistics: " + JSON.stringify(sv.m));
  ok(sv.few === null, "serve & return model needs 3 matches with statistics per player");
  /* hold / break: A held 9/12 and broke 6/13 in each of 4 matches; B held 7/13 and broke 3/12 in each of 3 */
  ok(sv.h && sv.h.raw.a.hw === 36 && sv.h.raw.a.hp === 48 && sv.h.raw.a.bw === 24 && sv.h.raw.a.bp === 52 && sv.h.raw.b.hw === 21 && sv.h.raw.b.hp === 39 && sv.h.raw.b.bw === 9 && sv.h.raw.b.bp === 36 && sv.h.d > 0 && sv.h.holdA > sv.h.holdB, "hold / break model (h10) counts own service games and the opponents' service games: " + JSON.stringify(sv.h));
  ok(sv.hFew === null, "hold / break model needs 3 matches with statistics per player");
  ok(sv.e && sv.e.d > 0 && Math.abs(sv.eWin - sv.e.p) < 1e-4 && Math.abs(sv.e.p - 1 / (1 + Math.pow(10, -100 / 400))) < 1e-9, "pool Elo model (e10): the gap reproduces the Elo match-win probability: " + JSON.stringify([sv.e && sv.e.p, sv.eWin]));
  ok(sv.eFew === null, "pool Elo model needs 10 rated matches per player");
  /* upgrades 1-6 (18 Dec 2026) */
  const up = await page.evaluate(() => { const keep = { elo: AppState.elo, eloS: AppState.eloS, serve: AppState.serve, fatigue: AppState.fatigue, params: AppState.params, histFull: AppState.histFull, fixture: AppState.fixture };
    const cal = { c: 1.2 }, out = {};
    AppState.elo = { A: [1500, 30], B: [1500, 30] }; AppState.eloS = { A: [1500, 10, 1600, 12, 1350, 0], B: [1500, 10, 1400, 12, 1350, 0] };
    AppState.serve = { ground: { g: "Clay", main: "Clay" } }; out.u = tnV2SurfaceEloModel(cal, 0.45, "bo3-tb7");
    AppState.serve = { ground: { g: "Grass", main: "Grass" } }; out.uGrass = tnV2SurfaceEloModel(cal, 0.45, "bo3-tb7");
    AppState.serve = { ground: { g: "Clay", main: "Clay" } };
    const t = Date.now() + 3600e3; AppState.fixture = { start: t };
    AppState.histFull = { A: [{ t: t - 1 * 864e5, gW: 12, gL: 10 }, { t: t - 2 * 864e5, gW: 13, gL: 11 }, { t: t - 10 * 864e5, gW: 12, gL: 3 }], B: [{ t: t - 9 * 864e5, gW: 12, gL: 10 }] };
    AppState.fatigue = { n: 400, g: { b: -0.2, se: 0.05, use: false }, m: { b: 0.1, se: 0.2, use: false } }; out.kOff = tnV2FatigueModel(cal, 0.45, "bo3-tb7");
    AppState.fatigue = { n: 400, g: { b: -0.2, se: 0.05, use: true }, m: { b: 0.1, se: 0.2, use: false } }; out.k = tnV2FatigueModel(cal, 0.45, "bo3-tb7");
    AppState.params = { tau: 0.5, n0: 99, h2hK: 16 }; out.P = [tnV2P("tau"), tnV2P("n0"), tnV2P("h2hK")]; AppState.params = null; out.P0 = [tnV2P("tau"), tnV2P("n0"), tnV2P("h2hK")];
    const D = TNEngine.gapDistribution(1.2, 0.2, 0.45, "bo3-tb7", null), M = TNEngine.marginals(D), r0 = TNEngine.evaluateMarket("tg", M, 22.5, { s1: 1.9, s2: 1.9 }), r1 = tnV2ApplyCalib(TNEngine.evaluateMarket("tg", M, 22.5, { s1: 1.9, s2: 1.9 }), { a: 0.3, b: 0.8, n: 250 });
    const q = TNEngine.util.sigm(0.3 + 0.8 * logit(r0.modelNoPush.s1)), nv = 1 - r0.model.push;
    out.cal = { a: r1.modelNoPush.s1 - q, b: r1.model.s1 + r1.model.s2 + r1.model.push - 1, c: r1.edge.s1.ev - ((q * nv) * 0.9 - (1 - q) * nv), d: r1.calibrated, ok: Math.abs(r1.modelNoPush.s1 - q) < 1e-12 && Math.abs(r1.model.s1 + r1.model.s2 + r1.model.push - 1) < 1e-12 && Math.abs(r1.edge.s1.ev - ((q * nv) * 0.9 - (1 - q) * nv)) < 1e-12 && r1.calibrated.n === 250 };
    out.ident = (() => { const r2 = tnV2ApplyCalib(TNEngine.evaluateMarket("tg", M, 22.5, { s1: 1.9, s2: 1.9 }), { a: 0, b: 1, n: 1 }); return [r2.edge.best.ev, r0.edge.best.ev, r2.edge.best.side, r0.edge.best.side]; })();
    out.platt = (() => { const R = []; for (let i = 0; i < 2000; i++) { const x = (i / 2000 - 0.5) * 4; R.push([x, TNEngine.util.sigm(0.5 + 0.5 * x) > ((i * 7919) % 2000) / 2000 ? 1 : 0]); } return tnV2FitPlatt(R); })();
    const bw = tnV2BlendWeights(); out.blend = { n: bw.n, keys: Object.keys(bw.w).length, sum: Object.values(bw.w).reduce((s, x) => s + x, 0) };
    out.cb = tnV2Calibration("10"); out.dog = tnV2UnderdogLean();
    Object.assign(AppState, keep); return out; });
  ok(up.u && up.u.d > 0 && up.u.surface === "clay" && Math.abs(up.u.rA - 1550) < 1e-9 && Math.abs(up.u.rB - 1450) < 1e-9, "surface Elo (u10): half overall, half this court's Elo: " + JSON.stringify(up.u));
  ok(up.uGrass === null, "surface Elo needs 5 matches on the match's surface for both players");
  ok(up.kOff === null, "fatigue (k10): no candidate when the pool fit marked no coefficient usable");
  ok(up.k && up.k.load.A.g7 === 46 && up.k.load.A.m3 === 2 && up.k.load.B.g7 === 0 && up.k.p < up.k.pElo && Math.abs(up.k.p - 1 / (1 + Math.exp(0.92))) < 1e-9, "fatigue (k10): A played 46 games in 7 days, B none, so A's chance drops by the fitted coefficient: " + JSON.stringify(up.k));
  ok(JSON.stringify(up.P) === JSON.stringify([0.5, 4, 16]) && JSON.stringify(up.P0) === JSON.stringify([0.35, 4, 8]), "backtest constants: in-bounds values used, an out-of-bounds one falls back, none = starting values: " + JSON.stringify([up.P, up.P0]));
  ok(up.cal.ok && Math.abs(up.ident[0] - up.ident[1]) < 1e-5, JSON.stringify([up.cal, up.ident]) + " calibration: side probabilities, push and EV recomputed with evaluateMarket's formula; identity calibration changes nothing (beyond the distribution's truncated mass, about 1e-6)");
  ok(up.platt && Math.abs(up.platt.a - 0.5) < 0.2 && Math.abs(up.platt.b - 0.5) < 0.2, "calibration fit recovers a known logistic: " + JSON.stringify(up.platt));
  ok(up.blend.keys === 8 && Math.abs(up.blend.sum - 1) < 1e-9, "blend: weights over the default and the 7 other models sum to 1: " + JSON.stringify(up.blend));
  ok(up.cb && up.cb.report && Object.keys(up.cb.use).length === 0, "calibration is not used without 200 settled predictions");
  ok(up.dog && Number.isFinite(up.dog.n) && up.dog.dog <= up.dog.n, "underdog check counts handicap picks: " + JSON.stringify(up.dog));
  console.log("run time", res.ms.toFixed(0), "ms");
  console.log(res.rows.map((r) => r.join(" | ")).join("\n"));
  /* Sportradar stats_team_lastx (REAL reply, 17 Dec 2026, trimmed): matches carry only ids; the join must
     give them category, tournament, gender and surface, or the context filter keeps none (live bug: 0/10) */
  const SRX = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sr-lastx-389114.json"), "utf8")).doc[0].data;
  const r8 = await page.evaluate((d) => {
    const raw = d.matches.map(fromGismo).filter(Boolean);
    const joined = tnGismoEnrich(d).map(fromGismo).filter(Boolean);
    const target = tnHistoryTargetContext({ name: "Challenger - ATP Challenger Blumenau, Brazil Men Singles", cat: "Challenger" }, {});
    return { raw: tnFilterRecentContext(raw, target).list.length, joined: tnFilterRecentContext(joined, target).list.length, lg: joined[0] && joined[0].lg, surface: joined[0] && joined[0].surface };
  }, SRX);
  ok(r8.raw === 0, "without the join no match passes the context filter (" + JSON.stringify(r8) + ")");
  ok(r8.joined === 11 && r8.lg === "Challenger - ATP Challenger Blumenau, Brazil Men Singles" && r8.surface === "clay", "Sportradar join: all 11 context matches with category, tournament and surface (loadPlayerHistory keeps the newest 10 after the time filter) " + JSON.stringify(r8));
  /* picks are not kept forever: older than 120 days -> dropped (the worker drops its copy by the same rule) */
  const kp = await page.evaluate(() => { const keep = g_tracker.picks; const D = 864e5, now = Date.now();
    g_tracker.picks = [{ signature: "k1", eventDate: now - 121 * D }, { signature: "k2", eventDate: now - 119 * D }, { signature: "k3", createdAt: now - 200 * D }, { signature: "k4" }];
    const n = tnPruneOldPicks(), left = g_tracker.picks.map((p) => p.signature).join(); g_tracker.picks = keep; return { n, left }; });
  ok(kp.n === 2 && kp.left === "k2,k4", "tracker drops picks whose match is over 120 days old: " + JSON.stringify(kp));
  /* audit fixes (Issues 1, 60, 21, 22, 41, 27, 56, 57, 72): regression checks on the loaded page */
  const rx = await page.evaluate(() => {
    const out = {};
    const pk = (mk, side, line) => ({ marketKey: mk, side, line, bo: 3, league: "ATP Doha", cat: "ATP", resultStatus: "pending" });
    const ret = (p, sets) => { settleRetired(p, tnCountSets(sets.map((s) => s.slice()))); return p.resultStatus; };
    out.ret = [
      ret(pk("ft", "OVER", 9.5), [[7, 6], [1, 0]]), ret(pk("ft", "UNDER", 9.5), [[6, 2], [1, 0]]), ret(pk("ft", "OVER", 9.5), [[6, 2], [1, 0]]),
      ret(pk("ft", "OVER", 9.5), [[5, 5]]), ret(pk("ft", "UNDER", 9.5), [[3, 2]]),
      ret(pk("fh", "A", -1.5), [[6, 2], [1, 0]]), ret(pk("fh", "B", -1.5), [[6, 2], [1, 0]]), ret(pk("fh", "A", 2.5), [[7, 5], [0, 1]]),
      ret(pk("fh", "A", -1.5), [[3, 2]]), ret(pk("sh", "A", 1.5), [[6, 3], [2, 1]]), ret(pk("sh", "A", -1.5), [[6, 3], [2, 1]]),
      ret(pk("tg", "OVER", 20.5), [[6, 4], [6, 4], [1, 0]])];
    const ms = (mk, a, b) => { const r = tnManualScoreActual({ marketKey: mk, bo: 3 }, a, b, ""); return r.ok ? r.actual : "refused"; };
    out.man = [ms("gh", "13", "8"), ms("sh", "1", "2"), ms("ft", "7", "6"), ms("fh", "4", "6"), ms("ft", "5", "3"), ms("tg", "12", "9"), ms("pa", "12", "9"), ms("pb", "12", "9")];
    out.manVal = tnValidateManualSettlement({ marketKey: "fh", bo: 3, line: 2.5, side: "A" }, "win", -2).ok;
    const P = window.BBAutoParlay, base = { pick: "B +3.5", displayPick: "B +3.5", winProbability: 0.6 };
    out.full = [P.isFullPlay(Object.assign({ marketKey: "gh", line: -3.5, displayLineUsed: -3.5 }, base)), P.isFullPlay(Object.assign({ marketKey: "gh", line: 3.5, displayLineUsed: 3.5 }, base)), P.isFullPlay(Object.assign({ marketKey: "tg", line: -1, displayLineUsed: -1 }, base))];
    const keep = g_tracker.picks.slice();
    const sp = (st, sig) => ({ signature: sig, eventId: "sr:match:41" + sig, marketKey: "tg", side: "OVER", line: 20.5, prob: 0.6, pushProbability: 0.1, resultStatus: st, eventDate: Date.now() - 864e5, createdAt: Date.now() - 864e5 });
    g_tracker.picks = [sp("win", "w"), sp("loss", "l")];
    try { const T = P.buildTrackRecord(P._t.readTrackedPicks()); out.mp = T.M.tg.mp / T.M.tg.n; } catch (e) { out.mp = "error " + e.message; }
    g_tracker.picks = keep;
    const fm = (c) => { const s = c.split(" ").map((x) => x.split("-").map(Number)); const r = finishMatch({ sets: s }); return r ? r.total : null; };
    out.fin = ["6-4 4-6 8-6", "6-4 4-6 1-0", "6-4 4-6 10-8", "6-0 6-0 10-8", "6-4 10-8", "6-4 6-4 4-6 8-6", "6-4 4-6 15-9"].map(fm);
    out.gone = ["runEngineV1", "computeModel", "evaluate", "sigm", "erf", "normCdf", "parseSeries", "TN_LOCK_REGISTRY", "configText", "TN_GOD_RETIRED", "TennisGOD",
      "lockSection", "tnOutcomeIds", "trackerCorrelationBlock", "tnV2EloText", "tnV2Pct", "relabel", "tnPricesFor"].filter((n) => typeof window[n] !== "undefined");
    return out;
  });
  ok(JSON.stringify(rx.ret) === JSON.stringify(["win", "win", "loss", "win", "void", "win", "loss", "win", "void", "win", "void", "win"]), "retirement settles decided first-set and handicap picks and voids undecided ones (Issues 1, 60): " + JSON.stringify(rx.ret));
  ok(JSON.stringify(rx.man) === JSON.stringify([5, -1, 13, -2, "refused", 21, 12, 9]) && rx.manVal === true, "manual settlement accepts gh, sh, ft and fh with their actuals (Issue 21): " + JSON.stringify(rx.man) + " " + rx.manVal);
  ok(JSON.stringify(rx.full) === JSON.stringify([true, true, false]), "Auto Parlay keeps negative handicap lines and still refuses a non-positive total (Issue 22): " + JSON.stringify(rx.full));
  ok(typeof rx.mp === "number" && Math.abs(rx.mp - 0.6) < 0.001, "Auto Parlay track record uses the unconditional probability (Issue 41): " + rx.mp);
  ok(JSON.stringify(rx.fin) === JSON.stringify([34, 21, 21, null, null, null, null]), "page final-score rule matches the worker's (Issue 64): " + JSON.stringify(rx.fin));
  ok(rx.gone.length === 0, "retired v1, Tennis GOD and unused helpers are gone (Issues 27, 56, 72): " + rx.gone.join(","));
  await browser.close();
  console.log(`page tests: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
