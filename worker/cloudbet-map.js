/* Pure Cloudbet -> tennis market mapping, shared by the worker and the tests (no network, no globals).

   Cloudbet's tennis market keys could not be checked against a live response when this was written
   (no API key in the build session). Markets are therefore classified by structure (winner /
   handicap / total, games / sets, full match / first set, team) and every classified market carries
   verified:false until its Cloudbet key is added to VERIFIED_KEYS after checking /tn-cb/keys.
   Unknown structures are never guessed: they are skipped and listed by the diagnostic route. */

export const VERIFIED_KEYS = new Set([
  /* TN-CB-KEYS-V1: checked 21 Dec 2026 against real Cloudbet answers (events 37763984, 37809428, read through the ice
     hockey worker's /sporty/catalog): full match = period default&wo&set1..set5, 1st set = period set1&wo with set=1 in
     each selection; handicap=X is the home player's (home -4.5 / away +4.5), totals are over / under. Cloudbet lists no
     player total games for these events, so pa / pb stay unverified (never used). Winner markets are deleted markets. */
  "tennis.game_handicap|gh", "tennis.set_handicap|sh", "tennis.total_games|tg",
  "tennis.game_handicap_in_set|fh", "tennis.total_games_in_set|ft",
]);

export function parseKv(s) {
  const out = {};
  String(s || "").split("&").forEach((kv) => { const i = kv.indexOf("="); if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1); });
  return out;
}
const num = (v) => { if (v == null || (typeof v === "string" && v.trim() === "")) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/* Period of a submarket / market key: "ft" (whole match), "s1" (first set), or "other". */
export function periodOf(mk, subParams, selParams, subRaw) {
  /* TN-CB-KEYS-V1: Cloudbet repeats period= in one submarket ("period=default&period=wo&period=set1&...&period=set5" is
     the full match, "period=set1&period=wo" the 1st set); parseKv keeps only the last, so the whole list is read here */
  const all = String(subRaw || "").split("&").filter((x) => x.indexOf("period=") === 0).map((x) => x.slice(7).toLowerCase());
  const p = String((selParams && selParams.period) || (all.length > 1 ? "" : (subParams && subParams.period)) || "").toLowerCase();
  const k = String(mk || "").toLowerCase();
  const setnr = String((selParams && (selParams.setnr || selParams.set)) || (subParams && (subParams.setnr || subParams.set)) || "");
  if (setnr) return setnr === "1" ? "s1" : "other";
  if (/(^|[^a-z0-9])(1st_set|first_set|set_1|set1)([^a-z0-9]|$)/.test(k)) return "s1";
  if (all.length > 1) { if (all.some((x) => x === "default" || x === "ft" || x === "match")) return "ft"; if (all.includes("set1") && all.every((x) => x === "set1" || x === "wo")) return "s1"; return "other"; }
  if (!p || p === "ft" || p === "match" || p === "default" || p === "ot" ) return "ft";
  if (p === "s1" || p === "set1" || p === "1" || p === "1st_set" || p === "p1" || p === "first_set") return "s1";
  return "other";
}

/* Classify one Cloudbet market key + submarket into a tennis market key, or null: the 7 engine markets plus the removed mw, fw and ts. */
export function classify(mk, sub, sel) {
  const k = String(mk || "").toLowerCase();
  if (!k.startsWith("tennis.")) return null;
  const sp = parseKv(sub), pp = parseKv(sel && sel.params);
  const period = periodOf(k, sp, pp, sub);
  if (period === "other") return null;
  const hasHcp = num(pp.handicap) !== null || num(sp.handicap) !== null;
  const hasTot = num(pp.total) !== null || num(sp.total) !== null;
  const team = String(pp.team || sp.team || "").toLowerCase();
  const games = /game/.test(k), sets = /set/.test(k.replace(/1st_set|first_set|set_1|set1/g, "")) && !games;
  const winnerKey = /winner|moneyline|match_odds|to_win/.test(k) && !hasHcp && !hasTot;
  if (winnerKey) {
    const setScoped = /set/.test(k.replace(/1st_set|first_set|set_1|set1/g, ""));
    if (period === "s1") return "fw";
    return setScoped ? null : "mw"; /* "set winner" without a set number is ambiguous: never treated as the match */
  }
  if (hasHcp && !team) { if (games) return period === "ft" ? "gh" : "fh"; if (sets && period === "ft") return "sh"; return null; }
  if (hasTot) {
    if (games && team) { if (period !== "ft") return null; return team === "home" ? "pa" : team === "away" ? "pb" : null; }
    if (games && !team) return period === "ft" ? "tg" : "ft";
    if (sets && !team && period === "ft") return "ts";
  }
  return null;
}

/* Side of one selection inside its market: "s1" (Player A home / Over) or "s2" (Player B away / Under). */
export function sideOf(tnKey, outcome) {
  const o = String(outcome || "").toLowerCase();
  if (["tg", "pa", "pb", "ts", "ft"].includes(tnKey)) return o === "over" ? "s1" : o === "under" ? "s2" : null;
  return o === "home" ? "s1" : o === "away" ? "s2" : null;
}

/* Convert one Cloudbet event into tennis lines from the HOME player's point of view.
   Each line: { tnKey, cbKey, sub, line, s1, s2, main, suspended, verified }.
   Handicap lines are the home player's handicap (Cloudbet quotes one value per handicap submarket;
   home -2.5 pairs with away +2.5). Prices stay inside the worker: they only find the main line. */
export function mapEvent(ev) {
  const out = [], unclassified = {};
  const markets = ev && ev.markets && typeof ev.markets === "object" ? ev.markets : {};
  Object.keys(markets).sort().forEach((mk) => {
    const subs = (markets[mk] && markets[mk].submarkets) || {};
    Object.keys(subs).forEach((sub) => {
      const sels = Array.isArray(subs[sub] && subs[sub].selections) ? subs[sub].selections : [];
      const anyEnabled = sels.some((s) => s && (!s.status || s.status === "SELECTION_ENABLED"));
      const groups = new Map(); let firstKey = null;
      sels.forEach((s) => {
        if (!s) return;
        const tnKey = classify(mk, sub, s);
        if (!tnKey) { unclassified[mk] = unclassified[mk] || { subs: new Set(), sample: null }; unclassified[mk].subs.add(sub); unclassified[mk].sample = unclassified[mk].sample || { outcome: s.outcome, params: s.params }; return; }
        const enabled = !s.status || s.status === "SELECTION_ENABLED";
        if (anyEnabled && !enabled) return;
        const pp = parseKv(s.params), sp = parseKv(sub);
        const line = tnKey === "mw" || tnKey === "fw" ? null : num(pp.handicap !== undefined ? pp.handicap : pp.total !== undefined ? pp.total : sp.handicap !== undefined ? sp.handicap : sp.total);
        if (tnKey !== "mw" && tnKey !== "fw" && line === null) return;
        const side = sideOf(tnKey, s.outcome); if (!side) return;
        const price = num(s.price);
        const gk = tnKey + "|" + (line === null ? "" : line);
        if (!groups.has(gk)) { groups.set(gk, { tnKey, cbKey: mk, sub, line, s1: null, s2: null, suspended: !anyEnabled }); if (!firstKey) firstKey = gk; }
        const g = groups.get(gk);
        g[side] = { odds: enabled && price > 1 && price < 1000 ? price : null, outcome: s.outcome };
      });
      /* the main line of a submarket: the most balanced pair when Cloudbet shows prices, otherwise the line it lists first */
      let mainKey = firstKey, gap = Infinity;
      groups.forEach((g, gk) => { if (!g.s1 || !g.s2 || !(g.s1.odds > 1 && g.s2.odds > 1)) return; const d = Math.abs(1 / g.s1.odds - 1 / g.s2.odds); if (d < gap - 1e-9) { gap = d; mainKey = gk; } });
      groups.forEach((g, gk) => { if (!g.s1 || !g.s2) return; g.main = gk === mainKey; g.verified = VERIFIED_KEYS.has(g.cbKey + "|" + g.tnKey); out.push(g); });
    });
  });
  const unc = {}; Object.keys(unclassified).forEach((k) => (unc[k] = { subs: [...unclassified[k].subs].slice(0, 6), sample: unclassified[k].sample }));
  return { lines: out, unclassified: unc };
}

/* Re-orient home-based lines to the app's Player A / Player B when Cloudbet's home is the app's Player B. */
export function orient(lines, swapped) {
  if (!swapped) return lines.map((l) => Object.assign({}, l));
  return lines.map((l) => {
    const c = Object.assign({}, l);
    if (["mw", "fw", "gh", "sh", "fh"].includes(l.tnKey)) { c.s1 = l.s2; c.s2 = l.s1; if (l.line !== null && ["gh", "sh", "fh"].includes(l.tnKey)) c.line = -l.line; }
    if (l.tnKey === "pa") c.tnKey = "pb"; else if (l.tnKey === "pb") c.tnKey = "pa";
    return c;
  });
}

/* one line per market: the main one, else the first listed */
export function pickMain(lines) {
  const by = {}, out = {};
  lines.forEach((l) => { (by[l.tnKey] = by[l.tnKey] || []).push(l); });
  Object.keys(by).forEach((k) => { out[k] = by[k].find((l) => l.main) || by[k][0]; });
  return out;
}
/* the same lines without their prices (what a route may send): open / not open per side */
export function withoutPrices(lines) {
  const side = (x) => (x ? { outcome: x.outcome, open: x.odds > 1 } : null);
  return lines.map((l) => Object.assign({}, l, { s1: side(l.s1), s2: side(l.s2) }));
}

/* Player-name matching across providers ("Sinner, Jannik" vs "Jannik Sinner", accents, hyphens). */
export function nameTokens(n) {
  return String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s,-]/g, " ").split(/[\s,-]+/).filter((t) => t.length >= 2);
}
export function nameScore(a, b) {
  const A = nameTokens(a), B = nameTokens(b); if (!A.length || !B.length) return 0;
  const inter = A.filter((t) => B.includes(t)).length; if (!inter) return 0;
  return inter / Math.max(A.length, B.length);
}
/* Find the Cloudbet event for a fixture. Returns { ev, swapped, score } or null (never a weak guess). */
export function matchFixture(events, home, away, startMs) {
  let best = null;
  (events || []).forEach((e) => {
    const h = e.home && e.home.name, a = e.away && e.away.name; if (!h || !a || /\//.test(h + a)) return;
    const st = Date.parse(e.startTime || e.cutoffTime || ""); if (Number.isFinite(startMs) && Number.isFinite(st) && Math.abs(st - startMs) > 6 * 3600e3) return;
    const straight = Math.min(nameScore(h, home), nameScore(a, away)), crossed = Math.min(nameScore(h, away), nameScore(a, home));
    const score = Math.max(straight, crossed); if (score < 0.5) return;
    if (!best || score > best.score) best = { ev: e, swapped: crossed > straight, score };
  });
  return best;
}
