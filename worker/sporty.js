/* SportyBet factsCenter for the tennis engine. Every request goes through the gate (gate.js); nothing a user
   does in the app reaches SportyBet directly. Real replies checked on 17 Dec 2026:
     pcUpcomingEvents?sportId=sr:sport:5&marketId=186,187,...&pageSize=100&pageNum=N
        -> data.tournaments[].events[] with markets[] for every requested market id (one request, many matches)
     eventResultList?sportId=sr:sport:5&startTime=&endTime=&pageNum=&pageSize=100
        -> finals AND in-play rows (in-play: status 3, matchStatus "set N"); pcLiveEvents is 404 */
import { sbJson, sbGate } from "./gate.js";
import { SB_MARKET_IDS, mergeSnapshotPage, rawEventCount } from "./sb-lines.js";
import { putJson, getJson, hasStore, PREFIX } from "./store.js";

export const SPORT = "sr:sport:5";
const tournamentsOf = (body) => { const d = body && body.data; return Array.isArray(d) ? d : (d && Array.isArray(d.tournaments) ? d.tournaments : []); };
export { tournamentsOf };

/* ---------- the line snapshot: the whole tennis slate with all 9 markets, built by the cron only ---------- */
export const SNAPSHOT_KEY = "sb/snapshot.json";
export const SNAP_PAGE = 100; /* SportyBet's largest page: 250 was answered with bizCode 19000 "Invalid" (17 Dec 2026, 16:45 UTC) */
export async function refreshSnapshot(env, meta, stored) {
  /* ONE list request per call: SportyBet refused (bizCode 19411) a second request sent 10 s or 30 s after the
     first. The cron calls this at most once per run; pages are read in turn across runs and merged by
     mergeSnapshotPage. meta.snapSize can force a smaller page if SportyBet ever refuses this size. */
  const m = meta || {};
  const prev = stored !== undefined ? stored : hasStore(env) ? (await getJson(env, SNAPSHOT_KEY, null)).value : null;
  const size = m.snapSize || (prev && prev.pageSize) || SNAP_PAGE;
  const same = prev && (prev.pageSize || 100) === size, nPrev = same && prev.nPages ? prev.nPages : 1;
  const page = same && prev.next >= 1 && prev.next <= nPrev ? prev.next : 1;
  const r = await sbJson(env, "factsCenter/pcUpcomingEvents?sportId=" + encodeURIComponent(SPORT) + "&marketId=" + SB_MARKET_IDS.join(",") + "&pageSize=" + size + "&pageNum=" + page, { kind: "snapshot", reuseMs: 0, maxWaitMs: 120e3 });
  if (!r.body) {
    if (size > 50 && /^sportybet_bizcode_19000/.test(String(r.error || ""))) m.snapSize = 50; /* page size refused as "Invalid" (not a rate limit): smaller pages */
    return { ok: false, page, pageSize: size, error: r.error, reason: r.reason, retryAt: r.retryAt };
  }
  const snap = mergeSnapshotPage(prev, r.body, page, r.at || Date.now(), size);
  if (hasStore(env)) await putJson(env, SNAPSHOT_KEY, snap);
  await edgePutText("snapshot", JSON.stringify(snap), 300);
  return { ok: true, page, pageSize: snap.pageSize, rows: rawEventCount(r.body), n: snap.n, pages: snap.pages, nPages: snap.nPages, totalNum: snap.totalNum, next: snap.next, skipped: snap.skipped, issues: snap.issues.length, partial: snap.partial };
}

/* Read the snapshot: edge copy (60 s) -> R2. Never calls SportyBet. loadSnapshotText skips JSON parsing
   (the page downloads the snapshot as it is stored), loadSnapshot parses it for the worker's own routes. */
export async function loadSnapshotText(env) {
  const e = await edgeGetText("snapshot", 60e3); if (e) return e;
  if (!hasStore(env)) return null;
  /* TN-CB-FALLBACK-V1: while the SportyBet snapshot is old the cron stores a served copy with Cloudbet's extra matches */
  const obj = (await env.BRAIN_BUCKET.get(PREFIX + "sb/served.json")) || (await env.BRAIN_BUCKET.get(PREFIX + SNAPSHOT_KEY)); if (!obj) return null;
  const text = await obj.text(); await edgePutText("snapshot", text, 300);
  return text;
}
export async function loadSnapshot(env) { const t = await loadSnapshotText(env); if (!t) return null; try { return JSON.parse(t); } catch (_e) { return null; } }

