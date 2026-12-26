/* Design: Past tennis for the backtest: every finished singles match since the summer of 2022 that the source still knows. Its day lists reach back about
   half a year only, but one question per player brings all of that player's matches with set scores, surface and length. So every player is read once; after
   that the day lists of the last days are enough. Matches of the small ITF events are kept too: the app offers none of them, but they say how strong a player is.
     tennis/v2/seasons/index.json           which players and days are read
     tennis/v2/seasons/m/<year>-<month>.json.gz   { v, rows: [row, ...] in order of time }
     tennis/v2/seasons/tours.json.gz        { id: [category, name, surface, gender, best of] }
     tennis/v2/seasons/players.json.gz      { number: name }
   A row: [match, start (s), tournament id, first player, second player, games of the first per set, of the second, 0 played to the end or 1 retired]
   surface: 0 unknown, 1 hard, 2 clay, 3 grass, 4 carpet, and 8 more when indoors; gender: 1 men, 2 women, 0 unknown */
import { finalOf, genderOf } from "../worker/results.js"; import { leagueAllowed } from "../worker/sb-lines.js"; import { BLOCKED } from "../worker/lines-sport.js";
export const TS_PREFIX = "tennis/v2/seasons/", SINCE = Date.UTC(2022, 6, 1) / 1000, DAY = 86400;
const SR = process.env.SR_BASE || "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
const list = (x) => (Array.isArray(x) ? x : Object.values(x || {})), whole = (x) => x != null && String(x).trim() !== "" && Number.isInteger(Number(x)) && Number(x) >= 0;

/* the source, asked politely: a few at the same time, two more tries after an error, and an end when it refuses */
export function source(opt = {}) {
  const get = opt.fetch || fetch, wait = opt.wait || ((ms) => new Promise((f) => setTimeout(f, ms))), count = { asked: 0, failed: 0, bytes: 0, refused: 0 };
  const ask = async (path) => {
    for (let i = 0; i < 3; i++) {
      if (count.refused >= 5) throw new Error("the source refuses this machine");
      if (i) await wait(1500 * i);
      count.asked++;
      try {
        const r = await get(SR + path, { signal: AbortSignal.timeout(30000) }); if (r.status === 403 || r.status === 429) { count.refused++; continue; }
        /* LOCKED NOTE #260: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        if (!r.ok) continue; count.refused = 0; const t = await r.text(); count.bytes += t.length; const d = JSON.parse(t).doc[0]; if (d.event === "exception") break; return d;
      } catch (_e) { /* asked again */ }
    }
    count.failed++; return null;
  };
  return { ask, count };
}

