/* LOCK-RANK-V1 on the tennis page: the real tnV2RenderRows with the shared lock module and a synthetic tracker history.
   Synthetic numbers only; every non-file request is aborted. */
import { createRequire } from "module"; const require = createRequire(import.meta.url); const { chromium } = require("playwright");
import path from "path"; import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0; const ok = (name, c, extra) => { if (c) pass++; else { fail++; console.log("  FAIL " + name + (extra ? " — " + extra : "")); } };
const browser = await chromium.launch(); const page = await browser.newPage();
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
await page.goto("file://" + path.join(__dirname, "..", "index.html"));
await page.waitForTimeout(2500);
const R = await page.evaluate(() => {
  const now = Date.now(), day = 86400e3, lg = { key: "atp", name: "ATP", cat: "atp" };
  const row = (k, pS, ev) => ({ marketKey: k, name: k, line: 21.5, pick: "OVER 21.5", side: "OVER", grade: "C", edge: 0.6, pSide: pS, push: 0, ev: ev, odds: 1.9, reason: "r", eval: { projection: 22.1 }, meta: {} });
  const run = (hist) => {
    g_tracker.picks = hist; window.LockRankV1.resetCache();
    const rows = [row("tg", 0.6, 0.14), row("ft", 0.56, 0.06)];
    const table = document.createElement("table"); document.body.appendChild(table);
    try { tnV2RenderRows(table, rows, lg, "A", "B", {}); } catch (e) { return { err: String(e && e.stack || e) }; }
    const out = { locks: rows.map((p) => [p.marketKey, !!p.isLock, !!p.lockOld, !!p.lockNew, p.lockRule]), text: table.textContent };
    table.remove(); return out;
  };
  const a = run([]);
  const hist = [];
  for (let g = 0; g < 400; g++) {
    const t = now - (500 - g) * day;
    hist.push({ signature: "e" + g + "|tg", eventId: "e" + g, leagueKey: "atp", marketKey: "tg", prob: 0.6, odds: 1.9, ev: 0.14, grade: "C", isLock: true, eventDate: t, resultStatus: g % 10 < 4 ? "win" : "loss" });
    hist.push({ signature: "e" + g + "|ft", eventId: "e" + g, leagueKey: "atp", marketKey: "ft", prob: 0.56, odds: 1.9, ev: 0.06, grade: "C", isLock: false, eventDate: t, resultStatus: g % 10 < 7 ? "win" : "loss" });
  }
  const b = run(hist);
  g_tracker.picks = [];
  return { a, b };
});
await browser.close();
if (R.a.err || R.b.err) { console.log("  FAIL " + (R.a.err || R.b.err)); process.exit(1); }
ok("no history: the current rule's lock (highest expected value)", JSON.stringify(R.a.locks[0]) === JSON.stringify(["tg", true, true, true, "current"]), JSON.stringify(R.a.locks));
ok("no history: one lock", R.a.locks.filter((x) => x[1]).length === 1);
ok("no history: the why list names the current rule", /Chosen by the current rule/.test(R.a.text));
ok("losing market history: the evidence rule takes the lock", R.b.locks[1][1] === true && R.b.locks[1][4] === "evidence", JSON.stringify(R.b.locks));
ok("the current rule's choice is still recorded", R.b.locks[0][2] === true && R.b.locks[0][1] === false);
ok("the why list names the evidence rule", /Chosen by the evidence rule/.test(R.b.text));
ok("no page errors", errors.length === 0, errors.join(" | "));
console.log("tennis lock-rank page tests: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
