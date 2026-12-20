/* SbGate: the ONLY door to SportyBet. One Durable Object instance ("tennis") serialises every SportyBet
   request from every copy of the worker, so SportyBet never sees a burst from us.

     - two lanes, each with its own queue: "read" (factsCenter lists and results, all background work and
       live scores) and "book" (your Book presses), so a booking never waits behind the line fetching
     - read lane: at least GAP_MS (10 MIN) between requests. On 17 Dec 2026 every request sent 10 min or
       more after the previous one was answered (4 of 4); every refusal came less than 10 min after another
       request (10 s, 30 s, and the third in a row at 5-min spacing). After a rate-limit answer the gap
       widens (at once to 3x the 10-min floor, then x2; at most 30 min) and narrows by 10% per answered request, never below 10 min
     - book lane: BOOK_GAP_MS (10 s) between bookings, its own pause on a rate-limit answer
     - identical GETs asked again within `reuseMs` get the last answer (no new request)
     - a rate-limit answer (bizCode 19411, HTTP 429, or a 403 "Request blocked" page) pauses the lane (read or book) that got it:
       10 min, then 20, 40 ... up to 4 h; one clean answer resets it
     - a daily ceiling (DAILY_CAP) that is never exceeded
     - a caller that cannot be served within its maxWaitMs gets { gate: "busy" } instead of waiting forever
   Everything is kept in Durable Object storage, so a restart cannot forget a pause.
   The same class runs in-process in tests and as a fallback when the binding is missing (then it only
   serialises within one copy of the worker, which /tn/health reports). */

export const GAP_MS = 10 * 60e3;      /* read lane floor */
export const BOOK_GAP_MS = 10000;     /* book lane */
export const DAILY_CAP = 400; /* safety ceiling: reads are at most 144 a day at the 10-min floor, plus bookings */
const PAUSE_MIN_MS = 10 * 60e3, PAUSE_MAX_MS = 4 * 3600e3;
const SB_BASE = "https://www.sportybet.com/api/ng/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
export const READ_HEADERS = { "User-Agent": UA, Accept: "application/json", Referer: "https://www.sportybet.com/ng/", clientid: "web", operid: "2", platform: "web" };
/* copied from the basketball worker's booking route, which books successfully */
export const BOOK_HEADERS = { "Content-Type": "application/json", Accept: "application/json", clientid: "web", operid: "2", platform: "web", "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36" };

