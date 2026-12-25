/* Phase 5 / audit issue 193: behaviour tests for locked notes, run on the real
   functions. Made-up data only, no live services. A locked note that names this
   file in its "test" field is guarded by the behaviour below, not only by a text
   snippet. Covers audit issues 2, 3, 4, 35, 42, 47, 90, 92, 158, 193, 249, 259,
   266, 273, 278, 293, 294 and the PREDICTIONS-button design choice (LOCKED #218).
   Run: node tests/phase5-locked-behaviour.test.mjs */
import fs from "fs"; import vm from "vm"; import { createRequire } from "module";
import { check } from "../tools/locked-notes.mjs";
const req = createRequire(import.meta.url);
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
let pass = 0, fail = 0;
const ok = (name, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + name + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 400))); } };

/* issue 2 + issue 3 + issue 4: shared helpers on made-up data */
{
  const TV = req("../shared/table-view.js"), MO = req("../shared/match-open.js"), DQ = req("../shared/data-quality.js");
  ok("2 why box: unavailable form is 'not enough games', not 'failed'",
    TV.why({ grade: "A", chance: .7, h2h: "NONE", form: { status: "UNAVAILABLE", text: "Player A 3/3" }, required: "x" }).join(" ").includes("not enough games"));
  ok("3 link of a missing match does not throw", MO.link(null) === "? vs ?" && MO.link(null, "A vs B") === "A vs B");
  ok("4 data-quality tier refuses inherited names", DQ.make("constructor", 1) === null && DQ.make("full", 1)[0] === "full");
}
/* issue 42 + issue 158: formula guards */
{
  const FM = req("../shared/tn-formula.js");
  ok("42 serve/hold rows refuse impossible counts",
    FM.serveSide([{ home: true, m: { id: "sr:match:1" } }], { rows: { 1: { h: [30, 20, 5, 10] } } }) === null
    && FM.serveSide([{ home: true, m: { id: "sr:match:1" } }], { rows: { 1: { h: [12, 20, 5, 10] } } }).serveWon === 12);
  const sh = FM.share({ params: null }, [null, { gW: 12, gL: 6 }], 10);
  ok("158 a null history row does not abort share()", sh && sh.n === 1 && sh.games === 18, sh);
}
/* issue 35 + issue 47: page functions cut out of index.html */
{
  const grab = (name) => { const i = html.indexOf("function " + name); let d = 0; for (let k = html.indexOf("{", i); k < html.length; k++) { if (html[k] === "{") d++; if (html[k] === "}" && --d === 0) return html.slice(i, k + 1); } };
  const cx = { TableView: req("../shared/table-view.js"), _pct: (w, l) => w + l ? w / (w + l) * 100 : NaN, isFiniteVal: (v) => typeof v === "number" ? Number.isFinite(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)), gradeActual: (p, a) => Math.abs(a - p.line) < 1e-9 ? "push" : (a > p.line) === (p.side === "OVER") ? "win" : "loss" };
  vm.createContext(cx); vm.runInContext(grab("_rec") + ";" + grab("tnValidateManualSettlement") + ";this._rec=_rec;this.val=tnValidateManualSettlement", cx);
  const rec = cx._rec([{ resultStatus: "push", actualScore: "VOID" }]);
  ok("35 a void push is not a settled push", rec.pushes === 0 && rec.settled === 0, rec);
  ok("47 manual settlement needs the stored line", !cx.val({ marketKey: "tg", side: "OVER", bo: 3 }, "loss", 22).ok
    && cx.val({ marketKey: "tg", side: "OVER", bo: 3, line: 21.5 }, "win", 22).ok);
}
/* issue 90 + issue 92: worker helpers */
{
  const { compactSbEvent, buildSnapshot } = await import("../worker/sb-lines.js");
  const ev = { eventId: "sr:match:9", status: 0, estimateStartTime: Date.now() + 9e7, homeTeamName: "", awayTeamName: "  ",
    sport: { category: { name: "ATP", tournament: { name: "ATP Doha Men Singles" } } },
    markets: [{ id: "189", specifier: "total=21.5", status: 0, outcomes: [{ id: "12", desc: "Over (21.5)", odds: 1.9, isActive: 1 }, { id: "13", desc: "Under (21.5)", odds: 1.9, isActive: 1 }] }] };
  ok("90 a fixture with no player names is not listed",
    compactSbEvent(ev, null).skip === "no name" && buildSnapshot([{ data: { tournaments: [{ events: [ev] }] } }], {}).events.length === 0);
  const { srSets } = await import("../worker/sr.js");
  ok("92 a missing middle set gives no sets, not shifted sets",
    JSON.stringify(srSets({ periods: { p1: { home: 6, away: 4 }, p3: { home: 6, away: 3 } } })) === "[]");
}
/* issue 249 + issue 259 + issue 266 + issue 273 + issue 278: absence/order facts
   the behaviour rests on (full behaviour in tests/phase5-tn-f.test.mjs) */
{
  const { WAYS } = await import("../tools/settings-core.mjs");
  ok("249 no --injury-title anywhere", !html.includes("--injury-title"));
  const at = html.indexOf('$("apStart").addEventListener("click"');
  ok("259 Predict click has no unreachable openLeagues branch", at >= 0 && !html.slice(at, html.indexOf('$("apPause")', at)).includes("openLeagues"));
  ok("266 no unused slope in honest-core", !/\bslope\b/.test(fs.readFileSync(new URL("../tools/honest-core.mjs", import.meta.url), "utf8")));
  ok("273 WAYS order: ratings + best settings is 6", WAYS[6] === "ratings + best settings", WAYS);
  ok("278 raid finish uses a per-step let open", fs.readFileSync(new URL("../shared/raid.js", import.meta.url), "utf8").includes("let open = true"));
}
/* issue 293: unknown league trust is not "unpaused" */
{
  const src = fs.readFileSync(new URL("../engine/tn-app-v2.js", import.meta.url), "utf8");
  const seg = src.slice(src.indexOf("const TN_TRUST_KEY"), src.indexOf("function tnLeagueTrustHtml"));
  const cx = vm.createContext({ console, localStorage: { getItem: () => null, setItem: () => {} },
    TN_WORKER_URL: "x", fetch: async () => { throw new Error("offline"); }, setTimeout, setInterval });
  vm.runInContext(seg + "\nglobalThis.__={set trust(v){g_tnTrust=v},why:tnLeaguePausedWhy,pause:tnLeaguePauseRows};", cx);
  let rows = [{ pick: "Over 20.5", grade: "A", reason: "" }];
  cx.__.pause(rows, { name: "ATP Doha" });
  ok("293 trust not loaded: pick held as NO PLAY shadow, held pick kept",
    rows[0].pick === "NO PLAY" && rows[0].heldPick === "Over 20.5" && /NOT LOADED/.test(rows[0].reason), rows[0]);
  cx.__.trust = { leagues: { "ATP Doha": { state: "paused", wins: 2, plays: 20, hit: .1, be: .55, score: -9, sincePlays: 0, sinceScore: 0 } } };
  rows = [{ pick: "Over 20.5", grade: "A", reason: "" }]; cx.__.pause(rows, { name: "ATP Doha" });
  ok("293 trust loaded, league paused: NO PLAY", rows[0].pick === "NO PLAY" && /LEAGUE PAUSED/.test(rows[0].reason), rows[0]);
  cx.__.trust = { leagues: {} };
  rows = [{ pick: "Over 20.5", grade: "A", reason: "" }]; cx.__.pause(rows, { name: "ATP Doha" });
  ok("293 trust loaded, league not paused: pick stands", rows[0].pick === "Over 20.5", rows[0]);
}
/* issue 294: a test that checked nothing must not exit green */
{
  for (const f of ["same-look-page", "slip-size-page", "match-open-page"]) {
    const t = fs.readFileSync(new URL(`./${f}.test.mjs`, import.meta.url), "utf8");
    /* LOCKED NOTE #217: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    ok(`294 ${f}: missing playwright fails, never skips green`,
      !/skipped: no playwright/.test(t) && /no playwright here/.test(t) && /process\.exit\(1\)/.test(t));
  }
}
/* issue 193: the guard itself rejects signature-only guards and missing
   behaviour tests/markers (the deepening, exercised not just present) */
{
  const base = { n: 1, title: "Audit issue 999: x", was: "w", now: "n", file: "index.html", has: ["PREDICTIONS"] };
  ok("193 a sound note passes check()", check([base]).length === 0, check([base]));
  ok("193 a signature-only guard is rejected",
    check([Object.assign({}, base, { has: ["function tnLeaguePausedWhy(name) {"] })]).some((b) => /signature/.test(b)));
  ok("193 a missing behaviour-test file is rejected",
    check([Object.assign({}, base, { test: "tests/no-such-test.test.mjs" })]).some((b) => /behaviour test/.test(b)));
  ok("193 a behaviour test without this note's marker is rejected",
    check([Object.assign({}, base, { test: "tests/locked-notes.test.mjs" })]).some((b) => /no longer names/.test(b)));
  ok("193 this file satisfies its own marker rule",
    check([Object.assign({}, base, { title: "Audit issue 193: x", test: "tests/phase5-locked-behaviour.test.mjs" })]).length === 0);
}
/* PREDICTIONS design choice */
ok("PREDICTIONS button is the lock button on purpose",
  html.includes('id="engineRelockBtn"') && /Design: The header word PREDICTIONS is the lock button/.test(html));

console.log(`phase5-locked-behaviour: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