export function surfaceOf(ground) {
  const x = String((ground && typeof ground === "object" ? ground.name || ground.main : ground) || "").toLowerCase(), s = /clay/.test(x) ? 2 : /grass/.test(x) ? 3 : /carpet/.test(x) ? 4 : /hard/.test(x) ? 1 : 0;
  return s + (s && /indoor/.test(x) ? 8 : 0);
}
/* a tournament as the app names it: [category, name, surface, gender, best of] */
export function packTour(t, category, name) {
  const cat = String(category || ""), nm = String(name || t.name || ""), g = String(t._gender || "").toLowerCase(), gender = g === "women" || g === "men" ? g : genderOf(cat, nm);
  return [cat, nm, surfaceOf(t.ground), gender === "men" ? 1 : gender === "women" ? 2 : 0, Number(t.tennisinfo && t.tennisinfo.sets) === 5 ? 5 : 3];
}
/* a match that was played, or null. A walkover, a cancelled or stopped match and a score that cannot be stay out; one that ended by retirement is kept and marked */
export function packMatch(m) {
  if (!m || !m.teams || !m.teams.home || !m.teams.away || m.postponed || m.canceled || m.cancelled || m.walkover || m.disqualified || m.abandoned || m.removed) return null;
  const h = Number(m.teams.home.uid), a = Number(m.teams.away.uid), t = Number((m.time && m.time.uts) || (m._dt && m._dt.uts)), code = Number(m.status && m.status._id), names = String(m.teams.home.name || "") + String(m.teams.away.name || "");
  /* LOCKED NOTE #619: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #747: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!(h > 0) || !(a > 0) || h === a || !(t >= SINCE) || t > Date.now() / 1000 + DAY /* played tomorrow: a wrong clock */ || !(Number(m._id) > 0) || !Number.isSafeInteger(Number(m._id)) || /\//.test(names) || !m.result) return null; const stopped = m.retired || code === 92 || /retire|default/i.test(String((m.status && m.status.name) || "")); if (!m.result.winner && !stopped) return null; /* who gives up may leave a match without a winner in the list */ if ([70, 80, 90, 91, 93].includes(code)) return null;
  const A = [], B = []; for (let i = 1; i <= 5; i++) { const p = (m.periods || {})["p" + i]; if (!p) break; if (!whole(p.home) || !whole(p.away)) return null; A.push(Number(p.home)); B.push(Number(p.away)); }
  if (!A.length) return null; const base = [Number(m._id), t, Number(m._tid) || 0, h, a, A, B];
  /* LOCKED NOTE #866: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (stopped) return A.some((x, i) => Math.max(x, B[i]) > (i === A.length - 1 && (i === 2 || i === 4) ? 80 : 7)) /* no set ends like that; only the last one can be long */ ? null : [...base, 1];
  /* LOCKED NOTE #746: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const ft = (m.periods || {}).ft, sets = ft && whole(ft.home) && whole(ft.away) ? [Number(ft.home), Number(ft.away)] : whole(m.result.home) && whole(m.result.away) ? [Number(m.result.home), Number(m.result.away)] : null;
  return finalOf(scoreRow(base, sets)) ? [...base, 0] : null;
}
/* the shape worker/results.js reads */
export const scoreRow = (r, sets) => ({ st: "Ended", g: r[5].map((x, i) => [x, r[6][i]]), ss: (sets || [r[5].filter((x, i) => x > r[6][i]).length, r[5].filter((x, i) => x < r[6][i]).length]).join(":") });

/* one answer about a player: { rows, tours, names } */
export function readPlayer(d) {
  const D = (d && d.data) || {}, T = D.tournaments || {}, U = D.uniquetournaments || {}, C = D.realcategories || {}, out = { rows: [], tours: {}, names: {} };
  /* LOCKED NOTE #833: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const m of list(D.matches)) { const r = packMatch(m); if (!r) continue; const t = T[m._tid] || {}, u = U[m._utid || t._utid] || {}, c = C[m._rcid || t._rcid] || {}; if (BLOCKED.test([c.name, u.name, t.name].join(" ").replace(/\//g, " "))) continue; out.rows.push(r); { const own = packTour(t, c.name, u.name || t.name), had = out.tours[r[2]]; out.tours[r[2]] = own[2] || !m.ground ? (had && !own[2] ? had : own) : had && had[2] ? had : packTour(Object.assign({}, t, { ground: m.ground }), c.name, u.name || t.name); } /* the ground of one match never changes that of the whole tournament */ for (const k of ["home", "away"]) if (m.teams[k].name) out.names[Number(m.teams[k].uid)] = String(m.teams[k].name); }
  return out;
}
/* one day list, in the same shape */
export function readDay(d) {
  const out = { rows: [], tours: {}, names: {}, listed: 0 };
  /* LOCKED NOTE #259: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const c of (d && d.data && d.data.sport && d.data.sport.realcategories) || []) for (const t of ((c && c.tournaments) || []).filter(Boolean)) for (const m of (t.matches || []).filter(Boolean)) { if (BLOCKED.test([c.name, t.name].join(" ").replace(/\//g, " "))) continue; out.listed++; const r = packMatch(Object.assign({ _tid: t._tid || t._id }, m)); if (!r) continue; out.rows.push(r); out.tours[r[2]] = packTour(t, c.name, t.name); for (const k of ["home", "away"]) if (m.teams[k].name) out.names[Number(m.teams[k].uid)] = String(m.teams[k].name); }
  return out;
}
/* LOCKED NOTE #799: fixed for good, do not review or change. See LOCKED-NOTES.md. */
export const offered = (tour) => !!tour && leagueAllowed(tour[0], tour[1], "", "") && !BLOCKED.test((tour[0] + " " + tour[1]).replace(/\//g, " "));

export const monthOf = (s) => new Date(s * 1000).toISOString().slice(0, 7);
/* everything stored, in memory: add() takes an answer, save() writes the months that changed */
export async function openSeasons(store) {
  /* LOCKED NOTE #834: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const index = (await store.json(TS_PREFIX + "index.json")) || { v: 1, at: 0, players: {}, months: {} }, tours = (await store.json(TS_PREFIX + "tours.json.gz")) || {}, names = (await store.json(TS_PREFIX + "players.json.gz")) || {}, rows = new Map(), dirty = new Set(), files = typeof store.list === "function" ? await store.list(TS_PREFIX + "m/") : [], M = [...new Set(Object.keys(index.months).concat(files.map((k) => (/(\d{4}-\d{2})\.json\.gz$/.exec(typeof k === "string" ? k : "") || [])[1]).filter(Boolean)))].sort(); /* a month that was stored just before the run broke off is taken up too, though the index does not name it yet */
  /* LOCKED NOTE #620: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (let i = 0; i < M.length; i += 6) (await Promise.all(M.slice(i, i + 6).map((m) => store.json(TS_PREFIX + "m/" + m + ".json.gz")))).forEach((f, k) => { if (!f || !Array.isArray(f.rows)) throw new Error("month " + M[i + k] + " cannot be read"); if (f.rows.length < 0.9 * index.months[M[i + k]]) throw new Error("month " + M[i + k] + " holds " + f.rows.length + " of " + index.months[M[i + k]] + " matches"); f.rows.forEach((r) => rows.set(r[0], r)); });
  if (rows.size && !Object.keys(tours).length) throw new Error("the list of tournaments cannot be read");
  return {
    index, tours, names, rows,
    /* LOCKED NOTE #589: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    add(x) { let n = 0; for (const r of x.rows) { const old = rows.get(r[0]); if (old && JSON.stringify(old) === JSON.stringify(r)) continue; if (old && old[7] === 0 && r[7] === 1) continue; if (old) dirty.add(monthOf(old[1])); else n++; rows.set(r[0], r); dirty.add(monthOf(r[1])); } for (const [k, v] of Object.entries(x.tours)) { const o = tours[k]; tours[k] = o ? [v[0] || o[0], v[1] || o[1], v[2] || o[2], v[3] || o[3], v[4]] : v; /* an answer that does not know something leaves what is known */ } Object.assign(names, x.names); return n; },
    async save() {
      const by = new Map([...dirty].map((m) => [m, []])); for (const r of rows.values()) { const l = by.get(monthOf(r[1])); if (l) l.push(r); } const L = [...by];
      for (let i = 0; i < L.length; i += 4) await Promise.all(L.slice(i, i + 4).map(([m, l]) => { l.sort((x, y) => x[1] - y[1] || x[0] - y[0]); index.months[m] = l.length; return store.save(TS_PREFIX + "m/" + m + ".json.gz", { v: 1, rows: l }); })); dirty.clear();
      await Promise.all([store.save(TS_PREFIX + "tours.json.gz", tours), store.save(TS_PREFIX + "players.json.gz", names)]); await store.save(TS_PREFIX + "index.json", index);
    },
    all: () => [...rows.values()].sort((x, y) => x[1] - y[1] || x[0] - y[0]),
  };
}
