/* SportyBet line mapping and the SportyBet gate, replayed on REAL SportyBet replies captured on 17 Dec 2026:
     tests/fixtures/sb-event-77651972.json   event reply, 24 markets (Fernandez v Ambrogi, Challenger La Paz 2)
     tests/fixtures/sb-list-186-187-189.json pcUpcomingEvents list with marketId=186,187,189 (trimmed to 5 events)
   Run: node tests/sb-lines.test.mjs */
import { readFileSync } from "node:fs";
import * as L from "../worker/sb-lines.js";
import { SbGate, sbJson, _resetLocalGate, DAILY_CAP, widenGap, narrowGap, GAP_MAX_MS, GAP_MS, BOOK_GAP_MS } from "../worker/gate.js";

let pass = 0, fail = 0; const failures = [];
const ok = (n, c, d) => { if (c) pass++; else { fail++; failures.push(n + (d ? " — " + d : "")); } };
const EV = JSON.parse(readFileSync(new URL("./fixtures/sb-event-77651972.json", import.meta.url)));
const LIST = JSON.parse(readFileSync(new URL("./fixtures/sb-list-186-187-189.json", import.meta.url)));
const e = EV.data || EV;

/* ---- one event, every market ---- */
const r = L.compactSbEvent(e, null);
ok("event kept (Challenger singles, pre-match)", r.ev && r.ev.eventId === "sr:match:77651972" && r.ev.h === "Fernandez, Bruno" && r.ev.a === "Ambrogi, Luciano Emanuel");
ok("league text exact", r.ev.league === "Challenger - ATP Challenger La Paz 2, Bolivia Men Singles", r.ev.league);
ok("no mapping issues on the real reply", r.ev.issues.length === 0, JSON.stringify(r.ev.issues));
const M = r.ev.main;
ok("all 7 engine markets found", L.TN_KEYS.length === 7 && L.TN_KEYS.every((k) => M[k]), Object.keys(M).join(","));
ok("Match Winner (186) and 1st Set Winner (202) are not engine markets: dropped", !M.mw && !M.fw && !r.ev.all.some((l) => l.marketId === "186" || l.marketId === "202") && L.mapMarket(e.markets.find((m) => m.id === "186")) === null);
ok("total sets (ts) not invented", !M.ts);
const chk = (k, line, p1, p2, mid, spec, o1, o2) => ok(`${k}: line ${line} @ ${p1}/${p2}`, M[k] && M[k].line === line && M[k].s1.odds === p1 && M[k].s2.odds === p2 && M[k].marketId === mid && M[k].specifier === spec && M[k].s1.outcomeId === o1 && M[k].s2.outcomeId === o2 && M[k].mainBy === "SportyBet main line" && !M[k].suspended, JSON.stringify(M[k]));
chk("sh", 1.5, 1.96, 1.75, "188", "hcp=1.5", "1714", "1715");
chk("gh", 3.5, 2.1, 1.65, "187", "hcp=3.5", "1714", "1715");
chk("tg", 22.5, 2, 1.72, "189", "total=22.5", "12", "13");
chk("pa", 9.5, 1.78, 1.93, "190", "total=9.5", "12", "13");
chk("pb", 12.5, 1.75, 1.96, "191", "total=12.5", "12", "13");
chk("fh", 1.5, 2.2, 1.61, "203", "setnr=1|hcp=1.5", "1714", "1715");
chk("ft", 9.5, 1.78, 1.97, "204", "setnr=1|total=9.5", "12", "13");
ok("set 2 winner ignored (setnr=2)", !r.ev.all.some((l) => l.specifier === "setnr=2"));
ok("markets 192/193/1055 ignored", !r.ev.all.some((l) => ["192", "193", "1055"].includes(l.marketId)));
ok("alternative total lines kept (7 game totals)", r.ev.all.filter((l) => l.tnKey === "tg").length === 7);
const negSh = r.ev.all.find((l) => l.tnKey === "sh" && l.line === -1.5);
ok("negative set handicap kept with sign: Home (-1.5) = A -1.5", negSh && negSh.s1.odds === 5.9 && negSh.s2.odds === 1.1);

