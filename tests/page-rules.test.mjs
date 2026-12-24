/* Rules of the page that no other test holds. Offline, synthetic data only. node tests/page-rules.test.mjs */
import { createRequire } from "node:module"; import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright"); let pass = 0, fail = 0;
const ok = (name, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) pass++; else { fail++; console.log("FAIL: " + name + ": " + JSON.stringify(got) + ", expected " + JSON.stringify(want)); } };
const b = await chromium.launch(), p = await b.newPage();
const RETIRED = { _id: 1, status: { _id: 95, name: "Retired" }, periods: { p1: { home: 6, away: 4 }, p2: { home: 2, away: 1 } }, result: { home: 1, away: 0 } };
await p.route("**/*", (r) => { const u = r.request().url(); if (u.startsWith("file:")) return r.continue(); if (u.includes("/lock/v1/check")) return r.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*" }, contentType: "application/json", body: '{"ok":true,"configured":false}' });
  return /match_info\/1(\?|$)/.test(u) ? r.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*" }, contentType: "application/json", body: JSON.stringify({ doc: [{ event: "match_info", data: { match: RETIRED } }] }) }) : r.abort(); });
await p.goto("file://" + fileURLToPath(new URL("../index.html", import.meta.url))); await p.waitForFunction(() => typeof srFinal === "function" && typeof tnDedupe === "function");
const R = await p.evaluate(async () => {
  const live = { games: [[6, 4], [4, 6], [8, 5]] }, pick = (league, cat) => ({ league, cat, bo: 3 });
  const mk = (signature, createdAt, line, o) => Object.assign({ signature, createdAt, line, eventId: "sr:match:1", marketKey: "tg", side: "OVER", resultStatus: "pending" }, o);
  const f = await srFinal("sr:match:1").catch((e) => ({ kind: String(e) }));
  g_tracker.picks = [mk("saved", Date.now(), 20.5, { eventDate: Date.now() + 36e5 })]; trackerSave(); const kept = JSON.parse(localStorage.getItem(TRACKER_KEY) || "{}").picks || [];
  return { kept: kept.map((x) => x.signature), itf: tnLivePart(live, pick("ITF M15 Antalya", "ITF")).total, atp: tnLivePart(live, pick("ATP - Doha, Qatar Men Singles", "ATP")).total, kind: f && f.kind,
    rows: tnDedupe([mk("run2", 200, 20.5), mk("auto", 100, 20.5), mk("line", 300, 21.5), mk("side", 300, 20.5, { side: "UNDER" })]).map((x) => x.signature) };
});
ok("points of a match tie-break are not games during the match", R.itf, 20); ok("a normal third set counts", R.atp, 33);
ok("a match given up is settled as given up", R.kind, "retired"); ok("one row per match, market, side and line: the first one stays", R.rows, ["auto", "line", "side"]);
ok("a pick is on the phone's storage after a save", R.kept, ["saved"]);
const bent = await p.evaluate(() => { const keep = tnForm.state.file, at = (s1, bend) => { tnForm.state.file = { past: { games: 9, bend } }; const r = tnV2ApplyCalib({ model: { s1, s2: 1 - s1, push: 0 } }, tnV2Calibration("p10").use.pa); return Math.round(r.model.s1 * 1e4) / 1e4; }; const out = [at(0.89, 0.9), at(0.11, 0.9), at(0.6, 0.9), at(0.89, null)]; tnForm.state.file = keep; return out; });
ok("above 70% the chance is pulled back on both sides, below it stays", bent, [0.8772, 0.1228, 0.6, 0.89]);
ok("the own number, the limit of the 60% rule and the data quality go along to the slip", await p.evaluate(() => { const r = tnFinalPicks([{ marketKey: "pa", name: "P", pick: "OVER 9.5", line: 9.5, side: "OVER", prob: 0.7, grade: "A", edge: 3.4, proj: 12.9, reach: [12.5, 0.5], dq: ["full", 1] }], {})[0]; return [r.proj, r.reach, r.dq]; }), [12.9, [12.5, 0.5], ["full", 1]]);
await b.close(); console.log(`page rules: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