const gapMs = () => (typeof globalThis.__TN_GATE_GAP_MS === "number" ? globalThis.__TN_GATE_GAP_MS : GAP_MS); /* tests only */
const bookGapMs = () => (typeof globalThis.__TN_GATE_GAP_MS === "number" ? globalThis.__TN_GATE_GAP_MS : BOOK_GAP_MS);
export const GAP_MAX_MS = 30 * 60e3;
export function widenGap(cur, base) { return Math.min(GAP_MAX_MS, Math.max(base * 3, (cur || base) * 2)); }
export function narrowGap(cur, base) { const g = Math.round((cur || base) * 0.9); return g <= base ? base : g; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
function limitedAnswer(status, text) {
  if (status === 429) return true;
  if (/"bizCode"\s*:\s*19411/.test(text || "") || /rate limit exceeded/i.test(text || "")) return true;
  if (status === 403 && /request blocked|could not be satisfied/i.test(text || "")) return true;
  return false;
}

export class SbGate {
  constructor(state, env) {
    this.state = state; this.env = env; this.chains = { read: Promise.resolve(), book: Promise.resolve() }; this.memo = new Map();
    this.s = { nextAt: 0, pausedUntil: 0, pauseMs: 0, day: today(), count: 0, last: null, limited: 0, lastLimitAt: 0, gap: 0, book: null };
    const fix = () => { if (!this.s.book) this.s.book = { nextAt: 0, pausedUntil: 0, pauseMs: 0 }; };
    fix(); this.ready = (state && state.storage) ? state.storage.get("gate").then((v) => { if (v) this.s = Object.assign(this.s, v); fix(); }) : Promise.resolve();
  }
  gap() { return Math.max(gapMs(), Math.min(GAP_MAX_MS, this.s.gap || 0)); }
  laneOf(req) { return req.kind === "book" ? "book" : "read"; }
  async save() { if (this.state && this.state.storage) await this.state.storage.put("gate", this.s); }
  /* history kept for good (owner question 18 Dec 2026: "how many times has it called SportyBet, has it hit any limit?"):
     per-day totals for the last 120 days and the last 300 requests with the spacing from the previous one */
  note(at, kind, status, limited) {
    const d = new Date(at).toISOString().slice(0, 10), days = this.s.days || (this.s.days = {});
    const row = days[d] || (days[d] = { reads: 0, books: 0, limited: 0 });
    if (kind === "book") row.books++; else row.reads++;
    if (limited) row.limited++;
    const keys = Object.keys(days).sort(); while (keys.length > 120) delete days[keys.shift()];
    const rec = this.s.recent || (this.s.recent = []), prev = rec.length ? rec[rec.length - 1] : null;
    rec.push({ at, kind: String(kind || "read").slice(0, 12), status, limited: !!limited, afterMs: prev ? at - prev.at : null });
    if (rec.length > 300) rec.splice(0, rec.length - 300);
  }
  status() { return { days: this.s.days || {}, lastLimit: this.s.lastLimit || null, recent: (this.s.recent || []).slice(-60), nextAt: this.s.nextAt, pausedUntil: this.s.pausedUntil, pauseMs: this.s.pauseMs, today: this.s.day, count: this.s.count, cap: DAILY_CAP, gapMs: this.gap(), baseGapMs: gapMs(), last: this.s.last, limitedTotal: this.s.limited, lastLimitAt: this.s.lastLimitAt, book: this.s.book }; }

  /* req = { path, method, body, kind, reuseMs, maxWaitMs } -> { gate, status, text, at, reused } */
  run(req) {
    const lane = this.laneOf(req);
    const p = this.chains[lane].then(() => this.one(req));
    this.chains[lane] = p.catch(() => {});
    return p;
  }
  async one(req) {
    await this.ready;
    const now0 = Date.now(), key = (req.method || "GET") + " " + req.path;
    if (this.s.day !== today()) { this.s.day = today(); this.s.count = 0; }
    if ((req.method || "GET") === "GET" && req.reuseMs > 0) { const m = this.memo.get(key); if (m && now0 - m.at < req.reuseMs) return { gate: "ok", status: m.status, text: m.text, at: m.at, reused: true }; }
    const book = this.laneOf(req) === "book", L = book ? this.s.book : this.s;
    if (now0 < L.pausedUntil) return { gate: "paused", retryAt: L.pausedUntil, reason: "SportyBet asked us to slow down; " + (book ? "booking" : "reading") + " paused until " + new Date(L.pausedUntil).toISOString() };
    if (this.s.count >= DAILY_CAP) return { gate: "cap", reason: "daily SportyBet request ceiling (" + DAILY_CAP + ") reached" };
    const wait = Math.max(0, L.nextAt - now0);
    if (wait > (req.maxWaitMs || 30000)) return { gate: "busy", retryAt: L.nextAt, reason: "SportyBet queue busy for " + Math.round(wait / 1000) + " s" };
    if (wait) await sleep(wait);
    L.nextAt = Date.now() + (book ? bookGapMs() : this.gap()); this.s.count++;
    let status = 0, text = "";
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), req.kind === "book" ? 15000 : 20000);
      const res = await fetch(SB_BASE + req.path, { method: req.method || "GET", headers: req.method === "POST" ? BOOK_HEADERS : READ_HEADERS, body: req.body || undefined, signal: ctl.signal });
      status = res.status; text = await res.text(); clearTimeout(t);
    } catch (e) { this.s.last = { at: Date.now(), path: req.path, kind: req.kind, error: String(e && e.message || e) }; this.note(this.s.last.at, req.kind, 0, false); await this.save(); return { gate: "error", error: "sportybet_fetch_failed: " + String(e && e.message || e) }; }
    const at = Date.now();
    if (limitedAnswer(status, text)) {
      L.pauseMs = Math.min(PAUSE_MAX_MS, L.pauseMs ? L.pauseMs * 2 : PAUSE_MIN_MS);
      L.pausedUntil = at + L.pauseMs; this.s.limited++; this.s.lastLimitAt = at; this.note(at, req.kind, status, true);
      if (!book) this.s.gap = widenGap(this.gap(), gapMs());
      this.s.last = { at, path: req.path.slice(0, 120), kind: req.kind, status, limited: true, sample: String(text || "").replace(/\s+/g, " ").slice(0, 240) }; /* what SportyBet actually said (no secrets in it) */ this.s.lastLimit = this.s.last;
      await this.save();
      return { gate: "limited", status, text: text.slice(0, 300), retryAt: L.pausedUntil, reason: "SportyBet rate limit; " + (book ? "booking" : "SportyBet reads") + " paused for " + Math.round(L.pauseMs / 60000) + " min" };
    }
    this.note(at, req.kind, status, false);
    L.pauseMs = 0; if (!book) this.s.gap = narrowGap(this.gap(), gapMs()); this.s.last = { at, path: req.path.slice(0, 120), kind: req.kind, status };
    if ((req.method || "GET") === "GET" && status === 200 && req.reuseMs > 0) { this.memo.set(key, { at, status, text }); if (this.memo.size > 12) this.memo.delete(this.memo.keys().next().value); }
    await this.save();
    return { gate: "ok", status, text, at };
  }

  /* Durable Object entry point: POST /run {req} or GET /status. The SportyBet body goes back as the raw
     response body (no re-encoding: that would cost CPU on large pages); the gate verdict rides in X-Gate. */
  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === "/status") { await this.ready; return Response.json(this.status()); }
    if (u.pathname === "/lock-try") { /* ENGINE-LOCK-V3 wrong-PIN counter: only storage calls are awaited between get and put, so the input gate keeps each read-modify-write whole */
      const q = await request.json(), k = "lf:" + String(q.key || ""), now = Date.now();
      if (q.clear) { await this.state.storage.delete(k); return Response.json({ ok: true }); }
      const f = (await this.state.storage.get(k)) || { n: 0, until: 0 };
      if (f.until > now) return Response.json({ allow: false, retryInMs: f.until - now });
      f.n += 1; f.until = f.n > q.free ? now + Math.min(3600e3, 30e3 * Math.pow(2, f.n - q.free - 1)) : 0;
      await this.state.storage.put(k, f); return Response.json({ allow: true, n: f.n, until: f.until });
    }
    if (u.pathname === "/lock-key") { /* ENGINE-LOCK-V3 token key (audit Issue 6): 32 random bytes made once and kept here; get and put
      have no other await between them, so two first calls cannot make two keys */
      let k = await this.state.storage.get("lock-key");
      if (!/^[0-9a-f]{64}$/.test(String(k || ""))) { const b = new Uint8Array(32); crypto.getRandomValues(b); k = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join(""); await this.state.storage.put("lock-key", k); }
      return Response.json({ key: k });
    }
    const req = await request.json();
    const r = await this.run(req); const text = r.text || ""; const meta = Object.assign({}, r); delete meta.text;
    return new Response(text, { headers: { "X-Gate": JSON.stringify(meta) } });
  }
}