/* ---- safety: wrong labels, suspended markets, inactive outcomes ---- */
const clone = (x) => JSON.parse(JSON.stringify(x));
const gh = clone(e.markets.find((m) => m.id === "187")); gh.outcomes[0].desc = "Home (-3.5)";
ok("handicap whose label disagrees with the specifier is refused", L.mapMarket(gh).issue);
const tg = clone(e.markets.find((m) => m.id === "189" && m.specifier === "total=22.5")); tg.outcomes[1].desc = "Under 23.5";
ok("total whose label disagrees is refused", L.mapMarket(tg).issue);
const SH = (m) => m.id === "188" && m.specifier === "hcp=1.5";
const sus = clone(e.markets.find(SH)); sus.status = 2;
let ml = L.mapMarket(sus); ok("suspended market: no prices, flagged suspended", ml.suspended && ml.s1.odds === null && ml.s2.odds === null);
const ina = clone(e.markets.find(SH)); ina.outcomes[1].isActive = 0;
ml = L.mapMarket(ina); ok("inactive outcome: that side has no price", ml.suspended && ml.s1.odds === 1.96 && ml.s2.odds === null);
const e2 = clone(e); e2.markets.find((m) => m.id === "189" && m.specifier === "total=22.5").status = 2;
const m2 = L.compactSbEvent(e2, null).ev.main.tg;
ok("main line suspended -> the most balanced open line (21.5)", m2.line === 21.5 && m2.mainBy === "most balanced open line", JSON.stringify(m2));
const e3 = clone(e); e3.markets.filter((m) => m.id === "189").forEach((m) => { m.status = 2; });
const m3 = L.compactSbEvent(e3, null).ev.main.tg;
ok("all totals suspended -> main shown as suspended, no price", m3.line === 22.5 && m3.suspended && m3.mainBy === "suspended" && m3.s1.odds === null);
const e4 = clone(e); e4.status = 1;
ok("started match is not in the snapshot", L.compactSbEvent(e4, null).skip === "not pre-match");

/* ---- leagues: ITF, doubles and simulations removed; everything else welcome ---- */
const B = L.leagueBlockReason;
ok("ITF category blocked", B("ITF", "ITF M15 Antalya") === "itf");
ok("ITF tournament name blocked", B("International", "ITF W35 Monastir") === "itf");
ok("BET_GENIUS feed blocked as ITF", B("Other", "Something", "A", "B", "BET_GENIUS") === "itf");
ok("doubles by tournament name", B("Challenger", "ATP Challenger La Paz 2, Bolivia Men Doubles") === "doubles");
ok("doubles by slash in names", B("ATP", "Cup", "Covato M / Voelzke G", "Brown P / Cooper S") === "doubles");
ok("Simulated Reality blocked", B("Simulated Reality Men", "SRL Doha") === "simulated");
ok("ATP / WTA / Challenger / WTA 125K / UTR / exhibitions allowed", ["ATP", "WTA", "Challenger", "WTA 125K", "UTR", "Exhibition", "Davis Cup", "Billie Jean King Cup"].every((c) => L.leagueAllowed(c, c + " Event Singles", "A, B", "C, D")));

/* ---- the real list page -> snapshot ---- */
const snap = L.buildSnapshot([LIST], { pages: 1, totalNum: 200 });
ok("snapshot keeps only the 2 La Paz singles matches", snap.n === 2 && snap.events.every((x) => /Singles$/.test(x.tn)), JSON.stringify(snap.events.map((x) => x.tn)));
ok("snapshot counts what it dropped", snap.skipped.itf === 2 && snap.skipped.doubles === 1, JSON.stringify(snap.skipped));
ok("snapshot sorted by start time", snap.events[0].t <= snap.events[1].t);
ok("snapshot carries meta", snap.v === 2 && snap.totalNum === 200 && snap.pages === 1 && snap.at > 0);
const fe = L.unpackEvent(snap.events.find((x) => x.id === "sr:match:77651972"));
ok("list: total 25.5 at status 2 is not usable", fe.all.find((l) => l.line === 25.5).suspended === true);
ok("list: main total is the favourite 22.5", fe.main.tg.line === 22.5 && fe.main.tg.s1.open && fe.main.tg.s2.open && !("odds" in fe.main.tg.s1), JSON.stringify(fe.main.tg));
ok("list: winner prices dropped (not an engine market)", !fe.main.mw && !fe.all.some((l) => l.marketId === "186"));

