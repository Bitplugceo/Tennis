/* SportyBet tennis lines: which leagues are allowed, and how SportyBet markets map onto the engine's markets.
   Every rule here was checked against real SportyBet replies (17 Dec 2026, sr:match:77651972 and the
   pcUpcomingEvents list); tests/sb-lines.test.mjs replays those replies.

   Market map (SportyBet market id -> engine market):
     186 Winner                         -> not an engine market (dropped here)
     187 Game handicap  hcp=X           -> gh   X is Player A's (home) line: "Home (+3.5)"
     188 Set handicap   hcp=X           -> sh   X is Player A's line: hcp=-1.5 -> "Home (-1.5)"
     189 Total games    total=X         -> tg   outcomes 12 Over / 13 Under
     190 Competitor1 total games        -> pa
     191 Competitor2 total games        -> pb
     202 Set winner                     -> not an engine market (dropped here)
     203 Set game hcp   setnr=1|hcp=X   -> fh
     204 Set total      setnr=1|total=X -> ft
   Total sets (ts) is not offered by SportyBet and was removed from the engine for good (owner order 17 Dec 2026).
   Match Winner (186) and 1st Set Winner (202) were removed from the engine for good the same day: no line, no
   prediction, no pick. 186 and 202 stay in the request's marketId list only so the request keeps the exact shape
   that was checked against SportyBet (changing it changes which events a page holds); their markets are dropped
   here, so a match with only winner markets carries no line and is never shown.
   Handicap outcomes are 1714 Home / 1715 Away. A line is usable only when the market status is 0 and the
   outcome isActive is 1 and the price is above 1. */

export const SB_MARKET_IDS = ["186", "187", "188", "189", "190", "191", "202", "203", "204"];
export const TN_KEYS = ["tg", "gh", "pa", "pb", "sh", "ft", "fh"];

