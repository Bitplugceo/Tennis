/* SportyBet factsCenter (fixtures, results, live scores) for the tennis engine.
   Tested from a real response on 17 Dec 2026:
     pcUpcomingEvents?sportId=sr:sport:5&marketId=1&pageSize=100&pageNum=N  -> data.tournaments[].events[] (status 0, "Not start")
     eventResultList?sportId=sr:sport:5&startTime=&endTime=&pageNum=&pageSize=100 -> data.tournaments[].events[] with
        status/matchStatus ("Ended", "set 2", "Retired", "Cancelled"), setScore "2:0", gameScore ["6:2","6:4"], pointScore
     pcLiveEvents -> 404 (bizCode 19001), so live scores come from eventResultList (in-play rows have status 3, "set N").
   SportyBet rate-limits with bizCode 19411 after a few quick calls: calls are spaced (1.5 s per isolate) and
   cached, and a stale copy is served (marked stale) rather than an error when SportyBet refuses. */

const SB = "https://www.sportybet.com/api/ng/factsCenter/";
const HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", Accept: "application/json", Referer: "https://www.sportybet.com/ng/", clientid: "web", operid: "2", platform: "web" };
export const SPORT = "sr:sport:5";
const GAP_MS = 1500;
let nextSlot = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function _resetPacing() { nextSlot = 0; }

async function paced() { const now = Date.now(); const at = Math.max(now, nextSlot); nextSlot = at + GAP_MS; if (at > now) await sleep(at - now); }

/* Raw SportyBet GET: { body } or { error }. A body with bizCode != 10000 is an error (19411 = rate limit). */
export async function sbFetch(path, opt) {
  if (!(opt && opt.noPace) && !globalThis.__TN_SB_NOPACE) await paced(); /* tests switch pacing off */
  let res, text;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
    res = await fetch(SB + path, { headers: HEADERS, signal: ctl.signal }); text = await res.text(); clearTimeout(t);
  } catch (e) { return { error: "sportybet_fetch_failed", detail: String(e && e.message || e) }; }
  let body; try { body = JSON.parse(text); } catch (_e) { return { error: "sportybet_http_" + res.status + (res.ok ? "_not_json" : ""), detail: String(text || "").slice(0, 160) }; }
  if (!body || body.bizCode !== 10000) return { error: body && body.bizCode === 19411 ? "sportybet_rate_limited" : "sportybet_bizcode_" + (body && body.bizCode), detail: body && (body.message || body.innerMsg) || null, raw: body };
  return { body };
}

/* Edge-cached GET with stale-while-revalidate:
     age < fresh        -> cached copy
     age < swr          -> cached copy now, refreshed in the background (ctx.waitUntil)
     otherwise          -> live fetch; on failure a copy up to `staleMax` old is served with stale:true */
export async function sbCached(path, o, ctx) {
  const cache = caches.default, ck = new Request("https://tn-sb-cache.local/" + path);
  const hit = await cache.match(ck); let at = 0, cached = null;
  if (hit) { at = Number(hit.headers.get("X-At")) || 0; cached = await hit.json(); }
  const age = Date.now() - at;
  const put = (body) => cache.put(ck, new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-At": String(Date.now()), "Cache-Control": "max-age=" + Math.ceil((o.staleMax || 3600e3) / 1000) } }));
  const refresh = async () => { const r = await sbFetch(path); if (r.body) await put(r.body); return r; };
  if (cached && age < o.fresh) return { body: cached, ageMs: age, cached: true };
  if (cached && o.swr && age < o.swr && ctx && ctx.waitUntil) { ctx.waitUntil(refresh().catch(() => {})); return { body: cached, ageMs: age, cached: true, revalidating: true }; }
  const r = await refresh();
  if (r.body) return { body: r.body, ageMs: 0, cached: false };
  if (cached && age < (o.staleMax || 3600e3)) return { body: cached, ageMs: age, cached: true, stale: true, staleReason: r.error };
  return r;
}

const tournamentsOf = (body) => { const d = body && body.data; return Array.isArray(d) ? d : (d && Array.isArray(d.tournaments) ? d.tournaments : []); };
export { tournamentsOf };

/* Every upcoming tennis event, all pages, merged by tournament. */
export async function upcomingAll(ctx) {
  const tours = new Map(); let total = 0, pages = 0, stale = false, err = null;
  for (let page = 1; page <= 8; page++) {
    const r = await sbCached("pcUpcomingEvents?sportId=" + encodeURIComponent(SPORT) + "&marketId=1&pageSize=100&pageNum=" + page, { fresh: 10 * 60e3, swr: 30 * 60e3, staleMax: 6 * 3600e3 }, ctx);
    if (!r.body) { err = r.error; break; } pages++; if (r.stale) stale = true;
    total = Number(r.body.data && r.body.data.totalNum) || total;
    tournamentsOf(r.body).forEach((t) => { const k = String(t.id); const cur = tours.get(k) || Object.assign({}, t, { events: [] }); (t.events || []).forEach((e) => { if (!cur.events.some((x) => x.eventId === e.eventId)) cur.events.push(e); }); tours.set(k, cur); });
    if (page * 100 >= total) break;
  }
  return { tournaments: [...tours.values()], totalNum: total, pages, stale, error: pages ? null : err };
}

/* eventResultList pages for a window (newest data SportyBet holds: finals AND in-play rows). */
export async function resultsWindow(start, end, cacheOpt, ctx, maxPages) {
  const tours = []; let total = 0, pages = 0, stale = false, err = null;
  for (let page = 1; page <= (maxPages || 10); page++) {
    const r = await sbCached("eventResultList?sportId=" + encodeURIComponent(SPORT) + "&startTime=" + Math.floor(start) + "&endTime=" + Math.floor(end) + "&pageNum=" + page + "&pageSize=100", cacheOpt, ctx);
    if (!r.body) { err = r.error; break; } pages++; if (r.stale) stale = true;
    total = Number(r.body.data && r.body.data.totalNum) || 0;
    tours.push(...tournamentsOf(r.body));
    if (page * 100 >= total) break;
  }
  return { tournaments: tours, totalNum: total, pages, stale, error: err };
}

/* Rows that are in play: SportyBet reports them in the results list with status 3 and "set N" / break text. */
export const IN_PLAY = /^(set \d|1st set|2nd set|3rd set|4th set|5th set|break|pause|interrupt|tiebreak|started|in progress)/i;
export function liveOnly(tournaments) {
  return tournaments.map((t) => Object.assign({}, t, { events: (t.events || []).filter((e) => IN_PLAY.test(String(e.matchStatus || "")) && !/ended|cancel|retired|walkover|abandon/i.test(String(e.matchStatus || ""))).map((e) => Object.assign({}, e, { status: 1, sbStatus: e.status })) })).filter((t) => t.events.length);
}