/* ---- one page per cron run, merged with the pages read before ---- */
{
  const page = (total, evs) => ({ bizCode: 10000, data: { totalNum: total, tournaments: [{ id: "sr:tournament:1", name: "ATP Challenger X, Y Men Singles", categoryName: "Challenger", events: evs }] } });
  const base = LIST.data.tournaments.flatMap((t) => t.events.map((e) => ({ e, t }))).find((x) => /Singles$/.test(x.t.name));
  const mk = (id, start) => Object.assign(JSON.parse(JSON.stringify(base.e)), { eventId: "sr:match:" + id, estimateStartTime: start, homeTeamName: "Home" + id + ", A", awayTeamName: "Away" + id + ", B",
    sport: Object.assign({}, base.e.sport, { category: Object.assign({}, base.e.sport && base.e.sport.category, { name: "Challenger", tournament: { id: "sr:tournament:1", name: "ATP Challenger X, Y Men Singles" } }) }) });
  const T0 = Date.UTC(2026, 11, 17, 16, 0), H = 3600e3;
  /* pages of 2 rows (size 2), 3 matches listed -> 2 pages */
  const s1 = L.mergeSnapshotPage(null, page(3, [mk(1, T0 + H), mk(2, T0 + 2 * H)]), 1, T0, 2);
  ok("merge: first page -> partial, reads page 2 next", s1.n === 2 && s1.partial === true && s1.nPages === 2 && s1.next === 2 && s1.at === T0 && s1.pageSize === 2, JSON.stringify({ n: s1.n, p: s1.partial, np: s1.nPages, nx: s1.next }));
  ok("merge: events remember their page", s1.events.every((c) => c.pg === 1));
  const s2 = L.mergeSnapshotPage(s1, page(3, [mk(3, T0 + 3 * H), mk(2, T0 + 2 * H)]), 2, T0 + 5 * 60e3, 2);
  ok("merge: second page keeps page 1, complete, wraps to page 1", s2.n === 3 && !s2.partial && s2.next === 1 && s2.pages === 2, JSON.stringify({ n: s2.n, p: s2.partial, nx: s2.next }));
  ok("merge: an event on two pages appears once (newest copy)", s2.events.filter((c) => c.id === "sr:match:2").length === 1 && s2.events.find((c) => c.id === "sr:match:2").pg === 2);
  ok("merge: `at` is the oldest page kept, newestAt the newest", s2.at === T0 && s2.newestAt === T0 + 5 * 60e3);
  ok("merge: sorted by start", s2.events.map((c) => c.id).join() === "sr:match:1,sr:match:2,sr:match:3");
  const s3 = L.mergeSnapshotPage(s2, page(3, [mk(4, T0 + 4 * H), mk(8, T0 + 5 * H)]), 1, T0 + 10 * 60e3, 2);
  ok("merge: re-reading page 1 replaces what page 1 had (match 1 gone)", !s3.events.some((c) => c.id === "sr:match:1") && s3.events.some((c) => c.id === "sr:match:4") && s3.events.some((c) => c.id === "sr:match:3"), JSON.stringify(s3.events.map((c) => c.id)));
  const s4 = L.mergeSnapshotPage(s3, page(3, [mk(5, T0 + 9 * H), mk(9, T0 + 10 * H)]), 1, T0 + 2.5 * H, 2);
  ok("merge: started matches and pages older than 90 min are dropped", s4.n === 2 && s4.events[0].id === "sr:match:5" && s4.partial === true, JSON.stringify(s4.events.map((c) => c.id)));
  { const g1 = L.mergeSnapshotPage(null, page(4, [mk(11, T0 + 20 * 60e3), mk(12, T0 + 2 * H)]), 1, T0, 2);
    const g2 = L.mergeSnapshotPage(g1, page(4, [mk(13, T0 + 3 * H), mk(14, T0 + 4 * H)]), 2, T0 + 40 * 60e3, 2);
    ok("merge: a row whose start just passed stays (kickoffs move) until its page is read again", g2.events.some((c) => c.id === "sr:match:11"), JSON.stringify(g2.events.map((c) => c.id)));
    const g3 = L.mergeSnapshotPage(g2, page(4, [mk(13, T0 + 3 * H), mk(14, T0 + 4 * H)]), 2, T0 + 85 * 60e3, 2);
    ok("merge: ... but not more than 60 min past its start", !g3.events.some((c) => c.id === "sr:match:11") && g3.events.some((c) => c.id === "sr:match:12")); }
  const s5 = L.mergeSnapshotPage(s2, page(2, [mk(6, T0 + 6 * H), mk(10, T0 + 7 * H)]), 1, T0 + 10 * 60e3, 2);
  ok("merge: slate shrinks to one page -> page 2 dropped, next is 1", s5.nPages === 1 && s5.next === 1 && !s5.partial && s5.n === 2);
  ok("merge: skipped counts summed over kept pages", typeof s2.skipped.itf === "number");
  /* one big page (250) holding the whole slate -> complete in one request */
  const big = L.mergeSnapshotPage(null, page(3, [mk(11, T0 + H), mk(12, T0 + H), mk(13, T0 + H)]), 1, T0, 250);
  ok("big page: whole slate in one request, complete, next is page 1 again", big.n === 3 && big.nPages === 1 && !big.partial && big.next === 1 && big.pageSize === 250);
  /* SportyBet caps the page: 250 asked, 100 served of 188 -> real size 100, 2 pages */
  const hundred = []; for (let i = 0; i < 100; i++) hundred.push(mk(1000 + i, T0 + H + i * 60e3));
  const cap = L.mergeSnapshotPage(null, page(188, hundred), 1, T0, 250);
  ok("big page capped at 100 -> page size 100, 2 pages, page 2 next", cap.pageSize === 100 && cap.nPages === 2 && cap.next === 2 && cap.partial && cap.n === 100, JSON.stringify({ ps: cap.pageSize, np: cap.nPages }));
  const after = L.mergeSnapshotPage(big, page(188, hundred), 1, T0 + 5 * 60e3, 250);
  ok("page size changed -> old pages dropped (they do not line up)", after.n === 100 && !after.events.some((c) => c.id === "sr:match:11"));
  const legacy = L.buildSnapshot([LIST], { pages: 1, totalNum: 200 });
  const s6 = L.mergeSnapshotPage(legacy, page(1, [mk(7, T0 + H)]), 1, T0, 250);
  ok("merge: an old-format snapshot is replaced, not mixed in", s6.n === 1 && s6.events[0].id === "sr:match:7");
}