/* Worker-side helper: send one SportyBet request through the gate. */
let localGate = null;
export function gateMode(env) { return env && env.SB_GATE && typeof env.SB_GATE.idFromName === "function" ? "durable-object" : "in-process (one worker copy only)"; }
export async function sbGate(env, req) {
  if (gateMode(env) === "durable-object") {
    const stub = env.SB_GATE.get(env.SB_GATE.idFromName("tennis"));
    const r = await stub.fetch("https://gate/run", { method: "POST", body: JSON.stringify(req) });
    let meta; try { meta = JSON.parse(r.headers.get("X-Gate") || "{}"); } catch (_e) { meta = { gate: "error", error: "gate_reply_unreadable" }; }
    meta.text = await r.text(); return meta;
  }
  if (!localGate) localGate = new SbGate(null, env);
  return localGate.run(req);
}
export async function gateStatus(env) {
  if (gateMode(env) === "durable-object") { const stub = env.SB_GATE.get(env.SB_GATE.idFromName("tennis")); return (await stub.fetch("https://gate/status")).json(); }
  if (!localGate) localGate = new SbGate(null, env);
  return localGate.status();
}
export function _resetLocalGate() { localGate = null; }
/* JSON read through the gate: { body } or { error, reason, retryAt } */
export async function sbJson(env, path, opt) {
  const r = await sbGate(env, Object.assign({ path, method: "GET", kind: "read", reuseMs: 0, maxWaitMs: 30000 }, opt || {}));
  if (r.gate !== "ok") return { error: "gate_" + r.gate, reason: r.reason || r.error || null, retryAt: r.retryAt || null };
  let body; try { body = JSON.parse(r.text); } catch (_e) { return { error: "sportybet_http_" + r.status + "_not_json", reason: String(r.text || "").slice(0, 160) }; }
  if (!body || body.bizCode !== 10000) return { error: "sportybet_bizcode_" + (body && body.bizCode), reason: body && (body.message || body.innerMsg) || null };
  return { body, at: r.at, reused: !!r.reused };
}
