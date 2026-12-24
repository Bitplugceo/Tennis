/* TN-CB-FALLBACK-V1: while the SportyBet snapshot is old, Cloudbet tennis matches are served under their SportyBet
   identity (Sportradar match id = SportyBet event id) with SportyBet market ids, specifiers and outcome ids; only
   Cloudbet keys checked live are used; Cloudbet's line stands before SportyBet's. Run: node tests/cb-fallback.test.mjs */
import { buildSupplement, servedSnapshot, srCompactDay, srPair, snapshotAgeMs, SB_FRESH_MS } from "../worker/cb-fallback.js";
import { VERIFIED_KEYS } from "../worker/cloudbet-map.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const now = Date.parse("2026-12-19T12:00:00Z"), t1 = now + 3 * 3600e3, uts = Math.floor(t1 / 1000);
/* Sportradar shape as read live on 19 Dec 2026 (UTR Loughborough): ids map to SportyBet's tid / catId / hid */
const srJs = { doc: [{ data: { sport: { realcategories: [{ _id: 2516, name: "UTR Men", tournaments: [{ _utid: 46681, name: "UTR PTT Loughborough Men 01, Group C", matches: [
  { _id: 77949394, _dt: { uts }, teams: { home: { name: "Weir, Phoenix", uid: 812372 }, away: { name: "Worthington, Ilias Hirani", uid: 1111147 } } },
  { _id: 77949400, _dt: { uts }, teams: { home: { name: "Smith, John", uid: 1 }, away: { name: "Brown, Adam", uid: 2 } } }] }] },
  { _id: 9, name: "ITF Men", tournaments: [{ _utid: 5, name: "ITF M15", matches: [{ _id: 1, _dt: { uts }, teams: { home: { name: "Itf, One", uid: 3 }, away: { name: "Itf, Two", uid: 4 } } }] }] }] } } }] };
const sr = srCompactDay(srJs);
ok(sr.length === 3 && sr[0].tid === "sr:tournament:46681" && sr[0].catId === "sr:category:2516" && sr[0].hid === "sr:competitor:812372", "Sportradar day compacted with SportyBet-shaped ids: " + JSON.stringify(sr[0]));
const sel = (o, params, price) => ({ outcome: o, params, price, status: "SELECTION_ENABLED" });
const cbEv = (id, h, a, markets) => ({ id, home: { name: h }, away: { name: a }, status: "TRADING", cutoffTime: new Date(t1).toISOString(), markets, _comp: { key: "tennis-utr", name: "UTR Loughborough", category: { name: "UTR Men" } } });
const mk = {
  "tennis.total_games": { submarkets: { "period=match": { selections: [sel("over", "total=22.5", 1.9), sel("under", "total=22.5", 1.9)] } } },
  "tennis.game_handicap": { submarkets: { "period=match": { selections: [sel("home", "handicap=-3.5", 1.85), sel("away", "handicap=-3.5", 1.95)] } } } };
const fixtures = [
  cbEv(1001, "Phoenix Weir", "Ilias Hirani Worthington", mk),            /* same order as Sportradar */
  cbEv(1002, "Adam Brown", "John Smith", mk),                             /* Cloudbet home = Sportradar away */
  cbEv(1003, "Nobody Here", "Someone Else", mk),                          /* no Sportradar match */
  cbEv(1004, "One Itf", "Two Itf", mk)];                                  /* ITF: never */
