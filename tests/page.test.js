/* Headless check of index.html: loads with every network request blocked (or mocked), then drives one
   prediction end to end through the v2 engine and one Cloudbet line fetch against a mocked worker reply.
   node tests/page.test.js */
"use strict";
const { chromium } = require("playwright");
const path = require("path");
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
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/*", (r) => { const u = r.request().url();
    if (u.startsWith("file:")) return r.continue();
    if (u.includes("/tn-cb/match")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CB) });
    if (u.includes("/tn-cb/event")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, quoteFetchedAt: Date.now(), all: [{ tnKey: "gh", line: -1.5, s1: { odds: 1.9 }, s2: { odds: 1.9 } }] }) });
    if (u.includes("/rate-limited")) return r.fulfill({ status: 429, contentType: "application/json", body: "{}" });
    if (u.includes("/lock/v1/check")) { const q = new URL(u).searchParams; return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(q.get("pin") === "1234" ? { ok: true, locked: true, valid: true, token: "a".repeat(64) } : q.get("token") === "a".repeat(64) ? { ok: true, locked: true, valid: true } : { ok: true, locked: true, need: "pin" }) }); }
    if (u.includes("/tn/ledger")) { const req = r.request(); if (req.method() === "POST") { globalThis.__ledgerPosts = (globalThis.__ledgerPosts || []).concat([{ lock: req.headers()["x-tn-lock"] || "", n: JSON.parse(req.postData()).rows.length }]); return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, stored: 1 }) }); }
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [{ eventId: "led-1", start: Date.now() - 5 * 3600e3, at: 1, markets: [], result: { sets: [[6, 2], [6, 4]], mtb: false, sa: 2, sb: 0, by: "worker" } }, { eventId: "led-2", start: Date.now() - 4 * 3600e3, at: 1, markets: [], result: null, auto: true }] }) }); }
    return r.abort(); });
  await page.goto("file://" + path.join(__dirname, "..", "index.html"));
  await page.waitForTimeout(2500);
  ok(errors.length === 0, "page errors on load: " + errors.join(" | "));
  ok(await page.evaluate(() => typeof TNEngine === "object" && typeof tnV2RunEngine === "function" && runEngine.toString().includes("tnV2RunEngine")), "engine v2 wired");
  ok(await page.evaluate(() => document.querySelectorAll("#marketCoreGrid input").length === 28), "28 market inputs (8 lines + 20 prices)");

  /* drive one prediction with synthetic history (test data only, never stored) */
  const res = await page.evaluate(async () => {
    const lg = addLeague(1, "Challenger - Test Open", "Challenger"); const sel = document.getElementById("leagueSelect");
    const o = document.createElement("option"); o.value = lg.key; o.textContent = lg.name; sel.appendChild(o); sel.value = lg.key;
    const f = { eventId: "sr:match:1", home: "Alpha, A", away: "Beta, B", start: Date.now() + 3 * 3600e3, bestOf: 3 };
    AppState.fixture = f; AppState.bo = 3; setVal("teamAName", f.home); setVal("teamBName", f.away);
    const mk = (w, l) => ({ gW: w, gL: l });
    AppState.hist = { A: Array.from({ length: 10 }, () => mk(13, 9)), B: Array.from({ length: 10 }, () => mk(11, 11)) };
    AppState.histFull = { A: Array.from({ length: 20 }, () => mk(13, 9)), B: Array.from({ length: 20 }, () => mk(11, 11)) };
    AppState.lastFetch = { league: lg.key, A: f.home, B: f.away }; AppState.h2h = []; AppState.ratings = null;
    await tnV2FetchLines();
    const filled = { tg: document.getElementById("tgMarket").value, gh: document.getElementById("ghMarket").value, mwO1: document.getElementById("mwO1").value, tsO2: document.getElementById("tsO2").value, src: document.getElementById("tgSrc").textContent, paO1: document.getElementById("paO1").value };
    const t0 = performance.now(); runEngine(); const ms = performance.now() - t0;
    const rows = Array.from(document.querySelectorAll("#results tr")).map((tr) => Array.from(tr.cells).map((c) => c.textContent));
    return { filled, ms, rows, picks: window.__lastRunFinalPicks, status: document.getElementById("marketAutoStatus").textContent };
  });
  ok(errors.length === 0, "page errors during run: " + errors.join(" | "));
  ok(res.filled.tg === "22.5" && res.filled.gh === "-2.5" && res.filled.mwO1 === "1.55" && res.filled.tsO2 === "1.47", "Cloudbet lines and prices filled: " + JSON.stringify(res.filled));
  ok(res.filled.paO1 === "", "a market Cloudbet did not send stays empty (no default price)");
  ok(/Cloudbet/.test(res.filled.src) && /unverified/.test(res.filled.src), "source label shows Cloudbet and unverified mapping: " + res.filled.src);
  ok(res.rows.length === 12, "header + 10 markets + notes rows, got " + res.rows.length);
  const by = Object.fromEntries(res.rows.slice(1, 11).map((r) => [r[0], r]));
  ok(by["Player A games"] === undefined && Object.keys(by).some((k) => /Alpha games/.test(k)), "player names in market labels");
  const pa = res.rows.find((r) => /Alpha games/.test(r[0]));
  ok(pa && pa[3] === "–" && pa[4] === "–", "Player A games without a line: projection only");
  const mw = res.rows[1]; ok(/%/.test(mw[3]) && /%/.test(mw[4]), "match winner shows model and fair %: " + mw.join(" | "));
  ok(res.picks.every((p) => p.pick === "NO PLAY" || p.marketPrice > 1), "every pick carries a real price");
  ok(res.picks.every((p) => p.pick === "NO PLAY"), "unverified Cloudbet mapping blocks picks");
  ok(res.ms < 2000, "run time " + res.ms.toFixed(0) + " ms");

  /* a typed line + prices is a "Manual" source: a pick can be made, tracked and then settled from a validated final */
  const r2 = await page.evaluate(() => {
    const put = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
    put("ghMarket", "-1.5"); put("ghO1", "2.10"); put("ghO2", "1.75");
    put("mwO1", "1.80"); put("mwO2", "2.05");
    const src = document.getElementById("ghSrc").textContent;
    runEngine();
    const picks = window.__lastRunFinalPicks.filter((p) => p.pick !== "NO PLAY");
    const tracked = g_tracker.picks.filter((p) => p.eventId === "sr:match:1");
    const r = finishMatch({ sets: [[6, 3], [4, 6], [6, 4]] }); /* A wins 2-1, games 16-13 */
    const out = tracked.map((p) => { const q = Object.assign({}, p, { resultStatus: "pending" }); settlePick(q, r); return [q.marketKey, q.side, q.line, q.actual, q.resultStatus]; });
    const r3 = finishMatch({ sets: [[3, 6], [6, 3], [10, 8]] }); /* match tiebreak decider: 10-8 counts as one game */
    const g = [tnV2Grade({ marketKey: "gh", side: "A", line: -1.5 }, tnV2Actual("gh", r3)), tnV2Actual("tg", r3), tnV2Actual("ft", r3), tnV2Grade({ marketKey: "sh", side: "B", line: -1.5 }, tnV2Actual("sh", r3)), tnV2Grade({ marketKey: "ts", side: "OVER", line: 2.5 }, tnV2Actual("ts", r3))];
    return { src, picks: picks.map((p) => [p.marketKey, p.pick, p.marketPrice, p.winProbability, p.pushProbability]), out, g };
  });
  console.log("manual picks", JSON.stringify(r2.picks), "settled", JSON.stringify(r2.out));
  ok(/^Manual/.test(r2.src), "typed line becomes source Manual: " + r2.src);
  ok(r2.picks.length >= 1 && r2.picks.every((p) => p[2] > 1), "manual priced line can produce a pick: " + JSON.stringify(r2.picks));
  ok(r2.picks.every((p) => p[3] > 0 && p[3] < 1), "published win probability is unconditional");
  ok(r2.out.length === r2.picks.length && r2.out.every((x) => ["win", "loss", "push"].includes(x[4])), "tracked A/B picks settle from the final: " + JSON.stringify(r2.out));
  const ghRow = r2.out.find((x) => x[0] === "gh"); if (ghRow) ok(ghRow[3] === 3 && ghRow[4] === (ghRow[1] === "A" ? "win" : "loss"), "game handicap A -1.5 with margin +3 graded correctly: " + JSON.stringify(ghRow));
  const mwRow = r2.out.find((x) => x[0] === "mw"); if (mwRow) ok(mwRow[4] === (mwRow[1] === "A" ? "win" : "loss"), "match winner graded: " + JSON.stringify(mwRow));
  ok(JSON.stringify(r2.g) === JSON.stringify(["loss", 19, 9, "win", "win"]), "MTB decider grading (gh A-1.5 loses at 0 margin, total 19, first set 9, sets B +1.5 (A line -1.5) wins, over 2.5 sets wins): " + JSON.stringify(r2.g));
  ok(errors.length === 0, "page errors after manual run: " + errors.join(" | "));

  /* basketball-parity pages: real-price money report, closing price capture, v2 learning page, health, error page, Auto Parlay grade C, 429 cool-down */
  const r5 = await page.evaluate(async () => {
    const gh = g_tracker.picks.find((p) => p.marketKey === "gh" && p.eventId === "sr:match:1");
    const fields = gh ? [gh.odds, gh.ev > 0, gh.pFair > 0, gh.cbId, gh.lineSrc, gh.build === TN_BUILD] : null;
    if (gh) gh.eventDate = Date.now() + 10 * 60000;
    await tnV2ClosingSweep();
    const close = gh ? [gh.closeOdds, gh.closeFair] : null;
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
  ok(r5.fields && r5.fields[0] === 2.1 && r5.fields[1] && r5.fields[2] && r5.fields[3] === "999" && r5.fields[4] === "Manual" && r5.fields[5], "tracked pick keeps price, EV, fair %, Cloudbet id, source, build: " + JSON.stringify(r5.fields));
  ok(r5.close && r5.close[0] === 1.9 && Math.abs(r5.close[1] - 0.5) < 1e-9, "closing price captured for the same line: " + JSON.stringify(r5.close));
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
    const a = mk({ marketKey: "gh", side: "A", line: -1.5 }), b = mk({ marketKey: "gh", side: "A", line: -1.5 }), c = mk({ marketKey: "mw", side: "B", line: null }), d = mk({ marketKey: "tg", side: "OVER", line: 22.5 });
    const ap = [tnApplyWorkerRow(a, { status: "win", actual: 3 }, 1), tnApplyWorkerRow(b, { status: "loss", actual: 1 }, 1), tnApplyWorkerRow(c, { status: "loss", actual: 1 }, 1), tnApplyWorkerRow(d, { status: "pending", actual: null })];
    const st = [a.resultStatus, a.actual, b.resultStatus, c.resultStatus, d.resultStatus];
    const txt = [tnV2ActualText(a), tnV2ActualText(Object.assign({}, c, { actual: -2 })), tnV2ActualText({ marketKey: "tg", actual: 21 })];
    AppState.elo = { A: [1600, 30], B: [1500, 25] }; const elo = tnV2EloText(); AppState.elo = { A: [1600, 3], B: [1500, 25] }; const eloFew = tnV2EloText(); AppState.elo = null;
    const auto = mk({ marketKey: "tg", side: "OVER", line: 20.5, auto: true, signature: "auto|sr:match:78|tg", eventDate: Date.now() + 3600e3, eventId: "sr:match:78" });
    g_tracker.picks.unshift(auto);
    document.getElementById("trackerToggleBtn").click(); setTrackerModalView("picks"); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const allRows = document.querySelectorAll("#trackedPicksBody tr").length;
    document.querySelector('[data-tn-src="auto"]').click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const autoRows = document.querySelectorAll("#trackedPicksBody tr").length, badge = !!document.querySelector("#trackedPicksBody .tn-auto-badge");
    document.querySelector('[data-tn-src="my"]').click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const myBadge = !!document.querySelector("#trackedPicksBody .tn-auto-badge"); window.__tnTrkSrc = "all";
    document.getElementById("trackerCloseBtn").click(); g_tracker.picks = g_tracker.picks.filter((p) => p !== auto);
    /* PIN gate: locked worker -> gate shown -> right PIN stores the token -> writes carry it */
    localStorage.removeItem("TN_LOCK_TOKEN"); await tnV2LockCheck(); const gate = !!document.getElementById("tnLockGate");
    document.getElementById("tnLockPin").value = "1234"; document.getElementById("tnLockGo").click(); await new Promise((r) => setTimeout(r, 300));
    const unlocked = !document.getElementById("tnLockGate") && localStorage.getItem("TN_LOCK_TOKEN") === "a".repeat(64);
    /* ledger sync: local row pushed, worker result merged, a worker-only (AUTO) row added */
    const L0 = [{ eventId: "led-1", start: Date.now() - 5 * 3600e3, at: 2, markets: [], result: null }]; localStorage.setItem("TN_V2_LEDGER", JSON.stringify(L0));
    const sync = await tnV2LedgerSync(); const L1 = tnV2LedgerLoad(); localStorage.removeItem("TN_V2_LEDGER"); localStorage.removeItem("TN_LOCK_TOKEN");
    return { ap, st, txt, elo, eloFew, allRows, autoRows, badge, myBadge, gate, unlocked, sync, L1: L1.map((x) => [x.eventId, !!x.result, !!x.synced]) };
  });
  const posts = globalThis.__ledgerPosts || [];
  ok(JSON.stringify(r6.ap) === "[true,true,true,false]" && JSON.stringify(r6.st) === JSON.stringify(["win", 3, "loss", "loss", "pending"]), "worker rows settle A/B markets with the local line and side: " + JSON.stringify(r6));
  ok(r6.txt[0] === "+3 games (A)" && r6.txt[1] === "-2 sets (A)" && r6.txt[2] === "21 games", "settled score text: " + JSON.stringify(r6.txt));
  ok(/64\.0%/.test(r6.elo) && /not used in the price/.test(r6.elo) && /not enough stored matches/.test(r6.eloFew), "Elo cross-check text: " + r6.elo);
  ok(r6.autoRows === 1 && r6.badge && !r6.myBadge && r6.allRows >= 1, "All / My picks / Auto filter and AUTO badge: " + JSON.stringify([r6.allRows, r6.autoRows, r6.badge, r6.myBadge]));
  ok(r6.gate && r6.unlocked, "PIN gate shows when the worker is locked and stores the token");
  ok(r6.sync.pushed === 1 && r6.sync.results === 1 && r6.sync.pulled === 1 && !r6.sync.err, "ledger sync pushes, merges results, adds worker rows: " + JSON.stringify(r6.sync));
  ok(posts.length === 1 && posts[0].lock === "a".repeat(64), "ledger write carries the PIN token: " + JSON.stringify(posts));
  ok(JSON.stringify(r6.L1) === JSON.stringify([["led-1", true, true], ["led-2", false, true]]), "local ledger after sync: " + JSON.stringify(r6.L1));
  ok(errors.length === 0, "page errors after backend wiring checks: " + errors.join(" | "));

  /* window learner on a synthetic settled ledger (test data only; the key is cleared afterwards) */
  const r4 = await page.evaluate(() => {
    const L = []; for (let i = 0; i < 220; i++) { const aWins = i % 10 < 7;
      L.push({ eventId: "t" + i, start: 0, result: { sets: aWins ? [[6, 3], [6, 4]] : [[3, 6], [4, 6]], mtb: false }, markets: [{ k: "mw", line: null, fair1: 0.6 }],
        windows: { 5: [{ k: "mw", s1: 0.55, push: 0 }], 10: [{ k: "mw", s1: 0.69, push: 0 }], 15: [{ k: "mw", s1: 0.8, push: 0 }], 20: [{ k: "mw", s1: 0.9, push: 0 }] } }); }
    localStorage.setItem("TN_V2_LEDGER", JSON.stringify(L)); const w = tnV2PickWindow(), rep = tnV2LedgerReport(); localStorage.removeItem("TN_V2_LEDGER"); return { w, rep };
  });
  ok(r4.w.window === 10, "learner picks the best-calibrated window (10 at 0.69 vs a 70% truth): " + JSON.stringify(r4.w));
  ok(r4.rep.length === 4 && r4.rep.every((r) => r.n === 220 && r.bookN === (r.window === 10 ? 220 : 0)), "report has one row per window with the bookmaker baseline on the default window");
  console.log("run time", res.ms.toFixed(0), "ms");
  console.log(res.rows.map((r) => r.join(" | ")).join("\n"));
  await browser.close();
  console.log(`page tests: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
