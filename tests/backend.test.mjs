/* Tests for the rebuilt tennis backend (worker/results.js, sporty.js, store.js, backend.js).
   SportyBet responses follow the real shapes captured on 17 Dec 2026 (pcUpcomingEvents, eventResultList);
   players and scores here are synthetic. Run: node tests/backend.test.mjs */
import * as R from "../worker/results.js";
let pass = 0, fail = 0; const failures = [];
const ok = (n, c, d) => { if (c) pass++; else { fail++; failures.push(n + (d ? " — " + d : "")); } };
globalThis.__TN_SB_NOPACE = true;

const row = (g, ss, st, extra) => Object.assign({ id: "sr:match:1", t: Date.UTC(2026, 11, 16, 10), cat: "ITF", tn: "ITF M25 Test, Men Singles", h: "Alpha, Al", a: "Beta, Bo", st: st || "Ended", ss, g }, extra || {});

/* ---- finals ---- */
let f = R.finalOf(row([[6, 2], [6, 4]], "2:0"));
ok("straight sets final", f && f.sa === 2 && f.sb === 0 && f.total === 18 && f.gA === 12 && f.nsets === 2 && !f.mtb && f.bestOf === 3);
f = R.finalOf(row([[6, 4], [3, 6], [10, 8]], "2:1"));
ok("match tiebreak counts as ONE game", f && f.mtb && f.total === 20 && f.gA === 10 && f.gB === 10);
ok("tiebreak set 7-6 legal", !!R.finalOf(row([[7, 6], [6, 7], [7, 6]], "2:1")));
ok("illegal set 6-5 refused", R.finalOf(row([[6, 5], [6, 4]], "2:0")) === null);
ok("set score disagreeing with sets refused", R.finalOf(row([[6, 2], [6, 4]], "2:1")) === null);
ok("retired row is not a final", R.finalOf(row([[6, 2], [2, 1]], "1:0", "Retired")) === null);
ok("in-play row is not a final", R.finalOf(row([[6, 2]], "1:0", "set 2")) === null);
ok("set after the match was won refused", R.finalOf(row([[6, 2], [6, 4], [1, 6]], "2:1")) === null);
ok("best-of-5 straight sets", R.finalOf(row([[6, 2], [6, 4], [6, 1]], "3:0")).bestOf === 5);
f = R.finalOf(row([[6, 4], [4, 6], [7, 6], [3, 6], [7, 6]], "3:2"));
ok("best-of-5 with final-set tiebreak", f && f.bestOf === 5 && f.total === 55 && !f.mtb);
ok("advantage final set in best of 5", !!R.finalOf(row([[6, 4], [4, 6], [6, 3], [3, 6], [12, 10]], "3:2")));

/* ---- actual + grading (same numbers as tnV2Actual / tnV2Grade) ---- */
f = R.finalOf(row([[6, 4], [3, 6], [6, 3]], "2:1"));
const A = (k) => R.actualOf(k, f);
ok("actuals", A("tg") === 28 && A("ts") === 3 && A("pa") === 15 && A("pb") === 13 && A("mw") === 1 && A("sh") === 1 && A("gh") === 2 && A("ft") === 10 && A("fw") === 2 && A("fh") === 2, JSON.stringify(["tg", "ts", "pa", "pb", "mw", "sh", "gh", "ft", "fw", "fh"].map(A)));
ok("over wins", R.gradeOf({ marketKey: "tg", side: "OVER", line: 22.5 }, 28) === "win");
ok("under push on whole line", R.gradeOf({ marketKey: "tg", side: "UNDER", line: 28 }, 28) === "push");
ok("winner A", R.gradeOf({ marketKey: "mw", side: "A", line: null }, 1) === "win" && R.gradeOf({ marketKey: "mw", side: "B", line: null }, 1) === "loss");
ok("A handicap -2.5 with +2 margin loses", R.gradeOf({ marketKey: "gh", side: "A", line: -2.5 }, 2) === "loss");
ok("B side of A line -1.5 wins with +1 margin", R.gradeOf({ marketKey: "sh", side: "B", line: -1.5 }, 1) === "win");
ok("handicap push", R.gradeOf({ marketKey: "gh", side: "A", line: -2 }, 2) === "push");
ok("settle refuses best-of mismatch", R.settleFromRow({ marketKey: "tg", side: "OVER", line: 22.5, bo: 5 }, row([[6, 2], [6, 4]], "2:0")) === null);
ok("settle voids cancelled", R.settleFromRow({ marketKey: "tg", side: "OVER", line: 22.5 }, row([], "", "Cancelled")).status === "void");
ok("settle leaves retirement to the page", R.settleFromRow({ marketKey: "tg", side: "OVER", line: 22.5 }, row([[6, 2], [2, 1]], "1:0", "Retired")) === null);
ok("ledger result format", JSON.stringify(R.ledgerResultOf(row([[6, 2], [6, 4]], "2:0"))) === JSON.stringify({ sets: [[6, 2], [6, 4]], mtb: false, sa: 2, sb: 0, by: "worker" }));

