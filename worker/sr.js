/* Sportradar (gismo) for settlement and live scores, so SportyBet is only asked for line pages and bookings.
   SportyBet event ids ARE Sportradar match ids ("sr:match:77841756" -> match_info/77841756).
   Real reply checked on 17 Dec 2026 (match_info/77841756, Martinez v Ribero, ATP Challenger):
     doc[0].data.match = { _id, status: { _id: 100, name: "Ended" }, result: { home: 0, away: 2, winner: "away" },
                           periods: { p1: { home: 4, away: 6 }, p2: { home: 2, away: 6 } }, _dt: { uts }, teams: { home: { name, uid }, away } }
   Nothing here guesses: a reply without a status, or whose set count disagrees with its own result, gives null. */
export const GISMO = "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const CACHE = "https://tn-gismo-cache.local/";

/* match_info through the same edge cache the /sr/gismo route uses */
export async function srMatch(eventId, ttlSec) {
  const id = String(eventId || "").replace(/^sr:match:/, ""); if (!/^\d{1,12}$/.test(id)) return null;
  const path = "match_info/" + id, ck = new Request(CACHE + path);
  let text = null;
  try { const hit = await caches.default.match(ck); if (hit) text = await hit.text(); } catch (_e) { text = null; }
  if (text === null) {
    let res; try { res = await fetch(GISMO + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0", Referer: "https://www.sportybet.com/" } }); } catch (_e) { return null; }
    if (!res.ok) return null; text = await res.text();
    if (/"doc"/.test(text.slice(0, 200)) && !/"event"\s*:\s*"exception"/.test(text.slice(0, 400))) {
      try { await caches.default.put(ck, new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + (ttlSec || 30) } })); } catch (_e) { /* cache is best effort */ }
    }
  }
  try { const j = JSON.parse(text); const m = j && j.doc && j.doc[0] && j.doc[0].data && j.doc[0].data.match; return m && m.status ? m : null; } catch (_e) { return null; }
}

export function srSets(m) {
  const per = (m && m.periods) || {};
  return Object.keys(per).filter((k) => /^p\d$/.test(k)).sort().map((k) => [Number(per[k].home), Number(per[k].away)]).filter((x) => x.every(Number.isFinite));
}
const ENDED = (m) => Number(m.status._id) === 100 || /^ended$/i.test(String(m.status.name || ""));
const VOIDISH = /walkover|forfeit|no contest|cancel|abandon|postpon/i, RETIRED = /retire|defaulted/i;

/* -> a stored-finals style row (results.js finalOf / settleFromRow / ledgerResultOf read it), or null */
export function srRowOf(m, eventId) {
  if (!m || !m.status) return null;
  const name = String(m.status.name || ""), sets = srSets(m), res = m.result || {};
  const row = { id: eventId || "sr:match:" + m._id, t: Number(m._dt && m._dt.uts) * 1000 || null, h: m.teams && m.teams.home && m.teams.home.name, a: m.teams && m.teams.away && m.teams.away.name, g: sets, src: "sportradar" };
  if (VOIDISH.test(name)) return Object.assign(row, { st: name, ss: "" });
  if (RETIRED.test(name)) return Object.assign(row, { st: "Retired", ss: "" });
  if (!ENDED(m)) return null;
  const wa = sets.filter((x) => x[0] > x[1]).length, wb = sets.filter((x) => x[1] > x[0]).length;
  if (!sets.length || wa !== Number(res.home) || wb !== Number(res.away) || (res.winner && res.winner !== (wa > wb ? "home" : "away"))) return null; /* reply disagrees with itself */
  return Object.assign(row, { st: "Ended", ss: wa + ":" + wb });
}

/* -> the SportyBet live-row shape the page's tnParseLive reads (status 1 = in play, 3 = over), or null (not started / unknown) */
/* "Not started" / "Start delayed" are BEFORE kickoff: never in play (a bare /started/ used to match "Not started" and showed LIVE 0:0) */
export const SR_NOT_STARTED = /not started|about to start|start delayed|^delayed$|^scheduled$/i; /* "About to start" (id 22) seen live 17 Dec on a match moved 20:40 -> 21:10 */
export const SR_IN_PLAY = /^(1st|2nd|3rd|4th|5th) set|^set \d|pause|interrupt|tiebreak|^started$|in progress|break/i;
export function srLiveEvent(m, eventId) {
  if (!m || !m.status) return null;
  const name = String(m.status.name || ""), sets = srSets(m), res = m.result || {};
  const base = { eventId: eventId || "sr:match:" + m._id, matchStatus: name, setScore: Number.isFinite(Number(res.home)) && Number.isFinite(Number(res.away)) ? Number(res.home) + ":" + Number(res.away) : "", gameScore: sets.map((x) => x.join(":")), source: "sportradar" };
  if (ENDED(m) || VOIDISH.test(name) || RETIRED.test(name)) return Object.assign(base, { status: 3 });
  /* not started yet: status 0 with the CURRENT scheduled start, so the page follows a moved start time */
  if ((m.status._id === 0 || m.status._id === "0") || SR_NOT_STARTED.test(name)) { const t = Number(m._dt && m._dt.uts) * 1000; return Object.assign(base, { status: 0, setScore: "", gameScore: [], startTime: Number.isFinite(t) && t > 0 ? t : null }); }
  if (SR_IN_PLAY.test(name)) return Object.assign(base, { status: 1 });
  { const t = Number(m._dt && m._dt.uts) * 1000; if (!sets.length && Number.isFinite(t) && t > Date.now()) return Object.assign(base, { status: 0, setScore: "", gameScore: [], startTime: t }); } /* any other pre-match status with a start still ahead */
  return null;
}
