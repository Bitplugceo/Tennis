/* LOCKED INPUT FILE. Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */
export const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const CACHE = "https://tn-gismo-cache.local/";

export async function srMatch(eventId, ttlSec) {
  const id = String(eventId || "").replace(/^sr:match:/, ""); if (!/^\d{1,12}$/.test(id)) return null;
  const path = "match_info/" + id, ck = new Request(CACHE + path);
  let text = null;
  try { const hit = await caches.default.match(ck); if (hit) text = await hit.text(); } catch (_e) { text = null; }
  if (text === null) {
    let res; try { res = await fetch(GISMO + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } }); } catch (_e) { return null; }
    if (!res.ok) return null; text = await res.text();
    let cacheable = false; try { const j = JSON.parse(text); cacheable = !!(j && Array.isArray(j.doc) && j.doc[0] && j.doc[0].data && j.doc[0].data.match && j.doc[0].data.match.status); } catch (_e) {}
    if (cacheable) {
      try { await caches.default.put(ck, new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + (ttlSec || 30) } })); } catch (_e) { }
    }
  }
  try { const j = JSON.parse(text); const m = j && j.doc && j.doc[0] && j.doc[0].data && j.doc[0].data.match; return m && m.status ? m : null; } catch (_e) { return null; }
}

export function srSets(m) {
  const per = (m && m.periods) || {}, sets = [];
  for (let i = 1; i <= 9; i++) { const st = per["p" + i], ok = st && String(st.home == null ? "" : st.home).trim() !== "" && String(st.away == null ? "" : st.away).trim() !== "" && Number.isInteger(Number(st.home)) && Number.isInteger(Number(st.away)) && Number(st.home) >= 0 && Number(st.away) >= 0;
    /* LOCKED NOTE #158: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!ok) return Object.keys(per).some((k) => /^p\d+$/.test(k) && Number(k.slice(1)) > i) ? [] : sets; sets.push([Number(st.home), Number(st.away)]); }
  return sets;
}
const ENDED = (m) => Number(m.status._id) === 100 || /^ended$/i.test(String(m.status.name || ""));
const VOIDISH = /walkover|forfeit|no contest|cancel|abandon/i, RETIRED = /retire|defaulted/i;

export function srRowOf(m, eventId) {
  if (!m || !m.status) return null;
  const name = String(m.status.name || ""), sets = srSets(m), res = m.result || {};
  const row = { id: eventId || "sr:match:" + m._id, t: Number(m._dt && m._dt.uts) * 1000 || null, h: m.teams && m.teams.home && m.teams.home.name, a: m.teams && m.teams.away && m.teams.away.name, g: sets, src: "sportradar" };
  if (VOIDISH.test(name)) return Object.assign(row, { st: name, ss: "" });
  if (RETIRED.test(name)) return Object.assign(row, { st: "Retired", ss: "" });
  if (!ENDED(m)) return null;
  const wa = sets.filter((x) => x[0] > x[1]).length, wb = sets.filter((x) => x[1] > x[0]).length;
  if (!sets.length || wa !== Number(res.home) || wb !== Number(res.away) || (res.winner && res.winner !== (wa > wb ? "home" : "away"))) return null;
  return Object.assign(row, { st: "Ended", ss: wa + ":" + wb });
}

export const SR_NOT_STARTED = /not started|about to start|start delayed|postpon|^delayed$|^scheduled$/i;
export const SR_IN_PLAY = /^(1st|2nd|3rd|4th|5th) set|^set \d|pause|interrupt|tiebreak|^started$|in progress|break/i;
export function srLiveEvent(m, eventId) {
  if (!m || !m.status) return null;
  const name = String(m.status.name || ""), sets = srSets(m), res = m.result || {};
  const base = { eventId: eventId || "sr:match:" + m._id, matchStatus: name, setScore: Number.isFinite(Number(res.home)) && Number.isFinite(Number(res.away)) ? Number(res.home) + ":" + Number(res.away) : "", gameScore: sets.map((x) => x.join(":")), source: "sportradar" };
  if (ENDED(m) || VOIDISH.test(name) || RETIRED.test(name)) return Object.assign(base, { status: 3 });
  if ((m.status._id === 0 || m.status._id === "0") || SR_NOT_STARTED.test(name)) { const t = Number(m._dt && m._dt.uts) * 1000; return Object.assign(base, { status: 0, setScore: "", gameScore: [], startTime: Number.isFinite(t) && t > 0 ? t : null }); }
  if (SR_IN_PLAY.test(name)) return Object.assign(base, { status: 1 });
  { const t = Number(m._dt && m._dt.uts) * 1000; if (!sets.length && Number.isFinite(t) && t > Date.now()) return Object.assign(base, { status: 0, setScore: "", gameScore: [], startTime: t }); }
  return null;
}