/* ---- category stats ---- */
const many = []; for (let i = 0; i < 40; i++) many.push(row(i % 4 === 0 ? [[6, 4], [4, 6], [6, 3]] : i % 4 === 1 ? [[6, 4], [4, 6], [10, 6]] : [[6, 3], [6, 4]], i % 4 < 2 ? "2:1" : "2:0", "Ended", { id: "sr:match:" + i }));
const cs = R.catStats(many).ITF;
ok("cats: n, p3, mtb", cs && cs.n === 40 && Math.abs(cs.p3 - 0.5) < 1e-9 && Math.abs(cs.mtb - 0.5) < 1e-9, JSON.stringify(cs));
ok("cats: avgTotal on full-set basis", cs && Math.abs(cs.avgTotal - (0.5 * 19 + 0.5 * 29)) < 1e-6, String(cs && cs.avgTotal));
ok("cats: best-of-5 ignored", !R.catStats([row([[6, 4], [4, 6], [7, 6], [3, 6], [7, 6]], "3:2")]).ITF);

/* ---- ratings ---- */
const rr = []; const pl = ["P1, A", "P2, B", "P3, C", "P4, D"];
for (let i = 0; i < 30; i++) { const a = pl[i % 4], b = pl[(i + 1) % 4]; const strong = pl.indexOf(a) < pl.indexOf(b); rr.push(row(strong ? [[6, 2], [6, 3]] : [[3, 6], [2, 6]], "2:0".replace(/./, strong ? "2" : "0").replace(/0$/, strong ? "0" : "2"), "Ended", { id: "sr:match:r" + i, h: a, a: b, t: i })); }
const rt = R.fitRatings(rr);
ok("ratings ordered by strength", rt["P1, A"][0] > rt["P2, B"][0] && rt["P2, B"][0] > rt["P3, C"][0] && rt["P3, C"][0] > rt["P4, D"][0], JSON.stringify(rt));
ok("ratings carry match counts", rt["P1, A"][1] === 15);
ok("simulated excluded from ratings", Object.keys(R.fitRatings([row([[6, 2], [6, 4]], "2:0", "Ended", { cat: "Simulated Reality" })])).length === 0);
ok("gender pools", R.genderOf("WTA 125K", "Limoges Women Singles") === "women" && R.genderOf("Challenger", "Lima") === "men" && R.genderOf("ITF", "ITF W35 Monastir") === "women");
ok("shard stable across name forms", R.shardOf("Cerúndolo, Francisco") === R.shardOf("cerundolo francisco"));

