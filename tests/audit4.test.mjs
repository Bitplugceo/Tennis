/* The server side of the tennis audit of 24 Dec 2026: deletions, results typed by hand, bets that stand once a match has begun, the newest saved prediction, the order in which finals are asked for,
   and whole-number lines in the learners. Everything is built here, no network.   node tests/audit4.test.mjs */
import * as B from "../worker/backend.js"; import { over, table, AT, chance } from "../tools/tn-fast.mjs";
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 700))); } };
const store = new Map(); let seq = 0; const env = { BRAIN_BUCKET: { get: async (k) => { const o = store.get(k); return o ? { etag: o.e, text: async () => o.b, json: async () => JSON.parse(o.b) } : null; }, put: async (k, v) => { store.set(k, { e: "e" + (++seq), b: String(v) }); return { etag: "e" + seq }; }, delete: async (k) => { store.delete(k); }, list: async ({ prefix }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }) } };
const json = (b, s) => new Response(JSON.stringify(b), { status: s || 200, headers: { "content-type": "application/json" } });
const call = async (p, body) => { const u = new URL("https://w.test" + p), q = new Request(u, body ? { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}); return (await B.backendRoute(q, u, env, { waitUntil() {} }, json)).json(); };
const H = 36e5, now = Date.now(), pick = (id, x) => Object.assign({ signature: id + "|tg", eventId: id, homeTeam: "One, A", awayTeam: "Two, B", league: "ATP - Test Men Singles", cat: "ATP", marketKey: "tg", side: "OVER", line: 22.5, pick: "OVER 22.5", grade: "B", prob: 0.56, resultStatus: "pending", bo: 3, eventDate: now + 5 * H, createdAt: now - H, src: "shadow", auto: true }, x);
const all = async () => call("/tn/picks?since=" + (now - 5 * 24 * H)), one = async (id) => (await all()).rows.find((x) => x.sig === id + "|tg");
await call("/tn/picks", { picks: [pick("sr:match:1"), pick("sr:match:2"), pick("sr:match:3", { eventDate: now - H }), pick("sr:match:4")] }); ok("four picks stand", (await all()).rows.length === 4, (await all()).rows.length);
/* deleted on a phone */
let r = await call("/tn/picks", { deleted: [{ sig: "sr:match:1|tg", eventDate: now + 5 * H, at: now }] }); ok("a deletion is taken", r.ok && r.deleted === 1, r); r = await all();
ok("the pick is gone for every phone, and each is told", !r.rows.some((x) => x.sig === "sr:match:1|tg") && r.deleted.some((x) => x.sig === "sr:match:1|tg" && x.at === now), r.deleted);
await call("/tn/picks", { picks: [pick("sr:match:1")] }); ok("an old copy on another phone does not bring it back", !(await one("sr:match:1")));
await call("/tn/picks", { picks: [pick("sr:match:1", { createdAt: now + 1000 })] }); ok("nor does the background run", !(await one("sr:match:1")));
await call("/tn/picks", { picks: [pick("sr:match:1", { createdAt: now + 1000, src: "ap", auto: false })] }); ok("a pick made by hand after the delete is a new one", !!(await one("sr:match:1")));
/* a match that has begun keeps its bet */
await call("/tn/picks", { picks: [pick("sr:match:3", { eventDate: now - H, line: 24.5, pick: "OVER 24.5" })] }); ok("after the start the bet does not move any more", (await one("sr:match:3")).line === 22.5 || (await one("sr:match:3")).p.line === 22.5, await one("sr:match:3"));
await call("/tn/picks", { picks: [pick("sr:match:2", { line: 21.5, pick: "OVER 21.5" })] }); { const x = await one("sr:match:2"); ok("before the start it may", (x.p || x).line === 21.5, x); }
/* a result typed in by hand */
await call("/tn/picks", { picks: [pick("sr:match:4", { manual: true, resultStatus: "win", actual: 25, settledAt: now })] }); let x = await one("sr:match:4"); ok("a result typed by hand reaches the server", x.status === "win" && x.actual === 25, x);
await call("/tn/picks", { picks: [pick("sr:match:4", { manual: false, resultStatus: "pending" })] }); x = await one("sr:match:4"); ok("and is taken back when it is taken back", x.status === "pending", x);
/* the last prediction before the match counts, an older copy only hands over its result */
const rec = (at, line, result) => ({ eventId: "sr:match:9", start: now - 3 * H, at, h: "One, A", a: "Two, B", lg: "ATP - Test Men Singles", cat: "ATP", bo: 3, markets: [{ k: "tg", line, s1: 0.5, push: 0, proj: 22, pick: "NO PLAY", side: "OVER" }], windows: {}, result: result || null });
await call("/tn/ledger", { rows: [rec(now - 4 * H, 21.5)] }); await call("/tn/ledger", { rows: [rec(now - 6 * H, 19.5, { sets: [[6, 2], [6, 4]], mtb: false, sa: 2, sb: 0, by: "page" })] }); const l = (await call("/tn/ledger?since=" + (now - 3 * 24 * H))).rows.find((y) => y.eventId === "sr:match:9");
ok("the newer prediction stays and takes the older copy's result", l && l.markets[0].line === 21.5 && l.at === now - 4 * H && l.result && l.result.sa === 2, l);
/* finals: the one that waits longest comes first, asked before or not */
const w = B.watchDue({ a: { t: now - 9 * H, c: now - 2 * H }, b: { t: now - 3 * H, c: now - 4 * H }, c: { t: now - 2 * H } }, now, 2).map((y) => y[0]); ok("the match that waits longest for its question goes first", w.join() === "b,a", w); /* b waits four hours, a two, c (never asked) one since it is over */
ok("the constants of the formula are no longer read or written", (await call("/tn/pool?part=params", { tau: 0.5 })).error === "part_required" && !("cleanParams" in B));
/* whole-number lines */
ok("a whole line is graded half a point in the pick's favour", B.playedLine("OVER", 22) === 21.5 && B.playedLine("UNDER", 22) === 22.5 && B.playedLine("A", -2) === -1.5 && B.playedLine("B", -2) === -2.5 && B.playedLine("OVER", 22.5) === 22.5, [B.playedLine("A", -2), B.playedLine("B", -2)]);
{ const t = table(0.6, 0.2, 0.3, [{ fmt: "bo3-tb7", w: 1 }]), z = AT.tg; let good = null; try { let up = 0, down = 0; for (let v = 0; v < z[1]; v++) { const p = chance(t, "tg", v); if (v > 22) up += p; if (v < 22) down += p; } good = Math.abs(over(t, "tg", 22) - up / (up + down)) < 1e-9; } catch (e) { good = String(e); } ok("a total that lands on the line is left out of the chance, not called an under", good === true, good); }
/* a match moved over midnight: the newest move counts, not the copy stored last */
{ const day = (n, h) => { const d = new Date(now + n * 24 * H); d.setUTCHours(h, 0, 0, 0); return d.getTime(); }, a = day(1, 23), b = day(2, 1), mv = (y) => pick("sr:match:77", y);
  await call("/tn/picks", { picks: [mv({ eventDate: a, line: 20.5, pick: "OVER 20.5" })] }); await call("/tn/picks", { picks: [mv({ eventDate: b, line: 22.5, pick: "OVER 22.5", movedAt: now - 1000, openLine: 20.5 })] }); await call("/tn/picks", { picks: [mv({ eventDate: a, line: 21.5, pick: "OVER 21.5", movedAt: now - 9000, openLine: 20.5 })] });
  const y = await one("sr:match:77"); ok("the newest move counts when the day of the match changes", (y.p || y).line === 22.5 && Number((y.p || y).eventDate) === b, y); }
{ const wa = {}, ev = (t) => ({ events: [{ id: "m1", t, cat: "ATP", tn: "T", tid: 1, h: "A", a: "B" }] }); B.watchAdd(wa, ev(now + H), now); const n = B.watchAdd(wa, ev(now + 25 * H), now); ok("a match moved to another day is watched at its new start", n === 0 && wa.m1.t === now + 25 * H, wa); }
console.log((fail ? "FAIL" : "PASS") + " audit of 24 Dec, server: " + pass + " passed, " + fail + " failed"); process.exitCode = fail ? 1 : 0;
