/* LOCKED INPUT FILE. Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */
/* Design: Cloudbet is the first source of fixtures and lines. The cron keeps a copy of Cloudbet's tennis lines at all
   times, written under SportyBet's ids, and never waits for SportyBet. The SportyBet snapshot is a passive extra
   (owner's order of 24 Dec 2026): it gives the matches Cloudbet does not list, and while it is fresh (SB_FRESH_MS) a
   market Cloudbet does not list. Cloudbet's line always stands before it.

     1. Cloudbet tennis fixtures (with their markets) for today and the next two days.
     2. Each Cloudbet match is paired with its Sportradar match (Sportradar's fixture list, read through this worker):
        same two players (any name order, "Weir, Phoenix" = "Phoenix Weir") and a start within 3 hours, one clear
        winner or nothing. Sportradar's match id IS SportyBet's event id (checked live 19 Dec 2026: sr:match:77949394
        on both), and its tournament (_utid), category (_id) and player (uid) ids are SportyBet's tid, catId, hid/aid.
        A Cloudbet match with no Sportradar pair is left out: it could not be booked.
     3. Cloudbet's lines are written under SportyBet's own market ids, specifiers and outcome ids:
          gh 187 hcp=X | sh 188 hcp=X | tg 189 total=X | pa 190 total=X | pb 191 total=X
          fh 203 setnr=1|hcp=X | ft 204 setnr=1|total=X ; handicap outcomes 1714 / 1715, totals 12 Over / 13 Under
        (the same ids, specifiers and outcomes the SportyBet snapshot carries, tests/sb-lines.test.mjs), from the
        Sportradar home player's side. Winner markets are not engine markets and are dropped, as in the snapshot.
     4. Only Cloudbet market keys checked against a live Cloudbet answer (VERIFIED_KEYS in cloudbet-map.js) are used,
        so nothing unverified is ever predicted.

   The page reads one served list: Cloudbet's matches plus the SportyBet snapshot's. Every match Cloudbet lists carries
   cbId; a match whose lines are Cloudbet's carries src "cloudbet". Booking needs no translation: the ids are already
   SportyBet's. */
import { mapEvent, orient, nameScore } from "./cloudbet-map.js";
import { leagueBlockReason, pickMain as sbPickMain, packEvent, lineOnlyEvent } from "./sb-lines.js";

export const SB_FRESH_MS = 90 * 60e3;
export const SUPPLEMENT_KEY = "sb/cb-supplement.json";
export const SERVED_KEY = "sb/served.json";
export const REBUILD_MS = 10 * 60e3;
export const MAX_EVENTS = 160;
const SB_MARKET = { gh: ["187", "hcp"], sh: ["188", "hcp"], tg: ["189", "total"], pa: ["190", "total"], pb: ["191", "total"], fh: ["203", "hcp"], ft: ["204", "total"] };

export function snapshotAgeMs(snap, now) {
  if (!snap || !snap.at) return Infinity;
  const pa = snap.pageAt && Object.values(snap.pageAt).map(Number).filter((x) => x > 0);
  const oldest = pa && pa.length ? Math.min(...pa) : Number(snap.at);
  return Math.max(0, now - oldest);
}

export function srCompactDay(js) {
  const out = [];
  try {
    const cats = js && js.doc && js.doc[0] && js.doc[0].data && js.doc[0].data.sport && js.doc[0].data.sport.realcategories;
    (Array.isArray(cats) ? cats : []).forEach((c) => { if (!c || !Array.isArray(c.tournaments)) return; c.tournaments.forEach((t) => { if (!t || !Array.isArray(t.matches)) return; t.matches.forEach((m) => {
      if (!m || !m._id || !m.teams || !m.teams.home || !m.teams.away) return;
      out.push({ id: Number(m._id), uts: Number(m._dt && m._dt.uts) || 0, cat: String(c.name || ""), catId: c._id != null ? "sr:category:" + c._id : "", tid: t._utid != null ? "sr:tournament:" + t._utid : "",
        tn: String(t.name || ""), h: String(m.teams.home.name || ""), a: String(m.teams.away.name || ""),
        hid: m.teams.home.uid != null ? "sr:competitor:" + m.teams.home.uid : null, aid: m.teams.away.uid != null ? "sr:competitor:" + m.teams.away.uid : null });
    }); }); });
  } catch (_e) {}
  return out;
}

export function srPair(srGames, home, away, startMs) {
  const c = [];
  (srGames || []).forEach((g) => {
    const dt = Math.abs(g.uts * 1000 - startMs); if (!(dt <= 3 * 3600e3)) return;
    const straight = Math.min(nameScore(home, g.h), nameScore(away, g.a)), crossed = Math.min(nameScore(home, g.a), nameScore(away, g.h));
    const score = Math.max(straight, crossed); if (score < 0.5) return;
    c.push({ g, swapped: crossed > straight, score: score - dt / 36e6 });
  });
  if (!c.length) return null;
  c.sort((x, y) => y.score - x.score);
  if (c.length > 1 && c[0].score - c[1].score < 0.2) return null;
  return c[0];
}

