/* Tests for the Cloudbet tennis mapping and the worker routes. Run: node tests/worker.test.mjs
   Cloudbet events here follow the shape of the Feed API (markets -> submarkets -> selections with
   outcome / params / price / status) as used by the basketball worker. The tennis market KEYS are
   illustrative: the real keys must be confirmed with /tn-cb/keys after deploy. */
import { classify, mapEvent, orient, pickMain, matchFixture, nameScore, VERIFIED_KEYS } from "../worker/cloudbet-map.js";
let pass = 0, fail = 0; const failures = [];
const ok = (n, c, d) => { if (c) pass++; else { fail++; failures.push(n + (d ? " — " + d : "")); } };

const sel = (outcome, params, price, status) => ({ outcome, params, price, status: status || "SELECTION_ENABLED" });
const EV = {
  id: 9001, home: { name: "Sinner, Jannik" }, away: { name: "Alcaraz, Carlos" }, startTime: "2026-12-18T12:00:00Z", status: "TRADING",
  markets: {
    "tennis.winner": { submarkets: { "period=ft": { selections: [sel("home", "", 1.8), sel("away", "", 2.05)] } } },
    "tennis.game_handicap": { submarkets: { "period=ft": { selections: [sel("home", "handicap=-2.5", 1.9), sel("away", "handicap=-2.5", 1.9), sel("home", "handicap=-3.5", 2.2), sel("away", "handicap=-3.5", 1.66)] } } },
    "tennis.total_games": { submarkets: { "period=ft": { selections: [sel("over", "total=22.5", 1.87), sel("under", "total=22.5", 1.93)] } } },
    "tennis.team_total_games": { submarkets: { "period=ft": { selections: [sel("over", "team=home&total=12.5", 1.8), sel("under", "team=home&total=12.5", 2.0), sel("over", "team=away&total=10.5", 1.95), sel("under", "team=away&total=10.5", 1.85)] } } },
    "tennis.set_handicap": { submarkets: { "period=ft": { selections: [sel("home", "handicap=-1.5", 2.6), sel("away", "handicap=-1.5", 1.48)] } } },
    "tennis.total_sets": { submarkets: { "period=ft": { selections: [sel("over", "total=2.5", 2.3), sel("under", "total=2.5", 1.6)] } } },
    "tennis.1st_set_winner": { submarkets: { "period=ft": { selections: [sel("home", "", 1.75), sel("away", "", 2.1)] } } },
    "tennis.1st_set_total_games": { submarkets: { "period=ft": { selections: [sel("over", "total=9.5", 1.85), sel("under", "total=9.5", 1.95)] } } },
    "tennis.1st_set_game_handicap": { submarkets: { "period=ft": { selections: [sel("home", "handicap=-1.5", 1.95), sel("away", "handicap=-1.5", 1.85)] } } },
    "tennis.set_winner": { submarkets: { "setnr=2": { selections: [sel("home", "", 1.7), sel("away", "", 2.1)] } } },
    "tennis.exact_score": { submarkets: { "period=ft": { selections: [sel("2:0", "", 3.4)] } } },
    "tennis.total_games_suspended": { submarkets: { "period=ft": { selections: [sel("over", "total=30.5", 0, "SELECTION_DISABLED"), sel("under", "total=30.5", 0, "SELECTION_DISABLED")] } } },
  },
};

/* classification */
ok("winner -> mw", classify("tennis.winner", "period=ft", { outcome: "home" }) === "mw");
ok("1st set winner -> fw", classify("tennis.1st_set_winner", "", { outcome: "home" }) === "fw");
ok("set winner for set 2 -> ignored", classify("tennis.set_winner", "setnr=2", { outcome: "home" }) === null);
ok("set winner for set 1 -> fw", classify("tennis.set_winner", "setnr=1", { outcome: "home" }) === "fw");
ok("set winner without set number -> ignored (not the match)", classify("tennis.set_winner", "", { outcome: "home" }) === null);
ok("game handicap -> gh", classify("tennis.game_handicap", "period=ft", { params: "handicap=-2.5" }) === "gh");
ok("set handicap -> sh (not gh)", classify("tennis.set_handicap", "period=ft", { params: "handicap=-1.5" }) === "sh");
ok("1st set game handicap -> fh (not gh)", classify("tennis.1st_set_game_handicap", "", { params: "handicap=-1.5" }) === "fh");
ok("total games -> tg", classify("tennis.total_games", "period=ft", { params: "total=22.5" }) === "tg");
ok("1st set total games -> ft (not tg)", classify("tennis.1st_set_total_games", "", { params: "total=9.5" }) === "ft");
ok("team total home -> pa, away -> pb", classify("tennis.team_total_games", "", { params: "team=home&total=12.5" }) === "pa" && classify("tennis.team_total_games", "", { params: "team=away&total=10.5" }) === "pb");
ok("total sets -> ts", classify("tennis.total_sets", "", { params: "total=2.5" }) === "ts");
ok("period=set1 total games -> ft", classify("tennis.total_games", "period=set1", { params: "total=9.5" }) === "ft");
ok("period=set2 -> ignored", classify("tennis.total_games", "period=set2", { params: "total=9.5" }) === null);
ok("non-tennis key ignored", classify("basketball.totals", "", { params: "total=200.5" }) === null);

