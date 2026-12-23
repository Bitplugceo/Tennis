/* The bookmaker's line moves during the day, on the real page: the pick made first stays the one that counts on every screen, a later run writes no second row and changes nothing in
   the first, each screen says what a new bet may still do, and a chosen league fills Auto Parlay by itself. Synthetic data only, nothing leaves the page. */
import { createRequire } from "module"; const require = createRequire(import.meta.url); const { chromium } = require("playwright");
import fs from "fs"; import path from "path"; import { fileURLToPath } from "url";
import * as L from "../worker/sb-lines.js";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 900))); } };
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "sb-event-77651972.json"), "utf8")), ev = raw.data || raw;
const d = new Date(), endToday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
const today = Object.assign({}, ev, { estimateStartTime: Date.now() + Math.min(3 * 3600e3, (endToday - Date.now()) / 2) });
const SNAP = L.buildSnapshot([{ bizCode: 10000, data: { totalNum: 1, tournaments: [{ events: [today] }] } }], { pages: 1, totalNum: 1 });
let calls = [], snapDelay = 0;
const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
const json = (r, b, status = 200) => r.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(b) });
await page.route("**/*", async (r) => {
  const u = r.request().url(); if (u.startsWith("file:")) return r.continue();
  const q = new URL(u), p = q.pathname; calls.push(p + q.search);
  if (p.includes("/lock/v1/")) return json(r, { ok: true, configured: false });
  if (p === "/sporty/snapshot") { if (snapDelay) await new Promise((s) => setTimeout(s, snapDelay)); return json(r, Number(q.searchParams.get("have")) >= SNAP.at ? { ok: true, same: true, at: SNAP.at } : SNAP); }
  if (p === "/tn/picks" || p === "/tn/ledger" || p === "/tn/predictions") return json(r, { ok: true, rows: [], stored: 1, at: Date.now() });
  if (p === "/tn/fast") return json(r, { ok: true, rows: {} });
  return r.abort();
});
await page.goto("file://" + path.join(__dirname, "..", "index.html"));
await page.waitForFunction(() => window.BBAutoParlay && window.tnRequestRun && AppState.fixtures && AppState.fixtures.length, { timeout: 40000 }).catch(() => {}); await page.waitForTimeout(2500);
await page.evaluate(async () => { localStorage.setItem(TN_PRED_MODE_KEY, "normal"); const mb = document.getElementById("tnPredModeBtn"); if (mb) mb.dataset.mode = "normal"; await loadFixtures(0); const s = document.getElementById("fixtureSelect"); s.value = AppState.fixtures[0].eventId; onFixtureSelect(); await new Promise((r) => setTimeout(r, 600));
  /* the match list with another main line, and the background run's answer for it */
  window.T = {
    f: () => AppState.fixtures[0],
    lines: () => tnSbLines(__tnSbSnap.events.find((e) => e.id === T.f().eventId)).all.filter((x) => x.tnKey === "tg").map((x) => Number(x.line)).filter((v, k, a) => a.indexOf(v) === k).sort((a, b) => a - b),
    book: (line, minAgo) => { const S = JSON.parse(JSON.stringify(__tnSbSnap)), e = S.events.find((x) => x.id === T.f().eventId), all = tnSbLines(e).all; e.M.tg = [all.findIndex((x) => x.tnKey === "tg" && Number(x.line) === line), (e.M.tg || [0, "t"])[1]]; e.la = Date.now() - minAgo * 6e4; window.__tnSbSnap = S; },
    save: (line, side, play, chance, minAgo) => { const f = T.f(), e = tnSbEvent(__tnSbSnap, f.eventId), main = tnSbLines(e).main, lg = TN_LEAGUES[f.lkey]; g_tnSaved = {};
      g_tnSaved[f.eventId] = { id: f.eventId, t: f.start, at: Date.now() - minAgo * 6e4, b: TN_V2.build, lg: lg.key, m: tnPredMode(), p: tnLeaguePausedWhy(lg.name) ? 1 : 0, r: Object.keys(main).map((k) => { const tg = k === "tg", ln = tg ? line : Number(main[k].line); return { k, ln, pl: ln, nd: tnMinEdgeFor(lg.name, k), pr: ln + 1, ed: 1, d: 0.01, sd: tg ? side : TN_V2_AB.has(k) ? "A" : "OVER", s: tg ? chance : 0.51, pu: 0, pk: tg && play ? side + " " + ln : "", g: tg && play ? "B" : "", wy: "test" }; }) }; },
    pick: (side, line, hAgo, auto) => { window.TN_SHADOW = auto === true; const real = Date.now; Date.now = () => real() - hAgo * 36e5; try { trackPicks([{ marketKey: "tg", name: "Total match games", side, line, pick: side + " " + line, grade: "B", pSide: 0.62, push: 0, proj: line + 2, edge: 2, meta: {} }], TN_LEAGUES[T.f().lkey], T.f().home, T.f().away); } finally { Date.now = real; window.TN_SHADOW = false; } },
    seen: async () => { await BBAutoParlay.fillReady(); renderTracker(); await new Promise((r) => setTimeout(r, 700)); return { table: document.getElementById("apAllWrap").textContent.replace(/\s+/g, " "), rows: g_tracker.picks.filter((p) => p.marketKey === "tg" && p.resultStatus !== "superseded").map((p) => p.pick), notes: [...document.querySelectorAll(".line-note")].filter((x) => !x.closest("#apModal")).map((x) => x.textContent), status: Object.values(BBAutoParlay._t.state().games).map((g) => [g.status, g.src]) }; }
  }; g_tracker.picks = []; });
