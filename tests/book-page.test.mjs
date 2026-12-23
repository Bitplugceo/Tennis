/* Booking a slip (the owner's order of 23 Dec 2026): a line that has moved is booked on the line of now and named, a game is left out only when nothing of its market fits, and one refused leg
   does not stop the others. The page's own code runs over a made-up line list; nothing leaves the page. */
import { createRequire } from "module"; const require = createRequire(import.meta.url); const { chromium } = require("playwright");
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 1200))); } };
const browser = await chromium.launch(), page = await browser.newPage(), errors = [], sent = [], KO = Math.floor(Date.now() / 1000) * 1000 + 5 * 36e5; let bad = () => false;
page.on("pageerror", (e) => errors.push(String(e)));
await page.route("**/*", async (r) => { const u = r.request().url(); if (u.startsWith("file:")) return r.continue(); if (u.includes("/lock/v1/check")) return r.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*" }, contentType: "application/json", body: JSON.stringify({ ok: true, configured: false }) }); if (!u.includes("/sporty/book")) return r.abort();
  const H = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: H });
  const S = JSON.parse(r.request().postData()).selections; sent.push(S); return S.some(bad) ? r.fulfill({ status: 422, headers: H, contentType: "application/json", body: JSON.stringify({ ok: false, error: "invalid event data, no market there", reason: "selection_not_found", bizCode: 19000 }) }) : r.fulfill({ status: 200, headers: H, contentType: "application/json", body: JSON.stringify({ ok: true, data: { shareCode: "CODE01" } }) }); });
await page.goto("file://" + new URL("../index.html", import.meta.url).pathname); await page.waitForTimeout(2500);
await page.evaluate(({ KO }) => {
  const T = window.BBAutoParlay._book, run = async (games) => { const pf = T.preflightLegs(games), skipped = pf.skipped, a = await T.validateLegs(pf.candidates, skipped); let b = { legs: [], moved: [] }; if (a.length) try { b = await T.bookSafe(a, skipped, null); } catch (e) { b.err = String(e); } return { code: b.code, err: b.err, legs: b.legs.map((v) => [v.game.home, v.book.specifier, v.book.outcomeId].join(" ")), moved: b.moved, skipped }; };
  const L = (k, id, l, fav, open = 1) => [k, l, id, k === "gh" ? "hcp=" + l : "total=" + l, k === "gh" ? "1714" : "12", open, k === "gh" ? "1715" : "13", open, fav ? 1 : 0, null];
  const E = (id, lines) => { const M = {}; lines.forEach((x, i) => { if (x[8]) M[x[0]] = [i, "main"]; }); return { id: "sr:match:" + id, t: KO, h: "Home " + id, a: "Away " + id, cat: "ATP", tn: "Test", L: lines, M }; };
  const snap = { ok: true, v: 2, at: Date.now(), events: [E(1, [L("tg", "189", 22.5, 1)]), E(2, [L("tg", "189", 23.5, 1), L("tg", "189", 24.5)]), E(3, [L("tg", "189", 27.5, 1)]), E(4, [L("gh", "187", -3.5, 1), L("gh", "187", -4.5)]), E(5, [L("tg", "189", 21.5, 1), L("tg", "189", 20.5)]), E(6, [L("tg", "189", 22.5, 1)])] };
  tnSbSnapshot = async () => snap;
  window.__run = run; window.__G = (id, mk, side, line, own, k) => ({ key: "k" + id, value: "sr:match:" + id, home: "Home " + id, away: "Away " + id, league: "atp", eventDate: new Date(KO).toISOString(), best: { marketKey: mk, side, pick: mk === "gh" ? (side === "A" ? "Home " + id + " " + line : "Away " + id + " +" + -line) : side + " " + line, line, projection: own, win: 0.6, book: k ? { eventId: "sr:match:" + id, marketId: k[0], specifier: k[1], outcomeId: k[2] } : { eventId: "", marketId: "", specifier: "", outcomeId: "" } } });
}, { KO });
let R = await page.evaluate(() => __run([__G(1, "tg", "OVER", 22.5, 26, ["189", "total=22.5", "12"]), __G(2, "tg", "OVER", 22.5, 26, ["189", "total=22.5", "12"]), __G(3, "tg", "OVER", 22.5, 26, ["189", "total=22.5", "12"]), __G(4, "gh", "B", -2.5, 1, ["187", "hcp=-2.5", "1715"]), __G(6, "tg", "UNDER", 22.5, 20)]));
ok("the line that stands is booked as it is", R.legs.includes("Home 1 total=22.5 12"), R);
ok("a total that moved is booked on the main line of now", R.legs.includes("Home 2 total=23.5 12") && R.moved.some((t) => /OVER 22\.5 → OVER 23\.5/.test(t)), R);
ok("a handicap that moved goes along, Player B's text with its own sign", R.legs.includes("Home 4 hcp=-3.5 1715") && R.moved.some((t) => /Away 4 \+2\.5 → Away 4 \+3\.5/.test(t)), R);
ok("a pick without a saved selection is looked up", R.legs.includes("Home 6 total=22.5 13"), R);
ok("a line beyond the engine's own number is no pick any more and is named", R.code === "CODE01" && R.legs.length === 4 && R.skipped.length === 1 && /Home 3/.test(R.skipped[0]), R);
bad = (s) => s.specifier === "total=21.5";
R = await page.evaluate(() => __run([__G(1, "tg", "OVER", 22.5, 26, ["189", "total=22.5", "12"]), __G(5, "tg", "OVER", 21.5, 26, ["189", "total=21.5", "12"])]));
ok("a refused leg is tried on the next line of its market", R.code === "CODE01" && R.legs.includes("Home 5 total=20.5 12") && R.legs.includes("Home 1 total=22.5 12") && R.skipped.length === 0, R);
ok("no page errors", errors.length === 0, errors); await browser.close(); console.log("booking: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