export function sbLinesFromCloudbet(ev, swapped) {
  const mapped = mapEvent(ev), lines = orient(mapped.lines.filter((l) => l.verified), swapped), out = [];
  lines.forEach((l) => {
    const m = SB_MARKET[l.tnKey]; if (!m || l.line == null || !Number.isFinite(Number(l.line))) return;
    const line = Number(l.line), hcp = m[1] === "hcp";
    const spec = (l.tnKey === "fh" || l.tnKey === "ft" ? "setnr=1|" : "") + m[1] + "=" + line;
    const s1 = { odds: l.s1 && l.s1.odds || null, outcomeId: hcp ? "1714" : "12" }, s2 = { odds: l.s2 && l.s2.odds || null, outcomeId: hcp ? "1715" : "13" };
    out.push({ tnKey: l.tnKey, line, marketId: m[0], specifier: spec, s1, s2, suspended: !(s1.odds && s2.odds), favourite: !!l.main, changedAt: null, verified: true, source: "Cloudbet" });
  });
  return out;
}

export async function buildSupplement(deps, now) {
  now = now || Date.now();
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const dates = [day(now), day(now + 86400e3), day(now + 2 * 86400e3)];
  const fx = await deps.cbFixtures(dates);
  const srByDate = {}; const srFor = async (t) => { const out = [], seen = new Set(); for (const d of new Set([day(t - 3 * 3600e3), day(t), day(t + 3 * 3600e3)])) { if (!srByDate[d]) srByDate[d] = await deps.srDay(d); srByDate[d].forEach((g) => { if (!seen.has(g.id)) { seen.add(g.id); out.push(g); } }); } return out; };
  const events = [], skipped = { started: 0, league: 0, noSportradar: 0, noLines: 0, cap: 0 };
  const list = (fx.events || []).filter((e) => e && e.home && e.away).map((e) => Object.assign(e, { _t: Date.parse(e.cutoffTime || e.startTime || "") })).sort((x, y) => x._t - y._t);
  for (const e of list) {
    if (!(e._t > now) || (e.status && !/TRADING/.test(String(e.status)))) { skipped.started++; continue; }
    const comp = e._comp || {}, catName = comp.category && comp.category.name || "";
    if (leagueBlockReason(catName, comp.name, e.home.name, e.away.name, "")) { skipped.league++; continue; }
    if (events.length >= MAX_EVENTS) { skipped.cap++; continue; }
    const p = srPair(await srFor(e._t), e.home.name, e.away.name, e._t);
    if (!p) { skipped.noSportradar++; continue; }
    const g = p.g, id = "sr:match:" + g.id;
    if (leagueBlockReason(g.cat, g.tn, g.h, g.a, "")) { skipped.league++; continue; }
    const all = sbLinesFromCloudbet(e, p.swapped);
    if (!all.length) { skipped.noLines++; continue; }
    const packed = packEvent({ eventId: id, start: g.uts * 1000, cat: g.cat, catId: g.catId, tid: g.tid, tn: g.tn, h: g.h, a: g.a, hid: g.hid, aid: g.aid, src: "cloudbet", nMarkets: null, main: sbPickMain(all), all });
    packed.cbId = String(e.id); packed.src = "cloudbet";
    events.push(packed);
  }
  events.sort((x, y) => x.t - y.t);
  return { ok: true, v: 1, at: now, n: events.length, events, skipped, errors: (fx.errors || []).slice(0, 5) };
}

export const KEEP_MS = 3 * 3600e3;
export function keepMissing(sup, prev, now) {
  const have = new Set(sup.events.map((e) => e.id)), kept = (prev.events || []).filter((e) => !have.has(e.id) && e.t > now && now - Number(e.la || prev.at || 0) < KEEP_MS).map((e) => Object.assign({}, e, { la: e.la || prev.at }));
  const events = sup.events.concat(kept).sort((x, y) => x.t - y.t); return Object.assign({}, sup, { events, n: events.length, kept: kept.length });
}
/* Cloudbet's match with the markets only SportyBet lists, their main lines pointed to anew */
function withMissing(c, e) {
  const have = new Set((c.L || []).map((x) => x[0])), L = (c.L || []).slice(), M = Object.assign({}, c.M), to = new Map();
  (e.L || []).forEach((x, i) => { if (!have.has(x[0])) { to.set(i, L.length); L.push(x); } });
  if (!to.size) return c;
  Object.entries(e.M || {}).forEach(([k, v]) => { if (!M[k] && to.has(v[0])) M[k] = [to.get(v[0]), v[1]]; });
  return Object.assign({}, c, { L, M });
}
export function servedSnapshot(snap, sup, now) {
  if (!snap && !sup) return null;
  const cb = new Map((sup && sup.events || []).filter((e) => e.t > now).map((e) => [e.id, e])), tnByTid = {}, events = [];
  const readAt = (e) => Number(snap.pageAt && snap.pageAt[e.pg]) || Number(snap.at) || 0;
  (snap && snap.events || []).forEach((e) => { if (e.tid && !tnByTid[e.tid]) tnByTid[e.tid] = e.tn; });
  (snap && snap.events || []).forEach((e) => {
    const c = cb.get(e.id), at = readAt(e);
    /* LOCKED NOTE #50: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!c) { events.push(Object.assign({}, lineOnlyEvent(e), { la: at })); return; }
    if (now - at <= SB_FRESH_MS) cb.set(e.id, withMissing(c, lineOnlyEvent(e)));
  });
  const n = cb.size; cb.forEach((e) => events.push(Object.assign({}, e, { la: e.la || sup.at }, tnByTid[e.tid] ? { tn: tnByTid[e.tid] } : null)));
  events.sort((x, y) => x.t - y.t);
  return Object.assign({}, snap || { ok: true, v: 2 }, { at: Math.max(Number(snap && snap.at) || 0, Number(sup && sup.at) || 0), sportyAt: snap && snap.at || null, events, n: events.length, cloudbet: { at: sup && sup.at || null, n }, provider: sup ? "cloudbet+sportybet-snapshot" : "sportybet-snapshot" });
}
