/* No buffer (owner's order of 22 Dec 2026): every pick stands on the bookmaker's main line; only a whole number becomes the .5 line in the pick's favour.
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
    const proj = TNEngine.evaluateMarket("tg", M, 22.5).projection;
    const main = Math.floor(proj) + 1.5; /* the model leans Under at this line */
    out.main = main;
    const L = (ln, open = true) => ({ tnKey: "tg", line: ln, marketId: "189", specifier: "total=" + ln, s1: { outcomeId: "12", open }, s2: { outcomeId: "13", open }, suspended: false });
    const ev = "sr:match:9";
    AppState.fixture = { eventId: ev, start: Date.now() + 3600e3, home: "A", away: "B" };
    AppState.lineMeta = { tg: { source: "SportyBet", verified: true, sb: { eventId: ev, marketId: "189", specifier: "total=" + main, line: main, o1: "12", o2: "13" } } };
    const inputs = {}; TN_V2_MARKETS.forEach((m) => { inputs[m.k] = { line: null, meta: null }; });
    inputs.tg = { line: main, meta: AppState.lineMeta.tg };
    const conf = { level: "Medium" };
    const run = (ladder) => { window.__bbSportyRaw = { eventId: ev, sbAll: ladder }; const rows = tnV2Evaluate(M, inputs, conf); const before = rows.find((r) => r.marketKey === "tg"); const b = { pick: before.pick, line: before.line }; tnV2HalfRows(rows, M, inputs, conf); return { before: b, after: rows.find((r) => r.marketKey === "tg") }; };
    /* Under main: one open line above it */
    const a = run([L(main - 1), L(main), L(main + 1)]);
    out.a = { before: a.before, line: a.after.line, pick: a.after.pick, steps: a.after.bufferSteps, mid: a.after.midLine, keys: Object.keys(a.after), sb: a.after.bufferSb };
    out.book = tnBookSel(a.after, AppState.fixture);
    /* never more than two steps */
    const b = run([L(main), L(main + 1), L(main + 2), L(main + 3)]);
    out.b = { line: b.after.line, steps: b.after.bufferSteps };
    /* single listed line: no move */
    const c = run([L(main)]); out.c = c.after.line;
    /* the alt line is suspended: main stays */
    const d = run([L(main), L(main + 1, false)]); out.d = { line: d.after.line, before: d.before.line };
    /* a typed line that is not the SportyBet line: no move */
    inputs.tg.line = main + 3; const e = run([L(main), L(main + 1)]); out.e = e.after.line;
    /* whole-number lines: the pick gets the half point in its own favour, a safer line never stops on a whole number */
    { const w = main + 0.5, wl = (ln) => { AppState.lineMeta.tg.sb.line = ln; AppState.lineMeta.tg.sb.specifier = "total=" + ln; inputs.tg.line = ln; }, sum = (x) => x.after.pick + " " + (x.after.bufferSb ? x.after.bufferSb.specifier : "-") + " " + x.after.midLine;
      wl(w); out.w1 = [w, sum(run([L(w), L(w + 0.5), L(w + 1)]))]; out.w2 = [w, sum(run([L(w)]))]; wl(main); out.w3 = [main, sum(run([L(main), L(main + 0.5), L(main + 1.5)]))];
      window.__bbSportyRaw = null; AppState.lineMeta.tg = { source: "typed" }; inputs.tg = { line: w, meta: null }; const rows = tnV2Evaluate(M, inputs, conf); tnV2HalfRows(rows, M, inputs, conf); const y = rows.find((r) => r.marketKey === "tg"); out.w4 = [w, y.pick, y.line];
      const g = Math.round(TNEngine.meanOf(M.M)), all = {}; [["A", -g + 3], ["B", -g - 3]].forEach(([s, ln]) => { const inp = Object.assign({}, inputs, { gh: { line: ln, meta: null } }), rs = tnV2Evaluate(M, inp, conf), was = rs.find((r) => r.marketKey === "gh"), b4 = was.side + " " + was.line; tnV2HalfRows(rs, M, inp, conf); const h = rs.find((r) => r.marketKey === "gh"); all[s] = [b4, h.side, h.line, h.pick]; }); out.gh = all;
      AppState.lineMeta = { tg: { source: "SportyBet", verified: true, sb: { eventId: ev, marketId: "189", specifier: "total=" + main, line: main, o1: "12", o2: "13" } } }; inputs.tg = { line: main, meta: AppState.lineMeta.tg }; }
    /* Hard mode with an H2H that refuses the pick: the buffered row AND the ledger's main-line row are NO PLAY */
    inputs.tg.line = main; window.__bbSportyRaw = { eventId: ev, sbAll: [L(main), L(main + 1)] };
    const meet = { m: { sets: [[6, 4], [4, 6], [7, 6]] }, home: true, won: 2, lost: 1, own: 17, oppG: 16, total: 33, mtb: false };
    const keepH = AppState.h2h, keepHist = AppState.hist; AppState.h2h = [meet, meet];
    try { const rows = tnV2Evaluate(M, inputs, conf), rowsMain = rows.slice(); tnV2HalfRows(rows, M, inputs, conf);
      const shown = rows.find((r) => r.marketKey === "tg"), mainRow = rowsMain.find((r) => r.marketKey === "tg"), moved = shown !== mainRow;
      if (typeof tnV2ApplyRules === "function") tnV2ApplyRules(rows, rowsMain, { name: "Test League" }); else { tnApplyPredMode(rows); tnLeaguePauseRows(rows, { name: "Test League" }); }
      out.f = { moved, shown: shown.pick, ledger: mainRow.pick };
      /* the rule, in every market: the meetings (up to ten) and the last ten matches of both players, or of the one player a player market is about */
      const game = (a, b) => { const won = a > b; return { m: { sets: won ? [[6, b - 4], [6, 4]] : [[a - 4, 6], [4, 6]] }, home: true, won: won ? 2 : 0, lost: won ? 0 : 2, own: a, oppG: b, total: a + b, mtb: false }; }, n = (k, x, y) => Array.from({ length: 10 }, (_, i) => (i < k ? game(...x) : game(...y))), LONG = [12, 10], SHORT = [12, 5], W = [12, 5], X = [5, 12];
      const P = (k, side, line) => ({ marketKey: k, side, line, pick: side + " " + line, grade: "A" }), rule = (p, A, B, met) => { AppState.hist = { A, B }; AppState.h2h = met; const x = tnApplyPredMode([p])[0]; return [x.pick !== "NO PLAY", x.h2hQ.status, x.h2hQ.form.status, x.reason]; }, tg = () => P("tg", "OVER", 20.5), gh = () => P("gh", "A", -3.5);
      out.rule = { both: rule(tg(), n(6, LONG, SHORT), n(7, LONG, SHORT), n(6, LONG, SHORT)), met5: rule(tg(), n(6, LONG, SHORT), n(7, LONG, SHORT), n(5, LONG, SHORT)), form: rule(tg(), n(6, LONG, SHORT), n(5, LONG, SHORT), n(6, LONG, SHORT)), never: rule(tg(), n(6, LONG, SHORT), n(6, LONG, SHORT), []), once: rule(tg(), n(6, LONG, SHORT), n(6, LONG, SHORT), [game(...SHORT)]), neverNo: rule(tg(), n(5, LONG, SHORT), n(6, LONG, SHORT), []), few: rule(tg(), n(6, LONG, SHORT).slice(0, 4), n(6, LONG, SHORT), []),
        one: rule(P("pa", "OVER", 10.5), n(6, W, X), n(0, W, X), []), oneNo: rule(P("pb", "OVER", 10.5), n(10, W, X), n(5, W, X), []), hcp: rule(gh(), n(6, W, X), n(6, X, W), [game(...W), game(...W)]), hcpForm: rule(gh(), n(6, W, X), n(5, X, W), [game(...W), game(...W)]), hcpMet: rule(gh(), n(6, W, X), n(6, X, W), [game(...X), game(...W)]), hcpB: rule(P("gh", "B", 3.5), n(6, X, W), n(6, W, X), []), set: rule(P("ft", "OVER", 9.5), n(6, LONG, SHORT), n(6, LONG, SHORT), []) };
      const b = document.getElementById("engineMode"); out.mode = [b.textContent]; b.click(); out.mode.push(b.textContent, engineRule.tag(), rule(tg(), n(5, LONG, SHORT), n(5, LONG, SHORT), n(5, LONG, SHORT))[0]); b.click(); out.mode.push(b.textContent, engineRule.tag());
      AppState.h2h = n(10, LONG, SHORT); out.five = [tnV2X().h2h.length, AppState.h2h.length];
    } finally { AppState.h2h = keepH; AppState.hist = keepHist; }
    return out;
  });
  ok("main pick is an Under play", /^UNDER /.test(R.a.before.pick), JSON.stringify(R.a.before));
  ok("a safer listed line is never used", R.a.line === R.main && R.a.pick === "UNDER " + R.main && R.a.steps === undefined && R.b.line === R.main && R.c === R.main && R.d.line === R.main, JSON.stringify([R.a, R.b, R.c, R.d]));
  ok("no price on the row", !R.a.keys.some((k) => /odds|price/i.test(k)), R.a.keys.join());
  ok("booking uses the main line", R.book && R.book.specifier === "total=" + R.main && R.book.outcomeId === "13" && R.book.marketId === "189", JSON.stringify(R.book));
  ok("typed line: no move", R.e === R.main + 3);
  ok("UNDER on a whole-number line becomes the .5 line above, and stops there", R.w1[1] === "UNDER " + (R.w1[0] + 0.5) + " total=" + (R.w1[0] + 0.5) + " " + R.w1[0], JSON.stringify(R.w1));
  ok("a single whole-number line still becomes the .5 line", R.w2[1] === "UNDER " + (R.w2[0] + 0.5) + " total=" + (R.w2[0] + 0.5) + " " + R.w2[0], JSON.stringify(R.w2));
  ok("a .5 main line stays, whatever else is listed", R.w3[1].startsWith("UNDER " + R.w3[0] + " -"), JSON.stringify(R.w3));
  ok("a typed whole number follows the same rule", R.w4[1] === "UNDER " + (R.w4[0] + 0.5) && R.w4[2] === R.w4[0] + 0.5, JSON.stringify(R.w4));
  ok("a whole-number handicap: half a game more for the side that is picked", Object.values(R.gh).every(([b4, s, ln, pk]) => { const [side, was] = b4.split(" "); return side === s && ln === Number(was) + (s === "A" ? 0.5 : -0.5) && /\.5$/.test(pk); }) && new Set(Object.values(R.gh).map((x) => x[1])).size === 2, JSON.stringify(R.gh));
  { const Q = R.rule, on = (k) => Q[k][0] === true, off = (k) => Q[k][0] === false;
    ok("the meetings and both players' last ten agree: it plays; 5 of 10 meetings are not enough", on("both") && off("met5") && Q.met5[1] === "FAIL" && off("form") && Q.form[1] === "PASS" && /RECENT FORM/.test(Q.form[3]), JSON.stringify([Q.both, Q.met5, Q.form]));
    ok("never met, or once: the form decides alone; fewer than five matches: no play", on("never") && on("once") && off("neverNo") && off("few"), JSON.stringify([Q.never, Q.once, Q.neverNo, Q.few]));
    ok("a player's own games ask that player only; handicap and first set follow the same rule", on("one") && off("oneNo") && on("hcp") && off("hcpForm") && off("hcpMet") && on("hcpB") && on("set"), JSON.stringify([Q.one, Q.oneNo, Q.hcp, Q.hcpForm, Q.hcpMet, Q.hcpB, Q.set])); }
  ok("the page starts in Hard; Normal stops nothing", R.mode.join() === "Hard,Normal,meetings-form-1-n,true,Hard,meetings-form-1", R.mode.join());
  ok("the projection counts the same ten meetings as the rule and the boxes", R.five.join() === "10,10", R.five.join());
  ok("Hard mode H2H veto reaches the ledger's main-line row too", R.f && R.f.shown === "NO PLAY" && R.f.ledger === "NO PLAY", JSON.stringify(R.f));
  ok("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log((fail ? "FAIL" : "PASS") + " tn buffer-line: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