const LN = await page.evaluate(() => T.lines()), has = (l) => LN.includes(l); ok("the match list has the lines this test moves between", has(20.5) && has(22.5) && has(24.5), LN);
const [LO, M0, HI] = [20.5, 22.5, 24.5];

/* 1. a chosen league fills the table by itself */
await page.evaluate(() => { document.getElementById("trackerAutoParlayBtn").click(); }); ok("no league: the table says what to do", await page.evaluate(() => /Choose a league\. Its ready matches stand here at once/.test(document.getElementById("apAllWrap").textContent)));
await page.evaluate((M0) => { T.book(M0, 1); T.save(M0, "OVER", true, 0.62, 3); BBAutoParlay._t.state().cfg.leagues = [T.f().lkey]; document.getElementById("apLeagueDone").click(); }, M0);
let t = ""; for (let i = 0; i < 40; i++) { await page.waitForTimeout(200); t = await page.evaluate(() => document.getElementById("apAllWrap").textContent); if (/OVER 22\.5/.test(t)) break; }
ok("the ready prediction of the chosen league stands there without Predict", /OVER 22\.5/.test(t), t);

/* 2. the owner's day: 22.5 in the morning, 20.5 five hours later, 24.5 and the other side at night */
await page.evaluate(() => { T.pick("OVER", 22.5, 9, true); T.pick("OVER", 20.5, 4, true); T.pick("UNDER", 24.5, 0.1, true); T.pick("UNDER", 24.5, 0, false); T.book(24.5, 1); T.save(24.5, "UNDER", true, 0.66, 2); });
let a = await page.evaluate(() => T.seen());
ok("one pick for the match and market, the first one, unchanged", JSON.stringify(a.rows) === '["OVER 22.5"]', a); ok("the tracker says the line ran away", a.notes.length === 1 && a.notes[0] === "now 24.5 · too late", a);
ok("Auto Parlay shows the same pick with the same words, not the new one", /OVER 22\.5now 24\.5 · too late/.test(a.table) && !/UNDER 24\.5/.test(a.table), a);
await page.evaluate(() => { T.book(22.5, 0.5); T.save(22.5, "OVER", true, 0.62, 1); }); a = await page.evaluate(() => T.seen()); ok("the line came back: nothing to warn about", /OVER 22\.5/.test(a.table) && !/too late|no new bet/.test(a.table + a.notes.join()), a);
await page.evaluate(() => { T.book(20.5, 0.2); T.save(20.5, "UNDER", false, 0.51, 0.5); }); a = await page.evaluate(() => T.seen());
ok("the newest check does not play it any more: no new bet, on both screens; the pick itself stays", !/OVER 22\.5/.test(a.table) && /now 20\.5 · no new bet/.test(a.notes.join()) && a.rows.length === 1 && a.status[0][0] === "noplay", a);
/* the bookmaker moves after the background run's last answer */
await page.evaluate(() => { T.book(22.5, 5); T.save(22.5, "OVER", true, 0.62, 3); T.book(23.5, 0); }); a = has(23.5) ? await page.evaluate(() => T.seen()) : null; ok("the bookmaker's list is newer than the last run: the list counts", !a || /now 23\.5/.test(a.notes.join()), a);

/* 3. a run on the main page */
const box = await page.evaluate(() => [["UNDER", 24.5], ["OVER", 22.5]].map(([side, line]) => tnOnePick.boxLine({ marketKey: "tg", side, line, pick: side + " " + line, pSide: 0.62, minEdge: 0.03 }, [T.f().eventId])));
ok("the result box says which pick stays", /^Your pick stays OVER 22\.5\. Line now 24\.5: too late, take only 22\.5/.test(box[0]) && !/Your pick stays/.test(box[1]), box);
const kept = await page.evaluate(() => { const b = JSON.stringify(g_tracker.picks); trackPicks([], TN_LEAGUES[T.f().lkey], T.f().home, T.f().away); return JSON.stringify(g_tracker.picks.map((p) => [p.pick, p.resultStatus])) + (b.length > 0 ? "" : "x"); });
ok("a later run without a pick does not take the published one away", kept === '[["OVER 22.5","pending"]]', kept);
const h = await page.evaluate(() => [["A", -3.5, -5.5], ["B", -3.5, -6.5]].map(([side, line, now]) => { const p = { eventId: "x", marketKey: "gh", side, line, pick: "x", resultStatus: "pending", createdAt: Date.now() - 36e5, prob: 0.6 }; return tnOnePick.text(p, tnOnePick.watch(p, { at: Date.now(), line: now, plays: null })); }));
ok("a handicap is written from the picked side", /^Line now -5\.5: too late, take only -3\.5/.test(h[0]) && /^Line now \+6\.5: big move against us/.test(h[1]), h);

/* 4. forget everything: what is ready comes back */
await page.evaluate(() => { T.book(22.5, 0); T.save(22.5, "OVER", true, 0.62, 0.1); window.confirm = () => true; document.getElementById("apForget").click(); });
for (let i = 0; i < 40; i++) { await page.waitForTimeout(200); t = await page.evaluate(() => document.getElementById("apAllWrap").textContent); if (/OVER 22\.5/.test(t)) break; }
ok("after forgetting, the ready matches stand there again", /OVER 22\.5/.test(t), t); ok("no page errors", errors.length === 0, errors.slice(0, 3));
await browser.close(); console.log((fail ? "FAIL" : "PASS") + " tennis one pick, moving lines: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