/* ---- routes with mocked SportyBet, edge cache and R2 ---- */
const now = Date.now();
const ev = (id, h, a, extra) => Object.assign({ eventId: "sr:match:" + id, estimateStartTime: now + 3 * 3600e3, status: 0, matchStatus: "Not start", homeTeamName: h, awayTeamName: a, homeTeamId: "sr:competitor:" + id + "1", awayTeamId: "sr:competitor:" + id + "2", sport: { id: "sr:sport:5", name: "Tennis", category: { id: "sr:category:785", name: "ITF", tournament: { id: "sr:tournament:777", name: "ITF M25 Test, Men Singles" } } } }, extra || {});
const UP = { bizCode: 10000, message: "", data: { totalNum: 2, tournaments: [{ id: "sr:tournament:777", name: "ITF M25 Test, Men Singles", categoryName: "ITF", categoryId: "sr:category:785", events: [ev(11, "Alpha, Al", "Beta, Bo"), ev(12, "Gamma, G", "Delta, D")] }] } };
const done = ev(21, "Alpha, Al", "Beta, Bo", { estimateStartTime: now - 5 * 3600e3, status: 4, matchStatus: "Ended", setScore: "2:1", gameScore: ["6:4", "3:6", "6:3"] });
const live = ev(22, "Gamma, G", "Delta, D", { estimateStartTime: now - 3600e3, status: 3, matchStatus: "set 2", setScore: "1:0", gameScore: ["6:4", "2:1"], pointScore: "15:30" });
const RES = { bizCode: 10000, message: "", data: { totalNum: 2, tournaments: [{ id: "sr:tournament:777", name: "ITF M25 Test, Men Singles", categoryName: "ITF", events: [done, live] }] } };
let sbMode = "ok", sbCalls = 0, gismoCalls = 0;
globalThis.fetch = async (u) => {
  const url = new URL(u);
  if (url.hostname === "stats.fn.sportradar.com") { gismoCalls++; return new Response(JSON.stringify({ doc: [{ event: "match_info", data: { ok: 1 } }] }), { status: 200 }); }
  if (url.hostname !== "www.sportybet.com") return new Response("{}", { status: 404 });
  sbCalls++;
  if (sbMode === "limited") return new Response(JSON.stringify({ bizCode: 19411, message: "Rate limit exceeded" }), { status: 200 });
  if (url.pathname.endsWith("/pcUpcomingEvents")) return new Response(JSON.stringify(UP), { status: 200 });
  if (url.pathname.endsWith("/eventResultList")) return new Response(JSON.stringify(RES), { status: 200 });
  return new Response(JSON.stringify({ bizCode: 19001, message: "Resource not found", data: {} }), { status: 404 });
};
const cstore = new Map();
globalThis.caches = { default: { match: async (r) => cstore.get(r.url) ? cstore.get(r.url).clone() : undefined, put: async (r, res) => { cstore.set(r.url, res); } } };
/* R2 mock with etags and onlyIf.etagMatches */
const objs = new Map(); let etagN = 0;
const BUCKET = {
  async get(k) { const o = objs.get(k); return o ? { etag: o.etag, text: async () => o.body } : null; },
  async put(k, body, opts) { const cur = objs.get(k); if (opts && opts.onlyIf && opts.onlyIf.etagMatches && (!cur || cur.etag !== opts.onlyIf.etagMatches)) return null; const o = { body: String(body), etag: "e" + (++etagN) }; objs.set(k, o); return { etag: o.etag }; },
  async list(o) { return { objects: [...objs.keys()].filter((k) => k.startsWith(o.prefix)).map((key) => ({ key })), truncated: false }; },
};
const W = (await import("../worker/tennis-worker.js")).default;
const { cronPass } = await import("../worker/backend.js");
const ctx = { waits: [], waitUntil(p) { this.waits.push(p); } };
const ENV = { CLOUDBET_API_KEY: "TESTKEY", BRAIN_BUCKET: BUCKET };
const call = async (path, opt, env) => { const r = await W.fetch(new Request("https://w.test" + path, opt), env || ENV, ctx); let body = null; try { body = await r.json(); } catch (_e) {} return { status: r.status, body, headers: r.headers }; };