/* mapping */
const m = mapEvent(EV); const main = pickMain(m.lines);
["mw", "tg", "gh", "pa", "pb", "sh", "ts", "fw", "ft", "fh"].forEach((k) => ok("mapped market present: " + k, !!main[k]));
ok("gh main line = first listed (-2.5)", main.gh.line === -2.5 && main.gh.s1.odds === 1.9);
ok("pa line 12.5 over 1.8", main.pa.line === 12.5 && main.pa.s1.odds === 1.8 && main.pa.s2.odds === 2.0);
ok("unclassified keys reported, not guessed", !!m.unclassified["tennis.exact_score"] && !m.lines.some((l) => l.cbKey === "tennis.exact_score"));
ok("set-2 winner not mapped", !m.lines.some((l) => l.cbKey === "tennis.set_winner"));
const susp = m.lines.find((l) => l.cbKey === "tennis.total_games_suspended");
ok("suspended line kept without prices", susp && susp.suspended && susp.s1.odds === null && susp.s2.odds === null);
ok("a line is verified only when its key|market pair was checked live (TN-CB-KEYS-V1)", m.lines.every((l) => l.verified === VERIFIED_KEYS.has(l.cbKey + "|" + l.tnKey)));

/* orientation when Cloudbet home is the app's Player B */
const sw = pickMain(orient(m.lines, true));
ok("swap: winner prices swap", sw.mw.s1.odds === 2.05 && sw.mw.s2.odds === 1.8);
ok("swap: game handicap line negated (A gets +2.5)", sw.gh.line === 2.5 && sw.gh.s1.odds === 1.9);
ok("swap: set handicap negated", sw.sh.line === 1.5 && sw.sh.s1.odds === 1.48);
ok("swap: player totals exchange (A = Cloudbet away 10.5)", sw.pa.line === 10.5 && sw.pb.line === 12.5);
ok("swap: totals unchanged", sw.tg.line === 22.5 && sw.tg.s1.odds === 1.87);
ok("no swap leaves lines alone", pickMain(orient(m.lines, false)).gh.line === -2.5);

/* name / fixture matching */
ok("name formats match", nameScore("Sinner, Jannik", "Jannik Sinner") === 1);
ok("accents ignored", nameScore("Cerúndolo, Francisco", "Francisco Cerundolo") === 1);
ok("different players do not match", nameScore("Sinner, Jannik", "Zverev, Alexander") === 0);
const start = Date.parse("2026-12-18T12:00:00Z");
const fm = matchFixture([EV], "Jannik Sinner", "Carlos Alcaraz", start); ok("fixture match straight", fm && !fm.swapped);
const fx = matchFixture([EV], "Carlos Alcaraz", "Jannik Sinner", start); ok("fixture match crossed -> swapped", fx && fx.swapped);
ok("fixture far in time rejected", matchFixture([EV], "Jannik Sinner", "Carlos Alcaraz", start + 9 * 3600e3) === null);
ok("doubles never matched", matchFixture([{ home: { name: "A / B" }, away: { name: "C / D" }, startTime: EV.startTime }], "A / B", "C / D", start) === null);

