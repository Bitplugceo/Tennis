/* LOCKED INPUT: every part of this file between a LOCKED INPUT note and its END note is locked.
   Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */
import { sbJson, sbGate } from "./gate.js";
import { SB_MARKET_IDS, mergeSnapshotPage, rawEventCount } from "./sb-lines.js";
import { putJson, getJson, hasStore, PREFIX } from "./store.js";

export const SPORT = "sr:sport:5";

export const SNAPSHOT_KEY = "sb/snapshot.json";
export const SNAP_PAGE = 100;
/* LOCKED INPUT refreshSnapshot: owner order, do not change. */
/* Design: onPage gets the page as SportyBet sent it (the line recorder puts it away); its failure never stops the run */
export async function refreshSnapshot(env, meta, stored, onPage) {
  const m = meta || {};
  const prev = stored !== undefined ? stored : hasStore(env) ? (await getJson(env, SNAPSHOT_KEY, null)).value : null;
  const size = m.snapSize || (prev && prev.pageSize) || SNAP_PAGE;
  const same = prev && (prev.pageSize || 100) === size, nPrev = same && prev.nPages ? prev.nPages : 1;
  /* Design: The next page is the one whose last try is the longest ago. A page SportyBet refuses goes to the back and never keeps the others waiting; a read the gate did not send is no try. */
  const tried = m.tried || (m.tried = {}), last = (p) => Math.max(tried[p] || 0, (same && prev.pageAt && prev.pageAt[p]) || 0); let page = 1; for (let p = 2; p <= nPrev; p++) if (last(p) < last(page)) page = p;
  const r = await sbJson(env, "factsCenter/pcUpcomingEvents?sportId=" + encodeURIComponent(SPORT) + "&marketId=" + SB_MARKET_IDS.join(",") + "&pageSize=" + size + "&pageNum=" + page, { kind: "snapshot", reuseMs: 0, maxWaitMs: 120e3 });
  if (!/^gate_(busy|paused|cap)$/.test(String(r.error || ""))) tried[page] = Date.now(); Object.keys(tried).forEach((p) => { if (+p > nPrev) delete tried[p]; });
  if (!r.body) {
    if (size > 50 && /^sportybet_bizcode_19000/.test(String(r.error || ""))) m.snapSize = 50;
    return { ok: false, page, pageSize: size, error: r.error, reason: r.reason, retryAt: r.retryAt };
  }
  const snap = mergeSnapshotPage(prev, r.body, page, r.at || Date.now(), size);
  if (hasStore(env)) await putJson(env, SNAPSHOT_KEY, snap);
  await edgePutText("snapshot", JSON.stringify(snap), 300);
  if (onPage && !r.reused) { try { await onPage({ text: r.text, page, at: r.at || Date.now() }); } catch (_e) { /* the page counts all the same */ } }
  return { ok: true, page, pageSize: snap.pageSize, rows: rawEventCount(r.body), n: snap.n, pages: snap.pages, nPages: snap.nPages, totalNum: snap.totalNum, next: snap.next, skipped: snap.skipped, issues: snap.issues.length, partial: snap.partial };
}
/* END LOCKED INPUT */

/* LOCKED INPUT loadSnapshotText: owner order, do not change. */
export async function loadSnapshotText(env) {
  const e = await edgeGetText("snapshot", 60e3); if (e) return e;
  if (!hasStore(env)) return null;
  const obj = (await env.BRAIN_BUCKET.get(PREFIX + "sb/served.json")) || (await env.BRAIN_BUCKET.get(PREFIX + SNAPSHOT_KEY)); if (!obj) return null;
  const text = await obj.text(); await edgePutText("snapshot", text, 300);
  return text;
}
/* END LOCKED INPUT */
/* LOCKED INPUT loadSnapshot: owner order, do not change. */
export async function loadSnapshot(env) { const t = await loadSnapshotText(env); if (!t) return null; try { return JSON.parse(t); } catch (_e) { return null; } }
/* END LOCKED INPUT */

