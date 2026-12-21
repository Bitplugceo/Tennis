/* TN-EDGE-LM-V1 page side: the learnt minimum of a league + market is used for that league + market only; every other one
   keeps the 3-point starting value; out-of-range values are ignored. Every network request is aborted.
   Run: node tests/edge-learn-page.test.mjs */
import { createRequire } from "module"; const require = createRequire(import.meta.url); const { chromium } = require("playwright");
import path from "path"; import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const browser = await chromium.launch(); const page = await browser.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
await page.goto("file://" + path.join(__dirname, "..", "index.html"));
await page.waitForFunction(() => typeof tnMinEdgeFor === "function", null, { timeout: 20000 });
const R = await page.evaluate(() => {
  g_tnMinEdge = { ok: true, minEdge: { "ATP Challenger Lima": { tg: { v: 0.05, n: 140 }, gh: { v: 0.5, n: 130 } } }, counts: { "ATP Challenger Lima": { tg: { n: 140, status: "raised" }, ft: { n: 40, status: "waiting 40/120" } } }, changelog: [{ at: Date.now(), league: "ATP Challenger Lima", market: "tg", action: "raised", from: 0.03, to: 0.05, reason: "synthetic" }], rules: { minRows: 120 }, fetchedAt: Date.now() };
  const html = tnMinEdgeHtml((a, b) => "<div>" + a + " = " + b + "</div>", (t) => "<p>" + t + "</p>");
  return { own: tnMinEdgeFor("ATP Challenger Lima", "tg"), otherMk: tnMinEdgeFor("ATP Challenger Lima", "pa"), otherLg: tnMinEdgeFor("ATP Challenger Quito", "tg"), bad: tnMinEdgeFor("ATP Challenger Lima", "gh"), none: tnMinEdgeFor("", "tg"), html, pts: tnEdgePts(0.0525) };
});
ok(R.own === 0.05, "the learnt league + market uses its own 5 pts (" + R.own + ")");
ok(R.otherMk === 0.03 && R.otherLg === 0.03 && R.none === 0.03, "other markets and leagues keep 3 pts (" + [R.otherMk, R.otherLg, R.none] + ")");
ok(R.bad === 0.03, "an out-of-range stored value is ignored (" + R.bad + ")");
ok(/never pooled across leagues/.test(R.html) && /ATP Challenger Lima · tg = 5 pts/.test(R.html) && /40 \/ 120/.test(R.html), "learner page section: live value, progress per league + market");
ok(R.pts === "5.3" || R.pts === "5.2", "points text (" + R.pts + ")");
ok(errors.length === 0, "no page errors: " + errors.slice(0, 2).join(" | "));
await browser.close();
console.log("edge learner page tests: " + pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