let r = await call("/sporty/tournaments");
ok("tournaments: id + 'Category - Tournament' name + cat", r.body.bizCode === 10000 && r.body.data.length === 1 && r.body.data[0].name === "ITF - ITF M25 Test, Men Singles" && r.body.data[0].cat === "ITF", JSON.stringify(r.body).slice(0, 200));
r = await call("/sporty/list?tids=" + encodeURIComponent("sr:tournament:777"));
ok("list: upcoming events for the tournament", r.body.bizCode === 10000 && r.body.data.tournaments[0].events.length === 2);
r = await call("/sporty/list?tids=sr:tournament:1");
ok("list: other tournament -> empty, not guessed", r.body.data.tournaments.length === 0);
r = await call("/sporty/live");
const lv = r.body.data.tournaments.flatMap((t) => t.events);
ok("live: only the in-play row, status set to 1", lv.length === 1 && lv[0].eventId === "sr:match:22" && lv[0].status === 1 && lv[0].pointScore === "15:30", JSON.stringify(lv).slice(0, 200));
r = await call("/sporty/results?start=" + (now - 864e5) + "&end=" + now + "&page=1");
ok("results: page pass-through", r.body.bizCode === 10000 && r.body.data.totalNum === 2);
ok("results: bad window refused", (await call("/sporty/results?start=5&end=1")).status === 400);
/* rate limit: cached copy served stale, never an invented answer */
cstore.clear(); sbMode = "limited";
r = await call("/sporty/tournaments");
ok("rate-limited with no copy -> 502 with the reason", r.status === 502 && /rate_limited/.test(r.body.error));
sbMode = "ok"; await call("/sporty/live"); const liveCalls = sbCalls; await call("/sporty/live");
ok("live cached between calls (window rounded to 5 min)", sbCalls === liveCalls);
for (const [k, v] of cstore) { const h = new Headers(v.headers); h.set("X-At", String(Date.now() - 200e3)); cstore.set(k, new Response(await v.clone().text(), { headers: h })); }
sbMode = "limited"; r = await call("/sporty/live");
ok("rate-limited with an older copy -> stale copy, flagged", r.status === 200 && r.body.stale === true);
sbMode = "ok";
r = await call("/sr/gismo/match_info/123"); const g1 = gismoCalls; await call("/sr/gismo/match_info/123");
ok("gismo pass-through cached", r.status === 200 && r.body.doc[0].event === "match_info" && gismoCalls === g1);
ok("gismo bad path refused", (await call("/sr/gismo/..%2Fx")).status === 400);