export const MAX_BOOK_SELECTIONS = 50;
export function cleanSelections(sels) {
  if (!Array.isArray(sels) || sels.length < 1 || sels.length > MAX_BOOK_SELECTIONS) return { error: "selections_must_be_1_to_" + MAX_BOOK_SELECTIONS };
  const out = [], seen = new Set();
  for (let i = 0; i < sels.length; i++) {
    const s = sels[i]; if (!s || typeof s !== "object" || Array.isArray(s)) return { error: "invalid_selection_at_index_" + i };
    const field = (v) => typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
    let eventId = field(s.eventId); const marketId = field(s.marketId), outcomeId = field(s.outcomeId), specifier = s.specifier == null ? "" : field(s.specifier), productId = s.productId == null ? "" : field(s.productId);
    /* LOCKED NOTE #208: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (eventId === null || marketId === null || outcomeId === null || specifier === null || productId === null) return { error: "selection_" + i + "_malformed" };
    if (!eventId || !marketId || !outcomeId) return { error: "selection_" + i + "_missing_required_field" };
    if (/^\d+$/.test(eventId)) eventId = "sr:match:" + eventId;
    if (!/^sr:match:\d{1,20}$/.test(eventId) || !/^\d{1,6}$/.test(marketId) || !/^\d{1,8}$/.test(outcomeId) || specifier.length > 80 || /[^\w=|.+\-:]/.test(specifier) || productId.length > 40 || /[^\w:.\-]/.test(productId)) return { error: "selection_" + i + "_malformed" };
    /* LOCKED NOTE #605: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const plain = (v) => (/^[+-]?\d+(\.\d+)?$/.test(v) ? String(Number(v)) : v), k = eventId.replace(/:0+(?=\d)/, ":") + "|" + plain(marketId) + "|" + specifier.split("|").map((x) => x.split("=").map(plain).join("=")).sort().join("|"); /* 0189 is 189, 21.50 is 21.5 */ if (seen.has(k)) return { error: "selection_" + i + "_duplicate_market" }; seen.add(k);
    const sel = { eventId, marketId, outcomeId, specifier }; if (productId !== "") sel.productId = productId;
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
  /* LOCKED NOTE #547: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (bizCode === 10000 && data.data && typeof data.data.shareCode === "string" && data.data.shareCode.trim()) return { ok: true, status: 200, bizCode, data: { shareCode: data.data.shareCode.trim(), shareURL: [data.data.shareURL, data.data.shareUrl].find((x) => typeof x === "string" && x) || "" } };
  /* LOCKED NOTE #209: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { ok: false, status: r.status >= 200 && r.status < 300 && bizCode !== 10000 ? 422 : 502, error: message || "upstream_error", reason: bizCode === 10000 ? "missing_share_code" : bookReason(bizCode, message), bizCode, upstreamStatus: r.status };
}


/* LOCKED INPUT edgeGetText: owner order, do not change. */
async function edgeGetText(name, maxAgeMs) {
  try { const hit = await caches.default.match(new Request("https://tn-cache.local/" + name)); if (!hit) return null; const at = Number(hit.headers.get("X-At")) || 0; if (Date.now() - at > maxAgeMs) return null; return await hit.text(); } catch (_e) { return null; }
}
/* END LOCKED INPUT */
/* LOCKED INPUT edgePutText: owner order, do not change. */
async function edgePutText(name, text, ttlSec) {
  try { await caches.default.put(new Request("https://tn-cache.local/" + name), new Response(text, { headers: { "Content-Type": "application/json", "X-At": String(Date.now()), "Cache-Control": "max-age=" + ttlSec } })); } catch (_e) {}
}
/* END LOCKED INPUT */
/* LOCKED INPUT edgeGet: owner order, do not change. */
async function edgeGet(name, maxAgeMs) { const t = await edgeGetText(name, maxAgeMs); if (!t) return null; try { return JSON.parse(t); } catch (_e) { return null; } }
/* END LOCKED INPUT */
/* LOCKED INPUT edgePut: owner order, do not change. */
async function edgePut(name, body, ttlSec) { return edgePutText(name, JSON.stringify(body), ttlSec); }
/* END LOCKED INPUT */
export { edgeGet, edgePut, edgeGetText, edgePutText };
