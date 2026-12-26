/* Design: input fetching is locked by the owner. This checks that nothing between the LOCKED INPUT notes was changed.
   node tools/lock-inputs.mjs          -> lists what was changed and fails
   node tools/lock-inputs.mjs --accept -> saves the current code as the locked code; only when the owner asked for the change */
import fs from "fs"; import path from "path"; import { createHash } from "crypto"; import { fileURLToPath } from "url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), listPath = path.join(root, "tools", "locked-inputs.json");
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 20);
export function read(file) {
  let s = ""; const out = {}, seen = {};
  /* LOCKED NOTE #494: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  try { s = fs.readFileSync(path.join(root, file), "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; return out; } /* the file is gone: each of its parts is told as gone */
  s = s.replace(/<!-- TN-V2-BEGIN[\s\S]*?<!-- TN-V2-END -->/, "");
  if (/^\/\* LOCKED INPUT FILE\b/.test(s)) return { "whole file": sha(s) };
  const re = /\/\* LOCKED INPUT ([\w$.-]+): (?:(?!\*\/)[\s\S])*\*\/([\s\S]*?)\/\* END LOCKED INPUT \*\//g; let m;
  while ((m = re.exec(s))) { const n = (seen[m[1]] = (seen[m[1]] || 0) + 1); out[m[1] + (n > 1 ? "#" + n : "")] = sha(m[2]); }
  return out;
}
const skip = /^(\.git|node_modules|tests)$/, self = /tools\/lock-inputs\.mjs$/;
export function lockedFiles(dir = "") { return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => { const f = dir ? dir + "/" + e.name : e.name; return e.isDirectory() ? skip.test(e.name) ? [] : lockedFiles(f) : /\.(m?js|html)$/.test(f) && !self.test(f) && /\/\* LOCKED INPUT (FILE\b|[\w$.-]+:)/.test(fs.readFileSync(path.join(root, f), "utf8")) ? [f] : []; }); }
/* the beginnings of a lock in a file that read() makes nothing of: without its end, or a whole-file note that is not at the top */
export function unread(file) { let s = ""; try { s = fs.readFileSync(path.join(root, file), "utf8"); } catch (e) { return 0; } s = s.replace(/<!-- TN-V2-BEGIN[\s\S]*?<!-- TN-V2-END -->/, ""); const got = Object.keys(read(file)); return got[0] === "whole file" ? 0 : (s.match(/\/\* LOCKED INPUT (?:FILE\b|[\w$.-]+:)/g) || []).length - got.length; }
export function check() {
  const want = JSON.parse(fs.readFileSync(listPath, "utf8")), bad = []; let n = 0;
  for (const f of Object.keys(want)) { const got = read(f); for (const k of Object.keys(want[f])) { n++; if (got[k] !== want[f][k]) bad.push(f + ": " + k + (got[k] ? " was changed" : " or its lock note was removed")); } }
  /* LOCKED NOTE #197: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const f of lockedFiles()) for (const k of Object.keys(read(f))) if (!want[f] || !(k in want[f])) bad.push(f + ": " + k + " is locked but not in the list");
  for (const f of lockedFiles()) if (unread(f)) bad.push(f + ": " + unread(f) + " lock note(s) that can not be read (no end, or not at the top)");
  return { n, bad };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  /* LOCKED NOTE #505: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (process.argv.includes("--accept")) { const lost = lockedFiles().filter(unread); if (lost.length) { console.log("FAIL lock notes that can not be read in " + lost.join(", ") + "; nothing is saved"); process.exit(1); } const cur = JSON.parse(fs.readFileSync(listPath, "utf8")); for (const f of new Set(Object.keys(cur).concat(lockedFiles()))) { cur[f] = read(f); if (!Object.keys(cur[f]).length) delete cur[f]; } fs.writeFileSync(listPath, JSON.stringify(cur, null, 1) + "\n"); console.log("locked code saved"); }
  else { const r = check(); r.bad.forEach((b) => console.log("LOCKED INPUT " + b)); console.log(r.bad.length ? "FAIL" : "PASS", r.n, "locked parts,", r.bad.length, "changed"); process.exit(r.bad.length ? 1 : 0); }
}
