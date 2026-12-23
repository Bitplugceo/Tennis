/* Design: The ratings of the day for the app. All stored matches are followed in order of time, and every active player's numbers of now are stored in one
   small packed file, which the app loads when it starts. Straight to the storage, none of the Worker's daily requests; the log shows totals only.
     tennis/v2/form.json.gz   { v, at, id: the version of the ratings, base: { level of a kind of tournament and ground }, p: { "<player>": short list } }
   CF_TOKEN=... R2_BUCKET=... node tools/ratings-job.mjs [--write] */
import { fileURLToPath } from "url"; import path from "path"; import zlib from "zlib"; import { createRequire } from "module"; const require = createRequire(import.meta.url), F = require("../shared/tn-formula.js");
import { openStore } from "./r2-store.mjs"; import { openSeasons } from "./season-store.mjs"; import { RATING, prepare, through, handOut } from "./ratings-core.mjs";
export const FORM = "tennis/v2/form.json.gz";
export async function runRate(store = openStore(), WRITE = process.argv.includes("--write"), now = Date.now()) {
  const S = await openSeasons(store), all = prepare(S.all(), S.tours); if (!all.length) throw new Error("no past matches are stored"); const last = all[all.length - 1].t, { base, players } = handOut(through(all, RATING, () => {}), now), file = { v: 1, at: now, id: F.RATING_ID, base, p: players }, size = zlib.gzipSync(JSON.stringify(file)).length;
  console.log("Ratings " + F.RATING_ID + ": " + Object.keys(players).length + " players from " + all.length + " matches, the newest of " + new Date(last * 1000).toISOString().slice(0, 16) + "; " + Object.keys(base).length + " levels; " + Math.round(size / 1024) + " KB.");
  if (now / 1000 - last > 3 * 86400) throw new Error("the newest stored match is older than three days"); if (WRITE) await store.save(FORM, file); console.log(WRITE ? "Handed to the app." : "Nothing was stored."); return file;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runRate().catch((e) => { console.log("::error::Ratings: " + ((e && e.stack) || e)); process.exit(1); });
