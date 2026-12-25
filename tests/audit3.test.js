/* Audit 3 fixes (20 Dec 2026). node tests/audit3.test.js — offline, synthetic data only.
   Issue 9: every line is predicted on the line alone, against an even 50%; no price is read, kept or shown.
   Issue 5: a cron pass without Cloudbet access keeps the served Cloudbet copy. */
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
    const D = TNEngine.gapDistribution(1.2, 0.2, 0.45, "bo3-tb7", null), M = TNEngine.marginals(D);
    const conf = { level: "Medium" }, meta = { source: "SportyBet", verified: true };
    const blank = () => { const i = {}; TN_V2_MARKETS.forEach((m) => { i[m.k] = { line: null, meta: null }; }); return i; };
    const proj = TNEngine.evaluateMarket("tg", M, 22.5).projection;
    const far = Math.round(proj) + 3.5, near = Math.round(proj) + 0.5; /* far line: a clear Under; near line: close to even */
    const one = (k, line, m2, c2) => { const i = blank(); i[k] = { line, meta: Object.assign({}, meta, m2 || {}) }; return tnV2Evaluate(M, i, c2 || conf).find((r) => r.marketKey === k); };
    const pModel = TNEngine.evaluateMarket("tg", M, far).modelNoPush;
    return {
      play: one("tg", far), suspended: one("tg", far, { suspended: true }), near: one("tg", near), noLine: one("tg", null), pUnder: pModel.s2,
      lowConf: one("tg", far, null, { level: "Low" }), inputs: document.querySelectorAll("#marketCoreGrid input").length, lineBoxes: TN_V2_MARKETS.filter((m) => document.getElementById(m.line)).length,
      book: (() => { const ev = "sr:match:9"; const f = { eventId: ev }; AppState.lineMeta = { tg: { sb: { eventId: ev, marketId: "18", specifier: "total=" + far, line: far, o1: "12", o2: "13" } } }; return tnBookSel(one("tg", far), f); })(),
    };
  });
  const np = R.play, grade = (p) => (p >= 0.65 ? "A" : p >= 0.58 ? "B" : "C");
  ok("predicted on the line alone (UNDER)", np.pick !== "NO PLAY" && np.side === "UNDER" && Math.abs(np.pSide - R.pUnder) < 1e-12, JSON.stringify(np).slice(0, 300));
  ok("edge = win chance over 50%", Math.abs(np.diff - (R.pUnder - 0.5)) < 1e-12);
  ok("grade from the win chance: A 65%, B 58%", np.grade === grade(np.pSide), np.grade);
  ok("no price, EV or money field on a row", !Object.keys(np).some((k) => /odds|price|^ev$|fair$|vig/i.test(k)) && !/price|odds/i.test(np.reason), Object.keys(np).join());
  ok("suspended line: predicted the same way", R.suspended.pick === np.pick && R.suspended.grade === np.grade && /suspended/.test(R.suspended.reason), R.suspended.reason);
  ok("near even: NO PLAY exactly under the minimum edge", (R.near.diff < 0.03) === (R.near.pick === "NO PLAY"), JSON.stringify([R.near.pick, R.near.diff]));
  ok("low confidence: NO PLAY", R.lowConf.pick === "NO PLAY" && /low confidence/.test(R.lowConf.reason));
  ok("no line: NO PLAY", R.noLine.pick === "NO PLAY");
  ok("books the listed selection", R.book && R.book.outcomeId === "13" && R.book.marketId === "18");
  ok("the page has line boxes only, no price boxes", R.inputs === 7 && R.lineBoxes === 7, JSON.stringify([R.inputs, R.lineBoxes]));
  ok("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();

  /* Issue 5: worker side, a stale snapshot and no Cloudbet access in this pass */
  const B = await import("../worker/backend.js");
  let deleted = 0; const env = { BRAIN_BUCKET: { delete: async () => { deleted++; }, get: async () => null, put: async () => {} } };
  const meta = { served: { at: 1, cloudbet: 4 } }, now = Date.now(), snap = { at: now - 3 * 3600e3 };
  const out = await B.cbFallbackStep(env, meta, snap, undefined, now);
  ok("cron pass without Cloudbet access keeps the served copy", deleted === 0 && meta.served && meta.served.cloudbet === 4 && /unchanged/.test(out.served), JSON.stringify(out));
  console.log(`audit3 tests: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
