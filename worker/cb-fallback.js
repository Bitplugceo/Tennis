/* TN-CB-FALLBACK-V1 (19 Dec 2026, owner: "They should be doing the cloudflare + sportybet just like basketball so the
   shadow own will keep going. Then converting them so it can book 100% perfectly").

   SportyBet refuses this worker's slate read for hours at a time (bizCode 19411). Nothing here works around that:
   no other headers, accounts or addresses, and no extra SportyBet request. While the SportyBet snapshot is older than
   FALLBACK_AGE_MS, the cron builds a Cloudbet supplement (Cloudbet's official API, the worker's CLOUDBET_API_KEY):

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
     4. Only Cloudbet market keys checked against a live Cloudbet answer (VERIFIED_KEYS in cloudbet-map.js) are used.
        Until they are checked, the supplement is built but holds no lines, so nothing unverified is ever predicted.

   The page reads one snapshot as before; the served copy is the SportyBet snapshot plus the supplement's matches
   that SportyBet's snapshot does not hold (SportyBet always wins for a match it lists). Every supplement match
   carries src "cloudbet" and cbId. Booking needs no translation: the ids are already SportyBet's. */
import { mapEvent, orient, nameScore } from "./cloudbet-map.js";
import { leagueBlockReason, pickMain as sbPickMain, packEvent } from "./sb-lines.js";

export const FALLBACK_AGE_MS = 90 * 60e3;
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

/* Sportradar's tennis fixture list -> compact matches with SportyBet-shaped identity */
export function srCompactDay(js) {
  const out = [];
  try {
    (js.doc[0].data.sport.realcategories || []).forEach((c) => (c.tournaments || []).forEach((t) => (t.matches || []).forEach((m) => {
      if (!m || !m._id || !m.teams || !m.teams.home || !m.teams.away) return;
      out.push({ id: Number(m._id), uts: Number(m._dt && m._dt.uts) || 0, cat: String(c.name || ""), catId: c._id != null ? "sr:category:" + c._id : "", tid: t._utid != null ? "sr:tournament:" + t._utid : "",
        tn: String(t.name || ""), h: String(m.teams.home.name || ""), a: String(m.teams.away.name || ""),
        hid: m.teams.home.uid != null ? "sr:competitor:" + m.teams.home.uid : null, aid: m.teams.away.uid != null ? "sr:competitor:" + m.teams.away.uid : null });
    })));
  } catch (_e) {}
  return out;
}

/* one clear Sportradar match for a Cloudbet match, or null */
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

/* Cloudbet lines (home = Cloudbet home) -> SportyBet-format lines from the Sportradar home player's side */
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

/* deps: { cbFixtures(dates) -> {events, errors}, srDay(date) -> compact matches } */
export async function buildSupplement(snap, deps, now) {
  now = now || Date.now();
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const dates = [day(now), day(now + 86400e3), day(now + 2 * 86400e3)];
  const fx = await deps.cbFixtures(dates);
  const inSnap = new Set((snap && snap.events || []).map((e) => e.id));
  const srByDate = {}; const srFor = async (t) => { const out = [], seen = new Set(); for (const d of new Set([day(t - 3 * 3600e3), day(t), day(t + 3 * 3600e3)])) { if (!srByDate[d]) srByDate[d] = await deps.srDay(d); srByDate[d].forEach((g) => { if (!seen.has(g.id)) { seen.add(g.id); out.push(g); } }); } return out; };
  const events = [], skipped = { started: 0, league: 0, noSportradar: 0, inSnapshot: 0, noLines: 0, cap: 0 };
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
    if (inSnap.has(id)) { skipped.inSnapshot++; continue; }
    const all = sbLinesFromCloudbet(e, p.swapped);
    if (!all.length) { skipped.noLines++; continue; }
    const packed = packEvent({ eventId: id, start: g.uts * 1000, cat: g.cat, catId: g.catId, tid: g.tid, tn: g.tn, h: g.h, a: g.a, hid: g.hid, aid: g.aid, src: "cloudbet", nMarkets: null, main: sbPickMain(all), all });
    packed.cbId = String(e.id); packed.src = "cloudbet";
    events.push(packed);
  }
  events.sort((x, y) => x.t - y.t);
  return { ok: true, v: 1, at: now, n: events.length, events, skipped, errors: (fx.errors || []).slice(0, 5) };
}

/* the copy the page reads: the SportyBet snapshot plus the supplement's matches it does not hold */
export function servedSnapshot(snap, sup, now) {
  if (!snap && !sup) return null;
  const have = new Set((snap && snap.events || []).map((e) => e.id)), tnByTid = {};
  (snap && snap.events || []).forEach((e) => { if (e.tid && !tnByTid[e.tid]) tnByTid[e.tid] = e.tn; });
  const add = (sup && sup.events || []).filter((e) => !have.has(e.id) && e.t > now).map((e) => tnByTid[e.tid] ? Object.assign({}, e, { tn: tnByTid[e.tid] }) : e);
  const events = (snap && snap.events || []).concat(add).sort((x, y) => x.t - y.t);
  return Object.assign({}, snap || { ok: true, v: 2 }, { events, n: events.length, cloudbet: { at: sup && sup.at || null, n: add.length }, provider: add.length ? "sportybet-snapshot+cloudbet" : "sportybet-snapshot" });
}
