/* Design: The PIN lives only in this worker's secrets; one lock is shared by every engine. */
const TTL_MS = 12 * 3600e3, FREE_TRIES = 4, FREE_TRIES_ALL = 20;
const enc = (s) => new TextEncoder().encode(String(s));
const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(t) { return hex(await crypto.subtle.digest("SHA-256", enc(t))); }
async function hmacHex(key, msg) { const k = await crypto.subtle.importKey("raw", enc(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return hex(await crypto.subtle.sign("HMAC", k, enc(msg))); }
function sameHex(a, b) { a = String(a || ""); b = String(b || ""); if (a.length !== b.length || !a.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

export function createEngineLock(opt) {
  const salt = String(opt && opt.salt || "engine"), vars = (opt && opt.pinVars) || ["ENGINE_PIN"];
  const bucket = (env) => (opt && typeof opt.bucket === "function" ? opt.bucket(env) : env && env.BRAIN_BUCKET) || null;
  const passed = new WeakSet();
  const pinOf = (env) => { for (const k of vars) { const v = String(env && env[k] || "").trim(); if (/^\d{4,8}$/.test(v)) return v; } return ""; };
  /* a PIN is saved but it is no PIN (not 4 to 8 digits): the engine stays shut and says so, it never stands open without a word */
  const badPin = (env) => !pinOf(env) && vars.some((k) => String(env && env[k] || "").trim() !== "");
  const keyVar = (opt && opt.keyVar) || "ENGINE_LOCK_KEY", keyStore = opt && typeof opt.keyStore === "function" ? opt.keyStore : null;
  let storedKey = null, storedAt = 0;
  async function key(env) {
    const k = String(env && env[keyVar] || ""); if (k.length >= 32) return k + "|" + salt + "-lock-v3|" + pinOf(env);
    const st = keyStore ? keyStore(env) : null;
    /* LOCKED NOTE #540: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (keyStore && !st) return null; /* the place of the secret is not there: refused, never signed with the PIN alone */
    if (!st) return pinOf(env) + "|" + salt + "-lock-v3";
    if (!storedKey) { try { const j = await (await st.fetch("https://gate/lock-key", { method: "POST" })).json(); if (j && /^[0-9a-f]{64}$/.test(String(j.key))) { storedKey = j.key; storedAt = Date.now(); } } catch (_e) { } }
    return storedKey ? storedKey + "|" + salt + "-lock-v3|" + pinOf(env) : null;
  }
  const H = { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "*" };
  const J = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: H });
  async function makeToken(env, now) { const k = await key(env); if (!k) return null; const exp = now + TTL_MS, body = "v3." + exp; return { token: body + "." + await hmacHex(k, body), exp }; }
  async function valid(env, token, now) {
    const m = /^v3\.(\d{10,16})\.([0-9a-f]{64})$/.exec(String(token || "")); if (!m || !(Number(m[1]) > (now || Date.now()))) return false;
    const k = await key(env); if (!k) return false;
    if (sameHex(m[2], await hmacHex(k, "v3." + m[1]))) return true;
    /* the secret may have been made anew since this copy of it: it is read again, once a minute at most */
    /* LOCKED NOTE #559: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!storedKey || Date.now() - storedAt < 60e3) return false;
    storedKey = null; const k2 = await key(env); return !!k2 && k2 !== k && sameHex(m[2], await hmacHex(k2, "v3." + m[1]));
  }
  async function route(request, env, url) {
    if (!url.pathname.startsWith("/lock/v1/")) return null;
    const now = Date.now(), bad = badPin(env), configured = bad || !!pinOf(env);
    if (url.pathname === "/lock/v1/check") return configured ? J({ ok: true, configured: true, valid: !bad && await valid(env, url.searchParams.get("token"), now) }) : J({ ok: true, configured: false });
    if (url.pathname !== "/lock/v1/unlock" || request.method !== "POST") return J({ ok: false, error: "not_found" }, 404);
    /* the PIN can be typed on the engine's own page only (also on the copy of it that this server hands out): another website the owner visits can neither try PINs nor read an answer. Without an Origin it is one of our own jobs */
    /* LOCKED NOTE #816: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const from = request.headers.get("Origin"); if (from && from !== "https://bitplugceo.github.io" && from !== url.origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(from)) return J({ ok: false, configured, error: "not_the_engines_page" }, 403);
    if (!configured) return J({ ok: false, configured: false });
    if (bad) return J({ ok: false, configured: true, error: "pin_not_4_to_8_digits" }, 503);
    let body = null; try { body = JSON.parse((await request.text()).slice(0, 200)); } catch (_e) { body = null; }
    const pin = String(body && body.pin || ""), ip = request.headers.get("CF-Connecting-IP") || "unknown", B = bucket(env);
    const failKey = "lock/v1/fails/" + (await sha256Hex(salt + "-lock|" + ip)).slice(0, 32);
    const tries = opt && typeof opt.tries === "function" ? opt.tries(env) : null;
    let t = null, fails = { n: 0, until: 0 };
    /* LOCKED NOTE #131: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* the try is counted before the PIN is looked at, and only one of several at the same moment gets its place */
    const count = async (k, free, quiet) => {
      let f = { n: 0, until: 0 };
      for (let i = 0; i < 5; i++) {
        let o = null; try { o = await B.get(k); f = (o && JSON.parse(await o.text())) || { n: 0, until: 0 }; } catch (_e) { f = { n: 0, until: 0 }; }
        if (Number(f.until) > now) return { wait: Number(f.until) - now };
        if (quiet && now - (Number(f.at) || now) > quiet) f = { n: 0, until: 0 };
        f = { n: (Number(f.n) || 0) + 1, until: 0, at: now }; if (f.n > free) f.until = now + Math.min(3600e3, 30e3 * Math.pow(2, f.n - free - 1));
        try { if (await B.put(k, JSON.stringify(f), { onlyIf: o ? { etagMatches: o.etag } : { etagDoesNotMatch: "*" } }) !== null) return f; } catch (_e) {} /* null: somebody else was first */
      }
      return { wait: 5000 };
    };
    if (!B && !tries) return J({ ok: false, configured: true, error: "lock_unavailable" }, 503); /* without a place to count the tries nobody is let in */
    if (tries) { try { t = await (await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: failKey, free: FREE_TRIES }) })).json(); } catch (_e) { t = null; } }
    if (t) { if (!t.allow) return J({ ok: false, configured: true, locked: true, retryInMs: t.retryInMs }, 429); }
    else { fails = await count(failKey, FREE_TRIES); if (fails.wait) return J({ ok: false, configured: true, locked: true, retryInMs: fails.wait }, 429); }
    /* and all callers together: many addresses do not make many more tries. A day without a wrong one starts it anew */
    /* LOCKED NOTE #490: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const allKey = "lock/v1/fails/all"; let all = null;
    if (t) { try { all = await (await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: allKey, free: FREE_TRIES_ALL }) })).json(); if (!all.allow) all = { wait: all.retryInMs }; } catch (_e) { all = { wait: 5000 }; } } else all = await count(allKey, FREE_TRIES_ALL, 864e5);
    if (all.wait) return J({ ok: false, configured: true, locked: true, retryInMs: all.wait }, 429);
    const good = /^\d{4,8}$/.test(pin) && sameHex(await sha256Hex(salt + "-pin|" + pin), await sha256Hex(salt + "-pin|" + pinOf(env)));
    if (good) {
      if (t) { try { await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: failKey, clear: true }) }); await tries.fetch("https://gate/lock-try", { method: "POST", body: JSON.stringify({ key: allKey, clear: true }) }); } catch (_e) { } }
      else {
        try { await B.delete(failKey); } catch (_e) { }
        try { const o = await B.get(allKey), f = (o && JSON.parse(await o.text())) || null; if (f) await B.put(allKey, JSON.stringify({ n: Math.max(0, (Number(f.n) || 0) - 1), until: 0, at: f.at }), { onlyIf: { etagMatches: o.etag } }); } catch (_e) { } /* a right PIN is no wrong try */
      }
      const tk = await makeToken(env, now); if (!tk) return J({ ok: false, configured: true, error: "lock_key_unavailable" }, 503);
      return J({ ok: true, configured: true, token: tk.token, exp: tk.exp });
    }
    if (!t) t = fails;
    /* LOCKED NOTE #787: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    return J({ ok: false, configured: true, wrong: true, triesLeft: Math.max(0, FREE_TRIES + 1 - t.n), retryInMs: Math.max(t.until, all.until) ? Math.max(t.until, all.until) - now : 0 }, 403);
  }
  async function gate(request, env, url) {
    let lk = url.searchParams.get("lk");
    if (lk !== null) { url = new URL(url.toString()); url.searchParams.delete("lk"); request = new Request(url.toString(), request); }
    if (!pinOf(env) && !badPin(env) || request.method === "OPTIONS" || url.pathname.startsWith("/lock/v1/") || url.pathname === "/health") { passed.add(request); return { request, url }; }
    /* LOCKED NOTE #607: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const head = String(request.headers.get("X-Engine-Proxy-Token") || ""), tok = lk && (!head || await valid(env, lk, Date.now())) ? String(lk) : head; /* an old token in the address does not stand in the way of a good one beside it */
    /* LOCKED NOTE #441: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (tok && pinOf(env) && await valid(env, tok, Date.now())) { passed.add(request); return { request, url }; }
    return { response: J({ ok: false, error: "pin_required", locked: true }, 401) };
  }
  const allowed = (request, env) => !pinOf(env) && !badPin(env) || passed.has(request);
  return { pinOf, configured: (env) => badPin(env) || !!pinOf(env), route, gate, valid, makeToken, allowed };
}
