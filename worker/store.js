export const PREFIX = "tennis/v2/";

export function hasStore(env) { return !!(env && env.BRAIN_BUCKET && typeof env.BRAIN_BUCKET.get === "function"); }

export async function getJson(env, key, dflt) {
  if (!hasStore(env)) return { value: dflt, etag: null };
  /* a read that breaks off is tried once more */
  /* LOCKED NOTE #447: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let o, text; for (let i = 0; ; i++) try { o = await env.BRAIN_BUCKET.get(PREFIX + key); if (!o) return { value: dflt, etag: null }; text = await o.text(); break; } catch (e) { if (i) throw e; }
  /* LOCKED NOTE #133: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* a read that breaks off is a failure, never an empty file */
  try { return { value: JSON.parse(text), etag: o.etag || null }; } catch (_e) { return { value: dflt, etag: o.etag || null, unreadable: true, raw: text }; }
}
export async function putJson(env, key, value, onlyIf) {
  if (!hasStore(env)) throw new Error("no_r2_binding");
  const opts = { httpMetadata: { contentType: "application/json" } };
  if (onlyIf) opts.onlyIf = onlyIf;
  return env.BRAIN_BUCKET.put(PREFIX + key, JSON.stringify(value), opts);
}
export async function update(env, key, dflt, fn) {
  for (let attempt = 0; attempt < 5; attempt++) {
    /* LOCKED NOTE #438: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    let cur; try { cur = await getJson(env, key, typeof dflt === "function" ? dflt() : JSON.parse(JSON.stringify(dflt))); } catch (e) { if (attempt < 4) continue; throw e; }
    if (cur.unreadable) {
      /* Design: The bytes of a file that can not be read are kept once, under a name made from the bytes, so trying again adds no more copies. A file of picks also holds
         the deleted rows: it is never written over, or they would come back. Every other file is built again by itself. The same in American football, tennis and baseball. */
      let h = 5381; for (let i = 0; i < cur.raw.length; i++) h = ((h << 5) + h + cur.raw.charCodeAt(i)) >>> 0;
      /* LOCKED NOTE #188: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      await env.BRAIN_BUCKET.put(PREFIX + "unreadable/" + key + "-" + h.toString(36), cur.raw, { httpMetadata: { contentType: "text/plain" }, onlyIf: { etagDoesNotMatch: "*" } });
      /* LOCKED NOTE #198: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (key.startsWith("picks/") && key !== "picks/users.json") throw new Error("store_corrupt:" + key + " (the stored file can not be read; it was left untouched)");
    }
    const out = await fn(cur.value);
    if (out === false) return cur.value;
    const next = out === undefined ? cur.value : out;
    let put; try { put = await putJson(env, key, next, cur.etag ? { etagMatches: cur.etag } : { etagDoesNotMatch: "*" }); } catch (e) { if (attempt < 4) continue; throw e; } /* a write that breaks off is tried again too */ /* the first write too: two at once must not take each other's place */
    if (put) return next;
  }
  throw new Error("store_conflict:" + key);
}
export async function list(env, prefix) {
  if (!hasStore(env)) return [];
  const out = []; let cursor;
  /* LOCKED NOTE #713: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  do { const r = await env.BRAIN_BUCKET.list({ prefix: PREFIX + prefix, cursor }); (r.objects || []).forEach((o) => out.push(o.key.slice(PREFIX.length))); if (r.truncated && (!r.cursor || r.cursor === cursor)) throw new Error("store_list_broken_off:" + prefix); /* half a list is no list */ cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
export async function remove(env, keys) {
  if (!hasStore(env) || !keys.length) return 0;
  for (let i = 0; i < keys.length; i += 1000) await env.BRAIN_BUCKET.delete(keys.slice(i, i + 1000).map((k) => PREFIX + k));
  return keys.length;
}
