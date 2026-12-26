/* Design: The engine's own matches against the bookmaker's real lines. Every saved prediction (played or not) stands on the main line of its moment, with the
   chances of every strength model; a finished match says which of them would have been right. A chance is judged at that line, the side being the likelier one.
   Seven markets of one match win and lose together, so the uncertainty is counted by match. */
import { actualOf, finalOf } from "../worker/results.js"; import { scoreRow } from "./season-store.mjs"; import { table, over } from "./tn-fast.mjs";
export const AB = new Set(["gh", "sh", "fh"]), CUTS = [0.5, 0.52, 0.54, 0.56, 0.58, 0.6], BANDS = [0.5, 0.52, 0.55, 0.58, 0.61, 0.65, 0.7, 1.01];
export const numberOf = (id) => Number(String(id).replace(/^sr:match:/, "")) || 0;
/* the final score: from the record, else from the stored past matches; a retired or given-up match has none */
export function finalFor(rec, row) {
  /* LOCKED NOTE #822: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (row && row[7]) return null; const own = row ? finalOf(scoreRow(row)) : null; if (own) return own; /* a stored row that is not whole: the record is asked */ const r = rec.result; if (!r || !Array.isArray(r.sets) || r.void || r.retired) return null;
  return finalOf({ st: "Ended", g: r.sets, ss: r.sets.filter((s) => s[0] > s[1]).length + ":" + r.sets.filter((s) => s[0] < s[1]).length });
}
/* 1 when the first side (over, player A) won at this line, 0 when it lost, null when the stake came back */
export function firstWon(k, line, f) { const a = actualOf(k, f); if (a === null || !Number.isFinite(Number(line))) return null; const x = AB.has(k) ? a + Number(line) : a - Number(line); return Math.abs(x) < 1e-9 ? null : x > 0 ? 1 : 0; }
/* LOCKED NOTE #743: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const free = (q) => { const s = Number(q && q.s1), p = Number(q && q.push) || 0, x = s / (1 - p); return q && q.s1 !== null && q.s1 !== "" && typeof q.s1 !== "boolean" && Number.isFinite(s) && p >= 0 && p < 1 && x >= 0 && x <= 1 ? x : null; }; /* a chance lies between 0 and 1, or it is none */
/* the bets of one record: [{ match, k, way, p: the likelier side's chance, won, play, league, at, build }] */
export function betsOf(rec, f, rate, mix) {
  const out = [], base = { match: rec.eventId, league: rec.league, cat: rec.cat, at: Number(rec.at) || 0, start: Number(rec.start), build: String(rec.build || ""), conf: rec.conf }, t = rate ? table(rate.c, rate.d, rate.s, mix) : null;
  for (const m of rec.markets || []) { if (m.line === null || m.line === undefined) continue; const w = firstWon(m.k, m.line, f); if (w === null) continue; const add = (way, p, play) => { if (p !== null && Number.isFinite(p)) out.push(Object.assign({ k: m.k, way, p: Math.max(p, 1 - p), won: (p >= 0.5) === (w === 1) ? 1 : 0, play }, base)); };
    add("app", free(m), !!m.pick && m.pick !== "NO PLAY"); for (const [n, list] of Object.entries(rec.windows || {})) { const q = (list || []).find((x) => x.k === m.k); add(n, free(q), null); } if (t) add("ratings", over(t, m.k, AB.has(m.k) ? -Number(m.line) : Number(m.line)), null); }
  return out;
}
/* won, bets, matches, the share and its uncertainty by match */
export function tally(bets) { const by = new Map(); let n = 0, w = 0; for (const b of bets) { n++; w += b.won; const x = by.get(b.match) || [0, 0]; x[0]++; x[1] += b.won; by.set(b.match, x); } const p = n ? w / n : 0; let v = 0; for (const x of by.values()) v += (x[1] - p * x[0]) ** 2; return { n, won: w, matches: by.size, share: p, se: n ? Math.sqrt(v) / n : 0 }; }
export const tell = (t) => (t.n ? t.won + " of " + t.n + " won (" + (100 * t.share).toFixed(1) + "% +-" + (100 * t.se).toFixed(1) + ", " + t.matches + " matches)" : "none");
