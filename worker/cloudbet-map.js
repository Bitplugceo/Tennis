/* LOCKED INPUT FILE. Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */

export const VERIFIED_KEYS = new Set([
  "tennis.game_handicap|gh", "tennis.set_handicap|sh", "tennis.total_games|tg",
  "tennis.game_handicap_in_set|fh", "tennis.total_games_in_set|ft",
]);

export function parseKv(s) {
  const out = {};
  String(s || "").split("&").forEach((kv) => { const i = kv.indexOf("="); if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1); });
  return out;
}
const num = (v) => { if (v == null || (typeof v === "string" && v.trim() === "")) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

export function periodOf(mk, subParams, selParams, subRaw) {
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
    return setScoped ? null : "mw";
  }
  if (hasHcp && !team) { if (games) return period === "ft" ? "gh" : "fh"; if (sets && period === "ft") return "sh"; return null; }
  if (hasTot) {
    if (games && team) { if (period !== "ft") return null; return team === "home" ? "pa" : team === "away" ? "pb" : null; }
    if (games && !team) return period === "ft" ? "tg" : "ft";
    if (sets && !team && period === "ft") return "ts";
  }
  return null;
}

export function sideOf(tnKey, outcome) {
  const o = String(outcome || "").toLowerCase();
  if (["tg", "pa", "pb", "ts", "ft"].includes(tnKey)) return o === "over" ? "s1" : o === "under" ? "s2" : null;
  return o === "home" ? "s1" : o === "away" ? "s2" : null;
}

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
      let mainKey = firstKey, gap = Infinity;
      groups.forEach((g, gk) => { if (!g.s1 || !g.s2 || !(g.s1.odds > 1 && g.s2.odds > 1)) return; const d = Math.abs(1 / g.s1.odds - 1 / g.s2.odds); if (d < gap - 1e-9) { gap = d; mainKey = gk; } });
      groups.forEach((g, gk) => { if (!g.s1 || !g.s2) return; g.main = gk === mainKey; g.verified = VERIFIED_KEYS.has(g.cbKey + "|" + g.tnKey); out.push(g); });
    });
  });
  const unc = {}; Object.keys(unclassified).forEach((k) => (unc[k] = { subs: [...unclassified[k].subs].slice(0, 6), sample: unclassified[k].sample }));
  return { lines: out, unclassified: unc };
}

export function orient(lines, swapped) {
  if (!swapped) return lines.map((l) => Object.assign({}, l));
  return lines.map((l) => {
    const c = Object.assign({}, l);
    if (["mw", "fw", "gh", "sh", "fh"].includes(l.tnKey)) { c.s1 = l.s2; c.s2 = l.s1; if (l.line !== null && ["gh", "sh", "fh"].includes(l.tnKey)) c.line = -l.line; }
    if (l.tnKey === "pa") c.tnKey = "pb"; else if (l.tnKey === "pb") c.tnKey = "pa";
    return c;
  });
}

export function pickMain(lines) {
  const by = {}, out = {};
  lines.forEach((l) => { (by[l.tnKey] = by[l.tnKey] || []).push(l); });
  Object.keys(by).forEach((k) => { out[k] = by[k].find((l) => l.main) || by[k][0]; });
  return out;
}
export function withoutPrices(lines) {
  const side = (x) => (x ? { outcome: x.outcome, open: x.odds > 1 } : null);
  return lines.map((l) => Object.assign({}, l, { s1: side(l.s1), s2: side(l.s2) }));
}

export function nameTokens(n) {
  return String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s,-]/g, " ").split(/[\s,-]+/).filter((t) => t.length >= 2);
}
export function nameScore(a, b) {
  const toks = (n) => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s,-]/g, " ").split(/[\s,-]+/).filter(Boolean);
  const A = toks(a), B = toks(b); if (!A.some((t) => t.length >= 2) || !B.some((t) => t.length >= 2)) return 0;
  const used = new Set(); let inter = 0; const leftA = [];
  A.forEach((t) => { const i = B.findIndex((u, j) => !used.has(j) && (u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u)))); if (i >= 0) { used.add(i); inter++; } else leftA.push(t); });
  if (!inter) return 0;
  const leftB = B.filter((_u, j) => !used.has(j));
  const score = inter / Math.max(A.length, B.length);
  /* a shared surname with a different first name (or initial) on each side is another player, not a match */
  /* LOCKED NOTE #186: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return leftA.length && leftB.length ? Math.min(score, 0.49) : score;
}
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
