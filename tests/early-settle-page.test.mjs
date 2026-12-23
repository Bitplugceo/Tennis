/* Browser test: while a match runs nothing settles, except an OVER whose line was passed in two reads a minute apart; the final checks that result again and corrects it.
   The worker settles finished matches only. Synthetic scores only; every request is aborted. */
import { createRequire } from "module"; import path from "node:path"; import { fileURLToPath } from "node:url"; import { settleFromRow, ledgerResultOf } from "../worker/results.js";
const { chromium } = createRequire(import.meta.url)("playwright"), file = "file://" + path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.html");
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 500))); } };
const run = { st: "1st set", ss: "0:0", g: [[4, 3]] }, second = { st: "2nd set", ss: "1:0", g: [[6, 3], [2, 1]] }, zeros = { st: "1st set", ss: "0:0", g: [[4, 3], [0, 0], [0, 0]] }, first = { marketKey: "ft", side: "UNDER", line: 9.5, bo: 3 };
ok("worker: a running first set settles nothing", [run, second, zeros].every((r) => settleFromRow(first, r) === null && ledgerResultOf(r) === null)); ok("worker: the finished match does", settleFromRow(first, { st: "Ended", ss: "2:0", g: [[6, 3], [6, 4]] }).status === "win");
const browser = await chromium.launch(), page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(), errors = []; page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript(() => { try { localStorage.setItem("TN_LOCK_TOKEN_V3", JSON.stringify({ token: "t".repeat(64), exp: Date.now() + 36e5 })); } catch (_e) {} });
await page.route("**/*", (r) => (r.request().url().startsWith("file:") ? r.continue() : r.request().url().includes("/lock/v1/") ? r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true,"locked":false}' }) : r.abort()));
await page.goto(file); await page.waitForFunction(() => typeof tnSettleLiveDecided === "function" && typeof applyFinal === "function", null, { timeout: 60000 });
const R = await page.evaluate(() => {
  const real = Date.now; let ahead = 0; Date.now = () => real() + ahead; const pick = (mk, side, line) => ({ signature: mk + side + line, eventId: "sr:match:1", marketKey: mk, side, line, bo: 3, league: "ATP Doha", cat: "ATP", resultStatus: "pending" });
  const live = (...games) => ({ set: games.length, games }), out = {}, end = (sets) => ({ kind: "final", name: "Ended", r: finishMatch({ sets }) });
  const u = pick("tg", "UNDER", 20.5), f = pick("ft", "UNDER", 9.5); out.under = [tnSettleLiveDecided(u, live([6, 4], [7, 5])), tnSettleLiveDecided(f, live([6, 4], [1, 0])), u.resultStatus, f.resultStatus];
  const o = pick("tg", "OVER", 20.5); tnSettleLiveDecided(o, live([6, 4], [6, 5])); out.one = o.resultStatus; tnSettleLiveDecided(o, live([6, 4], [6, 5])); out.same = o.resultStatus; ahead += 61e3; tnSettleLiveDecided(o, live([6, 4], [6, 6])); out.two = [o.resultStatus, o.awaitFinal, o.actual];
  const j = pick("tg", "OVER", 18.5); tnSettleLiveDecided(j, live([6, 4], [6, 5])); ahead += 61e3; tnSettleLiveDecided(j, live([6, 4], [3, 3])); ahead += 61e3; tnSettleLiveDecided(j, live([6, 4], [5, 5])); out.jump = j.resultStatus;
  applyFinal(o, end([[6, 4], [7, 6]])); out.right = [o.resultStatus, o.actual, o.awaitFinal];
  const w = Object.assign(pick("tg", "OVER", 20.5), { resultStatus: "win", actual: 21, awaitFinal: true }); applyFinal(w, end([[6, 4], [6, 4]])); out.wrong = [w.resultStatus, w.actual, w.awaitFinal, w.synced];
  const s = Object.assign(pick("tg", "OVER", 20.5), { resultStatus: "win", actual: 21, awaitFinal: true }); applyFinal(s, { kind: "retired", name: "Retired", r: { sets: [[6, 4], [3, 2]], gA: 9, gB: 6, total: 15 } }); out.stopped = s.resultStatus;
  Date.now = real; return out;
});
ok("a running match settles no UNDER and no first set", R.under[0] === false && R.under[1] === false && R.under[2] === "pending" && R.under[3] === "pending", R.under); ok("a passed line must be read twice, a minute apart", R.one === "pending" && R.same === "pending" && R.two[0] === "win" && R.two[1] === true, R);
ok("a score that jumped back starts the count again", R.jump === "pending", R.jump); ok("the final confirms a right early win", R.right.join() === "win,23,false", R.right); ok("and turns a wrong one into a loss", R.wrong.join() === "loss,20,false,false", R.wrong);
ok("a match stopped before the line was passed is void", R.stopped === "void", R.stopped); ok("no error on the page", errors.length === 0, errors.slice(0, 3));
await browser.close(); console.log("Early settlement tests: " + pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
