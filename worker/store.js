/* R2 JSON store for the tennis worker (bucket binding BRAIN_BUCKET, every key under tennis/v2/).
   update() is read-modify-write guarded by the object's etag, retried on a concurrent write. The FIRST write of a new key
   is unconditional, so two first writes of one day file at the same moment keep only one side's rows; the page sends
   again any row that a full pull does not return (pullWorkerPicks, tnV2LedgerSync), so nothing is lost for good. */
export const PREFIX = "tennis/v2/";

export function hasStore(env) { return !!(env && env.BRAIN_BUCKET && typeof env.BRAIN_BUCKET.get === "function"); }

export async function getJson(env, key, dflt) {
  if (!hasStore(env)) return { value: dflt, etag: null };
  const o = await env.BRAIN_BUCKET.get(PREFIX + key);
  if (!o) return { value: dflt, etag: null };
  try { return { value: JSON.parse(await o.text()), etag: o.etag || null }; } catch (_e) { return { value: dflt, etag: o.etag || null, corrupt: true }; }
}
export async function putJson(env, key, value, onlyIf) {
  if (!hasStore(env)) throw new Error("no_r2_binding");
  const opts = { httpMetadata: { contentType: "application/json" } };
  if (onlyIf) opts.onlyIf = onlyIf;
  return env.BRAIN_BUCKET.put(PREFIX + key, JSON.stringify(value), opts);
}
/* fn(value) mutates or returns a new value; returning false skips the write. */
export async function update(env, key, dflt, fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await getJson(env, key, typeof dflt === "function" ? dflt() : JSON.parse(JSON.stringify(dflt)));
    const out = await fn(cur.value);
    if (out === false) return cur.value;
    const next = out === undefined ? cur.value : out;
    const put = await putJson(env, key, next, cur.etag ? { etagMatches: cur.etag } : null /* first write of a key: unconditional */);
    if (put) return next; /* R2 returns null when the precondition failed */
  }
  throw new Error("store_conflict:" + key);
}
export async function list(env, prefix) {
  if (!hasStore(env)) return [];
  const out = []; let cursor;
  do { const r = await env.BRAIN_BUCKET.list({ prefix: PREFIX + prefix, cursor }); (r.objects || []).forEach((o) => out.push(o.key.slice(PREFIX.length))); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
/* delete keys (each under PREFIX), at most 1000 per R2 call */
export async function remove(env, keys) {
  if (!hasStore(env) || !keys.length) return 0;
  for (let i = 0; i < keys.length; i += 1000) await env.BRAIN_BUCKET.delete(keys.slice(i, i + 1000).map((k) => PREFIX + k));
  return keys.length;
}
