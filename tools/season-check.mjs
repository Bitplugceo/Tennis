/* Design: Are the stored past matches right? Random stored matches of the ATP and WTA tours (retirements out) are held against a second public source: ESPN's list of the same
   day, found by the names of both players. The score of every set must be the same. Reads only, prints totals only.
   CF_TOKEN=... R2_BUCKET=... node tools/season-check.mjs [--n=20] */
import { fileURLToPath } from "url"; import { openStore } from "./r2-store.mjs"; import { openSeasons, TS_PREFIX, DAY } from "./season-store.mjs";
const plainName = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ").filter((w) => w.length > 1);
/* the same person: every word of the shorter name stands in the longer one, whatever the order */
/* LOCKED NOTE #745: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const initialsOf = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ").filter((w) => w.length === 1);
/* an initial must fit a first name of the other one: A. and J. of one family are two people */
const fits = (a, b) => { const x = plainName(a), y = plainName(b), over = y.filter((w) => !x.includes(w)), i = initialsOf(a), j = initialsOf(b); return !i.length || (over.length ? i.some((c) => over.some((w) => w[0] === c)) : !j.length || i.some((c) => j.includes(c))); };
/* LOCKED NOTE #868: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export function samePerson(a, b) { if (!fits(a, b) || !fits(b, a)) return false; const x = plainName(a), y = plainName(b), [s, l] = x.length <= y.length ? [x, y] : [y, x]; return s.length > 0 && (s.some((w) => w.length > 2) || s.length > 1 && s.length === l.length) && s.every((w) => l.includes(w)) && (s.length > 1 || l.length === 1); }
/* ESPN's answer -> [{ a, b, sets: [[x, y], ...] }], finished matches only */
export function espnMatches(js) {
  const out = []; for (const e of (js && js.events) || []) for (const g of e.groupings || [e]) for (const c of g.competitions || []) {
    const [p, q] = c.competitors || []; if (!p || !q || !p.athlete || !q.athlete || !(c.status && c.status.type && c.status.type.completed)) continue; const l = (x) => (x.linescores || []).map((s) => (s && s.value != null && String(s.value).trim() !== "" ? Number(s.value) : NaN)), A = l(p), B = l(q);
    /* LOCKED NOTE #584: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (A.length && A.length === B.length && A.concat(B).every(Number.isInteger)) out.push({ a: p.athlete.displayName, b: q.athlete.displayName, t: Date.parse(c.date) / 1000, sets: A.map((x, i) => [x, B[i]]) }); } return out;
}
/* "same", "different" or "not found" */
export function hold(row, nameA, nameB, list) {
  let met = false; /* the same two can meet twice in two days: every such match is looked at */
  for (const m of list) { const right = samePerson(nameA, m.a) && samePerson(nameB, m.b), turned = samePerson(nameA, m.b) && samePerson(nameB, m.a); if (!right && !turned) continue; if (Number.isFinite(m.t) && Math.abs(m.t - row[1]) > 1.5 * DAY) continue;
    /* LOCKED NOTE #585: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (row[5].length === m.sets.length && m.sets.every((s, i) => s[right ? 0 : 1] === row[5][i] && s[right ? 1 : 0] === row[6][i])) return "same"; met = true; } return met ? "different" : "not found";
}
/* LOCKED NOTE #333: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* how many matches to look at, or a clear no: 0 or a word would look at one and end green */
/* LOCKED NOTE #831: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const wanted = (v, d) => { if (v === undefined || v === null) return d; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error("--n must be a whole number above 0"); return n; };
export const checkFault = (count, days, failed) => (count.different ? count.different + " stored scores differ from the second source" : !(count.same > 0) ? "no stored match could be held against the second source" : days && failed * 2 >= days ? "the second source did not answer for " + failed + " of " + days + " days" : "");
async function run() {
  const n0 = process.argv.find((x) => x.startsWith("--n=")), want = wanted(n0 && n0.slice(4), 20), store = openStore(), S = await openSeasons(store), names = await store.json(TS_PREFIX + "players.json.gz"), rows = S.all().filter((r) => r[7] === 0 && /^(ATP|WTA)$/.test((S.tours[r[2]] || [])[0]) && r[1] > Date.UTC(2024, 0, 1) / 1000), count = { same: 0, different: 0, "not found": 0 }, seen = new Map(); let failed = 0;
  const list = async (tour, day) => { const k = tour + day; if (!seen.has(k)) { let v = null; try { const r = await fetch("https://site.api.espn.com/apis/site/v2/sports/tennis/" + tour + "/scoreboard?dates=" + day, { signal: AbortSignal.timeout(30000) }); if (r.ok) v = espnMatches(await r.json()); } catch (_e) { /* counted */ } if (!v) failed++; seen.set(k, v || []); } return seen.get(k); };
  const pick = new Set(); while (pick.size < Math.min(want * 3, rows.length)) pick.add(Math.floor(Math.random() * rows.length)); let asked = 0;
  for (const i of pick) { if (count.same + count.different >= want) break; const r = rows[i], tour = S.tours[r[2]][0].toLowerCase(), day = new Date(r[1] * 1000).toISOString().slice(0, 10).replace(/-/g, ""); asked++; count[hold(r, names[r[3]], names[r[4]], await list(tour, day))]++; }
  console.log("Stored matches held against ESPN: " + (count.same + count.different) + " found of " + asked + " looked for; every set the same " + count.same + ", different " + count.different + ". Days not answered: " + failed + "; matches in the day lists: " + [...seen.values()].reduce((s, l) => s + l.length, 0) + ".");
  /* no answer is no proof: a check that could hold nothing against the second source ends red too */
  const fault = checkFault(count, seen.size, failed); if (fault) { console.log("::error::" + fault); process.exitCode = 1; }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) run().catch((e) => { console.log("::error::" + (e && e.stack || e)); process.exit(1); });