/* worker routes end to end with a mocked Cloudbet and edge cache */
const store = new Map();
globalThis.caches = { default: { match: async (r) => store.get(r.url) ? store.get(r.url).clone() : undefined, put: async (r, res) => { store.set(r.url, res); } } };
let calls = 0;
globalThis.fetch = async (u, opt) => {
  calls++;
  if (!opt || !opt.headers || opt.headers["X-API-Key"] !== "TESTKEY") return new Response("unauthorized", { status: 401 });
  const url = new URL(u);
  if (url.pathname.endsWith("/fixtures")) return new Response(JSON.stringify({ competitions: [{ key: "tennis-atp-test", name: "ATP Test", events: [{ id: 9001, home: EV.home, away: EV.away, startTime: EV.startTime, status: "TRADING" }] }] }), { status: 200 });
  if (url.pathname.endsWith("/events/9001")) return new Response(JSON.stringify(EV), { status: 200 });
  return new Response("{}", { status: 404 });
};
const W = (await import("../worker/tennis-worker.js")).default;
const call = async (path, env) => { const r = await W.fetch(new Request("https://w.test" + path), env || { CLOUDBET_API_KEY: "TESTKEY" }); return { status: r.status, body: await r.json() }; };
let r = await call("/health"); ok("health reports key configured", r.body.ok && r.body.cloudbetKey === true);
r = await call("/tn-cb/match?home=" + encodeURIComponent("Alcaraz, Carlos") + "&away=" + encodeURIComponent("Sinner, Jannik") + "&start=" + start);
ok("match route finds event", r.status === 200 && r.body.found && r.body.cloudbetId === "9001", JSON.stringify(r.body).slice(0, 200));
ok("match route orients to app's Player A", r.body.swapped === true && r.body.main.gh.line === 2.5 && !/"(odds|price|rawOdds)"/.test(JSON.stringify(r.body)));
ok("match route carries quote time", Number.isFinite(r.body.quoteFetchedAt));
const before = calls; await call("/tn-cb/match?home=Alcaraz&away=Sinner&start=" + start); ok("second call served from cache", calls === before);
r = await call("/tn-cb/match?home=Nobody&away=Else&start=" + start); ok("unknown players -> found:false, no guess", r.body.ok && r.body.found === false);
const real = globalThis.fetch, days = []; globalThis.fetch = async (u, o) => { const d = new URL(u).searchParams.get("date"); if (d) days.push(d); return real(u, o); };
await call("/tn-cb/match?home=Nobody&away=Else"); ok("without a start time today is searched, not 1970", days.length > 0 && days.every((d) => Math.abs(Date.parse(d) - Date.now()) < 3 * 864e5), days.join());
r = await call("/tn-cb/keys?date=abc"); ok("a wrong date is said", r.status === 400 && r.body.error === "bad_date");
globalThis.fetch = async () => new Response("down", { status: 500 }); r = await call("/tn-cb/keys?date=2026-11-05"); ok("no answer from Cloudbet is no empty day", r.body.ok === false && r.body.errors.length > 0, JSON.stringify(r.body).slice(0, 200)); globalThis.fetch = real;
r = await call("/tn-cb/match?home=a&away=b", {}); ok("missing key -> 503 missing_cloudbet_key", r.status === 503 && r.body.error === "missing_cloudbet_key");
r = await call("/tn-cb/event?id=9001&home=Zverev&away=Medvedev"); ok("event route refuses mismatched names", r.status === 409);
r = await call("/tn-cb/keys?date=2026-12-18"); ok("keys diagnostic lists classified and unclassified keys", r.body.ok && r.body.keys["tennis.game_handicap"] && r.body.keys["tennis.exact_score"]);
r = await call("/nope"); ok("unknown route 404", r.status === 404);
/* audit 3, Issue 6: an HTTP error from Cloudbet serves the copy of the last 30 minutes, as a network failure does */
const age = async (ms) => { for (const [k, res] of [...store.entries()]) { const body = await res.clone().text(); store.set(k, new Response(body, { headers: { "Content-Type": "application/json", "X-At": String(Date.now() - ms) } })); } };
const realFetch = globalThis.fetch; globalThis.fetch = async () => new Response("busy", { status: 503 });
await age(10 * 60e3); r = await call("/tn-cb/match?home=Alcaraz&away=Sinner&start=" + start);
ok("HTTP 503: the 10-minute-old copy is served", r.status === 200 && r.body.found === true, JSON.stringify(r.body).slice(0, 160));
await age(40 * 60e3); r = await call("/tn-cb/match?home=Alcaraz&away=Sinner&start=" + start);
ok("HTTP 503: a 40-minute-old copy is not served", !(r.body && r.body.found === true), JSON.stringify(r.body).slice(0, 160));
globalThis.fetch = realFetch;

console.log(`worker tests: ${pass} passed, ${fail} failed`);
if (fail) { failures.forEach((f) => console.log("  FAIL " + f)); process.exitCode = 1; }