/* ---- packed form is lossless for what the engine and booking use ---- */
const P = L.packEvent(r.ev), U = L.unpackEvent(P);
ok("packed event under 2 KB", JSON.stringify(P).length < 2000, String(JSON.stringify(P).length));
ok("pack/unpack round trip on every main line", L.TN_KEYS.every((k) => { const a = M[k], b = U.main[k]; return a.line === b.line && a.marketId === b.marketId && a.specifier === b.specifier && a.s1.outcomeId === b.s1.outcomeId && a.s2.outcomeId === b.s2.outcomeId && !!a.s1.odds === b.s1.open && !!a.s2.odds === b.s2.open && a.suspended === b.suspended && a.mainBy === b.mainBy; }));
ok("nothing stored or sent holds a price: the packed line carries open flags only", P.L.every((x) => [0, 1].includes(x[5]) && [0, 1].includes(x[7])) && !/odds|price/i.test(JSON.stringify(P)));
ok("an event stored with prices is served with open flags", JSON.stringify(L.lineOnlyEvent({ L: [["tg", 22.5, "189", "total=22.5", "12", 1.9, "13", null, 1, null]] }).L[0].slice(5, 8)) === JSON.stringify([1, "13", 0]));
ok("pack/unpack keeps every alternative line", U.all.length === r.ev.all.length);
const sh = L.sportyShape(P);
ok("SportyBet shape for the fixture list", sh.eventId === "sr:match:77651972" && sh.homeTeamName === "Fernandez, Bruno" && sh.sport.category.tournament.name === "ATP Challenger La Paz 2, Bolivia Men Singles" && sh.status === 0);

