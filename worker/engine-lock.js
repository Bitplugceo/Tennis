/* ENGINE-LOCK-V3 (owner order 18 Dec 2026: "all the locked must use cloudflare too"): the basketball lock
   (BB-PIN-LOCK-V3), shared by the tennis, table tennis and ice hockey workers.
   - The PIN lives only in this Worker (secret, 4-8 digits). Without the secret there is no lock (configured: false).
   - POST /lock/v1/unlock {pin} -> { token, exp } valid 12 h (HMAC of the expiry, keyed by a long random key together with the PIN: the TN_LOCK_KEY secret when it is set, otherwise a random key the
     worker makes once and keeps in its gate Durable Object, so a token never gives the PIN away. Changing the PIN signs everyone out). 4 free wrong tries per IP, then 30 s, 1 min, 2 min ... up to 1 h.
   - GET /lock/v1/check?token= -> { configured, valid }.
   - Every other route (except CORS preflights and the bare /health) needs the token: query lk= (no preflight, so no
     extra Cloudflare request) or header X-Engine-Proxy-Token. A missing or expired token gets 401 pin_required.
   - The worker's own cron and Durable Objects never come through here, so background work is unaffected. */
const TTL_MS = 12 * 3600e3, FREE_TRIES = 4;
const enc = (s) => new TextEncoder().encode(String(s));
const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(t) { return hex(await crypto.subtle.digest("SHA-256", enc(t))); }
async function hmacHex(key, msg) { const k = await crypto.subtle.importKey("raw", enc(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return hex(await crypto.subtle.sign("HMAC", k, enc(msg))); }
function sameHex(a, b) { a = String(a || ""); b = String(b || ""); if (a.length !== b.length || !a.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

/* opt: { pinVars: [secret names, first 4-8 digit value wins], salt: "tn" | "tt" | "ih", bucket: (env) => R2 bucket or null } */
export function createEngineLock(opt) {
  const salt = String(opt && opt.salt || "engine"), vars = (opt && opt.pinVars) || ["ENGINE_PIN"];
  const bucket = (env) => (opt && typeof opt.bucket === "function" ? opt.bucket(env) : env && env.BRAIN_BUCKET) || null;
  const passed = new WeakSet();
  const pinOf = (env) => { for (const k of vars) { const v = String(env && env[k] || "").trim(); if (/^\d{4,8}$/.test(v)) return v; } return ""; };
  /* Token key (audit Issue 6): a random key of 32+ characters together with the PIN, so a token never gives the PIN away offline.
     The key is the Worker secret opt.keyVar when it is set; otherwise one the worker makes once and keeps in a Durable Object
     (opt.keyStore, POST /lock-key), so no setup is needed. With a key store bound but unreachable, unlock answers 503 and no
     token is valid (fail closed). Only a lock with neither (local tests) keeps the PIN-only key. */
  const keyVar = (opt && opt.keyVar) || "ENGINE_LOCK_KEY", keyStore = opt && typeof opt.keyStore === "function" ? opt.keyStore : null;
  let storedKey = null; /* the Durable Object key, read once per worker copy */
  async function key(env) {
    const k = String(env && env[keyVar] || ""); if (k.length >= 32) return k + "|" + salt + "-lock-v3|" + pinOf(env);
    const st = keyStore ? keyStore(env) : null;
    if (!st) return pinOf(env) + "|" + salt + "-lock-v3";
    if (!storedKey) { try { const j = await (await st.fetch("https://gate/lock-key", { method: "POST" })).json(); if (j && /^[0-9a-f]{64}$/.test(String(j.key))) storedKey = j.key; } catch (_e) { /* unreachable: fail closed below */ } }
    return storedKey ? storedKey + "|" + salt + "-lock-v3|" + pinOf(env) : null;
  }
  const H = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "*" };
  const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: H });
  async function makeToken(env, now) { const k = await key(env); if (!k) return null; const exp = now + TTL_MS, body = "v3." + exp; return { token: body + "." + await hmacHex(k, body), exp }; }
  async function valid(env, token, now) {
    const m = /^v3\.(\d{10,16})\.([0-9a-f]{64})$/.exec(String(token || "")); if (!m || !(Number(m[1]) > (now || Date.now()))) return false;
    const k = await key(env); if (!k) return false;
    return sameHex(m[2], await hmacHex(k, "v3." + m[1]));
  }
  /* /lock/v1/* -> Response; anything else -> null */
  async function route(request, env, url) {
    if (!url.pathname.startsWith("/lock/v1/")) return null;
    const now = Date.now(), configured = !!pinOf(env);
    if (url.pathname === "/lock/v1/check") return configured ? J({ ok: true, configured: true, valid: await valid(env, url.searchParams.get("token"), now) }) : J({ ok: true, configured: false });
    if (url.pathname !== "/lock/v1/unlock" || request.method !== "POST") return J({ ok: false, error: "not_found" }, 404);
    if (!configured) return J({ ok: false, configured: false });
    let body = null; try { body = JSON.parse((await request.text()).slice(0, 200)); } catch (_e) { body = null; }
    const pin = String(body && body.pin || ""), ip = request.headers.get("CF-Connecting-IP") || "unknown", B = bucket(env);
    const failKey = "lock/v1/fails/" + (await sha256Hex(salt + "-lock|" + ip)).slice(0, 32);
    /* wrong-PIN counter: the atomic Durable Object counter when it is bound (parallel guesses cannot skip it);
       without it, or if it fails, the R2 counter as before */
    const tries = opt && typeof opt.tries === "function" ? opt.tries(env) : null;
    let t = null, fails = { n: 0, until: 0 };
    if (tries) { try { t = await (await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: failKey, free: FREE_TRIES }) })).json(); } catch (_e) { t = null; } }
    if (t) { if (!t.allow) return J({ ok: false, configured: true, locked: true, retryInMs: t.retryInMs }, 429); }
    else {
      if (B) { try { const o = await B.get(failKey); if (o) fails = JSON.parse(await o.text()) || fails; } catch (_e) { /* keep defaults */ } }
      if (Number(fails.until) > now) return J({ ok: false, configured: true, locked: true, retryInMs: Number(fails.until) - now }, 429);
    }
    const good = /^\d{4,8}$/.test(pin) && sameHex(await sha256Hex(salt + "-pin|" + pin), await sha256Hex(salt + "-pin|" + pinOf(env)));
    if (good) {
      if (t) { try { await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: failKey, clear: true }) }); } catch (_e) { /* harmless */ } }
      else if (B && fails.n) { try { await B.delete(failKey); } catch (_e) { /* harmless */ } }
      const tk = await makeToken(env, now); if (!tk) return J({ ok: false, configured: true, error: "lock_key_unavailable" }, 503);
      return J({ ok: true, configured: true, token: tk.token, exp: tk.exp });
    }
    if (!t) {
      fails.n = (Number(fails.n) || 0) + 1;
      fails.until = fails.n > FREE_TRIES ? now + Math.min(3600e3, 30e3 * Math.pow(2, fails.n - FREE_TRIES - 1)) : 0;
      if (B) { try { await B.put(failKey, JSON.stringify(fails)); } catch (_e) { /* harmless */ } }
      t = fails;
    }
    return J({ ok: false, configured: true, wrong: true, triesLeft: Math.max(0, FREE_TRIES - t.n), retryInMs: t.until ? t.until - now : 0 }, 403);
  }
  /* -> { response } when refused, else { request, url } with lk= removed (so caches and routes see the plain URL) */
  async function gate(request, env, url) {
    let lk = url.searchParams.get("lk");
    if (lk !== null) { url = new URL(url.toString()); url.searchParams.delete("lk"); request = new Request(url.toString(), request); }
    if (!pinOf(env) || request.method === "OPTIONS" || url.pathname.startsWith("/lock/v1/") || url.pathname === "/health") { passed.add(request); return { request, url }; }
    const tok = String(lk || request.headers.get("X-Engine-Proxy-Token") || "");
    if (tok && await valid(env, tok, Date.now())) { passed.add(request); return { request, url }; }
    return { response: J({ ok: false, error: "pin_required", locked: true }, 401) };
  }
  /* true for a request that came through gate() (always true without a PIN) */
  const allowed = (request, env) => !pinOf(env) || passed.has(request);
  return { pinOf, configured: (env) => !!pinOf(env), route, gate, valid, makeToken, allowed };
}
