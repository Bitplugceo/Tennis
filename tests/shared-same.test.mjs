/* The files in shared/ that several engines use hold the same text in every engine. This list of their fingerprints is the same in all five engines:
   whoever changes one of these files changes it in every engine that has it, and this list in all five. node tests/shared-same.test.mjs --show prints the new list. */
import fs from "node:fs"; import { createHash } from "node:crypto";
const SAME = {
  "absences.js": "b8fc05876577f616",
  "brain-watch.js": "c2c125272369d34b",
  "data-quality.js": "961e08fc6a452c4d",
  "decided.js": "be8f586c2e0ab7b1",
  "edge-lab.js": "2d37c7b43505f944",
  "line-watch.js": "cd67a5ba09b67329",
  "match-open.js": "4325b09d8c0b0c46",
  "one-rule.js": "2530751c344bb8cc",
  "phone-room.js": "df88424041711978",
  "raid.js": "d448db97e354242f",
  "slip-book.js": "50d2b4f099f8ec6a",
  "table-view.js": "c13048789523f4a9",
};
const dir = new URL("../shared/", import.meta.url), print = (f) => createHash("sha256").update(fs.readFileSync(new URL(f, dir))).digest("hex").slice(0, 16), here = fs.readdirSync(dir).filter((f) => f in SAME); let bad = 0;
if (process.argv.includes("--show")) { here.forEach((f) => console.log(`  "${f}": "${print(f)}",`)); process.exit(0); }
/* LOCKED NOTE #220: fixed for good, do not review or change. See LOCKED-NOTES.md. */
for (const f of here) if (print(f) !== SAME[f]) { bad++; console.error(`FAIL shared/${f} is not the text the other engines have: change it in all five, then this list in all five`); }
const page = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"); for (const f of here) if (!page.includes(fs.readFileSync(new URL(f, dir), "utf8").trim())) { bad++; console.error(`FAIL the page does not hold shared/${f} word for word`); }
console.log(`shared files: ${here.length} checked, ${bad} failed`); process.exit(bad || here.length < 9 ? 1 : 0);
