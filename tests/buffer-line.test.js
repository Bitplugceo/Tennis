/* TN-BUFFER-LINE-V1: an Over/Under pick moves up to 2 listed SportyBet lines to its safe side, each alt line re-priced
   with its own odds by the real model; the side's price must stay >= 1.55; booking uses the alt line's selection.
   Synthetic ladder only, never stored. node tests/buffer-line.test.js */
"use strict";
const { chromium } = require("playwright");
const path = require("path");
let pass = 0, fail = 0;
const ok = (name, c, extra) => { if (c) pass++; else { fail++; console.log("  FAIL " + name + (extra ? " — " + extra : "")); } };
(async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
  await page.goto("file://" + path.join(__dirname, "..", "index.html"));
  await page.waitForTimeout(2500);
  const R = await page.evaluate(() => {
    const out = {};
    const D = TNEngine.gapDistribution(1.2, 0.2, 0.45, "bo3-tb7", null), M = TNEngine.marginals(D);
    const proj = TNEngine.evaluateMarket("tg", M, 22.5, { s1: 1.9, s2: 1.9 }).projection;
    const main = Math.floor(proj) + 1.5; /* the model leans Under at this line */
    out.main = main;
    const L = (ln, o1, o2) => ({ tnKey: "tg", line: ln, marketId: "189", specifier: "total=" + ln, s1: { outcomeId: "12", odds: o1 }, s2: { outcomeId: "13", odds: o2 }, suspended: false });
    const ev = "sr:match:9";
    AppState.fixture = { eventId: ev, start: Date.now() + 3600e3, home: "A", away: "B" };
    AppState.lineMeta = { tg: { source: "SportyBet", verified: true, sb: { eventId: ev, marketId: "189", specifier: "total=" + main, line: main, o1: "12", o2: "13" } } };
    const inputs = {}; TN_V2_MARKETS.forEach((m) => { inputs[m.k] = { line: null, o1: null, o2: null, meta: null }; });
    inputs.tg = { line: main, o1: 1.9, o2: 1.9, meta: AppState.lineMeta.tg };
    const conf = { level: "Medium" };
    const run = (ladder) => { window.__bbSportyRaw = { eventId: ev, sbAll: ladder }; const rows = tnV2Evaluate(M, inputs, conf); const before = rows.find((r) => r.marketKey === "tg"); const b = { pick: before.pick, line: before.line }; tnV2BufferRows(rows, M, inputs, conf); return { before: b, after: rows.find((r) => r.marketKey === "tg") }; };
    /* Under main; alt lines higher: under price 1.58 one up, 1.52 two up -> only one step allowed by the floor */
    const a = run([L(main - 1, 1.7, 2.1), L(main, 1.9, 1.9), L(main + 1, 2.3, 1.58), L(main + 2, 2.8, 1.52)]);
    out.a = { before: a.before, line: a.after.line, pick: a.after.pick, steps: a.after.bufferSteps, price: a.after.bufferPrice, mid: a.after.midLine, odds: a.after.odds, sb: a.after.bufferSb };
    out.book = tnBookSel(a.after, AppState.fixture);
    /* two steps when both prices clear 1.55 */
    const b = run([L(main, 1.9, 1.9), L(main + 1, 2.2, 1.66), L(main + 2, 2.5, 1.56)]);
    out.b = { line: b.after.line, steps: b.after.bufferSteps };
    /* single listed line: no move */
    const c = run([L(main, 1.9, 1.9)]); out.c = c.after.line;
    /* the alt line loses the edge (price too short for the model): main stays */
    const d = run([L(main, 1.9, 1.9), L(main + 1, 8.0, 1.56)]); out.d = { line: d.after.line, before: d.before.line };
    /* a typed line that is not the SportyBet line: no move */
    inputs.tg.line = main + 3; const e = run([L(main, 1.9, 1.9), L(main + 1, 2.2, 1.66)]); out.e = e.after.line;
    /* Hard mode with an H2H that refuses the pick: the buffered row AND the ledger's main-line row are NO PLAY */
    inputs.tg.line = main; window.__bbSportyRaw = { eventId: ev, sbAll: [L(main, 1.9, 1.9), L(main + 1, 2.3, 1.58)] };
    const meet = { m: { sets: [[6, 4], [4, 6], [7, 6]] }, home: true, won: 2, lost: 1, own: 17, oppG: 16, total: 33, mtb: false };
    const keepH = AppState.h2h, keepMode = localStorage.getItem("TN_PRED_MODE_V1"); AppState.h2h = [meet, meet]; localStorage.setItem("TN_PRED_MODE_V1", "hard");
    try { const rows = tnV2Evaluate(M, inputs, conf), rowsMain = rows.slice(); tnV2BufferRows(rows, M, inputs, conf);
      const shown = rows.find((r) => r.marketKey === "tg"), mainRow = rowsMain.find((r) => r.marketKey === "tg"), moved = shown !== mainRow;
      if (typeof tnV2ApplyRules === "function") tnV2ApplyRules(rows, rowsMain, { name: "Test League" }); else { tnApplyPredMode(rows); tnLeaguePauseRows(rows, { name: "Test League" }); }
      out.f = { moved, shown: shown.pick, ledger: mainRow.pick };
    } finally { AppState.h2h = keepH; if (keepMode === null) localStorage.removeItem("TN_PRED_MODE_V1"); else localStorage.setItem("TN_PRED_MODE_V1", keepMode); }
    return out;
  });
  ok("main pick is an Under play", /^UNDER /.test(R.a.before.pick), JSON.stringify(R.a.before));
  ok("Under moves one line up (next price 1.52 < 1.55)", R.a.line === R.main + 1 && R.a.steps === 1 && R.a.price === 1.58 && R.a.mid === R.main && R.a.pick === "UNDER " + (R.main + 1), JSON.stringify(R.a));
  ok("alt line priced at its own odds", R.a.odds === 1.58, String(R.a.odds));
  ok("booking uses the alt selection", R.book && R.book.specifier === "total=" + (R.main + 1) && R.book.outcomeId === "13" && R.book.marketId === "189", JSON.stringify(R.book));
  ok("two steps when both prices >= 1.55", R.b.line === R.main + 2 && R.b.steps === 2, JSON.stringify(R.b));
  ok("single line: no move", R.c === R.main);
  ok("lost edge on the alt line: main stays", R.d.line === R.main, JSON.stringify(R.d));
  ok("typed line: no move", R.e === R.main + 3);
  ok("Hard mode H2H veto reaches the ledger's main-line row too", R.f && R.f.moved && R.f.shown === "NO PLAY" && R.f.ledger === "NO PLAY", JSON.stringify(R.f));
  ok("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log((fail ? "FAIL" : "PASS") + " tn buffer-line: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