/* ---------- booking: one POST to orders/share through the gate ---------- */
export const MAX_BOOK_SELECTIONS = 50;
export function cleanSelections(sels) {
  if (!Array.isArray(sels) || sels.length < 1 || sels.length > MAX_BOOK_SELECTIONS) return { error: "selections_must_be_1_to_" + MAX_BOOK_SELECTIONS };
  const out = [], seen = new Set();
  for (let i = 0; i < sels.length; i++) {
    const s = sels[i]; if (!s || typeof s !== "object") return { error: "invalid_selection_at_index_" + i };
    let eventId = String(s.eventId || "").trim(); const marketId = String(s.marketId || "").trim(), outcomeId = String(s.outcomeId || "").trim(), specifier = s.specifier != null ? String(s.specifier).trim() : "";
    if (!eventId || !marketId || !outcomeId) return { error: "selection_" + i + "_missing_required_field" };
    if (/^\d+$/.test(eventId)) eventId = "sr:match:" + eventId;
    if (!/^sr:match:\d{1,20}$/.test(eventId) || !/^\d{1,6}$/.test(marketId) || !/^\d{1,8}$/.test(outcomeId) || specifier.length > 80 || /[^\w=|.+\-:]/.test(specifier)) return { error: "selection_" + i + "_malformed" };
    const k = eventId + "|" + marketId + "|" + specifier; if (seen.has(k)) return { error: "selection_" + i + "_duplicate_market" }; seen.add(k);
    const sel = { eventId, marketId, outcomeId, specifier }; if (s.productId != null && String(s.productId) !== "") sel.productId = String(s.productId);
    out.push(sel);
  }
  return { selections: out };
}
export function bookReason(bizCode, message) {
  const m = String(message || "").toLowerCase();
  if (bizCode === 10000) return "ok"; if (bizCode === 19411) return "rate_limited";
  if (/suspend|closed|not open|inactive/.test(m)) return "market_suspended"; if (/odds|price|change/.test(m)) return "odds_changed";
  if (/stake|amount|limit|maximum|minimum/.test(m)) return "stake_limit"; if (/not exist|invalid|not found|unknown/.test(m)) return "selection_not_found";
  if (/login|auth|token|session/.test(m)) return "auth_required"; if (/event.*end|finished|result/.test(m)) return "event_finished";
  return "upstream_rejected";
}
export async function bookSelections(env, selections) {
  const r = await sbGate(env, { path: "orders/share", method: "POST", body: JSON.stringify({ selections }), kind: "book", reuseMs: 0, maxWaitMs: 25e3 });
  if (r.gate === "paused" || r.gate === "limited" || r.gate === "busy" || r.gate === "cap") return { ok: false, status: 429, error: "rate_limited", reason: "gate_" + r.gate, message: r.reason || null, retryAt: r.retryAt || null };
  if (r.gate !== "ok") return { ok: false, status: 502, error: "upstream_fetch_failed", message: r.error || null };
  let data = null; try { data = JSON.parse(r.text); } catch (_e) {}
  if (!data) return { ok: false, status: 502, error: "upstream_not_json", upstreamStatus: r.status };
  const bizCode = data.bizCode != null ? Number(data.bizCode) : null, message = data.message != null ? String(data.message) : "";
  if (bizCode === 10000 && data.data && data.data.shareCode) return { ok: true, status: 200, bizCode, data: { shareCode: String(data.data.shareCode), shareURL: String(data.data.shareURL || data.data.shareUrl || "") } };
  return { ok: false, status: r.status >= 200 && r.status < 300 ? 422 : 502, error: message || "upstream_error", reason: bookReason(bizCode, message), bizCode, upstreamStatus: r.status };
}

/* ---------- results list (finals + in-play rows) ---------- */
export async function resultsWindow(env, start, end, maxPages, opt) {
  const o = Object.assign({ kind: "results", reuseMs: 60e3, maxWaitMs: 120e3 }, opt || {}); const from = Math.max(1, Number(o.fromPage) || 1); delete o.fromPage;
  const tours = []; let total = 0, pages = 0, err = null, done = false;
  for (let page = from; page < from + (maxPages || 10); page++) {
    const r = await sbJson(env, "factsCenter/eventResultList?sportId=" + encodeURIComponent(SPORT) + "&startTime=" + Math.floor(start) + "&endTime=" + Math.floor(end) + "&pageNum=" + page + "&pageSize=100", o);
    if (!r.body) { err = r; break; } pages++;
    total = Number(r.body.data && r.body.data.totalNum) || 0;
    tours.push(...tournamentsOf(r.body));
    if (page * 100 >= total) { done = true; break; }
  }
  /* complete: every page of the window has been read (false when stopped by maxPages or an error) */
  return { tournaments: tours, totalNum: total, pages, error: err ? err.error : null, reason: err ? err.reason : null, retryAt: err ? err.retryAt : null, complete: done && !err };
}

/* In-play rows: status 3 with "set N" / break text in the results list. */
export const IN_PLAY = /^(set \d|1st set|2nd set|3rd set|4th set|5th set|break|pause|interrupt|tiebreak|started|in progress)/i;
export function liveOnly(tournaments, allowed) {
  return tournaments.map((t) => Object.assign({}, t, { events: (t.events || []).filter((e) => IN_PLAY.test(String(e.matchStatus || "")) && !/ended|cancel|retired|walkover|abandon/i.test(String(e.matchStatus || "")) && (!allowed || allowed(e, t))).map((e) => Object.assign({}, e, { status: 1, sbStatus: e.status })) })).filter((t) => t.events.length);
}

/* ---------- edge cache helpers (per Cloudflare location; R2 is the shared copy) ---------- */
async function edgeGetText(name, maxAgeMs) {
  try { const hit = await caches.default.match(new Request("https://tn-cache.local/" + name)); if (!hit) return null; const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at > maxAgeMs) return null; return await hit.text(); } catch (_e) { return null; }
}
async function edgePutText(name, text, ttlSec) {
  try { await caches.default.put(new Request("https://tn-cache.local/" + name), new Response(text, { headers: { "Content-Type": "application/json", "X-At": String(Date.now()), "Cache-Control": "max-age=" + ttlSec } })); } catch (_e) {}
}
async function edgeGet(name, maxAgeMs) { const t = await edgeGetText(name, maxAgeMs); if (!t) return null; try { return JSON.parse(t); } catch (_e) { return null; } }
async function edgePut(name, body, ttlSec) { return edgePutText(name, JSON.stringify(body), ttlSec); }
export { edgeGet, edgePut, edgeGetText, edgePutText };
