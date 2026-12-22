/* Design: How the line history finds tennis matches: the server's own name rule (worker/cb-fallback.js, worker/cloudbet-map.js), so app, server and history
   always agree. A match is often moved within its day, so a start further away still counts when both names are the same and only one match fits. */
import { srPair } from "../worker/cb-fallback.js"; import { nameScore } from "../worker/cloudbet-map.js"; import { PREFIX } from "../worker/store.js";
const FAR = 14 * 3600e3;
export function findGame(pool, g, sure) {
  const one = (x) => { const s = Math.min(nameScore(g.h, x.h), nameScore(g.a, x.a)), c = Math.min(nameScore(g.h, x.a), nameScore(g.a, x.h)); return { g: x, swapped: c > s, score: Math.max(s, c) }; };
  if (sure && pool.length === 1) return one(pool[0]);
  const hit = srPair(pool.map((x) => ({ id: x.id, uts: x.t / 1000, h: x.h, a: x.a })), g.h, g.a, g.t); if (hit) return { g: pool.find((x) => x.id === hit.g.id), swapped: hit.swapped };
  const far = pool.filter((x) => Math.abs(x.t - g.t) <= FAR).map(one).filter((x) => x.score >= 0.99); return far.length === 1 ? far[0] : null;
}
/* the numbers the server found already: Cloudbet's -> Sportradar's */
export async function known(store) { const f = await store.json(PREFIX + "sb/cb-supplement.json"), out = {}; for (const e of (f && f.events) || []) { const n = /(\d+)$/.exec(String(e.id || "")); if (n && e.cbId) out[String(e.cbId)] = n[1]; } return out; }
/* when SportyBet last answered the Worker: times and counts only */
export async function sportyHealth(store, now) {
  const m = (await store.json(PREFIX + "meta.json")) || {}, p = (await store.json(PREFIX + "sb/snapshot.json")) || {}, r = (m.lastLog && m.lastLog.snapshot) || {}, ago = (t) => (Number(t) > 0 ? Math.round((now - t) / 60e3) + " min ago" : "never");
  return "SportyBet list: last answer " + ago(m.lastSnapshot) + ", " + (p.n || 0) + " matches on " + (p.nPages || 0) + " pages; last error " + (m.lastSnapshotErr || r.error || "none") + "; pages asked " + Object.entries(m.tried || {}).map(([k, t]) => k + ": " + ago(t)).join(", ") + ".";
}