/* picks */
const pick = { signature: "sig-1", eventId: "sr:match:21", eventDate: now - 5 * 3600e3, marketKey: "tg", side: "OVER", line: 22.5, bo: 3, synced: false };
const pickAB = { signature: "sig-2", eventId: "sr:match:21", eventDate: now - 5 * 3600e3, marketKey: "gh", side: "A", line: -1.5, bo: 3 };
const post = (path, body, headers) => call(path, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, headers || {}), body: JSON.stringify(body) });
r = await post("/tn/picks", { picks: [pick, pickAB] }); ok("picks POST", r.body.ok && r.body.added === 2, JSON.stringify(r.body));
r = await post("/tn/picks", { picks: [{ eventId: "x" }] }); ok("invalid pick refused (page then retries one by one)", r.status === 400 && r.body.ok === false);
r = await call("/tn/picks?since=" + (now - 864e5)); ok("picks GET rows {sig,status,actual,settled,p}", r.body.ok && r.body.rows.length === 2 && r.body.rows[0].status === "pending" && r.body.rows[0].p.signature && !("synced" in r.body.rows[0].p));
/* ledger */
const rec = { eventId: "sr:match:21", start: now - 5 * 3600e3, at: now - 6 * 3600e3, markets: [{ k: "tg", line: 22.5, s1: 0.6 }], result: null };
r = await post("/tn/ledger", { rows: [rec] }); ok("ledger POST", r.body.ok && r.body.stored === 1);
/* cron: store finals, settle picks + ledger, history, ratings */
const cr = await cronPass(ENV, ctx);
ok("cron pass ran", cr.ok && cr.log.collect && cr.log.collect.newFinals === 1, JSON.stringify(cr.log).slice(0, 300));
r = await call("/tn/picks"); const byS = Object.fromEntries(r.body.rows.map((x) => [x.sig, x]));
ok("cron settled OVER 22.5 on 28 games -> win", byS["sig-1"].status === "win" && byS["sig-1"].actual === 28 && byS["sig-1"].settled > 0);
ok("cron settled A -1.5 on +2 games -> win", byS["sig-2"].status === "win" && byS["sig-2"].actual === 2);
r = await call("/tn/ledger"); ok("cron settled the ledger row", r.body.rows[0].result && r.body.rows[0].result.sa === 2 && r.body.rows[0].result.sb === 1);
r = await call("/tn/history?name=" + encodeURIComponent("Alpha, Al"));
ok("history row for the player", r.body.ok && r.body.rows.length === 1 && r.body.rows[0].lg === "ITF - ITF M25 Test, Men Singles" && JSON.stringify(r.body.rows[0].s) === "[[6,4],[3,6],[6,3]]" && r.body.rows[0].bestOf === 3);
ok("live row not stored as a final", !(await call("/tn/history?name=" + encodeURIComponent("Gamma, G"))).body.rows.length);
r = await call("/tn/ratings?names=" + encodeURIComponent("Alpha, Al|Nobody, N"));
ok("ratings: known player has [rating, n], unknown absent", Array.isArray(r.body.rows["Alpha, Al"]) && r.body.rows["Alpha, Al"][1] === 1 && !r.body.rows["Nobody, N"] && Array.isArray(r.body.elo["Alpha, Al"]));
r = await call("/tn/cats"); ok("cats held back under 150 matches", r.body.ok && Object.keys(r.body.cats).length === 0 && r.body.minN === 150);
/* re-posting a settled pick with the same bet keeps the result; a changed line resets it */
await post("/tn/picks", { picks: [pick] }); r = await call("/tn/picks"); ok("same bet re-posted keeps settlement", r.body.rows.find((x) => x.sig === "sig-1").status === "win");
await post("/tn/picks", { picks: [Object.assign({}, pick, { line: 30.5 })] }); r = await call("/tn/picks"); ok("changed line resets to pending", r.body.rows.find((x) => x.sig === "sig-1").status === "pending");
r = await call("/tn/health"); ok("health shows the collector", r.body.ok && r.body.store && r.body.lastCollect > 0);
r = await post("/tn/cron", {}); ok("manual cron rate-limited", r.status === 429);

/* PIN lock */
const LENV = Object.assign({}, ENV, { TN_ENGINE_PIN: "4321" });
const lcall = (p, opt) => W.fetch(new Request("https://w.test" + p, opt), LENV, ctx).then(async (x) => ({ status: x.status, body: await x.json() }));
r = await call("/lock/v1/check"); ok("no PIN set -> open", r.body.ok && r.body.locked === false);
r = await lcall("/lock/v1/check"); ok("PIN set -> locked, needs pin", r.body.locked === true && r.body.need === "pin");
r = await lcall("/lock/v1/check?pin=0000"); ok("wrong PIN refused", r.status === 403);
r = await lcall("/lock/v1/check?pin=4321"); const tok = r.body.token; ok("right PIN -> token", r.body.valid && /^[0-9a-f]{64}$/.test(tok));
r = await lcall("/tn/picks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ picks: [pick] }) }); ok("write without token refused", r.status === 401);
r = await lcall("/tn/picks", { method: "POST", headers: { "Content-Type": "application/json", "X-TN-Lock": tok }, body: JSON.stringify({ picks: [pick] }) }); ok("write with token accepted", r.status === 200 && r.body.ok);
r = await lcall("/tn/picks"); ok("reads stay open", r.status === 200 && r.body.ok);
r = await lcall("/lock/v1/check?token=" + tok); ok("token check", r.body.valid === true);
r = await call("/tn/picks", { method: "GET" }, { CLOUDBET_API_KEY: "TESTKEY" }); ok("no R2 binding -> 503 no_store", r.status === 503 && r.body.error === "no_store");

console.log(`backend tests: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((x) => console.log("  FAIL " + x)); process.exitCode = 1; }
