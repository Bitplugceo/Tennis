/* ENGINE-LOCK-V3 tests: atomic wrong-PIN counter (SbGate /lock-try) and the token key secret, each with its fallback
   while the binding or the secret is missing. Synthetic PIN and a random key only; nothing is sent anywhere.
   node tests/lock.test.mjs */
import crypto from "node:crypto";
import { createEngineLock } from "../worker/engine-lock.js";
import { SbGate } from "../worker/gate.js";

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log("FAIL: " + name); } };
let clock = 1766000000000; const realNow = Date.now; Date.now = () => clock;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mem = new Map();
const storage = { async get(k) { await sleep(3); return mem.get(k); }, async put(k, v) { await sleep(3); mem.set(k, v); }, async delete(k) { await sleep(3); mem.delete(k); } };
const gate = new SbGate({ storage }, {});
let chain = Promise.resolve(); /* one call at a time, as one Durable Object's input gate */
const stub = { fetch: (u, init) => { const p = chain.then(() => gate.fetch(new Request(u, init))); chain = p.catch(() => {}); return p; } };
/* a fake R2 bucket whose get/put interleave, as R2 does between requests */
const r2mem = new Map();
const bucket = { async get(k) { await sleep(3); return r2mem.has(k) ? { text: async () => r2mem.get(k) } : null; }, async put(k, v) { await sleep(3); r2mem.set(k, v); }, async delete(k) { await sleep(3); r2mem.delete(k); } };

const PIN = "7305", KEY = crypto.randomBytes(32).toString("hex");
const call = async (lock, env, p, init) => { const u = new URL("https://w.example" + p); const r = await lock.route(new Request(u, init), env, u); return { status: r.status, body: await r.json() }; };
const unlock = (lock, env, pin) => call(lock, env, "/lock/v1/unlock", { method: "POST", body: JSON.stringify({ pin }), headers: { "CF-Connecting-IP": "203.0.113.7" } });
const check = (lock, env, tok) => call(lock, env, "/lock/v1/check?token=" + encodeURIComponent(tok), { method: "GET" });
const wrong = (i) => String(1000 + i).padStart(4, "0");
const offline = (tok) => { const m = /^v3\.(\d+)\.([0-9a-f]{64})$/.exec(tok); for (let i = 0; i < 10000; i++) { const p = String(i).padStart(4, "0"); if (crypto.createHmac("sha256", p + "|tn-lock-v3").update("v3." + m[1]).digest("hex") === m[2]) return p; } return null; };

/* 1. counter bound and key secret set */
const env = { TN_ENGINE_PIN: PIN, TN_LOCK_KEY: KEY };
const L = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", tries: () => stub, bucket: () => bucket });
let res = await Promise.all(Array.from({ length: 12 }, (_, i) => unlock(L, env, wrong(i))));
ok("parallel wrong PINs cannot skip the counter: 4 free tries + 1, then 429", res.filter((r) => r.status === 403).length === 5 && res.filter((r) => r.status === 429).length === 7);
let r = await unlock(L, env, PIN); ok("right PIN during the wait is refused", r.status === 429);
clock += 3600e3 + 1000; r = await unlock(L, env, PIN);
ok("right PIN after the wait gives a token and clears the counter", r.status === 200 && !!r.body.token && mem.size === 0);
const tok = r.body.token;
ok("fresh token is valid", (await check(L, env, tok)).body.valid === true);
ok("with the key secret a token does not give the PIN away offline", offline(tok) === null);
ok("a PIN change signs the token out", (await check(L, Object.assign({}, env, { TN_ENGINE_PIN: "6150" }), tok)).body.valid === false);
ok("a key change signs the token out", (await check(L, Object.assign({}, env, { TN_LOCK_KEY: crypto.randomBytes(32).toString("hex") }), tok)).body.valid === false);
ok("the R2 counter is not used while the Durable Object counter answers", r2mem.size === 0);

