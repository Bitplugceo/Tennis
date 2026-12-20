/* Audit 3 fixes (20 Dec 2026). node tests/audit3.test.js — offline, synthetic data only.
   Issue 9: a line with no usable SportyBet price is still predicted, against an even 50%, with the same edge rule.
   Floor:   a priced main-line pick below 1.55 is NO PLAY.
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
    const blank = () => { const i = {}; TN_V2_MARKETS.forEach((m) => { i[m.k] = { line: null, o1: null, o2: null, meta: null }; }); return i; };
    const proj = TNEngine.evaluateMarket("tg", M, 22.5, { s1: 1.9, s2: 1.9 }).projection;
    const far = Math.round(proj) + 3.5, near = Math.round(proj) + 0.5; /* far line: a clear Under; near line: close to even */
    const one = (k, line, o1, o2, m2) => { const i = blank(); i[k] = { line, o1, o2, meta: Object.assign({}, meta, m2 || {}) }; return tnV2Evaluate(M, i, conf).find((r) => r.marketKey === k); };
    const pModel = TNEngine.evaluateMarket("tg", M, far, {}).modelNoPush;
    return {
      noPrice: one("tg", far, null, null), suspended: one("tg", far, 1.9, 1.9, { suspended: true }), oneSide: one("tg", far, 1.9, null),
      nearNoPrice: one("tg", near, null, null), noLine: one("tg", null, null, null), pUnder: pModel.s2,
      lowPrice: one("tg", far, 2.9, 1.40), okPrice: one("tg", far, 2.4, 1.60), lowConf: (() => { const i = blank(); i.tg = { line: far, o1: null, o2: null, meta }; return tnV2Evaluate(M, i, { level: "Low" }).find((r) => r.marketKey === "tg"); })(),
      book: (() => { const ev = "sr:match:9"; const f = { eventId: ev }; AppState.lineMeta = { tg: { sb: { eventId: ev, marketId: "18", specifier: "total=" + far, line: far, o1: "12", o2: "13" } } }; return tnBookSel(one("tg", far, null, null), f); })(),
    };
  });
  const np = R.noPrice;
  ok("no price: still predicted (UNDER)", np.pick !== "NO PLAY" && np.side === "UNDER" && np.noPrice === true && np.priced === false, JSON.stringify(np).slice(0, 300));
  ok("no price: judged against 50%", Math.abs(np.pFair - 0.5) < 1e-12 && Math.abs(np.diff - (R.pUnder - 0.5)) < 1e-12);
  ok("no price: grade from the edge", np.grade === (np.diff >= 0.08 ? "A" : np.diff >= 0.05 ? "B" : "C"));
  ok("no price: no odds, no EV", np.odds === null && np.ev === null && /no SportyBet price/.test(np.reason));
  ok("suspended line: predicted the same way", R.suspended.pick === np.pick && R.suspended.noPrice && /suspended/.test(R.suspended.reason));
  ok("one side priced: predicted against 50%", R.oneSide.pick === np.pick && R.oneSide.noPrice);
  ok("no price near even: NO PLAY under the minimum edge", R.nearNoPrice.pick === "NO PLAY" || R.nearNoPrice.diff >= 0.03, JSON.stringify([R.nearNoPrice.pick, R.nearNoPrice.diff]));
  ok("no price, low confidence: NO PLAY", R.lowConf.pick === "NO PLAY" && /low confidence/.test(R.lowConf.reason));
  ok("no line: NO PLAY", R.noLine.pick === "NO PLAY");
  ok("no price: books the listed SportyBet line", R.book && R.book.outcomeId === "13" && R.book.marketId === "18");
  ok("price 1.40 on the main line: NO PLAY (1.55 floor)", R.lowPrice.pick === "NO PLAY" && /1\.55 floor/.test(R.lowPrice.reason), R.lowPrice.reason);
  ok("price 1.60 on the main line: still a play", R.okPrice.pick !== "NO PLAY" && R.okPrice.odds === 1.6, R.okPrice.reason);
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
