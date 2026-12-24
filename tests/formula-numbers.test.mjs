/* The numbers of the formula, each against a value worked out by hand: a changed sign, limit or share turns this test red. */
import { createRequire } from "module"; const require = createRequire(import.meta.url), F = require("../shared/tn-formula.js");
import { settleRetiredRow, catStats } from "../worker/results.js"; import { tuneEdge } from "../worker/edge-learn.js";
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + " " + JSON.stringify(x)); } }, near = (a, b) => Math.abs(a - b) < 1e-9;
/* two rated players: strength, extra for the ground, spread of the day */
const pl = (m, s, n) => ({ m, v: 0.02, at: 1e9, n, c: 0.1, cv: 0.01, s: [s, 0, 0, 0], sv: [0.001, 0, 0, 0], sat: [1e9, 1e9, 1e9, 1e9] });
const men = F.meet(pl(0.5, 0.07, 9), pl(0.2, 0.03, 9), 1, 0, 1e9), women = F.meet(pl(0.5, 0.07, 9), pl(0.2, 0.03, 9), 1, 0, 1e9, null, true);
ok("gap: 0.5 + 0.07 - 0.2 - 0.03", near(men.x, 0.34), men.x); ok("level: 1 + 0.1 + 0.1", near(men.c, 1.2), men.c); ok("a day of men and of women", men.day === 0.078 && women.day === 0.144, [men.day, women.day]);
/* a rating needs 7 matches of both */
const now = 1.8e12, list = (n) => F.packPlayer(Object.assign(pl(0.3, 0, n), { at: now / 1000 })), X = (a, b) => ({ now, form: { id: F.RATING_ID, at: now - 1000, base: { "1|3": 1 }, A: list(a), B: list(b) } }), has = (a, b) => F.rated(X(a, b), { cat: "ATP", gender: "men" }) !== null;
ok("7 and 7 are enough, 6 of either are not", has(7, 7) && !has(6, 7) && !has(7, 6), [has(7, 7), has(6, 7), has(7, 6)]);
/* meetings: two of them, k = 8 */
const m = (gW, gL, days) => ({ gW, gL, t: now - days * 864e5 }), same = { A: [m(60, 60, 1)], B: [m(60, 60, 1)] }, h = F.strength({ histFull: same, h2h: [m(12, 6, 9), m(12, 6, 9)] }, 10, { c: 1.2 });
ok("meetings: 2 x ln(12.5 / 6.5) / (2 + 8)", near(h.h2hTerm, 2 * Math.log(12.5 / 6.5) / 10), h.h2hTerm);
/* a match of 90 days ago counts half: A won 12:0 today and lost 0:12 then, so 12 + 24 of 12 + 6 + 48 games */
const r = F.candidates({ now, histFull: { A: [m(12, 0, 0), m(0, 12, 90)], B: [m(60, 60, 0)] } }, { c: 1.2 }, { mix: [{ fmt: "bo3-tb7", w: 1 }] }, null).r10;
ok("90 days ago counts half: (12 + 24) / (12 + 6 + 48)", near(r.st.a.s, 36 / 66), r.st.a.s);
/* the honest chance: trust 0.5 of (logit of 0.6 less the lean 0.1) */
const L = Math.log(0.6 / 0.4), y = F.honest({ state: "LIVE", id: "H1/x", par: { trust: { "*": 0.5 }, lean: { tg: 0.1 } } }, "x", "tg", "ATP", 0.6, 0.6); ok("honest chance", near(y, 1 / (1 + Math.exp(-0.5 * (L - 0.1)))), y);
/* retired after 6:4: sets can still end 2:0 or 1:2, so only a line outside -1 to 2 is decided */
const sh = (side, line, g = [[6, 4]]) => settleRetiredRow({ marketKey: "sh", side, line, bo: 3 }, { g }).status; ok("retired after 4:6: 2:0 is out of reach", sh("A", -1.5, [[4, 6]]) === "loss", sh("A", -1.5, [[4, 6]])); ok("retired after one set", sh("A", 1.5) === "win" && sh("B", 1.5) === "loss" && sh("A", -1.5) === "void" && sh("A", 0.5) === "void", [sh("A", 1.5), sh("B", 1.5), sh("A", -1.5), sh("A", 0.5)]);
/* the averages are of best-of-three matches only */
const row = (id, g) => ({ id, st: "Ended", cat: "ATP", tn: "Rome", h: "A " + id, a: "B " + id, t: 1, g, ss: [g.filter((x) => x[0] > x[1]).length, g.filter((x) => x[1] > x[0]).length].join(":") }), c = catStats([row("1", [[6, 4], [6, 4]]), row("2", [[6, 4], [4, 6], [6, 4]]), row("3", [[6, 4], [6, 4], [4, 6], [6, 4]])], 1).ATP;
ok("a match over five sets is not in the average", c && c.n === 2 && c.avgTotal === 25, c);
/* the older 70% choose: the games with a small edge win at first and lose from number 100 on, which only 70% of 200 games can see */
const rows = Array.from({ length: 200 }, (_, i) => ({ t: i, play: true, diff: i % 2 ? 0.04 : 0.08, win: i % 2 ? i < 60 : i % 4 === 0 })), st = tuneEdge(rows, null, 1).state; ok("chosen on the older 70%", st.status === "raised" && st.v > 0.04, st);
console.log(`formula numbers: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