/* 2. a lock with no key secret and no key store (local only): the PIN-only key */
const envNoKey = { TN_ENGINE_PIN: PIN };
r = await unlock(L, envNoKey, PIN);
ok("without TN_LOCK_KEY unlock still works", r.status === 200 && !!r.body.token);
ok("without TN_LOCK_KEY the token is valid", (await check(L, envNoKey, r.body.token)).body.valid === true);
ok("a short key is not used (PIN-only key until a real secret is set)", (await check(L, Object.assign({}, envNoKey, { TN_LOCK_KEY: "short" }), r.body.token)).body.valid === true);
ok("a token made without the key is refused once the key is set", (await check(L, env, r.body.token)).body.valid === false);

/* 2b. no key secret, key store bound (the deployed worker): a random key made once in the Durable Object (audit Issue 6) */
const LK = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", tries: () => stub, keyStore: () => stub, bucket: () => bucket });
r = await unlock(LK, envNoKey, PIN);
ok("key store: unlock works without TN_LOCK_KEY", r.status === 200 && !!r.body.token);
const tokK = r.body.token;
ok("key store: the token is valid", (await check(LK, envNoKey, tokK)).body.valid === true);
ok("key store: the token does not give the PIN away offline", offline(tokK) === null);
ok("key store: the key is kept in the Durable Object", /^[0-9a-f]{64}$/.test(String(mem.get("lock-key"))));
const LK2 = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", keyStore: () => stub });
ok("key store: another worker copy accepts the same token", (await check(LK2, envNoKey, tokK)).body.valid === true);
ok("key store: a PIN change signs the token out", (await check(LK2, { TN_ENGINE_PIN: "6150" }, tokK)).body.valid === false);
const keyBefore = mem.get("lock-key"); await Promise.all([1, 2, 3].map(() => stub.fetch("https://gate/lock-key", { method: "POST" })));
ok("key store: the key is made once and never replaced", mem.get("lock-key") === keyBefore);
const LKdown = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", keyStore: () => ({ fetch: async () => { throw new Error("down"); } }), bucket: () => bucket });
r = await unlock(LKdown, envNoKey, PIN);
ok("key store unreachable: unlock fails closed (503), never a PIN-only token", r.status === 503 && r.body.error === "lock_key_unavailable");
ok("key store unreachable: no token is valid", (await check(LKdown, envNoKey, tokK)).body.valid === false);
mem.delete("lock-key");

/* 3. fallback: no Durable Object counter -> the R2 counter as before */
clock += 3600e3 * 2; mem.clear();
const L2 = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", bucket: () => bucket });
for (let i = 0; i < 5; i++) r = await unlock(L2, env, wrong(i));
ok("without the counter binding wrong PINs are still counted in R2", r.status === 403 && r.body.triesLeft === 0 && r2mem.size === 2 && r2mem.has("lock/v1/fails/all")) /* this caller, and all callers together */;
r = await unlock(L2, env, wrong(9)); ok("without the counter binding the R2 back-off still applies", r.status === 429);
clock += 3600e3 + 1000; r = await unlock(L2, env, PIN);
ok("without the counter binding the right PIN still unlocks and clears R2", r.status === 200 && [...r2mem.keys()].join() === "lock/v1/fails/all");
/* a counter that throws falls back to R2 instead of failing the unlock */
const L3 = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", tries: () => ({ fetch: async () => { throw new Error("down"); } }), bucket: () => bucket });
r = await unlock(L3, env, PIN); ok("a failing counter falls back to R2 and the right PIN unlocks", r.status === 200);

/* 4. the lock instance binds the counter and the key */
const { TN_LOCK } = await import("../worker/lock-instance.js");
r = await unlock(TN_LOCK, { TN_ENGINE_PIN: PIN, TN_LOCK_KEY: KEY, SB_GATE: { idFromName: (n) => n, get: () => stub } }, PIN);
ok("TN_LOCK unlocks through the SB_GATE counter", r.status === 200);
ok("TN_LOCK keys tokens with TN_LOCK_KEY", offline(r.body.token) === null);
r = await unlock(TN_LOCK, { TN_ENGINE_PIN: PIN, SB_GATE: { idFromName: (n) => n, get: () => stub } }, PIN);
ok("TN_LOCK without TN_LOCK_KEY keys tokens with the Durable Object key", r.status === 200 && offline(r.body.token) === null);

Date.now = realNow;
console.log(`lock tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