/* ---- the gate ---- */
let calls = 0, mode = "ok"; const stamps = [];
globalThis.fetch = async (u, o) => {
  calls++; stamps.push(Date.now());
  if (mode === "limited") return new Response(JSON.stringify({ bizCode: 19411, message: "Rate limit exceeded" }), { status: 200 });
  if (mode === "blocked") return new Response("<html>Request blocked. The request could not be satisfied.</html>", { status: 403 });
  if (o && o.method === "POST") return new Response(JSON.stringify({ bizCode: 10000, data: { shareCode: "ABC123", shareURL: "https://www.sportybet.com/?shareCode=ABC123" } }), { status: 200 });
  return new Response(JSON.stringify({ bizCode: 10000, data: { totalNum: 0, tournaments: [] } }), { status: 200 });
};
globalThis.__TN_GATE_GAP_MS = 120;
const G = new SbGate(null, {});
await Promise.all([G.run({ path: "a" }), G.run({ path: "b" }), G.run({ path: "c" })]);
ok("gate: three callers at once -> one at a time, gap respected", calls === 3 && stamps[1] - stamps[0] >= 115 && stamps[2] - stamps[1] >= 115, JSON.stringify(stamps.map((x) => x - stamps[0])));
let g = await G.run({ path: "a", reuseMs: 60e3 }); const c1 = calls; g = await G.run({ path: "a", reuseMs: 60e3 });
ok("gate: identical GET within reuse -> no new request", calls === c1 && g.reused === true);
g = await G.run({ path: "a", reuseMs: 0 }); ok("gate: reuse 0 -> real request", calls === c1 + 1 && !g.reused);
G.s.nextAt = Date.now() + 5000; g = await G.run({ path: "z", maxWaitMs: 1000 });
ok("gate: caller that cannot wait gets busy, no request", g.gate === "busy" && calls === c1 + 1); G.s.nextAt = 0;
mode = "limited"; g = await G.run({ path: "x" }); const c2 = calls;
ok("gate: bizCode 19411 pauses the read lane for 10 min", g.gate === "limited" && G.s.pausedUntil - Date.now() > 9 * 60e3 && G.s.pausedUntil - Date.now() <= 10 * 60e3);
g = await G.run({ path: "y" }); ok("gate: while paused no request is sent", g.gate === "paused" && calls === c2);
G.s.pausedUntil = 0; g = await G.run({ path: "y" }); ok("gate: second rate limit doubles the pause (20 min)", g.gate === "limited" && G.s.pauseMs === 20 * 60e3);
G.s.pausedUntil = 0; mode = "blocked"; g = await G.run({ path: "y" }); ok("gate: CloudFront 403 'Request blocked' also pauses (40 min)", g.gate === "limited" && G.s.pauseMs === 40 * 60e3);
G.s.pausedUntil = 0; mode = "ok"; g = await G.run({ path: "y" }); ok("gate: a clean answer resets the backoff", g.gate === "ok" && G.s.pauseMs === 0);
for (let i = 0; i < 6; i++) { G.s.pausedUntil = 0; G.s.pauseMs = G.s.pauseMs ? G.s.pauseMs * 2 : 10 * 60e3; }
G.s.pauseMs = 3 * 3600e3; mode = "limited"; await G.run({ path: "q" }); ok("gate: pause never longer than 4 h", G.s.pauseMs === 4 * 3600e3);
G.s.pausedUntil = 0; G.s.pauseMs = 0; mode = "ok";
G.s.count = DAILY_CAP; const c3 = calls; g = await G.run({ path: "cap" }); ok("gate: daily ceiling never exceeded", g.gate === "cap" && calls === c3);
G.s.day = "2000-01-01"; g = await G.run({ path: "cap" }); ok("gate: new day resets the count", g.gate === "ok" && G.s.count === 1);
g = await G.run({ path: "orders/share", method: "POST", body: "{}", reuseMs: 60e3 }); const c4 = calls; await G.run({ path: "orders/share", method: "POST", body: "{}", reuseMs: 60e3 });
ok("gate: a booking POST is never answered from memory", calls === c4 + 1);
/* adaptive gap: a rate-limit answer widens the spacing, clean answers narrow it back slowly */
ok("gap: first limit -> at least 3x the base (10 s -> 30 s)", widenGap(10e3, 10e3) === 30e3);
ok("gap: later limits double (30 s -> 60 s)", widenGap(30e3, 10e3) === 60e3);
ok("gap: never wider than 30 min", widenGap(20 * 60e3, 10e3) === GAP_MAX_MS && GAP_MAX_MS === 30 * 60e3);
ok("read floor is 10 min, booking 10 s", GAP_MS === 10 * 60e3 && BOOK_GAP_MS === 10e3);
ok("gap: clean answer narrows by 10% (60 s -> 54 s)", narrowGap(60e3, 10e3) === 54e3);
ok("gap: never below the base", narrowGap(11e3, 10e3) === 10e3 && narrowGap(10e3, 10e3) === 10e3);
{ const GA = new SbGate(null, {}); mode = "limited"; await GA.run({ path: "ga" });
  ok("gate: after a limit the status reports the wider gap", GA.status().gapMs === 360 && GA.status().baseGapMs === 120, JSON.stringify(GA.status()));
  GA.s.pausedUntil = 0; GA.s.nextAt = 0; mode = "ok"; await GA.run({ path: "gb" });
  ok("gate: a clean answer narrows it (360 -> 324 ms)", GA.status().gapMs === 324, String(GA.status().gapMs));
  /* lanes: a read pause never holds up a booking, and the other way round */
  GA.s.pausedUntil = 0; GA.s.nextAt = 0; mode = "limited"; await GA.run({ path: "gc" }); const cb = calls;
  mode = "ok"; let gb = await GA.run({ path: "orders/share", method: "POST", body: "{}", kind: "book" });
  ok("gate: reads paused -> a booking still goes out", gb.gate === "ok" && calls === cb + 1, JSON.stringify(gb).slice(0, 120));
  gb = await GA.run({ path: "gd" }); ok("gate: ... while reads stay paused", gb.gate === "paused" && calls === cb + 1);
  GA.s.pausedUntil = 0; GA.s.nextAt = 0; mode = "limited"; GA.s.book.nextAt = 0; await GA.run({ path: "orders/share", method: "POST", body: "{}", kind: "book" });
  mode = "ok"; const cc = calls; gb = await GA.run({ path: "ge" });
  ok("gate: booking paused -> reads still go out", gb.gate === "ok" && calls === cc + 1 && GA.s.book.pausedUntil > Date.now());
  const t0 = Date.now(); GA.s.nextAt = Date.now() + 5000; GA.s.book = { nextAt: 0, pausedUntil: 0, pauseMs: 0 };
  const pr = GA.run({ path: "gf", maxWaitMs: 10000 }); gb = await GA.run({ path: "orders/share", method: "POST", body: "{}", kind: "book" });
  ok("gate: a booking never waits behind a queued read", gb.gate === "ok" && Date.now() - t0 < 2000, String(Date.now() - t0)); await pr; }
/* storage survives a restart (Durable Object storage) */
const store = new Map(); const st = { storage: { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } } };
const G1 = new SbGate(st, {}); mode = "limited"; await G1.run({ path: "p" });
const G2 = new SbGate(st, {}); mode = "ok"; const c5 = calls; g = await G2.run({ path: "p2" });
ok("gate: a pause survives a restart", g.gate === "paused" && calls === c5);
/* sbJson: business errors are errors, never data */
_resetLocalGate(); mode = "limited"; let j = await sbJson({}, "factsCenter/x");
ok("sbJson: rate limit -> error, no body", !j.body && j.error === "gate_limited");
_resetLocalGate(); mode = "ok"; j = await sbJson({}, "factsCenter/x"); ok("sbJson: ok -> body", j.body && j.body.bizCode === 10000);

console.log(`sb-lines + gate tests: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((x) => console.log("  FAIL " + x)); process.exitCode = 1; }
