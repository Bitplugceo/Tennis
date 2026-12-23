/* Design: The ratings of the day for the app. All stored matches are followed in order of time, and every active player's numbers of now are stored in one
   small packed file, which the app loads when it starts. Straight to the storage, none of the Worker's daily requests; the log shows totals only.
     tennis/v2/form.json.gz   { v, at, id: the version of the ratings, base: { level of a kind of tournament and ground }, p: { "<player>": short list } }
   CF_TOKEN=... R2_BUCKET=... node tools/ratings-job.mjs [--write] */
import { MARKETS } from "./backtest-core.mjs"; import { STEPS } from "./scoreboard.mjs"; import { fileURLToPath } from "url"; import path from "path"; import zlib from "zlib"; import { createRequire } from "module"; const require = createRequire(import.meta.url), F = require("../shared/tn-formula.js");
import { openStore } from "./r2-store.mjs"; import { openSeasons } from "./season-store.mjs"; import { RATING, prepare, through, handOut } from "./ratings-core.mjs";
export const FORM = "tennis/v2/form.json.gz", S_KEY = "tennis/v2/seasons/";
/* what the app shows of the past matches: for each market the matches since July 2025, how far the ratings and the last ten matches were off, and the calls of
   58% or more: how many, the chance called, the share that came true */
export const pastOf = (p) => ({ at: p.at, from: p.from, to: p.to, since: p.laterFrom, games: p.games, near: p.near.length, markets: Object.fromEntries(MARKETS.map((m, k) => { const s = p.since[m], c = p.called[1][0][k].slice(STEPS.indexOf(0.58)).reduce((a, x) => a.map((v, i) => v + x[i]), [0, 0, 0]); return [m, s && c[0] ? [s.n, s.misses[0], s.misses[1], c[0], c[1] / c[0], c[2] / c[0]].map(r3) : null]; }).filter((x) => x[1])) }), r3 = (x) => Math.round(x * 1e3) / 1e3;
export async function runRate(store = openStore(), WRITE = process.argv.includes("--write"), now = Date.now()) {
  const S = await openSeasons(store), all = prepare(S.all(), S.tours); if (!all.length) throw new Error("no past matches are stored"); const last = all[all.length - 1].t, { base, players } = handOut(through(all, RATING, () => {}), now), H = await store.json(S_KEY + "honest.json.gz"), O = await store.json(S_KEY + "own.json.gz"), honest = H && H.id === "H1/" + F.ID ? { id: H.id, state: H.state, since: H.since, live: H.live, needs: H.needs, par: { trust: H.par.trust, lean: H.par.lean } } : null, own = O ? { at: O.at, games: O.done, play: O.play, all: O.all, money: O.money || null } : null,
    B = await store.json(S_KEY + "backtest.json.gz"), past = B && B.formula === F.ID && B.ways && B.ways[0] === "player ratings" ? pastOf(B) : null,
    /* with the honest win chance and the table of the own matches (tools/own-job.mjs), so the app asks for nothing more */
    file = { v: 1, honest, own, past, at: now, id: F.RATING_ID, base, p: players }, size = zlib.gzipSync(JSON.stringify(file)).length;
  console.log("Ratings " + F.RATING_ID + ": " + Object.keys(players).length + " players from " + all.length + " matches, the newest of " + new Date(last * 1000).toISOString().slice(0, 16) + "; " + Object.keys(base).length + " levels; " + Math.round(size / 1024) + " KB.");
  if (now / 1000 - last > 3 * 86400) throw new Error("the newest stored match is older than three days"); if (WRITE) await store.save(FORM, file); console.log(WRITE ? "Handed to the app." : "Nothing was stored."); return file;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runRate().catch((e) => { console.log("::error::Ratings: " + ((e && e.stack) || e)); process.exit(1); });
