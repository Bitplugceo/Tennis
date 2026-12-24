/* Browser regression: the meetings (up to ten) and the last ten games are really read in every single market, from the raw games to the answer, by the owner's order of 23 Dec 2026.
   Six of ten behind the pick is enough, five is not; without meetings the form decides alone; a market of one team asks that team only. Synthetic data only, nothing leaves the page. */
import { createRequire } from "module"; import path from "node:path"; import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright"), file = "file://" + path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.html");
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 900))); } };
const browser = await chromium.launch(), page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(), errors = []; page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript(() => { try { localStorage.setItem("TN_LOCK_TOKEN_V3", JSON.stringify({ token: "t".repeat(64), exp: Date.now() + 36e5 })); } catch (_e) {} });
await page.route("**/*", (r) => (r.request().url().startsWith("file:") ? r.continue() : r.request().url().includes("/lock/v1/") ? r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true,"locked":false}' }) : r.abort()));
await page.goto(file); await page.waitForFunction(() => typeof tnApplyPredMode === "function" && !!window.engineRule, null, { timeout: 60000 });
/* every market: [name, line, sides asked]; run(meetings behind the pick or null for none, of team A, of team B) says whether the pick stays */
const R = await page.evaluate(() => {
  /* behind the pick: 6-4 6-4 for A in the first five, as a long match; against it: 3-6 2-6 */
  const one = (good, A) => { const s = good ? [[7, 5], [7, 6]] : [[1, 6], [1, 6]], sets = A ? s : s.map((x) => [x[1], x[0]]), a = sets[0][0] + sets[1][0], b = sets[0][1] + sets[1][1]; return { m: { sets }, home: true, won: a > b ? 2 : 0, lost: a > b ? 0 : 2, own: a, oppG: b, total: a + b, mtb: false }; };
  const met = (k) => (k === null ? [] : Array.from({ length: 12 }, (_, i) => one(i < k, true)));
  const M = [["tg", 19.5, "AB"], ["gh", -1.5, "AB"], ["pa", 9.5, "A"], ["pb", 11.5, "B"], ["sh", -1.5, "AB"], ["ft", 9.5, "AB"], ["fh", -1.5, "AB"]];
  const run = (k, line, m, a, b) => { AppState.h2h = met(m); AppState.hist = { A: Array.from({ length: 10 }, (_, i) => one(i < a, true)), B: Array.from({ length: 10 }, (_, i) => one(i < b, false)) }; const s = TN_V2_AB.has(k) ? "A" : k === "pb" ? "UNDER" : "OVER"; return tnApplyPredMode([{ marketKey: k, side: s, line, pick: s + " " + line, grade: "A" }])[0].pick !== "NO PLAY"; };
  const count = (k) => { AppState.h2h = met(6); return tnH2HQualify({ marketKey: k, side: TN_V2_AB.has(k) ? "A" : "OVER", line: 0.5 }).n; };
  return M.map(([k, line, sides]) => { const all = run(k, line, 6, 6, 6), a = run(k, line, 6, 5, 6), b = run(k, line, 6, 6, 5); return [k, all === true, count(k), run(k, line, 5, 6, 6) === false, a === !/A/.test(sides), b === !/B/.test(sides), run(k, line, null, 6, 6) === true, run(k, line, null, 0, 0) === false]; });
});
for (const [k, all, n, met, a, b, never, no] of R) { ok(k + ": six of ten everywhere, the pick stays", all, all); ok(k + ": ten meetings are read", n === 10, n); ok(k + ": the meetings stop it at five of ten", met); ok(k + ": the form of the right teams stops it at five of ten", a && b, [a, b]); ok(k + ": without meetings the form decides alone", never && no, [never, no]); }
/* the projection, the rule and the boxes count the same meetings (owner's order of 24 Dec 2026) */
const V = await page.evaluate(() => { AppState.h2h = Array.from({ length: 10 }, (_, i) => ({ t: i })); return tnV2X().h2h.map((x) => x.t).join(); });
ok("the projection takes all ten meetings, not the newest five", V === "0,1,2,3,4,5,6,7,8,9", V);
/* meetings that all ended exactly on the line say nothing: they are never called a FAIL, and the form decides alone */
const P = await page.evaluate(() => { const m = (a, b) => ({ m: { sets: [[a, b], [a, b]] }, home: true, won: a > b ? 2 : 0, lost: a > b ? 0 : 2, own: 2 * a, oppG: 2 * b, total: 2 * (a + b), mtb: false }), ten = (x) => Array.from({ length: 10 }, () => x);
  const keep = (g) => { AppState.h2h = ten(m(6, 4)); AppState.hist = { A: ten(g ? m(7, 6) : m(6, 1)), B: ten(g ? m(6, 7) : m(1, 6)) }; return tnApplyPredMode([{ marketKey: "tg", side: "OVER", line: 20, pick: "OVER 20", grade: "A" }])[0].pick !== "NO PLAY"; };
  const a = keep(true), b = keep(false), q = tnH2HQualify({ marketKey: "tg", side: "OVER", line: 20 }); return [[q.status + " " + q.pushes, a, b]]; });
ok("ten meetings on the line are no FAIL and the form decides alone", P.every((x) => !/FAIL/.test(x[0]) && x[1] === true && x[2] === false), P);
/* the 60% follow the line: every prediction keeps how far its line may go, also after it was saved */
const F = await page.evaluate(() => { const g = (i) => { const l = [[6, 4], [3, 6], [7, 6], [6, 2], [4, 6], [6, 3], [5, 7], [6, 1], [6, 7], [7, 5]], a = [l[i % 10], l[(i * 3 + 1) % 10], l[(i * 7 + 2) % 10]], w = a.filter((x) => x[0] > x[1]).length, p = a.reduce((x, y) => x + y[0], 0), q = a.reduce((x, y) => x + y[1], 0); return { m: { sets: a }, home: true, won: w, lost: 3 - w, own: p, oppG: q, total: p + q, mtb: false }; };
  AppState.h2h = Array.from({ length: 10 }, (_, i) => g(i)); AppState.hist = { A: Array.from({ length: 10 }, (_, i) => g(i + 3)), B: Array.from({ length: 10 }, (_, i) => g(i + 6)) };
  const go = (k, l, up) => { const s = TN_V2_AB.has(k) ? (up ? "B" : "A") : up ? "OVER" : "UNDER"; return tnApplyPredMode([{ marketKey: k, side: s, line: l, pick: s + " " + l, grade: "A" }])[0]; };
  return [["tg", 30], ["gh", 0], ["pa", 16], ["pb", 15], ["sh", 0], ["ft", 10], ["fh", 0]].map(([k, mid]) => { const p = go(k, mid + 0.5, true), f = p.reach; let bad = 0, seen = 0; for (let l = mid - 12.5; l <= mid + 13; l++) for (const up of [true, false]) { seen++; if (!f || (go(k, l, up).pick !== "NO PLAY") !== (up ? l <= f[0] : l >= f[1])) bad++; } return [k, bad, seen, f, tnSavedOf([p], { key: "x", name: "x" }).r[0].rc]; }); });
ok("it is kept when it is saved", F.every((x) => JSON.stringify(x[4]) === JSON.stringify(x[3])), F);
ok("the saved reach says for every line and both sides what the engine's own check says", F.every((x) => x[1] === 0 && x[2] > 20), F);
ok("every market of the engine was looked at", R.length === 7, R.length); ok("no page errors", errors.length === 0, errors.slice(0, 3)); await browser.close();
console.log((fail ? "FAIL" : "PASS") + " meetings in every market: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
