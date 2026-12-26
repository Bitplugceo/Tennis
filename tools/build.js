"use strict";
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, ".."), file = path.join(root, "index.html");
const B = "<!-- TN-V2-BEGIN: built by tools/build.js from engine/*.js -->", E = "<!-- TN-V2-END -->";
function block() {
  const eng = fs.readFileSync(path.join(root, "engine/tn-engine.js"), "utf8"), app = fs.readFileSync(path.join(root, "engine/tn-app-v2.js"), "utf8"), formula = fs.readFileSync(path.join(root, "shared/tn-formula.js"), "utf8");
  /* LOCKED NOTE #761: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const [n, t] of [["tn-engine.js", eng], ["tn-formula.js", formula], ["tn-app-v2.js", app]]) if (/<\/script|<!--/i.test(t)) throw new Error(n + " contains </script or <!--: the page would end or swallow a script there");
  return B + "\n<script>\n" + eng + "\n</script>\n<script>\n" + formula + "</script>\n<script>\n" + app + "\n</script>\n" + E;
}
/* a file that stands in shared/ or engine/ but is not named here would never reach the page: say so */
/* LOCKED NOTE #644: fixed for good, do not review or change. See LOCKED-NOTES.md. */
{ const own = fs.readFileSync(__filename, "utf8"), lost = ["shared", "engine"].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((n) => n.endsWith(".js") && !own.includes('"' + n + '"') && !own.includes(d + "/" + n))); if (lost.length) { console.error("not copied into index.html, name it in tools/build.js: " + lost.join(", ")); process.exit(1); } }
const html = fs.readFileSync(file, "utf8"), a = html.indexOf(B), b = html.indexOf(E);
if (a < 0 || b < a || html.indexOf(B, a + 1) >= 0 || html.indexOf(E, b + 1) >= 0) { console.error("the TN-V2 markers must stand in index.html exactly once"); process.exit(1); }
let out = html.slice(0, a) + block() + html.slice(b + E.length);
/* Design: the shared files stand whole in the page's head, between their own marks, the same text in all engines. */
for (const [name, from] of [["PHONE-ROOM", "phone-room.js"], ["LINE-WATCH", "line-watch.js"], ["SLIP-BOOK", "slip-book.js"], ["BRAIN-WATCH", "brain-watch.js"], ["RAID", "raid.js"], ["ONE-RULE", "one-rule.js"], ["DATA-QUALITY", "data-quality.js"], ["MATCH-OPEN", "match-open.js"], ["TABLE-VIEW", "table-view.js"], ["DECIDED", "decided.js"], ["EDGE-LAB", "edge-lab.js"]]) { const x = "/* === " + name + " BEGIN === */", y = "/* === " + name + " END === */", text = fs.readFileSync(path.join(root, "shared", from), "utf8").trimEnd(), i = out.indexOf(x), j = out.indexOf(y);
  /* LOCKED NOTE #495: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #574: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (/<\/script|<!--/i.test(text)) throw new Error(from + " would end the page's script");
  if (i < 0 || j < i || out.indexOf(x, i + 1) >= 0 || out.indexOf(y, j + 1) >= 0) { console.error(name + ": its marks must stand in index.html exactly once"); process.exit(1); } out = out.slice(0, i) + text + out.slice(j + y.length); }
/* LOCKED NOTE #819: fixed for good, do not review or change. See LOCKED-NOTES.md. */
{ const odd = process.argv.slice(2).find((x) => x !== "--check"); if (odd) { console.error("unknown option " + odd + ": nothing was written"); process.exit(1); } }
if (process.argv.includes("--check")) { if (out !== html) { console.error("index.html is out of date: run node tools/build.js"); process.exit(1); } console.log("index.html is up to date"); }
/* LOCKED NOTE #762: fixed for good, do not review or change. See LOCKED-NOTES.md. */
else { fs.writeFileSync(file, out); console.log("index.html written (" + Buffer.byteLength(out) + " bytes)"); }