const deps = { cbFixtures: async () => ({ events: fixtures, errors: [] }), srDay: async () => sr };
const _saved = [...VERIFIED_KEYS]; VERIFIED_KEYS.clear();
const s0 = await buildSupplement(deps, now);
ok(s0.n === 0 && s0.skipped.noLines === 2, "no verified Cloudbet keys: nothing is served (" + JSON.stringify(s0.skipped) + ")");
_saved.forEach((k) => VERIFIED_KEYS.add(k));
ok(VERIFIED_KEYS.has("tennis.total_games|tg") && VERIFIED_KEYS.has("tennis.game_handicap|gh"), "TN-CB-KEYS-V1: total games and game handicap are checked keys");
const sup = await buildSupplement(deps, now);
ok(sup.n === 2 && sup.skipped.noSportradar === 1 && sup.skipped.league === 1, "two matches served, unmatched and ITF left out: " + JSON.stringify(sup.skipped));
const a = sup.events.find((e) => e.id === "sr:match:77949394"), b = sup.events.find((e) => e.id === "sr:match:77949400");
ok(a && a.src === "cloudbet" && a.cbId === "1001" && a.tid === "sr:tournament:46681" && a.hid === "sr:competitor:812372" && a.h === "Weir, Phoenix", "served under the SportyBet id with SportyBet identity");
const line = (e, k) => e.L[e.M[k][0]];
ok(a && JSON.stringify(line(a, "tg").slice(0, 8)) === JSON.stringify(["tg", 22.5, "189", "total=22.5", "12", 1, "13", 1]), "total games -> SportyBet 189 total=22.5, outcomes 12/13: " + JSON.stringify(a && line(a, "tg")));
ok(a && JSON.stringify(line(a, "gh").slice(0, 8)) === JSON.stringify(["gh", -3.5, "187", "hcp=-3.5", "1714", 1, "1715", 1]), "game handicap -> SportyBet 187 hcp=-3.5, outcomes 1714/1715: " + JSON.stringify(a && line(a, "gh")));
ok(b && JSON.stringify(line(b, "gh").slice(0, 8)) === JSON.stringify(["gh", 3.5, "187", "hcp=3.5", "1714", 1, "1715", 1]), "swapped players: handicap from Sportradar's home side (+3.5), open flags only: " + JSON.stringify(b && line(b, "gh")));
const snap = { v: 2, at: now - 2 * 3600e3, pageAt: { 1: now - 2 * 3600e3 }, events: [{ id: "sr:match:77949394", t: t1, tid: "sr:tournament:46681", tn: "UTR Loughborough M01", L: [["tg", 21.5, "189", "total=21.5", "12", 1, "13", 1, 1, null]], M: { tg: [0, "main"] } }] };
ok(snapshotAgeMs(snap, now) > SB_FRESH_MS, "a 2-hour-old snapshot counts as old");
/* Design: Cloudbet's line first; SportyBet's copy gives only what Cloudbet does not list */
const old = servedSnapshot(snap, sup, now), fresh = servedSnapshot(Object.assign({}, snap, { at: now - 10 * 60e3, pageAt: { 1: now - 10 * 60e3 } }), sup, now), none = servedSnapshot(null, sup, now);
const same = (s) => s.events.filter((e) => e.id === "sr:match:77949394");
ok(old.n === 2 && same(old).length === 1 && same(old)[0].src === "cloudbet", "an old SportyBet copy: the match comes from Cloudbet, once");
ok(fresh.n === 2 && same(fresh).length === 1 && same(fresh)[0].src === "cloudbet" && line(same(fresh)[0], "tg")[1] === 22.5, "a match both list: Cloudbet's line, also beside a SportyBet copy of just now");
{ const s2 = JSON.parse(JSON.stringify(snap)); s2.events[0].L.push(["sh", -1.5, "188", "hcp=-1.5", "1714", 1, "1715", 1, 1, null]); s2.events[0].M.sh = [1, "main"];
  const at = (min) => servedSnapshot(Object.assign({}, s2, { at: now - min * 60e3, pageAt: { 1: now - min * 60e3 } }), sup, now), x = same(at(10))[0], y = same(at(100))[0], n = a.L.length;
  ok(x.src === "cloudbet" && x.L.length === n + 1 && line(x, "sh")[1] === -1.5 && line(x, "tg")[1] === 22.5 && line(x, "gh")[1] === -3.5, "a market only SportyBet lists is added while its copy is fresh, with its main line");
  ok(y.L.length === n && !y.M.sh && a.L.length === n && !a.M.sh, "an old copy adds nothing, and the stored list is not changed"); }
ok(none && none.n === 2, "no SportyBet copy at all: every Cloudbet match is served");
ok(srPair(sr, "Phoenix Weir", "Ilias Hirani Worthington", t1 + 5 * 3600e3) === null, "a start more than 3 hours apart is not paired");
/* TN-CB-KEYS-V1: the real Cloudbet answer of 21 Dec 2026 (UTR Loughborough, event 37763984, trimmed): period= repeats */
{
  const { mapEvent, pickMain } = await import("../worker/cloudbet-map.js");
  const fs = await import("fs");
  const real = JSON.parse(fs.readFileSync(new URL("./fixtures/cloudbet-tennis-20261221.json", import.meta.url)));
  const mm = pickMain(mapEvent(real).lines.filter((l) => l.verified));
  ok(mm.gh && mm.gh.line === -4.5 && mm.gh.s1.odds === 1.83 && mm.gh.s2.odds === 1.81, "real: full-match game handicap (period=default&...&set5) -> gh -4.5 1.83/1.81");
  ok(mm.tg && mm.tg.line === 19.5 && mm.tg.s1.odds === 1.75, "real: full-match total games -> tg 19.5");
  ok(mm.sh && mm.sh.line === -1.5, "real: set handicap -> sh -1.5");
  ok(mm.fh && mm.fh.line === -2.5 && mm.ft && mm.ft.line === 9.5, "real: 1st set game handicap -2.5 and total games 9.5 (period=set1&period=wo, set=1)");
  ok(!mm.mw && !mm.fw && !mm.ts, "real: deleted markets (winner, set winner, total sets) are never verified");
}
console.log("tennis cloudbet-fallback tests: " + pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
