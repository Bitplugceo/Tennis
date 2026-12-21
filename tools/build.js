"use strict";
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, ".."), file = path.join(root, "index.html");
const B = "<!-- TN-V2-BEGIN: built by tools/build.js from engine/*.js -->", E = "<!-- TN-V2-END -->";
function block() {
  const eng = fs.readFileSync(path.join(root, "engine/tn-engine.js"), "utf8"), app = fs.readFileSync(path.join(root, "engine/tn-app-v2.js"), "utf8");
  for (const [n, t] of [["tn-engine.js", eng], ["tn-app-v2.js", app]]) if (/<\/script/i.test(t)) throw new Error(n + " contains </script");
  return B + "\n<script>\n" + eng + "\n</script>\n<script>\n" + app + "\n</script>\n" + E;
}
const html = fs.readFileSync(file, "utf8"), a = html.indexOf(B), b = html.indexOf(E);
if (a < 0 || b < a) { console.error("TN-V2 markers not found in index.html"); process.exit(1); }
const out = html.slice(0, a) + block() + html.slice(b + E.length);
if (process.argv.includes("--check")) { if (out !== html) { console.error("index.html is out of date: run node tools/build.js"); process.exit(1); } console.log("index.html is up to date"); }
else { fs.writeFileSync(file, out); console.log("index.html written (" + out.length + " bytes)"); }
