/* Regression checks for the audit fixes on the worker, engine and pool tools (Issues 12, 54, 64, 65, 70).
   No network: every input is built here or read from tests/fixtures.   node tests/audit-fixes.test.mjs */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { finalOf } from "../worker/results.js";
import * as S from "../worker/sb-lines.js";
import * as P from "../tools/pool-fit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = createRequire(import.meta.url)("../engine/tn-engine.js");
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log("FAIL: " + name); } };

/* Issue 64: one rule for a final score (normal sets 6-0..6-4, 7-5, 7-6; only the deciding set may be longer) */
const fin = (c) => { const s = c.split(" ").map((x) => x.split("-").map(Number)), sa = s.filter((x) => x[0] > x[1]).length; return finalOf({ st: "Ended", g: s, ss: sa + ":" + (s.length - sa) }); };
for (const c of ["6-4 4-6 8-6", "6-4 4-6 1-0", "6-4 4-6 10-8", "6-3 4-6 6-4", "6-4 4-6 6-4 4-6 13-12"]) ok("final accepted: " + c, !!fin(c));
for (const c of ["6-0 6-0 10-8", "6-4 10-8", "6-4 6-4 4-6 8-6", "6-4 4-6 15-9", "6-0 6-0 8-6"]) ok("final refused: " + c, fin(c) === null);
ok("a match tiebreak decider counts as one game", fin("6-4 4-6 10-8") && fin("6-4 4-6 10-8").total === 21);

/* Issue 65: a quarter line is refused by the SportyBet parser; half and whole lines still map */
const mk = (spec) => { const L = spec.split("=")[1]; return { id: "189", specifier: spec, status: 0, outcomes: [{ id: "12", desc: "Over " + L, odds: "1.90", isActive: 1 }, { id: "13", desc: "Under " + L, odds: "1.90", isActive: 1 }] }; };
ok("quarter line total=22.25 is refused with a named issue", /quarter line/.test(String((S.mapMarket(mk("total=22.25")) || {}).issue)));
ok("total=22.5 still maps", (S.mapMarket(mk("total=22.5")) || {}).line === 22.5);
ok("total=22 still maps", (S.mapMarket(mk("total=22")) || {}).line === 22);

/* Issue 70: one outcome without a label gives an issue for that market only; the snapshot is still built */
const body = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "sb-list-186-187-189.json"), "utf8"));
const base = S.mergeSnapshotPage(null, body, 1, Date.now(), 100);
const b2 = JSON.parse(JSON.stringify(body)); let done = false;
for (const t of (Array.isArray(b2.data) ? b2.data : b2.data.tournaments)) for (const e of t.events || []) for (const m of e.markets || []) if (!done && String(m.id) === "189") { const o = (m.outcomes || []).find((x) => String(x.id) === "12"); if (o) { delete o.desc; done = true; } }
let snap = null, err = null; try { snap = S.mergeSnapshotPage(null, b2, 1, Date.now(), 100); } catch (e) { err = e; }
ok("an unlabelled outcome does not stop the snapshot", done && !err && snap && snap.n === base.n && snap.issues.length === base.issues.length + 1);

/* Issue 12: createEloPool uses the K settings it is given */
const m = { t: 1, a: "x", b: "y", winner: "a", surface: null, level: "main", slam: false, retired: false, walkover: false };
const step = (cfg) => { const pool = E.createEloPool(cfg); pool.update(Object.assign({}, m)); return pool.players.get("x").r - 1500; };
const d0 = step();
ok("Elo defaults unchanged (65.663195)", Math.abs(d0 - 65.663195) < 1e-6);
ok("Elo kNum is used", Math.abs(step({ kNum: 1000 }) - 4 * d0) < 1e-6);
ok("Elo kPow is used", Math.abs(step({ kPow: 0 }) - 125) < 1e-6);

/* Issue 54: ITF results never reach the pool ratings or Elo */
const D = 864e5, now = Date.UTC(2026, 11, 17);
const pr = (id, daysAgo, h, a, sets, itf) => ({ id: "sr:match:" + id, t: now - daysAgo * D, h, a, hid: 100 + id, aid: 200 + id, sets,
  lg: itf ? "ITF M15 Antalya" : "ATP Challenger Test, Country Men Singles", tourCat: itf ? "ITF" : "Challenger", gender: "men", ground: "Hardcourt outdoor" });
const tour = [], itf = []; let id = 10;
for (let k = 0; k < 6; k++) {
  tour.push(P.poolRowOf(pr(id++, 5 + k, "Strong, Sam", "Mid, Max", [[6, 2], [6, 3]])));
  tour.push(P.poolRowOf(pr(id++, 5 + k, "Mid, Max", "Weak, Will", [[6, 4], [7, 5]])));
  itf.push(P.poolRowOf(pr(id++, 5 + k, "Itfonly, Ivo", "Mid, Max", [[6, 0], [6, 0]], true)));
}
const A = P.fitPool(P.mergePool([], tour, now), now), B = P.fitPool(P.mergePool([], tour.concat(itf), now), now);
ok("ITF matches are not fitted", A.matches === B.matches);
ok("an ITF-only player gets no rating and no Elo", B.ratings["itfonly ivo"] === undefined && B.elo["itfonly ivo"] === undefined);
ok("tour ratings do not move when ITF rows are added", JSON.stringify(A.ratings["max mid"]) === JSON.stringify(B.ratings["max mid"]) && JSON.stringify(A.elo["max mid"]) === JSON.stringify(B.elo["max mid"]));

console.log(`audit-fix tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
