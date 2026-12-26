/* Design: Reads and stores the past matches (tools/season-store.mjs): every player of the app's competitions once, the players with most matches first, and the
   day lists since the last run. It stops in time and goes on where it was the next time. It asks the source and the storage directly, so it uses none of the
   Worker's daily requests. CF_TOKEN=... R2_BUCKET=... node tools/season-fill.mjs [--write] [--minutes=<at most>] [--max=<players>] */
import { fileURLToPath } from "url"; import path from "path"; import { openStore } from "./r2-store.mjs"; import { SINCE, source, openSeasons, readPlayer, readDay, offered } from "./season-store.mjs";
/* how long it may read: empty is the usual, anything that is no time ends the run before a question */
const minutesOf = (v) => { const t = String(v).trim(); if (t === "") return 40; if (!(Number(t) > 0) || !Number.isFinite(Number(t))) throw new Error("--minutes must be a number above 0, not: " + t.slice(0, 20)); return Number(t); };
const arg = (n, none) => { const a = process.argv.find((x) => x.startsWith("--" + n + "=")); return a ? a.slice(n.length + 3) : none; }, WRITE = process.argv.includes("--write"), day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const FIRST_DAYS = 200, ENOUGH = 4, EACH = 500;

/* the first time as far back as the day lists go, later the days since the last run and always the last three again: some results come late */
export function daysToAsk(at, now) { const back = at ? Math.min(FIRST_DAYS, Math.ceil((now - at) / 864e5) + 3) : FIRST_DAYS, out = []; for (let d = 0; d <= back; d++) out.push(day(now - d * 864e5)); return out; }
/* players not read yet with at least four matches in the app's competitions, most matches first */
export function playersToRead(S) {
  const n = new Map(); for (const r of S.rows.values()) if (offered(S.tours[r[2]])) for (const p of [r[3], r[4]]) n.set(p, (n.get(p) || 0) + 1);
  return [...n].filter(([p, k]) => k >= ENOUGH && !S.index.players[p]).sort((x, y) => y[1] - x[1] || x[0] - y[0]).map((x) => x[0]);
}
export async function runFill(store = openStore(), src = source(), now = Date.now()) {
  const S = await openSeasons(store), had = S.rows.size, days = daysToAsk(S.index.at, now), late = Date.now() + minutesOf(arg("minutes", "")) * 60e3, max = Number(arg("max", 0)) || 1e9; let read = 0, none = 0, stop = null, saved = Date.now(), listed = 0, missed = 0;
  /* the source says no in the middle of the days: the days that were read are kept, and the run still ends red */
  /* LOCKED NOTE #832: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #869: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (let i = 0; i < days.length && !stop; i += 3) if (Date.now() >= late) { missed += days.length - i; console.log("The time is up: " + (days.length - i) + " days wait for the next run."); break; } else (await Promise.all(days.slice(i, i + 3).map((d) => src.ask("sport_matches/5/" + d + "/1").catch((e) => { stop = String((e && e.message) || e); return null; })))).forEach((d) => { if (!d) missed++; const x = readDay(d); listed += x.listed; S.add(x); }); if (stop) { if (WRITE && listed) await S.save(); throw new Error(stop); }
  console.log("Day lists read: " + days.length + " with " + listed + " singles; stored before: " + had + " matches, " + Object.keys(S.index.players).length + " players."); if (!listed) throw new Error("the day lists are empty");
  let queue = playersToRead(S), more = queue.length; console.log("Players to read: " + more);
  let now3 = 0; /* asked and not answered yet */ const silent = new Set(), work = async () => {
    /* LOCKED NOTE #751: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    while (!stop && read + now3 < max && Date.now() < late) {
      if (!queue.length) return; const p = queue.shift(); now3++;
      /* LOCKED NOTE #583: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      try { const d = await src.ask("stats_team_lastx/" + p + "/" + EACH), x = readPlayer(d); if (!d || !d.data || !x.rows.length /* he has four matches or more in the day lists: an answer without any is none */) { if (!silent.has(p)) none++; silent.add(p); continue; } S.add(x); S.index.players[p] = [now, x.rows.length]; read++; } catch (e) { stop = String((e && e.message) || e); } finally { now3--; }
    }
  };
  /* players met on the way are read too, in rounds */
  for (let round = 0; round < 12 && queue.length && !stop && read < max && Date.now() < late; round++) {
    const all = queue; for (let i = 0; i < all.length && !stop && read < max && Date.now() < late; i += 300) { queue = all.slice(i, i + 300); await Promise.all([work(), work(), work()]); if (WRITE && Date.now() - saved > 8 * 60e3) { await S.save(); saved = Date.now(); } } queue = playersToRead(S).filter((p) => !silent.has(p)); /* one without an answer waits for the next run */
  }
  /* LOCKED NOTE #134: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* a day without an answer is asked for again: the mark of the last run stays where it was */
  if (!missed) S.index.at = now; if (WRITE) await S.save();
  const R = S.all(), T = S.tours, per = {}, first = {}; let retired = 0, sf = [0, 0, 0, 0, 0], app = 0;
  for (const r of R) { const t = T[r[2]] || ["?", "", 0, 0, 3], c = (per[t[0]] = per[t[0]] || [0, 0, 0]); c[0]++; if (r[7]) { retired++; continue; } const a = r[5].filter((x, i) => x > r[6][i]).length; c[1]++; if (a > r[5].length - a) c[2]++; if (offered(t)) { app++; sf[t[2] & 7]++; } const y = new Date(r[1] * 1000).getUTCFullYear(); first[y] = first[y] || [0, 0]; first[y][offered(t) ? 0 : 1]++; }
  console.log("Asked the source " + src.count.asked + " times (" + (src.count.bytes / 1e6).toFixed(0) + " MB), no answer " + src.count.failed + ", refused " + src.count.refused + ". Players read now " + read + ", without an answer " + none + ", left for the next run " + playersToRead(S).length + ".");
  console.log((WRITE ? "Stored: " : "Would be stored: ") + R.length + " matches since " + day(SINCE * 1000) + ", " + app + " played to the end in the app's competitions, " + retired + " retired. Surfaces there: unknown " + sf[0] + ", hard " + sf[1] + ", clay " + sf[2] + ", grass " + sf[3] + ", carpet " + sf[4] + ". Per year, app and small events: " + Object.entries(first).map(([y, x]) => y + ": " + x.join(" + ")).join(", "));
  for (const [c, x] of Object.entries(per).sort((x, y) => y[1][0] - x[1][0]).slice(0, 25)) console.log("  " + c + ": " + x[0] + " matches, first player won " + ((100 * x[2]) / (x[1] || 1)).toFixed(1) + "%");
  /* LOCKED NOTE #332: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (stop) throw new Error(stop); if (missed) throw new Error("the source did not answer for " + missed + " of " + days.length + " days"); if (none && none >= Math.max(3, read)) throw new Error("the source did not answer for " + none + " players"); return S;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runFill().catch((e) => { console.log("::error::Past matches: " + ((e && e.stack) || e)); process.exit(1); });
