/* Day-sharded R2 storage for rows that keep arriving (picks, prediction ledger).
   One file per UTC day of the match start: <kind>/YYYY-MM-DD.json = { rows: { key: row } }.
   Why: a single picks.json / ledger.json grows with every automatic prediction (about 2-4 KB a match), and every
   request read and rewrote the whole file. Past a few MB that no longer fits the free plan's 10 ms CPU per request.
   With day files a request only touches the days it asks for, and retention is a plain delete of old days. */
import { getJson, update, list, remove } from "./store.js";

export const DAY = 864e5;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
export const shardKey = (kind, t) => kind + "/" + dayOf(Number(t) > 0 ? Number(t) : Date.now()) + ".json";
const SHARD_RE = (kind) => new RegExp("^" + kind + "/(\\d{4}-\\d{2}-\\d{2})\\.json$");

/* every day key from `from` to `to` (inclusive), newest last */
export function dayKeys(kind, from, to) {
  const out = []; let t = Date.parse(dayOf(from) + "T00:00:00Z"); const end = Date.parse(dayOf(to) + "T00:00:00Z");
  for (; t <= end && out.length < 400; t += DAY) out.push(kind + "/" + dayOf(t) + ".json");
  return out;
}

/* All rows whose day lies in [from, to]. A short range reads each day directly; a long one lists first so missing
   days cost nothing. Rows that moved day (a start time changed) can sit in two files: the newest copy wins. */
export async function readRange(env, kind, from, to, keyOf, atOf) {
  let keys = dayKeys(kind, from, to);
  if (keys.length > 8) { const have = new Set(await list(env, kind + "/")); keys = keys.filter((k) => have.has(k)); }
  const out = new Map();
  for (const k of keys) {
    const { value } = await getJson(env, k, null); if (!value || !value.rows) continue;
    Object.values(value.rows).forEach((r) => { const id = keyOf(r); const ex = out.get(id); if (!ex || (atOf(r) || 0) >= (atOf(ex) || 0)) out.set(id, r); });
  }
  return [...out.values()];
}

/* Write rows into their day files: fn(existing, incoming) returns the row to store, or undefined to keep existing. */
export async function writeRows(env, kind, rows, keyOf, timeOf, fn) {
  const byDay = new Map();
  rows.forEach((r) => { const k = shardKey(kind, timeOf(r)); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(r); });
  for (const [k, list2] of byDay) {
    await update(env, k, { rows: {} }, (v) => {
      v.rows = v.rows || {}; let changed = false;
      list2.forEach((r) => { const id = keyOf(r), next = fn(v.rows[id], r); if (next !== undefined) { v.rows[id] = next; changed = true; } });
      if (!changed) return false;
    });
  }
}

/* One-time move of a legacy single file into day files (then the legacy file is deleted). */
export async function migrateLegacy(env, kind, legacyKey, keyOf, timeOf) {
  const { value } = await getJson(env, legacyKey, null);
  if (!value) return 0;
  const rows = Object.values(value.rows || {});
  if (rows.length) await writeRows(env, kind, rows, keyOf, timeOf, (ex, r) => (ex && (ex.at || 0) > (r.at || 0) ? undefined : r));
  await remove(env, [legacyKey]);
  return rows.length;
}

/* Delete day files older than keepDays. */
export async function pruneShards(env, kind, keepDays, now) {
  const cut = dayOf((now || Date.now()) - keepDays * DAY), re = SHARD_RE(kind);
  const old = (await list(env, kind + "/")).filter((k) => { const m = re.exec(k); return m && m[1] < cut; });
  return remove(env, old);
}

/* Rewrite every day file of a kind once: fn(row) returns the row to keep (changed or not), or null to delete it.
   Used for a one-time clean-up (markets removed from the engine). Files that do not change are not written. */
export async function purgeRows(env, kind, fn) {
  const re = SHARD_RE(kind), keys = (await list(env, kind + "/")).filter((k) => re.test(k)); let removed = 0, changedRows = 0, files = 0;
  for (const k of keys) {
    let r0 = 0, c0 = 0, f0 = 0; /* this file's counts, reset on every attempt: update() runs the callback again after a conflict */
    await update(env, k, { rows: {} }, (v) => {
      r0 = 0; c0 = 0; f0 = 0;
      v.rows = v.rows || {}; let changed = false;
      Object.keys(v.rows).forEach((id) => { const before = JSON.stringify(v.rows[id]), next = fn(v.rows[id]); if (next === null) { delete v.rows[id]; r0++; changed = true; } else if (JSON.stringify(next) !== before) { v.rows[id] = next; c0++; changed = true; } });
      if (!changed) return false; f0 = 1;
    });
    removed += r0; changedRows += c0; files += f0;
  }
  return { files, removed, changed: changedRows };
}
