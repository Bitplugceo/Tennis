/* Design: Which kinds of tennis events the bookmakers really give lines for, by the line recorder's own files: the ITF question of 23 Dec 2026. It only reads; totals only.
   CF_TOKEN=... R2_BUCKET=... node tools/kinds-job.mjs */
import { fileURLToPath } from "url"; import path from "path"; import { PREFIX } from "../worker/lines-sport.js"; import { openStore } from "./r2-store.mjs"; import { packSporty, packCloudbet } from "./lines-core.mjs";
export const kindOf = (country, league) => { const s = country + " " + league; return /\bitf\b/i.test(s) ? "ITF" : /challenger/i.test(s) ? "Challenger" : /\butr\b/i.test(s) ? "UTR" : /\bwta\b/i.test(s) ? "WTA" : /\batp\b/i.test(s) ? "ATP" : country || "no country"; };
/* rows: [bookmaker, game number, country, league, market numbers it has a line for] */
export function tally(rows) {
  const seen = new Map(); for (const [b, id, c, l, mk] of rows) { const k = b + "|" + id, x = seen.get(k) || { b, kind: kindOf(c || "", l || ""), mk: new Set() }; mk.forEach((m) => x.mk.add(m)); seen.set(k, x); }
  const out = {}; for (const x of seen.values()) { const o = out[x.b + " " + x.kind] || (out[x.b + " " + x.kind] = { matches: 0, total: 0, handicap: 0, players: 0, winnerOnly: 0 }); o.matches++; if (x.mk.has("189")) o.total++; if (x.mk.has("187")) o.handicap++; if (x.mk.has("190") || x.mk.has("191")) o.players++; if (x.mk.size && [...x.mk].every((m) => m === "186")) o.winnerOnly++; } return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) (async () => {
  const store = openStore(), rows = [], days = (await store.list(PREFIX + "days/")).filter((k) => /\d{4}-\d\d-\d\d\.json\.gz$/.test(k)).sort();
  /* LOCKED NOTE #328: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const k of days) for (const [id, g] of Object.entries(((await store.json(k)) || {}).games || {})) for (const b of ["sb", "cb"]) if (g[b]) rows.push([b, b === "cb" && g.cb.id ? String(g.cb.id) : id, g.c, g.l, Object.keys(g[b].m || {})]);
  for (const k of await store.list(PREFIX + "raw/")) { let p = null; try { p = JSON.parse(await store.text(k)); } catch (_e) { continue; } if (p && p.raw) for (const g of (p.src === "cb" ? packCloudbet(p.raw, p.at) : packSporty(p.raw, p.page, p.at)).g) rows.push([p.src === "cb" ? "cb" : "sb", g.i, g.c, g.l, Object.keys(g.m || {})]); }
  const snap = await store.json("tennis/v2/sb/snapshot.json").catch(() => null); if (snap) console.log("SportyBet's list now: " + snap.n + " kept, left out " + JSON.stringify(snap.skipped) + ", the list says " + snap.totalNum);
  console.log(days.length + " days"); for (const [k, o] of Object.entries(tally(rows)).sort()) console.log(k + ": " + JSON.stringify(o));
})().catch((e) => { console.log("::error::Kinds: " + ((e && e.stack) || e)); process.exit(1); });