/* ---------- allowed leagues: no ITF, no doubles, no simulations; everything else is welcome ---------- */
export function leagueBlockReason(cat, tn, home, away, source) {
  const c = String(cat || ""), t = String(tn || "");
  if (/^itf\b/i.test(c) || /^itf\b/i.test(t)) return "itf";
  if (/simulated|^srl\b|\bsrl\b/i.test(c) || /simulated|^srl\b|\bsrl\b/i.test(t)) return "simulated";
  if (/doubles/i.test(t) || /doubles/i.test(c) || /\//.test(String(home || "") + String(away || ""))) return "doubles";
  if (String(source || "").toUpperCase() === "BET_GENIUS") return "itf"; /* the non-Sportradar ITF feed */
  return "";
}
export const leagueAllowed = (cat, tn, home, away, source) => !leagueBlockReason(cat, tn, home, away, source);

/* ---------- specifier and outcome helpers ---------- */
export function parseSpec(s) { const o = {}; String(s || "").split("|").forEach((kv) => { const i = kv.indexOf("="); if (i > 0) o[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }); return o; }
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : NaN; };
function outcomeOf(m, ids, descRe) {
  const list = Array.isArray(m.outcomes) ? m.outcomes : [];
  return list.find((o) => ids.includes(String(o.id))) || list.find((o) => descRe.test(String(o.desc || ""))) || null;
}
function sideOf(o, marketOpen) {
  if (!o) return null;
  const odds = num(o.odds), active = marketOpen && Number(o.isActive) === 1 && odds > 1;
  return { odds: active ? odds : null, rawOdds: Number.isFinite(odds) ? odds : null, outcomeId: String(o.id), desc: String(o.desc || ""), active };
}
/* "Home (+3.5)" / "Home (-1.5)" -> 3.5 / -1.5 ; checks the specifier sign really is Player A's */
const descLine = (d) => { const m = String(d || "").match(/\(([+-]?\d+(?:\.\d+)?)\)/); return m ? Number(m[1]) : NaN; };

/* One SportyBet market -> one engine line, or { issue } when the market is not what we expect. */
export function mapMarket(m) {
  const id = String(m && m.id || ""); if (!SB_MARKET_IDS.includes(id)) return null;
  const spec = parseSpec(m.specifier); const open = Number(m.status) === 0;
  let tnKey = null, line = null, kind = null;
  if (id === "186" || id === "202") return null; /* winner markets: not engine markets */
  if (id === "187" || id === "188") { tnKey = id === "187" ? "gh" : "sh"; kind = "hcp"; line = num(spec.hcp); }
  else if (id === "189" || id === "190" || id === "191") { tnKey = { 189: "tg", 190: "pa", 191: "pb" }[id]; kind = "total"; line = num(spec.total); }
  else {
    if (String(spec.setnr) !== "1") return null; /* only the first set is an engine market */
    if (id === "203") { tnKey = "fh"; kind = "hcp"; line = num(spec.hcp); }
    else { tnKey = "ft"; kind = "total"; line = num(spec.total); }
  }
  if (!Number.isFinite(line)) return { issue: `market ${id} ${m.specifier || ""}: no line in the specifier` };
  if (Math.abs(line * 2 - Math.round(line * 2)) > 1e-9) return { issue: `market ${id} ${m.specifier || ""}: quarter line, not supported` };
  let a, b;
  if (kind === "hcp") { a = outcomeOf(m, ["1714"], /^home\b/i); b = outcomeOf(m, ["1715"], /^away\b/i); }
  else { a = outcomeOf(m, ["12"], /^over\b/i); b = outcomeOf(m, ["13"], /^under\b/i); }
  if (!a || !b) return { issue: `market ${id} ${m.specifier || ""}: outcomes not recognised` };
  if (kind === "hcp") { const da = descLine(a.desc), db = descLine(b.desc); if (!(Math.abs(da - line) < 1e-9 && Math.abs(db + line) < 1e-9)) return { issue: `market ${id} ${m.specifier}: outcome labels "${a.desc}" / "${b.desc}" do not match the line` }; }
  if (kind === "total") { const da = descLine(String(a.desc || "").replace(/^over\s+/i, "(") + ")"), db = descLine(String(b.desc || "").replace(/^under\s+/i, "(") + ")"); if (!(Math.abs(da - line) < 1e-9 && Math.abs(db - line) < 1e-9)) return { issue: `market ${id} ${m.specifier}: outcome labels "${a.desc}" / "${b.desc}" do not match the line` }; }
  const s1 = sideOf(a, open), s2 = sideOf(b, open);
  return { tnKey, line, marketId: id, specifier: String(m.specifier || ""), s1, s2, suspended: !(s1.odds && s2.odds), favourite: Number(m.favourite) === 1, verified: true, source: "SportyBet", changedAt: Number(m.lastOddsChangeTime) || null };
}

/* Main line per engine market: SportyBet's own main line (favourite:1) when it is open; otherwise the open
   line with the two prices closest together; otherwise (all suspended) the favourite, shown as suspended. */
export function pickMain(lines) {
  const by = {}; lines.forEach((l) => { (by[l.tnKey] = by[l.tnKey] || []).push(l); });
  const main = {};
  Object.entries(by).forEach(([k, arr]) => {
    const open = arr.filter((l) => !l.suspended);
    let m = open.find((l) => l.favourite) || (arr.length === 1 ? open[0] : null), how = "SportyBet main line"; /* a one-line market is its own main line */
    if (!m && open.length) { m = open.slice().sort((x, y) => Math.abs(x.s1.odds - x.s2.odds) - Math.abs(y.s1.odds - y.s2.odds))[0]; how = "most balanced open line"; }
    if (!m) { m = arr.find((l) => l.favourite) || arr[0]; how = "suspended"; }
    main[k] = Object.assign({}, m, { mainBy: how });
  });
  return main;
}

/* One SportyBet event -> compact snapshot event (or null when the league is not allowed / not pre-match). */
export function compactSbEvent(e, t) {
  if (!e || !e.eventId) return { skip: "no id" };
  const c = (e.sport && e.sport.category) || {}; const tour = c.tournament || {};
  const cat = String(c.name || (t && t.categoryName) || ""), tn = String(tour.name || (t && t.name) || "");
  const src = e.eventSource && e.eventSource.preMatchSource && e.eventSource.preMatchSource.sourceType;
  const block = leagueBlockReason(cat, tn, e.homeTeamName, e.awayTeamName, src); if (block) return { skip: block };
  if (Number(e.status) !== 0) return { skip: "not pre-match" };
  const lines = [], issues = [];
  (Array.isArray(e.markets) ? e.markets : []).forEach((m) => { const r = mapMarket(m); if (!r) return; if (r.issue) issues.push(r.issue); else lines.push(r); });
  return { ev: {
    eventId: String(e.eventId), start: Number(e.estimateStartTime) || 0, cat, catId: String(c.id || (t && t.categoryId) || ""), tid: String(tour.id || (t && t.id) || ""), tn,
    league: cat + " - " + tn, h: String(e.homeTeamName || ""), a: String(e.awayTeamName || ""), hid: e.homeTeamId || null, aid: e.awayTeamId || null,
    src: src || "", nMarkets: Number(e.totalMarketSize) || null, main: pickMain(lines), all: lines, issues,
  } };
}

/* ---------- packed form: what the snapshot stores and the page downloads (about 1.7 KB per match) ----------
   event: { id, t, cat, catId, tid, tn, h, a, hid, aid, src, nm, L: [line...], M: { tnKey: [index into L, mainBy] } }
   line:  [tnKey, line|null, marketId, specifier, outcomeId1, open1 0/1, outcomeId2, open2 0/1, favourite 0/1, changedAt]
   Design: lines only. Side prices are read while a list page is mapped, to tell whether a side is open and which line is
   the most balanced, and are dropped here: nothing stored or sent holds a price. */
const MAIN_BY = { "SportyBet main line": "main", "most balanced open line": "closest", suspended: "suspended" };
const MAIN_BY_TEXT = { main: "SportyBet main line", closest: "most balanced open line", suspended: "suspended" };
export function packLine(l) { return [l.tnKey, l.line, l.marketId, l.specifier, l.s1.outcomeId, l.s1.odds || l.s1.open ? 1 : 0, l.s2.outcomeId, l.s2.odds || l.s2.open ? 1 : 0, l.favourite ? 1 : 0, l.changedAt || null]; }
export function unpackLine(x) {
  const s1 = { outcomeId: x[4], open: !!x[5] }, s2 = { outcomeId: x[6], open: !!x[7] };
  return { tnKey: x[0], line: x[1], marketId: x[2], specifier: x[3], s1, s2, suspended: !(x[5] && x[7]), favourite: x[8] === 1, changedAt: x[9] || null, verified: true, source: "SportyBet" };
}
/* an event stored by an older version may still hold prices in its lines: open / not open is all that is kept */
export function lineOnlyEvent(c) { return (c.L || []).some((x) => (x[5] && x[5] !== 1) || (x[7] && x[7] !== 1) || x[5] === null || x[7] === null) ? Object.assign({}, c, { L: c.L.map((x) => { const y = x.slice(); y[5] = x[5] ? 1 : 0; y[7] = x[7] ? 1 : 0; return y; }) }) : c; }
const lineKey = (l) => l.marketId + "|" + l.specifier;
export function packEvent(ev) {
  const L = ev.all.map(packLine), idx = new Map(ev.all.map((l, i) => [lineKey(l), i])), M = {};
  Object.entries(ev.main).forEach(([k, m]) => { M[k] = [idx.get(lineKey(m)), MAIN_BY[m.mainBy] || "main"]; });
  return { id: ev.eventId, t: ev.start, cat: ev.cat, catId: ev.catId, tid: ev.tid, tn: ev.tn, h: ev.h, a: ev.a, hid: ev.hid, aid: ev.aid, src: ev.src, nm: ev.nMarkets, L, M };
}
export function unpackEvent(c) {
  const all = (c.L || []).map(unpackLine), main = {};
  Object.entries(c.M || {}).forEach(([k, v]) => { if (all[v[0]]) main[k] = Object.assign({}, all[v[0]], { mainBy: MAIN_BY_TEXT[v[1]] || v[1] }); });
  return { eventId: c.id, start: c.t, cat: c.cat, catId: c.catId, tid: c.tid, tn: c.tn, league: c.cat + " - " + c.tn, h: c.h, a: c.a, hid: c.hid, aid: c.aid, src: c.src, nMarkets: c.nm, main, all };
}

/* Several list pages -> one snapshot (packed events, sorted by start time). */
export function buildSnapshot(pages, meta) {
  const events = new Map(), skipped = { itf: 0, doubles: 0, simulated: 0, "not pre-match": 0, "no id": 0 }, issues = [];
  pages.forEach((body) => {
    const d = body && body.data; const tours = Array.isArray(d) ? d : (d && Array.isArray(d.tournaments) ? d.tournaments : []);
    tours.forEach((t) => (t.events || []).forEach((e) => { let r; try { r = compactSbEvent(e, t); } catch (_e) { r = { skip: "malformed event" }; } /* one bad event must not stop the page */ if (r.skip) { skipped[r.skip] = (skipped[r.skip] || 0) + 1; return; } events.set(r.ev.eventId, r.ev); r.ev.issues.forEach((x) => issues.push(r.ev.eventId + ": " + x)); }));
  });
  const list = [...events.values()].sort((x, y) => x.start - y.start).map(packEvent);
  return Object.assign({ ok: true, v: 2, at: Date.now(), n: list.length, skipped, issues: issues.slice(0, 50), events: list }, meta || {});
}

/* One list page -> merged into the stored snapshot. SportyBet limits how fast pcUpcomingEvents may be read,
   so the cron reads ONE page per run and keeps the other pages from earlier runs:
     - the fetched page's events replace every event earlier stored from that page number
     - an event that is also on another page keeps the newest copy (pages shift as matches start)
     - events that have started, and pages not refreshed for PAGE_KEEP_MS (90 min), are dropped
     - `at` is the time of the OLDEST page kept (what the app's "lines are N min old" shows); `next` is the
       page the next run reads (1, 2, ... wrapping at ceil(totalNum / pageSize)) */
export const PAGE_KEEP_MS = 90 * 60e3;
export const START_GRACE_MS = 60 * 60e3; /* 60 min */ /* the cycle stretches when SportyBet makes the gate slow down */
export function rawEventCount(body) {
  const d = body && body.data; const tours = Array.isArray(d) ? d : (d && Array.isArray(d.tournaments) ? d.tournaments : []);
  return tours.reduce((n, t) => n + ((t && t.events) || []).length, 0);
}
export function mergeSnapshotPage(prev, body, pageNum, at, size) {
  const fresh = buildSnapshot([body], {}), d = body && body.data, asked = size || 100, raw = rawEventCount(body);
  const totalNum = Number(d && d.totalNum) || 0;
  /* SportyBet may serve fewer rows than asked (a page-size cap): page 1 shows the real page size */
  const pageSize = pageNum === 1 && raw > 0 && raw < asked && raw < totalNum ? raw : asked;
  const nPages = Math.max(1, Math.ceil(totalNum / pageSize));
  const old = prev && prev.v === 2 && prev.pageAt && (prev.pageSize || 100) === pageSize ? prev : null; /* other page size: pages do not line up */
  const pageAt = {}, skippedBy = {};
  if (old) Object.keys(old.pageAt).forEach((p) => { if (+p !== pageNum && +p <= nPages && at - old.pageAt[p] <= PAGE_KEEP_MS) { pageAt[p] = old.pageAt[p]; if (old.skippedBy && old.skippedBy[p]) skippedBy[p] = old.skippedBy[p]; } });
  pageAt[pageNum] = at; skippedBy[pageNum] = fresh.skipped;
  const byId = new Map();
  if (old) (old.events || []).forEach((c) => { if (pageAt[c.pg] && c.pg !== pageNum && c.t > at - START_GRACE_MS) byId.set(c.id, c); }); /* kickoffs often move: a row whose old time just passed stays until its page is read again (the page asks Sportradar whether it really started) */
  fresh.events.forEach((c) => { c.pg = pageNum; byId.set(c.id, c); });
  const events = [...byId.values()].sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : 1));
  const keep = new Set(events.map((c) => c.id));
  const issues = fresh.issues.concat(old ? (old.issues || []).filter((x) => keep.has(String(x).split(": ")[0]) && !fresh.issues.includes(x)) : []).slice(0, 50);
  const skipped = {}; Object.values(skippedBy).forEach((o) => Object.entries(o || {}).forEach(([k, v]) => { skipped[k] = (skipped[k] || 0) + v; }));
  const times = Object.values(pageAt), have = Object.keys(pageAt).length;
  return { ok: true, v: 2, at: Math.min(...times), newestAt: Math.max(...times), n: events.length, skipped, skippedBy, issues, events,
    pages: have, nPages, pageSize, totalNum, pageAt, partial: have < nPages, partialReason: have < nPages ? "pages " + have + " of " + nPages + " read so far (one page per read slot: at least 10 min apart, longer while SportyBet slows the gate)" : null,
    next: pageNum >= nPages ? 1 : pageNum + 1 };
}

/* Snapshot event -> the SportyBet event shape the page's older readers expect (fixture lists, booking checks). */
export function sportyShape(ev) {
  if (ev && ev.id && !ev.eventId) ev = unpackEvent(ev);
  return { eventId: ev.eventId, estimateStartTime: ev.start, status: 0, matchStatus: "Not start", homeTeamName: ev.h, awayTeamName: ev.a, homeTeamId: ev.hid, awayTeamId: ev.aid,
    sport: { id: "sr:sport:5", name: "Tennis", category: { id: ev.catId, name: ev.cat, tournament: { id: ev.tid, name: ev.tn } } } };
}
