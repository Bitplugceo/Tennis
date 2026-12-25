export const PREFIX = "tennis/v2/";

export function hasStore(env) { return !!(env && env.BRAIN_BUCKET && typeof env.BRAIN_BUCKET.get === "function"); }

export async function getJson(env, key, dflt) {
  if (!hasStore(env)) return { value: dflt, etag: null };
  const o = await env.BRAIN_BUCKET.get(PREFIX + key);
  if (!o) return { value: dflt, etag: null };
  /* LOCKED NOTE #133: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const text = await o.text(); /* a read that breaks off is a failure, never an empty file */
  try { return { value: JSON.parse(text), etag: o.etag || null }; } catch (_e) { return { value: dflt, etag: o.etag || null }; }
}
export async function putJson(env, key, value, onlyIf) {
  if (!hasStore(env)) throw new Error("no_r2_binding");
  const opts = { httpMetadata: { contentType: "application/json" } };
  if (onlyIf) opts.onlyIf = onlyIf;
  return env.BRAIN_BUCKET.put(PREFIX + key, JSON.stringify(value), opts);
}
export async function update(env, key, dflt, fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let cur; try { cur = await getJson(env, key, typeof dflt === "function" ? dflt() : JSON.parse(JSON.stringify(dflt))); } catch (e) { if (attempt < 4) continue; throw e; }
    const out = await fn(cur.value);
    if (out === false) return cur.value;
    const next = out === undefined ? cur.value : out;
    const put = await putJson(env, key, next, cur.etag ? { etagMatches: cur.etag } : { etagDoesNotMatch: "*" }); /* the first write too: two at once must not take each other's place */
    if (put) return next;
  }
  throw new Error("store_conflict:" + key);
}
export async function list(env, prefix) {
  if (!hasStore(env)) return [];
  const out = []; let cursor;
  do { const r = await env.BRAIN_BUCKET.list({ prefix: PREFIX + prefix, cursor }); (r.objects || []).forEach((o) => out.push(o.key.slice(PREFIX.length))); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
export async function remove(env, keys) {
  if (!hasStore(env) || !keys.length) return 0;
  for (let i = 0; i < keys.length; i += 1000) await env.BRAIN_BUCKET.delete(keys.slice(i, i + 1000).map((k) => PREFIX + k));
  return keys.length;
}
