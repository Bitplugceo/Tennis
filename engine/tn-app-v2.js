/* LOCKED INPUT: every part of this file between a LOCKED INPUT note and its END note is locked.
   Owner order (21 Dec 2026): this code fetches or reads stats, fixtures or market lines. No AI model or developer may
   change, rename, refactor or "fix" it unless the owner asks for that change in their own words.
   tests/locked-inputs.test.mjs fails, and the worker is not deployed, when it is changed. */
const TN_V2 = Object.freeze({
  build: "tn-engine-v2.2.0-" + TNFormula.ID,   /* the version of the formula stands in the name, so predictions, records and learnt settings of two formulas never mix */
  cbUrl: TN_WORKER_URL,
  window: 10,               /* Design: The last 10 matches per player, nothing older. */
  windowMinN: 200,
  windows: [10],
  serveMinMatches: 3,
  serveK: 300,
  holdK: 30,
  eloMinN: 10,
  surfEloMinN: 5,
  blendShrinkN: 200,
  calibMinN: 200,
  priorN: 300,
  n0: 4, h2hK: 8, ratingMinN: 5,
  surfaceOther: 0.5,
  recencyHalfLifeDays: 90,
  tau: 0.35,
  minEdge: 0.03,
  lowConfMatches: 7,
});
if (typeof TN_BUILD !== "undefined") TN_BUILD = TN_V2.build;
const TN_V2_MARKETS = [
  { k: "tg", label: "Total match games",       line: "tgMarket", s: ["OVER", "UNDER"] },
  { k: "gh", label: "Game handicap (A line)",  line: "ghMarket", s: ["A", "B"] },
  { k: "pa", label: "Player A games",          line: "paMarket", s: ["OVER", "UNDER"] },
  { k: "pb", label: "Player B games",          line: "pbMarket", s: ["OVER", "UNDER"] },
  { k: "sh", label: "Set handicap (A line)",   line: "shMarket", s: ["A", "B"] },
  { k: "ft", label: "First set total games",   line: "ftMarket", s: ["OVER", "UNDER"] },
  { k: "fh", label: "First set handicap (A line)", line: "fhMarket", s: ["A", "B"] },
];
const TN_V2_AB = new Set(["gh", "sh", "fh"]);
/* Design: Match Winner, 1st Set Winner, Total Sets and Winner & Total Games are gone for good: never predicted, tracked,
   stored or scored. */
const TN_V2_KEYS = new Set(TN_V2_MARKETS.map((m) => m.k));
const tnV2El = (id) => document.getElementById(id);
function tnV2Num(id, signed) {
  const v = String((tnV2El(id) || {}).value || "").trim(); if (!v) return null;
  if (!(signed ? /^[+-]?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(v)) return NaN;
  return Number(v);
}

function tnV2CatGender(cat) {
  if (/women|wta|billie jean/i.test(cat)) return "women";
  if (/^(atp|challenger|utr men|davis cup)$/i.test(cat)) return "men";
  return "";
}
function tnV2Pool(gender) {
  let n = 0, t = 0, p = 0, m = 0;
  Object.entries(TN_DATA.cats || {}).forEach(([k, c]) => { if (!c || !(c.n > 0) || /simulated|^itf/i.test(k) || (gender && tnV2CatGender(k) !== gender)) return; n += c.n; t += c.n * c.avgTotal; p += c.n * c.p3; m += c.n * c.p3 * (Number(c.mtb) || 0); }); /* the share is one of the third sets */
  return n ? { n, avgTotal: t / n, p3: p / n, mtb: p > 0 ? m / p : 0 } : null;
}
function tnV2Category(lg) {
  const own = catStats(lg), gender = tnGenderKeyFromLabel(lg.name, lg.cat) || tnV2CatGender(lg.cat);
  /* LOCKED NOTE #788: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const pool = tnV2Pool(gender) || tnV2Pool("") || { n: 0, avgTotal: 21.3, p3: 0.3, mtb: 0.1 }; /* nothing at all is known: the averages of the matches the page was built with */
  const notes = [];
  if (/simulated/i.test(lg.cat)) notes.push("Simulated Reality events are computer-simulated, not real matches.");
  if (!own) { notes.push(`${lg.cat}: no category results in the data window; using the ${gender || "all-tour"} pool (${pool.n} matches).`); return { cat: lg.cat, n: 0, avgTotal: pool.avgTotal, p3: pool.p3, mtb: pool.mtb, gender, pooled: true, notes }; }
  const S = TNFormula.category(own, pool, TN_V2.priorN), w = S.w;
  if (w < 0.75) notes.push(`${lg.cat}: ${own.n} matches in the data window, shrunk ${Math.round((1 - w) * 100)}% toward the ${gender || "all-tour"} pool.`);
  return { cat: lg.cat, n: own.n, avgTotal: S.avgTotal, p3: S.p3, mtb: S.mtb, gender, pooled: false, raw: own, notes };
}
/* Design: the formula itself is shared/tn-formula.js, the same file the backtest plays past matches with; the app only hands it what it has loaded */
/* Design: the owner's order of 24 Dec 2026: the projection and the rule count the same meetings, the newest ten, the ones in the boxes */
const tnV2X = () => (typeof AppState !== "undefined" ? Object.assign({}, AppState, { h2h: Array.isArray(AppState.h2h) ? AppState.h2h.slice(0, engineRule.MEETINGS) : AppState.h2h }) : {});
/* Design: the player ratings of the day (tools/ratings-job.mjs). The app reads the file when it starts and every three hours; a player is found by the number
   in the source. While the server is locked it refuses, then it is asked again every five seconds, so it is there right after the PIN. */
const tnForm = (function () {
  const EVERY = 3 * 36e5, AGAIN = 60e3, st = { file: null, at: 0, tried: 0, error: null, fails: 0 }; let busy = null, timer = 0;
  function take(f) { if (!f || f.v !== 1 || !f.p || !f.base) throw new Error("not a ratings file"); if (f.id !== TNFormula.RATING_ID) throw new Error("ratings of another version"); st.file = f; st.at = Date.now(); st.error = null; st.fails = 0; }
  function pull(force) {
    /* LOCKED NOTE #466: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (busy) return busy; const wait = /HTTP 40[13]|abort/i.test(st.error || "") ? 4500 : AGAIN; if (!force && ((st.file && Date.now() - st.at < EVERY) || (st.error && Date.now() - st.tried < wait))) return Promise.resolve(st.file); st.tried = Date.now();
    busy = (async () => { const ctl = new AbortController(), stop = setTimeout(() => ctl.abort(), 15000);
      try { const gz = typeof DecompressionStream === "function", r = await fetch(TN_WORKER_URL + "/tn/form" + (gz ? "" : "?plain=1"), { credentials: "omit", signal: ctl.signal }); if (!r.ok) throw new Error("HTTP " + r.status); take(gz ? await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).json() : await r.json()); }
      catch (e) { st.error = String((e && e.message) || e); st.fails++; if (!st.file && !timer) timer = setTimeout(() => { timer = 0; pull(false); }, /HTTP 40[13]|abort/i.test(st.error) ? 5000 : AGAIN + 500); } finally { clearTimeout(stop); busy = null; }
      return st.file; })(); return busy;
  }
  const no = (id) => (/(\d{1,12})$/.exec(String(id || "")) || [])[1];
  /* what the formula needs of one match, or null */
  function of(f) { const F = st.file; if (!F || !f) return null; const a = no(f.hid), b = no(f.aid); return a && b ? { at: F.at, id: F.id, base: F.base, A: F.p[a] || null, B: F.p[b] || null } : null; }
  if (typeof document !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) { setTimeout(() => pull(false), 1200); setInterval(() => { if (!document.hidden) pull(false); }, 15 * 60e3); }
  /* a prediction waits for the ratings, at most eight seconds; after one failed try they are asked for again five seconds later. After three failures in a row the minute counts again */
  const nap = (ms) => new Promise((r) => setTimeout(r, ms)), good = () => !!st.file && !(Date.now() - Number(st.file.at) >= 4 * 864e5);
  /* LOCKED NOTE #369: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const ready = () => (good() || (typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE) ? Promise.resolve(st.file) : Promise.race([busy || st.fails >= 3 ? pull(false) : nap(Math.max(0, st.tried + 5e3 - Date.now())).then(() => pull(true)), nap(8000).then(() => st.file)]));
  /* the honest win chance and its test, when it belongs to this version of the formula */
  const honest = () => { const F = st.file, H = F && F.honest; return H && Date.now() - F.at < 4 * 864e5 && H.id === "H1/" + TNFormula.ID ? H : null; };
  return { state: st, take, pull, ready, of, honest };
})();
const tnV2Calibrate = (C) => TNFormula.calibrate(C), tnV2Format = (lg, bo, C) => TNFormula.format(lg && lg.name, bo, C), tnV2P = (k) => TNFormula.par(tnV2X(), k);
/* The games share of matches over best of five is turned into a strength with the table of best of three. Worked out: that moves a chance by 0.0003 to 0.0025, too little to change a pick, so the
   formula stays as it was tested on the past matches. */
/* LOCKED NOTE #515: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const tnV2Strength = (win, cal, wf) => TNFormula.strength(tnV2X(), win, cal, wf), tnV2Candidates = (cal, format, C) => TNFormula.candidates(Object.assign({}, tnV2X(), { form: tnForm.of(tnV2X().fixture) }), cal, format, C), tnV2Distribution = TNFormula.distribution;

function tnV2ReadInputs() {
  const out = {};
  TN_V2_MARKETS.forEach((m) => {
    const line = m.line ? tnV2Num(m.line, TN_V2_AB.has(m.k)) : null;
    out[m.k] = { line, meta: (AppState.lineMeta || {})[m.k] || null };
  });
  return out;
}
function tnV2Confidence(st, C, format) {
  const H = AppState.histFull || AppState.hist || {}, nA = (H.A || []).length, nB = (H.B || []).length, why = [];
  let level = "Medium";
  if (nA < 5 || nB < 5) { level = "Very low"; why.push(`only ${nA} and ${nB} eligible matches`); }
  else if (nA < TN_V2.lowConfMatches || nB < TN_V2.lowConfMatches) { level = "Low"; why.push(`fewer than ${TN_V2.lowConfMatches} eligible matches (${nA} and ${nB})`); }
  if (C.n < 100) { if (level === "Medium") level = "Low"; why.push(`category sample ${C.n}`); }
  if (!format.known) why.push("format rule not confirmed by the feed");
  if (st.rA === null) why.push("strength from raw game share (no opponent adjustment)");
  return { level, why };
}
function tnV2ApplyCalib(r, cb) {
  const pr = r.model; if (!pr || !cb) return r; const nv = 1 - pr.push; if (!(nv > 0)) return r;
  const p = Math.min(1 - 1e-6, Math.max(1e-6, pr.s1 / nv)), x = cb.a + cb.b * logit(p), top = logit(0.7), q = TNEngine.util.sigm(cb.t && Math.abs(x) > top ? Math.sign(x) * (top + cb.t * (Math.abs(x) - top)) : x);
  if (cb.past && Math.abs(q - p) < 1e-9) return r;
  r.calibrated = { from: p, to: q, n: cb.n, past: !!cb.past }; r.model = { s1: q * nv, s2: (1 - q) * nv, push: pr.push }; r.modelNoPush = { s1: q, s2: 1 - q };
  if (r.edge) {
    const side = (e, pm) => Object.assign({}, e, { pModel: pm, diff: pm - 0.5 });
    const e1 = side(r.edge.s1, q), e2 = side(r.edge.s2, 1 - q); r.edge = { s1: e1, s2: e2, best: q >= 0.5 ? e1 : e2 };
  }
  return r;
}
/* Design: a grade is the win chance of the pick at the played line, the same cuts in every engine */
const TN_GRADE_CUTS = Object.freeze({ A: 0.65, B: 0.58 });
function tnGradeOf(p) { return p >= TN_GRADE_CUTS.A ? "A" : p >= TN_GRADE_CUTS.B ? "B" : "C"; }
/* Design: lines only. The side with the higher win chance (pushes left out) is judged against an even 50%: it needs the
   minimum edge, enough history and a verified line. A market with no line is NO PLAY. */
function tnV2Evaluate(M, inputs, conf, calib) {
  const honestLive = ((typeof tnForm !== "undefined" && tnForm.honest && tnForm.honest()) || {}).state === "LIVE";
  return TN_V2_MARKETS.map((m) => {
    const inp = inputs[m.k];
    const badLine = Number.isNaN(inp.line) || (inp.line !== null && Math.abs(inp.line * 2 - Math.round(inp.line * 2)) > 1e-9);
    const r = TNEngine.evaluateMarket(m.k, M, badLine ? null : inp.line);
    /* LOCKED NOTE #455: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (calib && calib[m.k] && !honestLive) tnV2ApplyCalib(r, calib[m.k]); /* the honest chance learnt from the raw chance: the same difference is never pulled down twice */
    const label = m.k === "pa" ? (AppState.nameA || "Player A") + " games" : m.k === "pb" ? (AppState.nameB || "Player B") + " games" : m.label;
    const row = { marketKey: m.k, name: label, line: badLine ? NaNv : inp.line, proj: r.projection, fairLine: r.fairLine, eval: r, meta: inp.meta, conf: conf.level, pick: "NO PLAY", grade: "", side: "", reason: "" };
    if (badLine) { row.reason = "The line is not a whole or half number (quarter lines are not supported)."; return row; }
    if (inp.line === null) { row.reason = "No bookmaker line: projection only."; return row; }
    if (!r.edge) { row.reason = "The line can only push: nothing to predict."; return row; }
    const best = r.edge.best, sideIdx = best === r.edge.s1 ? 0 : 1, side = m.s[sideIdx], pm = best.pModel, ab = TN_V2_AB.has(m.k);
    Object.assign(row, { side, pSide: pm, diff: best.diff, push: r.model.push, pRaw: pm });
    row.edge = ab ? (sideIdx === 0 ? 1 : -1) * ((m.k === "sh" ? TNEngine.meanOf(M.SM) : m.k === "fh" ? TNEngine.meanOf(M.FM) : TNEngine.meanOf(M.M)) + inp.line) : r.projection - inp.line;
    /* a handicap line further from the predicted margin than any real margin can reach is a data error, not a confident play */
    /* LOCKED NOTE #175: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const hcpBound = { gh: 20, sh: 4, fh: 7 }[m.k];
    /* LOCKED NOTE #291: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (hcpBound && Math.abs(row.edge) > hcpBound + (inp.half ? 0.5 : 0)) { /* the .5 line beside a good main line stands half a game further away */ row.pick = "NO PLAY"; row.grade = ""; row.reason = "Handicap " + inp.line + " is more than " + hcpBound + " away from the predicted margin: the line is taken for a data error."; return row; }
    const verdict = [], need = tnMinEdgeFor(g_tnEvalLeague, m.k); row.minEdge = need;
    /* LOCKED NOTE #195: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (best.diff < need) verdict.push(tnEdgeBelow(best.diff, need));
    if (conf.level === "Very low" || conf.level === "Low") verdict.push(`${conf.level.toLowerCase()} confidence`);
    if (inp.meta && inp.meta.verified === false) verdict.push("line not yet verified");
    row.xb = verdict.some((v) => !/^edge /.test(v)) ? 1 : 0;
    const sideText = side === "A" ? (AppState.nameA || "Player A") : side === "B" ? (AppState.nameB || "Player B") : side;
    const lineText = tnV2LineText(m.k, side, inp.line);
    const desc = `${sideText}${lineText}: win chance ${(pm * 100).toFixed(1)}%, needs ${((0.5 + need) * 100).toFixed(1)}%` + (r.calibrated ? ` (calibrated on ${r.calibrated.n} ${r.calibrated.past ? "past matches" : "settled predictions"}; raw ${((sideIdx === 0 ? r.calibrated.from : 1 - r.calibrated.from) * 100).toFixed(1)}%)` : "") + (inp.meta && inp.meta.suspended ? " (line suspended at the moment)" : "");
    if (verdict.length) { row.reason = desc + ". No pick: " + verdict.join("; ") + "."; return row; }
    row.pick = (ab ? sideText : side) + lineText;
    row.grade = tnGradeOf(pm);
    row.reason = desc + ".";
    return row;
  });
}
function tnV2LineText(k, side, line) { return " " + (TN_V2_AB.has(k) ? (side === "B" ? (line > 0 ? "-" : "+") + Math.abs(line) : (line > 0 ? "+" : "") + line) : line); }

/* Design: every pick stands on the bookmaker's main line (the owner's order of 22 Dec 2026: no buffer, no forced picks). The engine never plays a whole-number line: the side is decided
   on the bookmaker's line, then the pick gets the half point in its own favour: UNDER 22 -> UNDER 22.5, OVER 22 -> OVER 21.5, Player A -4 -> -3.5, Player B +4 -> +4.5 (a handicap line
   is Player A's). A typed line follows the same rule. midLine / midPick / midDiff keep the whole number for learning. */
function tnHalfLine(line, side) { const n = Number(line); return Number.isInteger(n) ? n + (side === "OVER" || side === "B" ? -0.5 : 0.5) : n; }
const tnHalfSpec = (spec, line) => String(spec || "").replace(/(total=|hcp=)[+-]?[\d.]+/, "$1" + line);
function tnMainLadder(k) {
  const raw = window.__bbSportyRaw, f = AppState.fixture, meta = (AppState.lineMeta || {})[k], sb = meta && meta.sb;
  if (!raw || !f || !sb || String(raw.eventId) !== String(f.eventId) || String(sb.eventId) !== String(f.eventId)) return null;
  const seen = new Set(), out = [];
  (raw.sbAll || []).forEach((L) => {
    if (!L || L.tnKey !== k || String(L.marketId) !== String(sb.marketId) || L.suspended) return;
    const ln = Number(L.line); if (!Number.isFinite(ln) || seen.has(ln)) return;
    if (!L.s1 || !L.s2 || !L.s1.outcomeId || !L.s2.outcomeId || !L.s1.open || !L.s2.open) return;
    seen.add(ln); out.push({ line: ln, specifier: String(L.specifier || ""), oid1: String(L.s1.outcomeId), oid2: String(L.s2.outcomeId) });
  });
  out.sort((a, b) => a.line - b.line);
  return { sb, ladder: out };
}
/* Design: While the honest chance is being tested, a pick keeps the model's chance. Once it is live, every row shows the honest one, the grade follows it, and
   a pick that is hardly better than a coin toss is not played. */
function tnHonestRows(rows, cat) {
  const H = tnForm.honest(); if (!H || H.state !== "LIVE") return rows;
  (rows || []).forEach((row) => { if (!row || !row.side || !(row.pSide > 0 && row.pSide < 1)) return;
    /* LOCKED NOTE #518: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const first = row.side === "OVER" || row.side === "A", of = (p) => (first ? p : 1 - p), main = row.midDiff !== undefined && Number.isFinite(Number(row.midDiff)) ? 0.5 + Number(row.midDiff) : row.pSide, h1 = TNFormula.honest(H, TNFormula.ID, row.marketKey, cat || "?", of(main), of(row.pSide)); if (h1 === null || !Number.isFinite(h1)) return; const h = first ? h1 : 1 - h1;
    row.pModel = row.pSide; row.pSide = h; row.honestFrom = TNFormula.HONEST_FROM; if (row.pick === "NO PLAY") { row.reason = String(row.reason || "") + ` Honest chance ${(h * 100).toFixed(1)}%.`; return; } row.grade = tnGradeOf(h); row.reason += ` Honest chance ${(h * 100).toFixed(1)}%.`;
    /* LOCKED NOTE #418: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (h < TNFormula.HONEST_FROM) { row.pick = "NO PLAY"; row.grade = ""; row.xb = 1; /* the saved prediction says that another rule than the edge stopped it */ row.reason += ` No pick: it needs ${(TNFormula.HONEST_FROM * 100).toFixed(1)}%.`; } });
  return rows;
}
function tnV2HalfRows(rows, M, inputs, conf, calib) {
  const at = (key, line) => tnV2Evaluate(M, Object.assign({}, inputs, { [key]: Object.assign({}, inputs[key], { line, half: true }) }), conf, calib).find((x) => x.marketKey === key);
  (rows || []).forEach((row, idx) => {
    if (!row || row.pick === "NO PLAY" || !row.side || !Number.isInteger(Number(row.line))) return;
    const found = tnMainLadder(row.marketKey), L = found && Number(found.sb.line) === Number(row.line) ? found : null, line = tnHalfLine(row.line, row.side), r2 = at(row.marketKey, line); if (!r2) return;
    /* LOCKED NOTE #290: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const listed = L && L.ladder.find((x) => Number(x.line) === line), own = L && (L.ladder.find((x) => Number(x.line) === Number(row.line)) || (L.sb.o1 && L.sb.o2 ? { specifier: String(L.sb.specifier || ""), oid1: String(L.sb.o1), oid2: String(L.sb.o2) } : null)) /* a main line that is suspended is not in the ladder; its own numbers are known */, c = Object.assign({}, listed || own, { line }, L && !listed ? { specifier: tnHalfSpec((own || L.sb).specifier, line) } : {});
    rows[idx] = Object.assign(r2, { midLine: row.line, midPick: row.pick, midDiff: row.diff, bufferSteps: 0, bufferVersion: "TN-BUFFER-LINE-V1" }, L ? { bufferSb: { marketId: String(L.sb.marketId), specifier: c.specifier, line, o1: c.oid1, o2: c.oid2 } } : {});
  });
  return rows;
}

/* Design: every match is predicted once. The final decision of each market, NO PLAY included, is kept on this device and
   (with the ledger row) on the worker, where the whole-slate run puts them too. It is shown again without predicting
   while nothing it was made from has changed: same main lines, mode, model build, minimum edge and league-pause state,
   under TN_SAVED_MAX_AGE_MS old, and the match has not started. */
const TN_SAVED_KEY = "TN_SAVED_PRED_V1", TN_SAVED_MAX_AGE_MS = 6 * 3600e3, TN_SAVED_PULL_MS = 10 * 60e3;
let g_tnSaved = null, g_tnSavedPullAt = 0;
/* LOCKED NOTE #196: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnSavedMap() { if (!g_tnSaved) { try { const v = JSON.parse(localStorage.getItem(TN_SAVED_KEY) || "{}"); g_tnSaved = v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch (_e) { g_tnSaved = {}; } } return g_tnSaved; }
function tnSavedPut(list) {
  const m = tnSavedMap(), now = Date.now(); let n = 0;
  /* LOCKED NOTE #503: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  (list || []).forEach((x) => { if (!x || !x.id || !Array.isArray(x.r) || !(Number(x.t) > now) || !(Number(x.at) > 0 && Number(x.at) <= now + 3600e3)) return; x.r = x.r.filter((y) => y && typeof y === "object" && y.k); if (!m[x.id] || Number(x.at) > Number(m[x.id].at)) { m[x.id] = x; n++; } });
  Object.keys(m).forEach((k) => { const x = m[k]; if (!x || !Array.isArray(x.r) || !(Number(x.t) > now) || !(now - Number(x.at) <= TN_SAVED_MAX_AGE_MS) || Number(x.at) > now + 3600e3) { delete m[k]; n++; } });
  if (n && !TN_TEST_MODE) { try { localStorage.setItem(TN_SAVED_KEY, JSON.stringify(m)); } catch (_e) {} }
  return n;
}
/* an answer within 15 seconds, or a fault: a request that hangs never holds the others up */
function tnSoon(p) { return typeof setTimeout === "function" ? Promise.race([p, new Promise((_r, no) => setTimeout(() => no(new Error("no answer in time")), 15000))]) : p; }
async function tnPullSaved(force) {
  if (TN_TEST_MODE || (!force && Date.now() - g_tnSavedPullAt < TN_SAVED_PULL_MS)) return 0;
  g_tnSavedPullAt = Date.now();
  try { const j = await tnSoon(fetch(TN_WORKER_URL + "/tn/predictions", { cache: "no-store" }).then((r) => r.json())); return j && j.ok ? tnSavedPut(j.rows) : 0; }
  catch (e) { reportSoftFailure("saved-predictions", e); return 0; }
}
function tnSavedOf(rows, lg) {
  const n4 = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v) * 1e4) / 1e4 : null);
  return { ...(tnForm.state.file ? {} : { nr: 1 }) /* made without the player ratings */, b: TN_V2.build, lg: lg.key, m: engineRule.tag(), p: tnLeaguePausedWhy(lg.name) ? 1 : 0, r: rows.filter((x) => x.line !== null && Number.isFinite(Number(x.line))).map((x) => {
    /* LOCKED NOTE #715: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const play = x.pick !== "NO PLAY", q = x.h2hQ, z = { k: x.marketKey, ln: Number(x.midLine !== undefined ? x.midLine : x.line), pl: Number(x.line), rc: x.reach || null, dq: x.dq || null, nd: n4(x.minEdge), pr: n4(x.proj), ed: n4(x.edge), d: n4(x.diff), sd: x.side || "", s: n4(x.pSide), pm: x.pModel === undefined ? null : n4(x.pModel), pu: n4(x.push), pk: play ? x.pick : "", g: play ? x.grade : "", wy: String(x.reason || "").length > 600 ? String(x.reason).slice(0, 599) + "…" : String(x.reason || "") }; /* long enough for the whole reason; a cut is shown */
    if (x.midLine !== undefined) Object.assign(z, { mp: x.midPick, md: n4(x.midDiff), st: x.bufferSteps });
    if (q) z.h = { status: q.status, hits: q.hits, decided: q.decided, required: q.required || null, form: q.form ? { status: q.form.status, text: q.form.text } : null };
    if (x.isLock) z.lk = 1;
    return z;
  }) };
}
/* a pick that was tracked before the DQ was saved shows that of its newest saved prediction */
function tnDqOf(p) { if (!p || p.dq) return p && p.dq || null; const x = tnSavedMap()[p.eventId], r = x && Array.isArray(x.r) && x.r.find((y) => y && y.k === p.marketKey); return r && r.dq || null; }
function tnSavedRows(ev, lg) {
  const now = Date.now(); if (!ev || !lg || !(Number(ev.t) > now)) return null;
  const x = tnSavedMap()[ev.id]; if (!x || x.b !== TN_V2.build || x.lg !== lg.key || x.m !== engineRule.tag() || !Array.isArray(x.r) || !(now - Number(x.at) <= TN_SAVED_MAX_AGE_MS) || !!x.p !== !!tnLeaguePausedWhy(lg.name)) return null;
  const L = tnSbLines(ev), src = ev.src === "cloudbet" ? "Cloudbet" : "SportyBet", out = [], nA = String(ev.h).split(",")[0], nB = String(ev.a).split(",")[0];
  for (const m of TN_V2_MARKETS) {
    const q = L.main[m.k], z = x.r.find((y) => y && y.k === m.k);
    /* its line was there when the prediction was saved and is gone now: predicted again */
    /* LOCKED NOTE #283: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!q) { if (z && z.ln !== null && z.ln !== undefined) return null; continue; }
    if (!z || Number(z.ln) !== Number(q.line)) return null;
    /* saved beside the main line, before the order "no buffer": predicted again */
    if (Number(z.pl) !== Number(z.ln) && (!Number.isInteger(Number(z.ln)) || Math.abs(Number(z.pl) - Number(z.ln)) > 0.5)) return null;
    if (z.nd !== null && Math.abs(Number(z.nd) - tnMinEdgeFor(lg.name, m.k)) > 1e-3) return null;
    const listed = (ln) => L.all.find((y) => y.tnKey === m.k && y.marketId === q.marketId && Number(y.line) === ln), near = (ln) => { const y = listed(ln); return y && Object.assign({}, y, { line: Number(z.pl), specifier: tnHalfSpec(y.specifier, Number(z.pl)) }); };
    /* a .5 line made from a listed whole number is found again through that number */
    const leg = Number(z.pl) === Number(q.line) ? q : listed(Number(z.pl)) || near(Number(z.pl) - 0.5) || near(Number(z.pl) + 0.5); if (z.pk && !leg) return null;
    /* LOCKED NOTE #292: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const row = { marketKey: m.k, name: m.k === "pa" ? nA + " games" : m.k === "pb" ? nB + " games" : m.label, line: Number(z.pl), reach: z.rc || null, dq: z.dq || null, pick: z.pk || "NO PLAY", grade: z.g || "", side: z.sd, reason: z.wy, pSide: z.s, pRaw: z.pm === undefined || z.pm === null ? z.s : z.pm, prob: z.s === null ? NaN : z.s * (1 - (z.pu || 0)), push: z.pu || 0, diff: z.d, edge: z.ed === null ? NaN : z.ed, minEdge: z.nd, proj: z.pr, eval: { projection: z.pr, model: null }, h2hQ: z.h || null, isLock: !!z.lk, saved: true,
      meta: { source: src, at: Number(ev.la) || null, verified: true, sb: { eventId: ev.id, marketId: q.marketId, specifier: q.specifier, line: q.line, o1: q.s1.outcomeId, o2: q.s2.outcomeId } } };
    if (leg && leg !== q) Object.assign(row, { midLine: Number(z.ln), midPick: z.mp, midDiff: z.md, bufferSteps: z.st, bufferVersion: "TN-BUFFER-LINE-V1", bufferSb: { marketId: leg.marketId, specifier: leg.specifier, line: Number(leg.line), o1: leg.s1.outcomeId, o2: leg.s2.outcomeId } });
    out.push(row);
  }
  return out.length ? out : null;
}

let g_tnV2Last = null;
function tnH2HRequired(d) { return engineRule.need(d); }
function tnH2HFinal(h) {
  if (!h || !h.m || !Array.isArray(h.m.sets)) return null;
  const sets = h.home ? h.m.sets.map((x) => [x[0], x[1]]) : h.m.sets.map((x) => [x[1], x[0]]);
  return { sets, sa: Number(h.won), sb: Number(h.lost), gA: Number(h.own), gB: Number(h.oppG), total: Number(h.total), mtb: !!h.mtb };
}
function tnH2HQualify(r) {
  if (AppState.h2hScope && AppState.h2hScope.failed) return { status: "GAP", n: 0, hits: 0, decided: 0, pushes: 0, required: null, why: "the list of past meetings could not be loaded" };
  const list = (Array.isArray(AppState.h2h) ? AppState.h2h : []).slice(0, engineRule.MEETINGS);
  let hits = 0, against = 0, pushes = 0, n = 0;
  list.forEach((h) => { const g = tnV2Grade({ marketKey: r.marketKey, side: r.side, line: Number(r.line) }, tnV2Actual(r.marketKey, tnH2HFinal(h))); if (!g) return; n++; if (g === "win") hits++; else if (g === "loss") against++; else pushes++; });
  const decided = hits + against;
  if (!n) return { status: "UNAVAILABLE", n, hits, decided, pushes, required: null, why: "no same-format meeting" };
  /* LOCKED NOTE #39: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (decided < 2) return { status: "UNAVAILABLE", n, hits, decided, pushes, required: null, why: "fewer than 2 decided meetings" };
  const required = tnH2HRequired(decided);
  return { status: hits >= required ? "PASS" : "FAIL", n, hits, decided, pushes, required };
}
/* the last ten matches on the pick's market, line and side: of both players, or of the one player a player market is about. Each match counts +1 for the pick, -1 against it, 0 on the line;
   player B's matches are turned round, so B stands on the B side */
function tnFormCheck(r) {
  const H = AppState.hist || {}, teams = {}, turn = (g) => g && { sets: g.sets.map((x) => [x[1], x[0]]), sa: g.sb, sb: g.sa, gA: g.gB, gB: g.gA, total: g.total, mtb: g.mtb };
  (r.marketKey === "pa" ? ["A"] : r.marketKey === "pb" ? ["B"] : ["A", "B"]).forEach((p) => { teams[p] = (H[p] || []).map((h) => { const g = tnH2HFinal(h), x = tnV2Grade({ marketKey: r.marketKey, side: r.side, line: Number(r.line) }, tnV2Actual(r.marketKey, p === "A" ? g : turn(g))); return x === "win" ? 1 : x === "loss" ? -1 : x === "push" ? 0 : null; }); });
  return engineRule.form(teams, 0, "OVER");
}
/* LOCKED NOTE #37: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* Design: Hard: a pick, in every market, stays only when the meetings and the last ten matches both back it; without two meetings that decide the form decides alone (shared/one-rule.js).
   Normal: both are only shown. The page and the background run always start in Hard. */
function tnApplyPredMode(rows) {
  (rows || []).forEach((r) => {
    /* LOCKED NOTE #43: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (r && isFiniteVal(r.line)) { const h = AppState.hist || {}, n = (x) => (Array.isArray(x) ? x.length : 0); r.dq = DataQuality.count(Math.min(n(h.A), n(h.B)), !/^(UNAVAILABLE|GAP)$/.test(tnH2HQualify(r).status)); }
    /* LOCKED NOTE #40: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    /* how far the line may move before the 60% break, for both sides; counted for a NO PLAY too, because an easier line can bring the pick back */
    if (r && isFiniteVal(r.line)) r.reach = engineRule.reach(r.line, (l, up) => { const x = { marketKey: r.marketKey, side: TN_V2_AB.has(r.marketKey) ? (up ? "B" : "A") : up ? "OVER" : "UNDER", line: l }; return !engineRule.agree(tnH2HQualify(x), tnFormCheck(x)); });
    if (!r || r.pick === "NO PLAY") return;
    const q = tnH2HQualify(r); r.h2hQ = q; q.form = tnFormCheck(r); const no = engineRule.agree(q, q.form);
    const txt = q.status === "GAP" ? "the list of past meetings could not be loaded, try again" : q.status === "UNAVAILABLE" ? "H2H unavailable (" + q.why + "): not applied" : "H2H " + q.hits + "/" + q.decided + " same-market meetings" + (q.required ? " (needs " + q.required + ")" : "") + (q.status === "PASS" ? ": passed" : ": failed"), form = "last ten matches: " + q.form.text.replace(/Team /g, "Player ");
    if (no && engineRule.hard()) { r.blockedPick = r.pick; r.pick = "NO PLAY"; r.grade = ""; r.reason = (no === "meetings" ? "H2H QUALIFICATION: " + txt : "RECENT FORM: the last ten matches do not back this pick: " + q.form.text.replace(/Team /g, "Player ")) + ". " + (r.reason || ""); return; }
    r.reason = (r.reason || "") + " " + txt + "; " + form + (no ? " (Normal mode: not applied)" : "") + ".";
  });
  return rows;
}
/* Design: A paused league is still predicted and still learnt from, so it can earn its way back. */
const TN_TRUST_KEY = "TN_LEAGUE_TRUST_V1";
/* LOCKED NOTE #176: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const tnCleanEntries = (o) => { const out = {}; if (o && typeof o === "object" && !Array.isArray(o)) Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) out[k] = o[k]; }); return out; };
/* LOCKED NOTE #514: fixed for good, do not review or change. See LOCKED-NOTES.md. */
let g_tnTrust = (() => { try { const v = JSON.parse(localStorage.getItem(TN_TRUST_KEY) || "null"); const real = v && v.leagues && typeof v.leagues === "object" && !Array.isArray(v.leagues); if (real) v.leagues = tnCleanEntries(v.leagues); return real && Date.now() - Number(v.fetchedAt || 0) < 6 * 3600e3 ? v : null; } catch (_e) { return null; } })();
let g_tnTrustAt = 0, g_tnTrustP = null, g_tnTrustTries = 0, g_tnTrustT = null;
/* LOCKED NOTE #288: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const tnTrustKnown = () => !!(g_tnTrust && g_tnTrust.leagues && typeof g_tnTrust.leagues === "object" && !Array.isArray(g_tnTrust.leagues) && !(Date.now() - Number(g_tnTrust.fetchedAt) > 6 * 3600000)); /* records older than six hours count as not loaded, also in a page that stays open */
/* Design: while the league records are missing every pick is held as NO PLAY, so they are asked for again after half a minute, not after a quarter of an hour, and what was held is predicted again as soon as they are there. */
function tnLoadLeagueTrust(force) {
  if (g_tnTrustP) return g_tnTrustP;
  if (!force && Date.now() - g_tnTrustAt < 15 * 60000) return Promise.resolve(g_tnTrust);
  g_tnTrustAt = Date.now();
  g_tnTrustP = (async () => {
    let came = false;
    try {
      const ask = fetch(TN_WORKER_URL + "/tn/league-trust", { cache: "no-store" }).then((r) => r.json());
      /* LOCKED NOTE #219: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const j = await (typeof setTimeout === "function" ? Promise.race([ask, new Promise((_r, no) => setTimeout(() => no(new Error("the league records did not answer in time")), 15000))]) : ask);
      /* LOCKED NOTE #454: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (j && j.ok && j.leagues && typeof j.leagues === "object" && !Array.isArray(j.leagues)) { /* the learnt minimum edges come with the league records: no pick is made on the records without them */ tnTakeMinEdge(j.edges); delete j.edges; j.leagues = tnCleanEntries(j.leagues); g_tnTrust = Object.assign({}, j, { fetchedAt: Date.now() }); try { localStorage.setItem(TN_TRUST_KEY, JSON.stringify(g_tnTrust)); } catch (_s) {} came = true; }
    } catch (e) { }
    g_tnTrustP = null;
    if (g_tnTrustT) { clearTimeout(g_tnTrustT); g_tnTrustT = null; }
    if (!tnTrustKnown()) {
      const wait = Math.min(300000, 30000 * Math.pow(2, Math.min(4, g_tnTrustTries++))); g_tnTrustAt = Date.now() - 15 * 60000 + 30000;
      if (typeof setTimeout === "function") g_tnTrustT = setTimeout(() => { g_tnTrustT = null; tnLoadLeagueTrust(true); }, wait);
    } else { g_tnTrustTries = 0; if (came) tnTrustCame(); }
    return g_tnTrust;
  })();
  return g_tnTrustP;
}
/* a prediction waits a moment for the records instead of being held for want of them */
function tnTrustReady(ms) { return tnTrustKnown() ? Promise.resolve(true) : Promise.race([tnLoadLeagueTrust(false).then(tnTrustKnown), new Promise((res) => setTimeout(() => res(tnTrustKnown()), ms || 8000))]); }
/* held for want of the records, or for a pause that is over: true for the text of a reason that no longer holds */
function tnHoldOver(text, league) { return tnTrustKnown() && (/LEAGUE TRUST NOT LOADED/.test(text) || /LEAGUE PAUSED by the learner/.test(text) && !tnLeaguePausedWhy(league)); }
function tnTrustCame() {
  try { document.dispatchEvent(new CustomEvent("league-trust")); } catch (_e) {}
  try { const h = window.__tnHeld; if (h && h.f && h.f === AppState.fixture && !window.TN_SHADOW && tnHoldOver(h.why, h.lg)) { window.__tnHeld = null; runEngine(); } } catch (_e) {}
}
function tnLeaguePausedWhy(name) {
  /* LOCKED NOTE #216: unknown trust is not "unpaused" (audit issue 293):
     until the learner's records have loaded (no cache, or cache older than 6h), every
     league is held as NO PLAY shadow, so a paused league can never leak a real pick
     in the window before the fetch lands. */
  /* LOCKED NOTE #216: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (!tnTrustKnown()) { tnLoadLeagueTrust(false); return "LEAGUE TRUST NOT LOADED YET: picks are held as NO PLAY (shadow) until the learner's league records arrive, so a paused league cannot give a real pick before they load."; }
  const l = g_tnTrust.leagues[name];
  if (!l || l.state !== "paused") return "";
  return "LEAGUE PAUSED by the learner: " + l.wins + "/" + l.plays + " (" + Math.round((l.hit || 0) * 100) + "% vs " + Math.round((l.be || 0) * 100) + "% needed), " + l.score + " points. Shadow since pause: " + (l.sincePlays || 0) + " plays, " + (l.sinceScore || 0) + " points.";
}
function tnLeaguePauseRows(rows, lg) {
  const why = tnLeaguePausedWhy(lg && lg.name); if (!why) return rows;
  (rows || []).forEach((r) => { if (!r || r.pick === "NO PLAY") return; r.heldPick = r.pick; r.blockedPick = r.pick; r.pick = "NO PLAY"; r.grade = ""; r.leaguePaused = true; r.reason = why; });
  return rows;
}
/* LOCKED NOTE #236: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* Design: the Config lab of basketball and ice hockey; the server counts it with the league records (worker/config-lab.js). It only shows. */
function configLabHtml(list) {
  const E = escapeHtml, pct = (x) => Math.round(Number(x) * 1000) / 10 + "%";
  return (Array.isArray(list) ? list : []).filter((c) => c && typeof c === "object").map((c) => '<div class="row"><span>' + E(String(c.key)) + '<br><span class="muted">best ' + E(String(c.best)) + " " + pct(c.bestRate) + " (n" + Number(c.bestN) + ") vs " + E(String(c.worst)) + " " + pct(c.worstRate) + " (n" + Number(c.worstN) + ')</span></span><span class="tag ' + (c.proven ? "PROVEN" : "GATHERING") + '">' + (c.proven ? "PROPOSE" : "UNPROVEN") + "</span></div>").join("") || '<div class="muted">Needs history recorded under at least two different values of the same setting, 30+ results each.</div>';
}
function tnLeagueTrustHtml(row, muted) {
  const T = g_tnTrust, E = tnV2Esc;
  if (!T || !T.leagues) return muted("League trust not loaded yet. The worker checks every league hourly.");
  const R = Object.fromEntries(Object.entries(T.rules || {}).map(([k, v]) => [k, Number(v) || 0])), order = { paused: 0, probation: 1, trusted: 2, ok: 3, new: 4 }, lab = { paused: "⛔ PAUSED", probation: "🟡 PROBATION", trusted: "🟢 TRUSTED", ok: "OK", new: "NEW (learning)" };
  const list = Object.keys(T.leagues).map((k) => { const l = Object.assign({ lg: k }, T.leagues[k]); ["wins", "plays", "score", "sincePlays", "sinceScore"].forEach((x) => { l[x] = Number(l[x]) || 0; }); return l; }).sort((a, b) => (order[a.state] - order[b.state]) || (b.plays - a.plays));
  const rows = list.map((l) => row(E(l.lg), (lab[l.state] || E(l.state)) + " · " + l.wins + "/" + l.plays + " (" + Math.round((l.hit || 0) * 100) + "% vs " + Math.round((l.be || 0) * 100) + "%) · " + l.score + " pts · " + E(l.consistency || "—") + (l.state === "paused" || l.state === "probation" ? (l.state === "paused" ? " · shadow since pause " : " · since probation began ") + (l.sincePlays || 0) + " plays, " + (l.sinceScore || 0) + " pts" : ""))).join("");
  /* LOCKED NOTE #502: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const log = (Array.isArray(T.log) ? T.log : []).filter((e) => e && typeof e === "object").slice(0, 20).map((e) => row(fmtDT(e.at) + " · " + E(e.lg), E(e.from) + " → " + E(e.to) + ": " + E(e.why || ""))).join("");
  return muted("Automatic. Every hour each league's last " + (R.WINDOW_DAYS || 60) + " days of settled picks are graded. A league with " + (R.MIN_JUDGE || 20) + "+ plays that wins less than " + Math.round((R.MIN_WIN_RATE || 0.55) * 100) + "% and whose 80% confidence hit rate stays below that, or that collapses over its last " + (R.RECENT || 20) + " plays, is PAUSED: its picks show NO PLAY but it keeps being predicted in the shadow. After " + (R.REGAIN_PLAYS || 15) + "+ shadow plays at or above that rate it goes on PROBATION (picks back on); " + (R.PROBATION_PLAYS || 15) + " good probation plays return it to OK, losing " + (R.PROBATION_LOSS || 4) + " points pauses it again (a win earns about 0.8 point, a loss costs 1). Consistent = 60%+ of 10-play blocks at or above that rate.")
    + (rows || muted("No settled picks yet.")) + muted("<b>Changes</b>") + (log || muted("No changes yet."));
}
if (typeof document !== "undefined") setTimeout(() => { tnLoadLeagueTrust(true); setInterval(() => { if (!document.hidden) tnLoadLeagueTrust(false); }, 20 * 60e3); }, 1500);
/* Design: The minimum edge is learnt per league and market from 120 settled games, never pooled. */
const TN_MIN_EDGE_KEY = "TN_MIN_EDGE_V1";
const tnCleanMinEdge = (o) => { const out = {}; Object.keys(tnCleanEntries(o)).forEach((lg) => { out[lg] = tnCleanEntries(o[lg]); }); return out; };
let g_tnMinEdge = (() => { try { const v = JSON.parse(localStorage.getItem(TN_MIN_EDGE_KEY) || "null"); if (v && v.minEdge) v.minEdge = tnCleanMinEdge(v.minEdge); return v && v.minEdge && Date.now() - Number(v.fetchedAt || 0) < 24 * 3600e3 ? v : null; } catch (_e) { return null; } })(), g_tnMinEdgeAt = 0;
let g_tnEvalLeague = "";
function tnTakeMinEdge(j) { if (!(j && j.ok && j.minEdge)) return; j.minEdge = tnCleanMinEdge(j.minEdge); g_tnMinEdge = Object.assign({}, j, { fetchedAt: Date.now() }); try { localStorage.setItem(TN_MIN_EDGE_KEY, JSON.stringify(g_tnMinEdge)); } catch (_s) {} }
let g_tnMinEdgeTurn = 0;
async function tnLoadMinEdge(force) {
  if (!force && Date.now() - g_tnMinEdgeAt < 15 * 60e3) return g_tnMinEdge;
  g_tnMinEdgeAt = Date.now();
  const turn = ++g_tnMinEdgeTurn;
  try {
    /* LOCKED NOTE #841: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const j = await tnSoon(fetch(TN_WORKER_URL + "/tn/min-edge", { cache: "no-store" }).then((r) => r.json())); if (turn === g_tnMinEdgeTurn) tnTakeMinEdge(j); /* an answer that comes after a newer question is not taken */
  } catch (_e) {}
  return g_tnMinEdge;
}
/* the learnt edges that really play: the ones the engine itself takes */
/* LOCKED NOTE #460: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnLiveEdges() { const E = (g_tnMinEdge && g_tnMinEdge.minEdge) || {}; return Object.keys(E).flatMap((l) => Object.keys(E[l] || {}).filter((m) => E[l][m] && tnMinEdgeFor(l, m) === Number(E[l][m].v)).map((m) => ({ l, m, v: Number(E[l][m].v) }))); }
function tnMinEdgeFor(league, k) {
  const x = g_tnMinEdge && !(Date.now() - Number(g_tnMinEdge.fetchedAt) > 24 * 3600e3) && g_tnMinEdge.minEdge && league && g_tnMinEdge.minEdge[league] && g_tnMinEdge.minEdge[league][k];
  const v = x ? Number(x.v) : NaN;
  return Number.isFinite(v) && v >= 0.005 - 1e-9 && v <= 0.12 + 1e-9 ? v : TN_V2.minEdge;
}
function tnEdgePts(v) { return String(Math.round(v * 1e4) / 100); }
/* LOCKED NOTE #684: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnEdgeBelow(diff, need) { const n = tnEdgePts(need); for (let d = 1; d <= 6; d++) { const s = (diff * 100).toFixed(d); if (Number(s) !== Number(n) || d === 6) return `edge ${s} pts is below ${n} pts`; } }
function tnMinEdgeHtml(row, muted) {
  const T = g_tnMinEdge, E = tnV2Esc;
  if (!T) return muted("Not loaded yet. The worker checks every league + market twice a day.");
  const R = T.rules || {}, live = [], prog = [];
  Object.keys(T.counts || {}).forEach((lg) => Object.keys(T.counts[lg] || {}).forEach((mk) => { const c = T.counts[lg][mk]; if (c && typeof c === "object") prog.push({ lg, mk, n: Number(c.n) || 0, st: c.status || "" }); }));
  Object.keys(T.minEdge || {}).forEach((lg) => Object.keys(T.minEdge[lg] || {}).forEach((mk) => live.push(row(E(lg) + " · " + E(TN_V2_LABEL[mk] || mk), tnEdgePts(Number(T.minEdge[lg][mk].v)) + " pts (n " + Number(T.minEdge[lg][mk].n || 0) + ")"))));
  prog.sort((a, b) => b.n - a.n);
  const log = (Array.isArray(T.changelog) ? T.changelog : []).filter((e) => e && typeof e === "object").slice(0, 20).map((e) => row(fmtDT(e.at) + " · " + E(e.league) + " · " + E(TN_V2_LABEL[e.market] || e.market), E(e.action) + " " + tnEdgePts(Number(e.from)) + " → " + tnEdgePts(Number(e.to)) + " pts: " + E(e.reason || ""))).join("");
  return muted("Automatic. Each league + market learns its own minimum edge from its own settled games: " + (R.minRows || 120) + " needed in that league and market (never pooled across leagues), NO PLAY rows included. Every minimum from 0.5 to 12 points in 0.25-point steps is replayed on every game; the best on the older 70% must beat the current value on the newest 30% (at least 0.02 points a game, p ≤ 0.05), otherwise nothing changes. After a change the next 20 plays are checked and a losing change is rolled back. Starting value everywhere: " + tnEdgePts(TN_V2.minEdge) + " pts.")
    + muted("<b>Live learnt minimums</b>") + (live.join("") || muted("None yet: every league + market still uses " + tnEdgePts(TN_V2.minEdge) + " pts."))
    + muted("<b>Progress (games per league + market)</b>") + (prog.slice(0, 30).map((x) => row(E(x.lg) + " · " + E(TN_V2_LABEL[x.mk] || x.mk), Math.min(x.n, R.minRows || 120) + " / " + (R.minRows || 120) + " · " + E(x.st))).join("") || muted("No settled league + market games yet."))
    + muted("<b>Changes</b>") + (log || muted("No changes yet."));
}
if (typeof document !== "undefined") setTimeout(() => { tnLoadMinEdge(true); setInterval(() => { if (!document.hidden) tnLoadMinEdge(false); }, 20 * 60e3); }, 1800);
function tnV2ApplyRules(rows, rowsMain, lg) {
  const own = (rowsMain || []).filter((r) => r && (rows || []).indexOf(r) < 0);
  [rows, own].forEach((list) => { tnApplyPredMode(list); tnLeaguePauseRows(list, lg); });
  return rows;
}
function tnV2RunEngine() {
  setEngineAlert(false);
  const table = tnV2El("results"); const lg = curLeague();
  const nameA = tnV2El("teamAName").value.trim(), nameB = tnV2El("teamBName").value.trim();
  AppState.nameA = nameA.split(",")[0] || "Player A"; AppState.nameB = nameB.split(",")[0] || "Player B";
  const stop = (why) => { table.style.display = "table"; table.innerHTML = '<tr><th>Pick</th><th>Projection</th><th>Edge</th><th>Model Grade</th><th>Prediction</th></tr><tr><td colspan="5" class="pred-noplay"></td></tr>'; table.rows[1].cells[0].textContent = "⚠ " + why; addIssue(why); };
  if (!lg) return stop("No league selected.");
  if (isDoubles(lg.name) || /\//.test(nameA + nameB)) return stop("Doubles are not modelled: the singles model would mix singles and doubles statistics.");
  if (!nameA || !nameB) return stop("Player names missing.");
  if (!AppState.lastFetch || AppState.lastFetch.league !== lg.key || normName(AppState.lastFetch.A) !== normName(nameA) || normName(AppState.lastFetch.B) !== normName(nameB)) return stop("Player history was not fetched for these players in this league. Press Fetch Stats.");
  if (AppState.fixture && tnStartedNow(AppState.fixture)) return stop("Match already started. The model is prematch only.");
  const bo = isFiniteVal(AppState.bo) ? Number(AppState.bo) : defaultBo(lg);
  const C = tnV2Category(lg), cal = tnV2Calibrate(C), format = tnV2Format(lg, bo, C);
  const W = tnV2PickWindow();
  try { tnLearnNote(W); } catch (_lnE) {}
  const cands = tnV2Candidates(cal, format, C), first = TNFormula.plays(cands), base = cands["10"], dists = {};
  Object.entries(cands).forEach(([k, x]) => { dists[k] = tnV2Distribution(Object.assign({}, cal, { c: x.c }), x.d, x.sigR, format); });
  const BW = tnV2BlendWeights(), bk = Object.keys(dists).filter((k) => BW.w[k] > 0), bTot = bk.reduce((s, k) => s + BW.w[k], 0);
  if (bk.length >= 2 && bTot > 0) {
    const wt = Object.fromEntries(bk.map((k) => [k, BW.w[k] / bTot])), avg = (f) => bk.reduce((s, k) => s + wt[k] * f(cands[k]), 0);
    dists["b" + TN_V2.window] = TNEngine.mixDistributions(bk.map((k) => ({ d: dists[k], w: wt[k] })));
    cands["b" + TN_V2.window] = { c: avg((x) => x.c), d: avg((x) => x.d), sigR: base.sigR, n: base.n, blend: wt, src: `blend of ${bk.length} models (${bk.map((k) => k + " " + Math.round(wt[k] * 100) + "%").join(", ")}; weights from ${BW.n} settled predictions)` };
  }
  const use = W.use !== TN_V2_FIRST && cands[W.use] ? W.use : first, sel = cands[use], st = base.st;
  if (use !== "10") st.src = sel.src;
  const sigR = sel.sigR, D = dists[use], M = TNEngine.marginals(D);
  const conf = tnV2Confidence(st, C, format), inputs = tnV2ReadInputs();
  g_tnEvalLeague = lg.name;
  const CB = tnV2Calibration(use), rows = tnV2Evaluate(M, inputs, conf, CB.use);
  const rowsMain = rows.slice();
  try { tnV2HalfRows(rows, M, inputs, conf, CB.use); } catch (_halfE) { console.warn("half-point line:", _halfE); }
  tnHonestRows(rows, lg.cat);
  const pts = sel.pts || TNEngine.pointsFromGap(sel.c, sel.d);
  const byWindow = {};
  const probsOf = (Dx) => tnV2Evaluate(TNEngine.marginals(Dx), inputs, conf).map((r) => ({ k: r.marketKey, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj }));
  Object.entries(cands).forEach(([k, x]) => { byWindow[k] = { d: x.d, c: x.c, n: x.n, probs: probsOf(dists[k]) }; });
  const sv = cands["s" + TN_V2.window] ? cands["s" + TN_V2.window].serve : null;
  const model = { build: TN_V2.build, engine: TNEngine.VERSION, C, cal, format, st, sigR, pts, M, conf, byWindow, lost: D.lost, W, use, serve: sv, useServe: use === "s" + TN_V2.window, calib: CB, blend: BW, params: { tau: tnV2P("tau"), n0: tnV2P("n0"), h2hK: tnV2P("h2hK") } };
  g_tnV2Last = { lg, nameA, nameB, model, rows, at: Date.now() };
  window.__tnLastModel = { league: lg.name, bo, model, C };
  rows.forEach((r) => { r.model = model; });
  tnV2ApplyRules(rows, rowsMain, lg);
  { const h = rows.find((r) => /^LEAGUE (TRUST NOT LOADED|PAUSED)/.test(String(r.reason || ""))); window.__tnHeld = h && AppState.fixture ? { f: AppState.fixture, lg: lg.name, why: String(h.reason) } : null; }
  /* the learners judge the pick that is shown, not the row before the half point and the honest chance */
  rowsMain.forEach((r) => { const q = rows.find((x) => x.marketKey === r.marketKey); if (q && q !== r) r.playedAs = q; });
  /* Design: A market SportyBet does not offer for the match is not predicted or shown. */
  const offered = rows.filter((r) => !(r.line === null && /No bookmaker line/.test(String(r.reason || ""))));
  /* Design: a line typed by hand is a test of the user; nothing is saved from it, and the learners never see it */
  const typed = Object.values(AppState.lineMeta || {}).some((x) => x && x.source === "Manual");
  if (!offered.length) { if (!typed) tnV2LedgerRecord(lg, nameA, nameB, model, rowsMain, inputs); return stop("No lines are listed for this match yet, so nothing is predicted."); }
  tnV2RenderRows(table, offered, lg, nameA, nameB, model);
  const f0 = AppState.fixture, fin = f0 && !typed ? tnSavedOf(offered, lg) : null;
  if (fin) tnSavedPut([Object.assign({ id: String(f0.eventId), t: Number(f0.start), at: Date.now() }, fin)]);
  if (!typed) tnV2LedgerRecord(lg, nameA, nameB, model, rowsMain, inputs, fin);
  setTimeout(() => { try { table.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_e) {} }, 300);
}
/* Design: The results table is Pick, Projection, Edge, Grade, Prediction; tap a prediction for its reason. No notes
   under it. */
const TN_V2_SHORT = { tg: "Total Games", gh: "Game Handicap", sh: "Set Handicap", ft: "1st Set Total Games", fh: "1st Set Handicap" };
function tnLockHistory() {
  let h = 0;
  const rows = ((typeof g_tracker !== "undefined" && g_tracker && g_tracker.picks) || []).map((r) => {
    /* LOCKED NOTE #309: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (!r || !r.marketKey || r.lean || r.resultStatus === "void" || r.resultStatus === "superseded") return null; /* a NO PLAY can never be the LOCK */
    const match = String(r.leagueKey || r.league || "") + "|" + String(r.eventId || r.signature || "");
    const res = String(r.resultStatus || "pending").toLowerCase();
    const old = typeof r.lockOld === "boolean" && r.lockRule ? r.lockOld : r.lockRule ? null : !!r.isLock;
    /* LOCKED NOTE #648: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const k = [match, r.marketKey, res, old, r.prob, r.eventDate || r.createdAt, r.grade].join("|"); /* all that is used further on: a corrected chance or start counts anew */
    for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0;
    return { match: match, at: Number(r.eventDate) || Number(r.createdAt) || NaNv, league: r.leagueKey || r.league, market: r.marketKey, p: Number(r.prob), grade: r.grade, result: res, oldLock: old };
  }).filter(Boolean);
  return { rows: rows, sig: rows.length + ":" + h };
}
function tnLockOldChoose(g) { let best = -1; g.forEach((r, i) => { if (Number.isFinite(r.p) && (best < 0 || r.p > g[best].p)) best = i; }); return best; }
function tnLockRankChoose(rows, oldLock, lg) {
  const elig = rows.filter((p) => p.pick !== "NO PLAY" && Number.isFinite(p.pSide));
  elig.forEach((p) => { p.lockOld = p === oldLock; p.lockNew = false; p.lockRule = "current"; p.lockWhy = ""; });
  if (!oldLock || !window.LockRankV1) return oldLock;
  try {
    const hist = tnLockHistory(), lgKey = lg && (lg.key || lg.name) || "";
    const cands = elig.map((p) => ({ p: Number(p.pSide), grade: p.grade, market: p.marketKey, league: lgKey }));
    /* LOCKED NOTE #304: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const res = window.LockRankV1.choose(cands, elig.indexOf(oldLock), hist.rows, { sig: hist.sig, oldChoose: tnLockOldChoose, gameMs: 4 * 3600e3 });
    elig.forEach((p, i) => { p.lockNew = i === res.newIdx; p.lockRule = res.rule; });
    const chosen = res.idx >= 0 ? elig[res.idx] : oldLock;
    chosen.lockWhy = window.LockRankV1.describe(res);
    return chosen;
  } catch (_e) { return oldLock; }
}
function tnV2RenderRows(table, rows, lg, nameA, nameB, model, showOnly) {
  table.style.display = "table";
  table.innerHTML = "<tr><th>Pick</th><th>Projection</th><th>Edge</th><th>Model Grade</th><th>Prediction</th></tr>";
  const toTrack = [], sA = AppState.nameA || "Player A", sB = AppState.nameB || "Player B";
  let lock = null; rows.forEach((p) => { if (p.pick !== "NO PLAY" && Number.isFinite(p.pSide) && (!lock || p.pSide > lock.pSide)) lock = p; });
  /* LOCKED NOTE #351: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  lock = showOnly && rows.some((p) => p.isLock === true) ? rows.find((p) => p.isLock === true) : tnLockRankChoose(rows, lock, lg); /* a saved prediction keeps its own LOCK */
  rows.forEach((p) => {
    const e = p.eval, tr = table.insertRow(), isNo = p.pick === "NO PLAY"; p.isLock = p === lock;
    const k = p.marketKey, hcp = k === "gh" || k === "sh" || k === "fh";
    const name = k === "pa" ? sA + " Games" : k === "pb" ? sB + " Games" : TN_V2_SHORT[k] || p.name;
    const pr = Number(e.projection), ed = Number(p.edge);
    /* tennis has no home side: a handicap names the player it is played on */
    /* LOCKED NOTE #417: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const proj = !Number.isFinite(pr) ? "NaN" : hcp ? (isNo ? (p.side === "A" || p.side === "B" ? "(" + (p.side === "B" ? sB : sA) + ")" : ed ? "(" + (ed > 0 ? sA : sB) + ")" : "NaN") : p.side === "B" ? sB : sA) : TableView.num(pr);
    const edge = TableView.edge(ed);
    const g = isNo ? "" : String(p.grade || "");
    [name, proj, edge].forEach((t) => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
    const tdG = document.createElement("td"); tdG.textContent = /^[ABC]$/.test(g) ? g : "NaN"; tdG.className = /^[ABC]$/.test(g) ? "conf-" + g.toLowerCase() : "conf-none"; tr.appendChild(tdG);
    const td = document.createElement("td"); td.style.whiteSpace = "nowrap"; td.style.fontSize = "11px";
    td.className = isNo ? "pred-noplay" : p.side === "A" ? "pred-home" : p.side === "B" ? "pred-away" : p.side === "UNDER" ? "pred-under" : "pred-over"; if (isNo) td.style.opacity = "0.85";
    const wrap = document.createElement("div"); wrap.style.display = "inline-block"; const sp = document.createElement("span");
    sp.textContent = isNo ? "NO PLAY ⓘ" : p.pick; if (p.isLock && !isNo) { sp.appendChild(document.createTextNode(" ")); const l = document.createElement("span"); l.className = "lock"; l.textContent = "🔒"; sp.appendChild(l); }
    const det = tnV2Explain(p, model); TableView.toggle(sp, det);
    wrap.appendChild(sp); wrap.appendChild(det); td.appendChild(wrap); td.title = p.reason; tr.appendChild(td);
    if (!isNo) toTrack.push(p);
  });
  if (showOnly) return;
  tnPublishPicks(rows.map((r) => Object.assign({}, r, { edge: Number.isFinite(r.edge) ? r.edge : NaNv, prob: Number.isFinite(r.pSide) ? r.pSide * (1 - (r.push || 0)) : null })), AppState.fixture, nameA, nameB);
  if (lg && (toTrack.length || AppState.fixture)) trackPicks(toTrack, lg, nameA, nameB);
}
function tnV2Explain(p, m) {
  /* Design: "Why this pick" shows only the grade, the H2H check, projection vs edge, and Required. */
  const d = document.createElement("details"); d.className = "why-pick-details"; const s = document.createElement("summary"); s.style.display = "none"; d.appendChild(s);
  const ul = document.createElement("ul"); ul.className = "why-pick-list";
  const isNo = p.pick === "NO PLAY", more = [], q = p.h2hQ, A = AppState.nameA || "Player A", B = AppState.nameB || "Player B";
  const pr = isFiniteVal(p.eval && p.eval.projection) ? Number(p.eval.projection) : NaNv, ed = isFiniteVal(p.edge) ? Number(p.edge) : NaNv, ab = p.marketKey === "gh" || p.marketKey === "sh" || p.marketKey === "fh", ln = isFiniteVal(p.line) ? Number(p.line) : NaNv;
  /* LOCKED NOTE #161: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #388: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const need = Math.max(isFiniteVal(p.minEdge) ? Number(p.minEdge) : TN_V2.minEdge, Number(p.honestFrom) > 0 ? Number(p.honestFrom) - 0.5 : 0); /* with the honest chance live, the higher of the two is what a pick needs */
  if (!window.TN_SHADOW && AppState.fixture && AppState.fixture.eventId) { let l1 = ""; try { l1 = tnOnePick.boxLine(p, [AppState.fixture.eventId]); } catch (_ln) {} if (l1) more.push(l1); }
  const facts = TableView.why({ lockWhy: p.isLock && !isNo ? p.lockWhy : "", grade: isNo ? "" : p.grade || "—", noPlay: p.reason, chance: p.pSide,
    h2h: !q ? "OFF" : q.status === "GAP" ? "GAP" : q.status === "UNAVAILABLE" ? "NONE" : { hits: q.hits, used: q.decided, need: q.required, result: q.status === "PASS" ? "passed" : "failed" }, form: q && q.form && q.form.text ? { text: q.form.text.replace(/Team /g, "Player "), status: q.form.status } : null, games: "matches",
    projection: !Number.isFinite(pr) ? "" : ab ? TableView.margin(pr, A, B) : TableView.num(pr), line: !Number.isFinite(ln) ? "" : ab ? TableView.hcpPick(p.side === "B" || !p.side && ed < 0 ? "away" : "home", A, B, ln) : String(ln), edge: TableView.edge(ed), unit: p.marketKey === "sh" ? " sets" : " games",
    required: "win chance " + ((0.5 + need) * 100).toFixed(1) + "%" + (isFiniteVal(p.pSide) && Number(p.pSide) > 0 ? " (this pick " + (Number(p.pSide) * 100).toFixed(1) + "%)" : ""), more });
  facts.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  const b = document.createElement("div"); b.className = "why-pick-body"; b.appendChild(ul); d.appendChild(b); return d;
}

/* Design: the whole slate's lines come in one file (shared with fixtures, Auto Parlay and booking), so selecting or
   predicting a match sends no request of its own. The worker keeps it: SportyBet's copy of a match while it is fresh,
   Cloudbet's line otherwise, never waiting for either. */
/* LOCKED INPUT tnV2FetchLines: owner order, do not change. */
async function tnV2FetchLines() {
  const f = AppState.fixture; const lg = curLeague();
  if (!lg || !f) { marketStatus("Choose the matching fixture above.", true); return; }
  let snap = null, err = "";
  try { snap = await tnSbSnapshot(); } catch (e) { err = String(e && e.message || e); }
  if (AppState.fixture !== f) return;
  if (!snap) { marketStatus("Lines unavailable (" + err + "). Type the lines you have.", true); return; }
  let c = tnSbEvent(snap, f.eventId) || (f.ev && f.ev.id === String(f.eventId) ? f.ev : null);
  if (!c && Date.now() - g_sbSnapAt > 60000) { try { snap = await tnSbSnapshot(true); } catch (_e) {} if (AppState.fixture !== f) return; c = tnSbEvent(snap, f.eventId); }
  if (!c) { marketStatus("No lines are listed for this match (it has started, or it was taken off). Type lines manually if you have them.", true); return; }
  const src = c.src === "cloudbet" ? "Cloudbet" : "SportyBet", lines = tnSbLines(c), main = lines.main, at = Number(c.la) || snap.at, age = at ? Math.max(0, Math.round((Date.now() - at) / 60000)) : null;
  AppState.cloudbet = null;
  AppState.sportyEvent = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0 };
  window.__bbSportyRaw = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0, sbMain: main, sbAll: lines.all, at };
  AppState.lineMeta = {}; AppState.autoLines = {};
  const filled = [], susp = [];
  TN_V2_MARKETS.forEach((m) => {
    const L = main[m.k];
    if (!L) return;
    setVal(m.line, L.line); AppState.autoLines[m.k] = L.line;
    AppState.lineMeta[m.k] = { source: src, at, verified: true, suspended: !!L.suspended, mainBy: L.mainBy, sb: { eventId: c.id, marketId: L.marketId, specifier: L.specifier, line: L.line, o1: L.s1.outcomeId, o2: L.s2.outcomeId } };
    if (L.suspended) susp.push(m.label);
    tnV2SetSrc(m.k); filled.push(m.label);
  });
  setTag("mAutoTag", filled.length > 0);
  const ageText = age === null ? "" : " (" + src + ", read " + age + " min ago)";
  /* Design: Only four line boxes are visible; the hidden markets are still filled and predicted. */
  const SHOWN = new Set(["tg", "ft", "pa", "pb"]), lab = (m) => ({ tg: "Total Games", ft: "1st Set Total Games", pa: "Player A Games", pb: "Player B Games" })[m.k];
  const shown = TN_V2_MARKETS.filter((m) => SHOWN.has(m.k)), got = shown.filter((m) => main[m.k]), gone = shown.filter((m) => !main[m.k]);
  marketStatus((filled.length ? "Lines loaded" + ageText + (got.length ? ": " + got.map((m) => lab(m) + " " + main[m.k].line).join(", ") : "") + "." : "This match is listed without any of the engine's markets.") + (gone.length ? " Not offered: " + gone.map(lab).join(", ") + "." : "") + (susp.length ? " Suspended: " + susp.length + "." : ""), !filled.length);
}
/* END LOCKED INPUT */

function tnV2SetSrc(k) {
  const el = tnV2El(k + "Src"); if (!el) return; const m = (AppState.lineMeta || {})[k];
  el.textContent = m ? m.source + (m.at ? " · " + fmtT(m.at) : "") + (m.suspended ? " · suspended" : "") + (m.mainBy && m.mainBy !== "main" && !m.suspended ? " · " + (m.mainBy === "closest" ? "nearest open line" : m.mainBy) : "")  : "";
}
function tnV2BindInputs() {
  TN_V2_MARKETS.forEach((m) => {
    const el = tnV2El(m.line); if (!el || el.dataset.v2Bound) return; el.dataset.v2Bound = "1";
    el.addEventListener("input", () => {
      AppState.lineMeta = AppState.lineMeta || {};
      const typed = tnV2Num(m.line, TN_V2_AB.has(m.k)), had = AppState.lineMeta[m.k];
      /* LOCKED NOTE #381: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (had && had.source !== "Manual") el.__own = had; /* the bookmaker's own line, for when it is put back */
      if (!Number.isFinite(typed)) delete AppState.lineMeta[m.k];
      else if (!(AppState.autoLines && AppState.autoLines[m.k] !== undefined && Number(AppState.autoLines[m.k]) === typed)) AppState.lineMeta[m.k] = { source: "Manual", at: Date.now(), verified: true };
      else if (el.__own && Number(el.__own.sb ? el.__own.sb.line : typed) === typed) AppState.lineMeta[m.k] = el.__own;
      tnV2SetSrc(m.k);
    });
  });
}

function tnV2Actual(mk, r) {
  if (!r) return NaNv;
  if (mk === "tg") return r.total; if (mk === "pa") return r.gA; if (mk === "pb") return r.gB;
  if (!Array.isArray(r.sets) || !r.sets.length) return NaNv;
  if (mk === "sh") return Number.isFinite(r.sa) ? r.sa - r.sb : NaNv;
  if (mk === "gh") return r.gA - r.gB;
  const f = r.sets[0]; if (!f || (r.mtb && r.sets.length === 1)) return NaNv;
  if (mk === "ft") return f[0] + f[1]; if (mk === "fh") return f[0] - f[1];
  return NaNv;
}
function tnV2Grade(p, actual) {
  if (!p || !TN_V2_KEYS.has(p.marketKey)) return null;
  /* LOCKED NOTE #182: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (actual == null || actual === "" || typeof actual === "boolean" || !Number.isFinite(Number(actual))) return null;
  /* LOCKED NOTE #672: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const a = Number(actual), ab = TN_V2_AB.has(p.marketKey); if (!Number.isInteger(a) || p.line === null || p.line === "" || !Number.isFinite(Number(p.line)) || !(ab ? ["A", "B"] : ["OVER", "UNDER"]).includes(p.side)) return null; /* a bet that can not be read is not graded */
  if (p.side === "OVER" || p.side === "UNDER") return Math.abs(a - p.line) < 1e-9 ? "push" : (a > p.line) === (p.side === "OVER") ? "win" : "loss";
  const x = a + Number(p.line); if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (p.side === "A") ? "win" : "loss";
}

const TN_V2_LEDGER_KEY = "TN_V2_LEDGER";
function tnV2LedgerLoad() { try { return tnV2LedgerKeep(JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY) || "[]") || []); } catch (_e) { return []; } }
function tnV2LedgerKeep(L) {
  const keep = (q) => q && typeof q === "object" && TN_V2_KEYS.has(q.k);
  /* LOCKED NOTE #191: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  /* LOCKED NOTE #718: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const rows = (Array.isArray(L) ? L : []).filter((r) => r && typeof r === "object" && !Array.isArray(r) && typeof r.eventId === "string" && r.eventId && typeof r.start === "number" && r.start > 0 && Number.isFinite(r.start) /* without a start it would wait for ever */ && Array.isArray(r.markets));
  rows.forEach((r) => { r.markets = r.markets.filter(keep); if (!r.windows || typeof r.windows !== "object" || Array.isArray(r.windows)) delete r.windows; else Object.keys(r.windows).forEach((w) => { if (Array.isArray(r.windows[w])) r.windows[w] = r.windows[w].filter(keep); else delete r.windows[w]; }); });
  return rows;
}
const TN_V2_LEDGER_MAX_BYTES = 1800000;
function tnV2Round(x) { return JSON.parse(JSON.stringify(x, (k, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1e4) / 1e4 : v))); }
function tnV2LedgerSave(a) {
  const cut = Date.now() - 180 * 864e5;
  a.forEach((x) => { if (x && x.fin && x.synced && Number(x.start) < Date.now()) delete x.fin; });
  let rows = a.filter((x) => !(Number(x && x.start) > 0 && Number(x.start) < cut)), txt = JSON.stringify(rows);
  if (txt.length > TN_V2_LEDGER_MAX_BYTES) {
    /* LOCKED NOTE #651: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    rows = rows.slice().sort((x, y) => (Number(x.start) || 0) - (Number(y.start) || 0)); /* the oldest goes first */ const size = rows.map((x) => JSON.stringify(x).length + 1), drop = new Set(); let total = txt.length;
    for (let i = 0; i < rows.length && total > TN_V2_LEDGER_MAX_BYTES && rows.length - drop.size > 50; i++) if (rows[i].result && rows[i].synced) { drop.add(i); total -= size[i]; }
    rows = rows.filter((_x, i) => !drop.has(i)); txt = JSON.stringify(rows);
    if (txt.length > TN_V2_LEDGER_MAX_BYTES) window.__tnV2LedgerSaveErr = "ledger over the device cap: only open or unsynced rows are left";
  }
  try { localStorage.setItem(TN_V2_LEDGER_KEY, txt); if (txt.length <= TN_V2_LEDGER_MAX_BYTES) window.__tnV2LedgerSaveErr = ""; return true; }
  /* LOCKED NOTE #289: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  catch (_e) { const first = !/^not saved/.test(String(window.__tnV2LedgerSaveErr || "")); window.__tnV2LedgerSaveErr = "not saved: " + String(_e && _e.message || _e); if (first && typeof addIssue === "function") addIssue("Learning list", "This phone could not save the learning list (" + String(_e && _e.message || _e).slice(0, 120) + "). Its storage is full or closed."); }
  return false;
}
function tnV2LedgerRecord(lg, A, B, m, rows, inputs, fin) {
  const f = AppState.fixture; if (TN_TEST_MODE || !f || !f.eventId || Number(f.start) <= Date.now()) return;
  const L = tnV2LedgerLoad(); const i = L.findIndex((x) => x.eventId === String(f.eventId));
  const rec = { eventId: String(f.eventId), start: Number(f.start), at: Date.now(), build: TN_V2.build, league: lg.name, cat: lg.cat, gender: m.C.gender, surface: (AppState.historyContext || {}).surface || "", ground: (AppState.serve && AppState.serve.ground && AppState.serve.ground.g) || "", indoor: AppState.serve && AppState.serve.ground ? /indoor/i.test(AppState.serve.ground.g) : null, model: m.use, bo: AppState.bo, format: m.format.mix, players: [A, B], conf: m.conf.level, src: m.st.src,
    markets: rows.map((r) => [r, r.playedAs || r]).map(([r, q]) => ({ k: r.marketKey, line: r.line, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj, pick: q.pick, side: r.side, heldPick: q.heldPick || null,
      d: Number.isFinite(Number(r.diff)) ? Number(r.diff) : null, me: Number.isFinite(Number(r.minEdge)) ? Number(r.minEdge) : null, xb: (q.xb || (q.pick === "NO PLAY" && !q.heldPick && q.blockedPick)) ? 1 : 0 })),     windows: Object.fromEntries(Object.entries(m.byWindow).map(([w, x]) => [w, x.probs])), result: null };
  if (fin) rec.fin = fin;
  if (typeof window !== "undefined" && window.TN_SHADOW) rec.bg = 1; /* made by the background run, which always has the newest page */
  const recR = tnV2Round(rec);
  const lined = (x) => (x.markets || []).some((k) => k && k.line !== null && k.line !== undefined);
  /* LOCKED NOTE #457: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  if (i >= 0 && !lined(recR) && lined(L[i])) return; /* the lines are gone from the board: what was predicted on them stays */
  if (i >= 0 && L[i].result) return; if (i >= 0) L[i] = recR; else L.push(recR); tnV2LedgerSave(L);
}
let g_tnV2SettleP = null;
/* one round at a time: whoever asks meanwhile waits for the round that runs */
/* LOCKED NOTE #844: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnV2LedgerSettle() { return g_tnV2SettleP || (g_tnV2SettleP = tnV2SettleRound().finally(() => { g_tnV2SettleP = null; })); }
async function tnV2SettleRound() {
  const L = tnV2LedgerLoad(); let changed = false;
  const now = Date.now();
  /* LOCKED NOTE #717: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const due = (x) => !x.result && now > x.start + 45 * 60e3 && now < x.start + 3 * 86400e3 && !(x.checkedAt > 0 && x.checkedAt <= now /* a clock that runs ahead holds nothing back */ && now - x.checkedAt < (now - x.start > 6 * 3600e3 ? 30 : 5) * 60e3 - 15e3);
  /* LOCKED NOTE #389: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const rec of L.filter(due).sort((a, b) => (Number(a.checkedAt) || 0) - (Number(b.checkedAt) || 0)).slice(0, 15)) { /* the one that waited longest goes first */
    rec.checkedAt = now; changed = true;
    try { const f = await srFinal(rec.eventId); if (!f) continue; if (f.kind === "void") rec.result = { void: f.name }; else if (f.kind === "retired") rec.result = { retired: f.name }; else rec.result = { sets: f.r.sets, mtb: !!f.r.mtb, sa: f.r.sa, sb: f.r.sb }; changed = true; } catch (_e) {}
  }
  if (changed) { const done = new Map(L.filter((x) => x.checkedAt === now).map((x) => [x.eventId, x])); const L2 = tnV2LedgerLoad(); L2.forEach((x) => { const y = done.get(x.eventId); if (y && !x.result) { x.checkedAt = now; if (y.result) x.result = y.result; } }); tnV2LedgerSave(L2); }
}
function tnV2LedgerReport() {
  const L = tnV2LedgerLoad().filter((x) => x.result && x.result.sets);
  const out = {};
  L.forEach((rec) => {
    const sets = rec.result.sets.map((s, i) => [s[0], s[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    Object.entries(rec.windows || {}).forEach(([w, probs]) => probs.forEach((q) => {
      const mk = rec.markets.find((x) => x.k === q.k); if (!mk || q.s1 === null) return;
      const side1 = TN_V2_AB.has(q.k) ? "A" : "OVER";
      const g = TNEngine.gradeMarket(q.k, side1, mk.line, sets); if (g === "push") return;
      const y = g === "win" ? 1 : 0, p = q.s1 / Math.max(1e-9, 1 - (q.push || 0));
      /* LOCKED NOTE #285: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      const key = q.k + "|" + w; const o = out[key] = out[key] || { k: q.k, w, ps: [], ys: [] };
      o.ps.push(p); o.ys.push(y);
    }));
  });
  return Object.values(out).map((o) => ({ market: o.k, window: o.w, n: o.ps.length, logLoss: TNEngine.metrics.logLoss(o.ps, o.ys), brier: TNEngine.metrics.brier(o.ps, o.ys) }));
}

if (typeof document !== "undefined") { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tnV2BindInputs); else tnV2BindInputs(); }

/* the way that plays: the player ratings (proven on past matches); where a player has none, the last ten matches. The others have to beat it */
const TN_V2_FIRST = "p" + TN_V2.window, TN_V2_FIRST_NAME = "Player ratings";
const TN_V2_CANDIDATES = [["", "Game share, last 10"], ["s", "Serve & return points"], ["f", "Surface-weighted game share"], ["r", "Recency-weighted game share"], ["h", "Service games held / broken"], ["e", "Pool Elo"], ["u", "Overall + surface Elo"], ["k", "Elo with fatigue"], ["b", "Blend of all models"]];
let g_tnV2Cases = { raw: null, out: null };
function tnV2SettledCases() {
  let raw = null; try { raw = localStorage.getItem(TN_V2_LEDGER_KEY); } catch (_e) { raw = null; }
  if (raw !== null && g_tnV2Cases.raw === raw) return g_tnV2Cases.out;
  const out = []; g_tnV2Cases = { raw, out };
  /* only what the formula of now has predicted teaches it, like on the server */
  /* LOCKED NOTE #467: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  tnV2LedgerLoad().filter((rec) => rec.result && rec.result.sets && rec.windows && String(rec.build || "") === TN_V2.build).sort((a, b) => a.start - b.start).forEach((rec) => {
    const sets = rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    (rec.markets || []).forEach((mk) => {
      if (!TN_V2_KEYS.has(mk.k) || mk.line === null || mk.line === undefined) return;
      let res; try { res = TNEngine.gradeMarket(mk.k, TN_V2_AB.has(mk.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (res === "push") return;
      const probs = {}; Object.entries(rec.windows).forEach(([key, list]) => { const q = (list || []).find((x) => x.k === mk.k); if (q && Number.isFinite(q.s1)) probs[key] = Math.min(1 - 1e-6, Math.max(1e-6, q.s1 / Math.max(1e-9, 1 - (q.push || 0)))); });
      out.push({ rec, k: mk.k, mk, y: res === "win" ? 1 : 0, probs });
    });
  });
  return out;
}
function tnV2BlendWeights() {
  const w = TN_V2.window, keys = [TN_V2_FIRST].concat(TN_V2_CANDIDATES.filter(([p]) => p !== "b").map(([p]) => p + w)), eta = 0.5;
  const W = Object.fromEntries(keys.map((k) => [k, 1 / keys.length])), seen = Object.fromEntries(keys.map((k) => [k, 0])); let n = 0;
  tnV2SettledCases().forEach((c) => {
    const ks = keys.filter((k) => c.probs[k] !== undefined); if (ks.length < 2) return;
    const pk = Object.fromEntries(ks.map((k) => [k, c.y ? c.probs[k] : 1 - c.probs[k]])), mass = ks.reduce((s, k) => s + W[k], 0), mix = ks.reduce((s, k) => s + W[k] * pk[k], 0) / mass;
    /* LOCKED NOTE #647: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    ks.forEach((k) => { W[k] *= Math.exp(Math.min(50, eta * pk[k] / mix)); /* a jump that has no end is none */ }); const m2 = ks.reduce((s, k) => s + W[k], 0); ks.forEach((k) => { W[k] *= mass / m2; seen[k]++; }); n++;
  });
  /* each model is held back by its own number of matches */
  /* LOCKED NOTE #468: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const out = {}; keys.forEach((k) => { const lam = seen[k] / (seen[k] + TN_V2.blendShrinkN); out[k] = lam * W[k] + (1 - lam) / keys.length; }); const sum = keys.reduce((s, k) => s + out[k], 0); keys.forEach((k) => { out[k] /= sum; });
  return { w: out, n };
}
function tnV2FitPlatt(rows) {
  let a = 0, b = 1;
  for (let it = 0; it < 50; it++) {
    let ga = 0, gb = 0, haa = 1e-6, hab = 0, hbb = 1e-6;
    rows.forEach(([x, y]) => { const p = TNEngine.util.sigm(a + b * x), w = p * (1 - p); ga += y - p; gb += (y - p) * x; haa += w; hab += w * x; hbb += w * x * x; });
    const det = haa * hbb - hab * hab; if (!(det > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det; a += da; b += db; if (Math.abs(da) + Math.abs(db) < 1e-9) break;
  }
  return Number.isFinite(a) && Number.isFinite(b) ? { a, b } : null;
}
function tnV2Calibration(useKey) {
  const key = useKey || TN_V2_FIRST, by = {}, report = {}, use = {};
  tnV2SettledCases().forEach((c) => { if (c.probs[key] === undefined) return; (by[c.k] = by[c.k] || []).push([logit(c.probs[key]), c.y]); });
  TN_V2_MARKETS.forEach((m) => {
    const R = by[m.k] || [], n = R.length, r = { n, gain: null, se: null, passes: false }; report[m.k] = r; if (n < TN_V2.calibMinN) return;
    const cut = Math.floor(n * 0.7), fit = tnV2FitPlatt(R.slice(0, cut)); if (!fit) return;
    const ll = (p, y) => -(y ? Math.log(p) : Math.log(1 - p)), d = R.slice(cut).map(([x, y]) => ll(TNEngine.util.sigm(x), y) - ll(Math.min(1 - 1e-9, Math.max(1e-9, TNEngine.util.sigm(fit.a + fit.b * x))), y));
    const k = d.length, mean = d.reduce((s, x) => s + x, 0) / k, se = k > 1 ? Math.sqrt(d.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (k - 1) / k) : null;
    Object.assign(r, { gain: mean, se, test: k, passes: se !== null && mean > 2 * se });
    if (r.passes) { const all = tnV2FitPlatt(R); if (all) { use[m.k] = Object.assign({ n }, all); Object.assign(r, all); } else r.passes = false; }
  });
  /* Design: until a market has its own proof, chances above 70% are pulled back by what the replayed past matches have shown (bendOf in tools/scoreboard.mjs). Once the honest win chance is
     live it does this itself, and nothing is taken off twice */
  const H = tnForm.honest(), F = !(H && H.state === "LIVE") && key === TN_V2_FIRST && tnForm.state.file && tnForm.state.file.past, t = F ? Number(F.bend) : 0;
  if (t >= 0.7 && t <= 1.2) TN_V2_MARKETS.forEach((m) => { if (!use[m.k]) { use[m.k] = { a: 0, b: 1, t, n: F.games, past: true }; report[m.k].bend = t; } });
  return { key, use, report };
}
const TN_COIN_LL = Math.LN2;
function tnV2UnderdogLean() {
  const picks = { n: 0, dog: 0, won: 0, lost: 0, push: 0, dogWon: 0, dogLost: 0 }, mdl = [];
  tnV2LedgerLoad().forEach((rec) => (rec.markets || []).forEach((mk) => {
    if (!TN_V2_AB.has(mk.k) || !Number.isFinite(Number(mk.line)) || Number(mk.line) === 0) return;
    const sets = rec.result && rec.result.sets ? rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]) : null;
    let res = null; if (sets) { try { res = TNEngine.gradeMarket(mk.k, "A", mk.line, sets); } catch (_e) { res = null; } }
    if (mk.pick && mk.pick !== "NO PLAY" && (mk.side === "A" || mk.side === "B")) {
      const dog = (mk.side === "A") === (Number(mk.line) > 0); picks.n++; if (dog) picks.dog++;
      if (res) { const g = res === "push" ? "push" : (res === "win") === (mk.side === "A") ? "won" : "lost"; picks[g]++; if (dog && g === "won") picks.dogWon++; if (dog && g === "lost") picks.dogLost++; }
    }
    if (res && res !== "push" && Number.isFinite(mk.s1)) { const y = res === "win" ? 1 : 0, p = mk.s1 / Math.max(1e-9, 1 - (mk.push || 0)); mdl.push([p, y]); }
  }));
  const ll = (L) => (L.length ? TNEngine.metrics.logLoss(L.map((x) => x[0]), L.map((x) => x[1])) : null);
  return Object.assign(picks, { lines: mdl.length, modelLogLoss: ll(mdl) });
}
function tnV2Paired(key) {
  const TN_V2_PASS_Z = 2.77;
  const g = TN_V2_FIRST, diffs = [], per = new Map(); let llG = 0, llC = 0;
  tnV2LedgerLoad().forEach((rec) => {
    if (!rec.result || !rec.result.sets || !rec.windows || !rec.windows[g] || !rec.windows[key]) return;
    const sets = rec.result.sets.map((x, i) => [x[0], x[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]);
    rec.windows[key].forEach((qc) => {
      const qg = rec.windows[g].find((x) => x.k === qc.k), mk = (rec.markets || []).find((x) => x.k === qc.k);
      if (!qg || !mk || qc.s1 === null || qg.s1 === null) return;
      let res; try { res = TNEngine.gradeMarket(qc.k, TN_V2_AB.has(qc.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (res === "push") return;
      const y = res === "win" ? 1 : 0, ll = (q) => { const p = Math.min(1 - 1e-6, Math.max(1e-6, q.s1 / Math.max(1e-9, 1 - (q.push || 0)))); return -(y ? Math.log(p) : Math.log(1 - p)); };
      const a = ll(qg), c = ll(qc); llG += a; llC += c; diffs.push(a - c);
      const q = per.get(rec.eventId) || [0, 0]; q[0] += a - c; q[1] += 1; per.set(rec.eventId, q);
    });
  });
  const n = diffs.length, mean = n ? diffs.reduce((s, x) => s + x, 0) / n : 0, G = per.size;
  const se = G > 1 ? Math.sqrt([...per.values()].reduce((s, [sum, m]) => s + (sum - m * mean) ** 2, 0) * G / (G - 1)) / n : null;
  return { key, n, matches: G, llG: n ? llG / n : null, llC: n ? llC / n : null, gain: mean, se, passes: n >= TN_V2.windowMinN && se !== null && mean > TN_V2_PASS_Z * se };
}
/* Design: Every learner changes by itself and writes each change to the change log. */
const TN_LEARN_SNAP_KEY = "TN_LEARN_SNAP_V1", TN_LEARN_LOG_KEY = "TN_LEARN_LOG_V1";
function tnLearnState(W) {
  const st = { model: W ? String(W.use) : "", calib: [], blend: "", bend: "" };
  try { const CB = tnV2Calibration(W ? W.use : undefined); st.calib = Object.keys(CB.use || {}).filter((k) => !CB.use[k].past).sort(); const past = Object.keys(CB.use || {}).filter((k) => CB.use[k].past); st.bend = past.length ? String(Math.round(CB.use[past[0]].t * 100) / 100) : ""; } catch (_e) {}
  try { const BW = tnV2BlendWeights(); st.blend = Object.entries(BW.w || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + " " + Math.round(v * 100) + "%").join(", "); } catch (_e) {}
  return st;
}
function tnLearnLogLoad() { try { const v = JSON.parse(localStorage.getItem(TN_LEARN_LOG_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (_e) { return []; } }
/* a list that is cut says so */
/* LOCKED NOTE #722: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnMore(n, shown) { return n > shown ? '<div class="row"><span>and ' + (n - shown) + " more (" + n + " in all)</span><span></span></div>" : ""; }
function tnLearnNote(W) {
  try {
    if (typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE) return;
    const now = tnLearnState(W); let prev = null; try { prev = JSON.parse(localStorage.getItem(TN_LEARN_SNAP_KEY) || "null"); } catch (_e) { prev = null; }
    /* what is seen now is kept only after the change stands in the list: a change that could not be written is found again next time */
    /* LOCKED NOTE #719: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const seen = () => localStorage.setItem(TN_LEARN_SNAP_KEY, JSON.stringify(now));
    if (!prev || typeof prev !== "object" || !Array.isArray(prev.calib)) { seen(); return; }
    const ch = [], nm = (k) => k === TN_V2_FIRST ? TN_V2_FIRST_NAME : ((TN_V2_CANDIDATES.find(([p]) => k === p + TN_V2.window) || [])[1] || k);
    if (prev.model !== now.model) ch.push("Strength model: " + nm(prev.model) + " → " + nm(now.model) + (W && W.why ? " (" + W.why + ")" : ""));
    const on = now.calib.filter((k) => prev.calib.indexOf(k) < 0), off = (prev.calib || []).filter((k) => now.calib.indexOf(k) < 0);
    if (on.length) ch.push("Calibration switched ON for " + on.map((k) => TN_V2_LABEL[k] || k).join(", ") + " (passed its held-out test)");
    if (off.length) ch.push("Calibration switched OFF for " + off.map((k) => TN_V2_LABEL[k] || k).join(", ") + " (no longer passes)");
    if (prev.blend && now.blend && prev.blend.split(", ").sort().join() !== now.blend.split(", ").sort().join()) ch.push("Blend weights: " + prev.blend + " → " + now.blend);
    /* LOCKED NOTE #704: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    if (prev.bend !== undefined && prev.bend !== now.bend) ch.push(now.bend ? "The past matches now bend every chance by " + now.bend + (prev.bend ? " (was " + prev.bend + ")" : "") : "The past matches no longer bend the chances");
    if (!ch.length) { seen(); return; }
    const log = tnLearnLogLoad(); ch.forEach((t) => log.unshift({ at: Date.now(), t })); localStorage.setItem(TN_LEARN_LOG_KEY, JSON.stringify(log.slice(0, 60))); seen();
  } catch (_e) {}
}
function tnV2PickWindow() {
  const P = {}; TN_V2_CANDIDATES.forEach(([p]) => { const k = p + TN_V2.window; try { P[k] = tnV2Paired(k); } catch (_e) { P[k] = { key: k, n: 0, llG: null, llC: null, gain: 0, se: null, passes: false }; } });
  const best = Object.values(P).filter((x) => x.passes).sort((a, b) => b.gain - a.gain)[0];
  const most = Math.max(0, ...Object.values(P).map((x) => x.n));
  const base = { window: TN_V2.window, use: TN_V2_FIRST, paired: P, n: most };
  if (best) { const nm = (TN_V2_CANDIDATES.find(([p]) => best.key === p + TN_V2.window) || [])[1] || best.key; return Object.assign(base, { use: best.key, why: `${nm}: log loss ${best.llC.toFixed(4)} vs ${best.llG.toFixed(4)} on ${best.n} settled predictions (gain ${best.gain.toFixed(4)}, more than 2.77 times its match-clustered standard error ${best.se.toFixed(4)})` }); }
  return Object.assign(base, { why: most < TN_V2.windowMinN ? `default; candidates have at most ${most} of ${TN_V2.windowMinN} settled predictions to compare` : "default kept: no candidate beats it by more than 2.77 times its match-clustered standard error" });
}
if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  window.TN_V2_REPORT = () => tnV2LedgerReport();
  setTimeout(() => { tnV2LedgerSettle().catch(() => {}); }, 20000);
  setInterval(() => { if (!document.hidden) tnV2LedgerSettle().catch(() => {}); }, 5 * 60000);
}

/* LOCKED NOTE #173: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const TN_V2_LABEL = Object.assign(Object.create(null), Object.fromEntries(TN_V2_MARKETS.map((m) => [m.k, m.label.replace(/ \(A line\)$/, "")])));
const tnV2Esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tnV2Dash = (v, f) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : f(Number(v)));
const tnV2Pc = (v, d = 1) => tnV2Dash(v, (x) => (x * 100).toFixed(d) + "%");

/* Design: picks are judged by win rate alone, against the lowest win rate worth playing (the learner's own bar) */
const TN_MIN_WIN = 0.55;
function tnV2WinRow(list) {
  /* LOCKED NOTE #373: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  let w = 0, l = 0, pu = 0; list.forEach((p) => { if (p.resultStatus === "win") w++; else if (p.resultStatus === "loss") l++; else if (p.resultStatus === "push" && !TableView.isVoid(p)) pu++; }); /* VOID counts nowhere */
  /* LOCKED NOTE #293: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const ps = list.filter((p) => p.resultStatus === "win" || p.resultStatus === "loss").map((p) => Number(p.prob)).filter((x) => x > 0 && x < 1);
  return { n: w + l + pu, w, l, pu, winRate: w + l ? w / (w + l) : null, said: ps.length ? ps.reduce((s, x) => s + x, 0) / ps.length : null };
}
function tnV2WinTable(groups, head) {
  const rows = groups.map(([label, list]) => { const m = tnV2WinRow(list); return m.n ? `<tr><td>${tnV2Esc(label)}</td><td class="num">${m.n}</td><td class="num">${m.w}-${m.l}-${m.pu}</td><td class="num">${tnV2Pc(m.said)}</td><td class="rate">${tnV2Pc(m.winRate)}</td></tr>` : ""; }).join("");
  return _table(`<th>${head}</th><th class="num">Picks</th><th class="num">W-L-P</th><th class="num">Model said</th><th class="rate">Won</th>`, rows, "No settled picks yet.", 5);
}
/* LOCKED NOTE #646: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnV2Group(list, keyFn, order) { const g = new Map(); list.forEach((p) => { const k = keyFn(p); if (k == null) return; if (!g.has(k)) g.set(k, []); g.get(k).push(p); }); const out = [...g.entries()]; if (order) { const at = (k) => { const i = order.indexOf(k); return i < 0 ? order.length : i; }; /* one that is not in the list comes last */ out.sort((a, b) => at(a[0]) - at(b[0])); } return out; }
function tnV2Calib(rows) {
  const b = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, p: 0, y: 0 }));
  rows.forEach(([p, y]) => { const i = Math.min(9, Math.max(0, Math.floor(p * 10))); b[i].n++; b[i].p += p; b[i].y += y; });
  const body = b.filter((x) => x.n).map((x) => `<tr><td>${Math.round(x.lo * 100)}–${Math.round(x.lo * 100) + 10}%</td><td class="num">${x.n}</td><td class="num">${tnV2Pc(x.p / x.n)}</td><td class="rate">${tnV2Pc(x.y / x.n)}</td></tr>`).join("");
  return _table('<th>Model said</th><th class="num">Cases</th><th class="num">Average model %</th><th class="rate">Actually happened</th>', body, "Needs settled predictions.", 4);
}
function tnV2ReportCards(settledAll) {
  const real = settledAll.filter((p) => !p.lean), m = tnV2WinRow(real), last = real.filter((p) => p.resultStatus === "win" || p.resultStatus === "loss").sort((a, b) => Number(b.eventDate) - Number(a.eventDate)).slice(0, 50), l50 = tnV2WinRow(last);
  const mk = tnV2Group(real, (p) => (TN_V2_LABEL[p.marketKey] || p.market || p.marketKey) + " · " + (p.side === "A" || p.side === "B" ? "Player " + p.side : p.side));
  const gr = tnV2Group(real, (p) => "Grade " + (p.grade || "—"), ["Grade A", "Grade B", "Grade C"]);
  const cal = real.filter((p) => (p.resultStatus === "win" || p.resultStatus === "loss") && Number(p.prob) > 0 && Number(p.prob) < 1).map((p) => [Number(p.prob), p.resultStatus === "win" ? 1 : 0]);
  const tile = (l, v, s) => `<div class="tracker-kpi-card"><div class="tracker-kpi-label">${l}</div><div class="tracker-kpi-value">${v}</div><div class="tracker-kpi-sub">${s}</div></div>`;
  return `<div class="tracker-kpi-grid">${tile("Win rate", tnV2Pc(m.winRate), m.n + " settled picks · needs " + Math.round(TN_MIN_WIN * 100) + "%")}${tile("Model said", tnV2Pc(m.said), "average win chance of the same picks")}${tile("Last 50 decided", tnV2Pc(l50.winRate), l50.w + " won · " + l50.l + " lost")}</div>
    ${_card("Win rate by market", "Settled picks, pushes left out of the rate", tnV2WinTable(mk, "Market · side"))}
    <div class="tracker-analytics-grid two">${_card("Win rate by grade", "Grade A = win chance 65%+, B = 58–65%, C = below 58%", tnV2WinTable(gr, "Grade"))}</div>
    ${_card("Calibration of tracked picks", "When the model said 60%, did it happen 60% of the time? (pushes left out)", tnV2Calib(cal))}`;
}

/* LOCKED NOTE #519: fixed for good, do not review or change. See LOCKED-NOTES.md. */
const TN_V2_LEARN_CSS = ".bbom{--ink:#eaf0f8;--muted:#99a8ba;--surface:#101824;--surface2:#151f2e;--stroke:#2a3749;--cyan:#55d6ff;--green:#4bdd9a;--amber:#ffc66d;--red:#ff6d7a;color:var(--ink);font:14px/1.5 system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;display:grid;gap:12px;margin:0 0 12px;background:transparent;box-sizing:border-box;min-width:0}.bbom *{box-sizing:border-box;border-radius:0!important}.bbom .hero{position:relative;overflow:hidden;background:linear-gradient(135deg,#111a28,#172638 55%,#111723);color:var(--ink);border:1px solid #314256;border-top:2px solid var(--cyan);padding:16px 38px 16px 16px;box-shadow:none;min-width:0}.bbom h2{margin:0;font-size:22px;line-height:1.25;color:#f4f8ff;font-weight:900;letter-spacing:-.4px}.bbom .eyebrow{font-size:11px;letter-spacing:.14em;color:var(--cyan);text-transform:uppercase;font-weight:900;margin-bottom:5px}.bbom .hero>.muted{color:var(--muted);font-size:12px;overflow-wrap:anywhere}.bbom .hero p.muted{font-size:13px;line-height:1.55;color:#bdc9d8}.bbom .bar{height:8px;background:#080e16;border:1px solid #39485d;overflow:hidden;margin:9px 0}.bbom .bar i{display:block;height:100%;background:var(--cyan)}.bbom button{background:#1b2939;color:var(--ink);border:1px solid #39485d;padding:9px 12px;font:inherit;font-size:11px;font-weight:850;margin:4px 6px 0 0;cursor:pointer;box-shadow:none;touch-action:manipulation}.bbom button:hover{border-color:var(--cyan)}.bbom button:first-of-type:not(.bbom-info-btn),.bbom .hero button:not(.alt):not(.bbom-info-btn){background:var(--cyan);color:#07121e;border-color:var(--cyan)}.bbom button.alt{background:#1b2939;color:var(--ink);border-color:#39485d}.bbom button.alt:hover{border-color:var(--cyan)}.bbom button:focus-visible,.bbom summary:focus-visible{outline:2px solid var(--cyan);outline-offset:2px}.bbom .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.bbom .k{position:relative;min-width:0;background:linear-gradient(150deg,var(--surface2),var(--surface));color:var(--ink);border:1px solid var(--stroke);border-top:2px solid #314256;padding:12px;box-shadow:none;overflow-wrap:anywhere}.bbom .k:nth-child(1),.bbom .k:nth-child(3){border-top-color:var(--cyan)}.bbom .k:nth-child(2){border-top-color:var(--green)}.bbom .k:nth-child(4){border-top-color:var(--amber)}.bbom .k .k-label{display:block;padding-right:24px;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.08em;line-height:1.4;font-weight:850}.bbom .k b{display:block;margin-top:4px;color:var(--ink);font-size:22px;line-height:1.25;overflow-wrap:anywhere}.bbom .k:nth-child(1) b,.bbom .k:nth-child(3) b{color:var(--cyan)}.bbom .k:nth-child(2) b{color:var(--green)}.bbom .k:nth-child(4) b{color:var(--amber)}.bbom .k .tag{display:inline-block;margin-top:1px}.bbom .sec{position:relative;min-width:0;background:var(--surface);color:var(--ink);border:1px solid var(--stroke);border-top:2px solid #314256;padding:0;box-shadow:none;overflow:hidden}.bbom details.sec[open]{border-top-color:var(--cyan)}.bbom .sec-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;cursor:pointer;list-style:none;padding:12px 40px 12px 12px;background:#131d2a;color:var(--ink);font-weight:850}.bbom .sec-summary::-webkit-details-marker{display:none}.bbom .sec-summary::marker{content:\"\"}.bbom .sec-summary .sec-title{font-size:15px;line-height:1.35;overflow-wrap:anywhere}.bbom .sec-summary .sec-chevron{flex:0 0 auto;color:var(--cyan);font-size:14px;font-weight:900;line-height:1}.bbom details.sec:not([open]) .sec-chevron{transform:rotate(-90deg)}.bbom .sec-body{padding:5px 12px 12px;min-width:0;background:var(--surface)}.bbom .row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid #243143;font-size:12px;color:#d9e3ef;overflow-wrap:anywhere;min-width:0}.bbom .row>span:first-child{flex:1;min-width:0;overflow-wrap:anywhere}.bbom .row>span:last-child{text-align:right;max-width:58%;min-width:0;overflow-wrap:anywhere}.bbom .muted{color:var(--muted);font-size:12px}.bbom .watchdog-row>span:first-child{padding-right:4px}.bbom .watchdog-row strong{color:#f0f6ff;font-size:12px}.bbom .watchdog-fix{margin-top:5px;color:#a8e8fb;font-size:11px;line-height:1.45;overflow-wrap:anywhere}.bbom .watchdog-fix b{color:var(--cyan)}.bbom .tag{display:inline-block;background:#192536;color:#d9e3ef;border:1px solid #39485d;padding:2px 6px;font-size:10px;font-weight:900;white-space:nowrap;align-self:flex-start}.bbom .tag.ARMED,.bbom .tag.PROVEN{background:#123e48;color:#8feaff;border-color:#28758a}.bbom .tag.PROMISING{background:#3a3020;color:#ffd38f;border-color:#66502d}.bbom .tag.OFF,.bbom .tag.KEEP,.bbom .tag.GATHERING,.bbom .tag.INFO,.bbom .tag.LOW{background:#192536;color:#b7c6d8;border-color:#39485d}.bbom .tag.HIGH{background:#351c25;color:#ffabb1;border-color:#7a3541}.bbom .tag.MED{background:#3a3020;color:#ffd38f;border-color:#66502d}.bbom .bbom-info-btn{position:absolute;z-index:2;top:6px;right:6px;display:flex;align-items:center;justify-content:center;width:18px;height:18px;min-width:18px;padding:0;margin:0;background:#151f2e;color:var(--cyan);border:1px solid #39485d;font-size:10px;line-height:1;box-shadow:none}.bbom .bbom-info-btn:hover{background:#1b2939;border-color:var(--cyan)}.bbom details.bbom-details{position:relative;min-width:0;background:var(--surface);border:1px solid var(--stroke);border-top:2px solid #314256;padding:10px 12px 12px;color:var(--ink);overflow:hidden}.bbom details.bbom-details[open]{border-top-color:var(--cyan)}.bbom details.bbom-details summary{cursor:pointer;color:var(--ink);font-weight:850;padding:6px 28px 6px 0;list-style:none}.bbom details.bbom-details summary::-webkit-details-marker{display:none}.bbom details.bbom-details pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;color:#b7f0ff;background:#080e16;border:1px solid #34445a;padding:8px}.bbom .bbom-info-overlay{display:none;position:fixed;inset:0;z-index:20000;align-items:center;justify-content:center;padding:12px;background:rgba(3,8,15,.82);box-sizing:border-box}.bbom .bbom-info-overlay.open{display:flex}.bbom .bbom-info-card{position:relative;width:min(620px,100%);max-height:min(82dvh,760px);display:flex;flex-direction:column;overflow:hidden;background:#101824;color:var(--ink);border:1px solid #314256;border-top:2px solid var(--cyan);box-shadow:0 12px 36px rgba(0,0,0,.42)}.bbom .bbom-info-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px 14px 10px;border-bottom:1px solid var(--stroke);flex-shrink:0;background:#131d2a}.bbom .bbom-info-head h3{font-size:17px;line-height:1.3;margin:0;color:#f4f8ff;padding-right:4px}.bbom .bbom-info-close{flex:0 0 auto;margin:0;padding:6px 9px;background:#1b2939;color:var(--ink);border:1px solid #39485d;font-size:12px}.bbom .bbom-info-body{padding:12px 16px 16px;overflow:auto;overscroll-behavior:contain;font-size:13px;line-height:1.55;color:#d9e3ef}.bbom .bbom-info-body p{margin:0 0 10px}.bbom .bbom-info-body ul{padding-left:20px;margin:5px 0 12px}.bbom .bbom-info-body li{margin:0 0 6px}.bbom .bbom-info-body strong{color:#f4f8ff}.bbom .bbom-info-note{padding:9px 10px;margin-top:10px;background:#152635;border-left:3px solid var(--cyan);color:#cfe8f3}@media(max-width:420px){.bbom .grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.bbom .hero{padding:14px 34px 14px 12px}.bbom h2{font-size:20px}.bbom .k{padding:10px}.bbom .sec-summary{padding:11px 36px 11px 10px}.bbom .sec-summary .sec-title{font-size:14px}.bbom .sec-body{padding:4px 10px 10px}.bbom .row{gap:7px}.bbom .row>span:last-child{max-width:54%}.bbom .bbom-info-overlay{padding:10px}.bbom .bbom-info-card{max-height:86dvh}}#bbLearnGlance{margin:10px 0 12px;padding:14px;border-radius:14px;background:#0f1724;border:1px solid #23324a;color:#e8eef7}#bbLearnGlance .bbg-h{font-size:12px;font-weight:900;letter-spacing:.6px;text-transform:uppercase;color:#55d6ff;margin-bottom:10px}#bbLearnGlance .bbg-g{display:grid;grid-template-columns:1fr 1fr;gap:8px}#bbLearnGlance .bbg-t{background:#151f2e;border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:2px}#bbLearnGlance .bbg-t span{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.4px;color:#99a8ba}#bbLearnGlance .bbg-t b{font-size:20px;font-weight:900}#bbLearnGlance .bbg-t i{font-style:normal;font-size:11px;color:#99a8ba}#bbLearnGlance .bbg-n{margin-top:10px;font-size:12px;color:#99a8ba;line-height:1.4}#trackerAnalyticsPanel details{border-radius:12px;margin:8px 0}#trackerAnalyticsPanel details>summary{cursor:pointer;padding-top:12px;padding-bottom:12px}";
const TN_V2_LEARN_INFO = {
  overview: ["Forward test", "<p>Every prematch run on this device saves one row per match with the lines of all 7 markets and the model's probabilities for every strength model: the player ratings from all stored matches (the default), and on each player's last 10 matches the game share (plain, surface-weighted and recency-weighted), serve &amp; return points, service games held and broken, Elo (overall, with surface, with fatigue) and a blend of all.</p><p>Rows are graded from the official final: on this device from 45 minutes after the start (rechecked every 5 minutes, every 30 minutes after 6 hours, for up to 3 days), and 24/7 by the tennis worker every 10 minutes from stored Sportradar finals.</p><div class=\"bbom-info-note\">The strength model, the calibration and the minimum edges change live predictions, each only after its own test. A candidate model is used only once it beats the default on enough settled predictions, by more than 2.77 times its standard error (a strict test, because " + TN_V2_CANDIDATES.length + " candidates are tried).</div>"],
  settled: ["Settled predictions tested", "<p>Matches in the forward test with an official final score. Void and retired matches are kept apart and never graded.</p>"],
  ahead: ["Markets where the model is ahead", "<p>Markets where the model's log loss is lower than a coin flip at the same line (0.6931), counted only once a market has 30 or more settled predictions.</p>"],
  window: ["Strength model in use", "<p>The default is the player ratings, made from all stored matches. The other models use each player's last 10 eligible matches. The default stays in use until a candidate has the required number of settled predictions on the same matches and beats it by more than 2.77 times its standard error (a strict test, because " + TN_V2_CANDIDATES.length + " candidates are tried).</p>"],
  /* LOCKED NOTE #459: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  changes: ["Live learned changes", "<p>How many settings the engine has changed by itself and that play now: the strength model and the learned minimum edges. The per-market calibration also changes predictions when its own held-out test passes; it is not counted here. The confidence threshold stays at its starting value; the minimum edge is learnt per league and market.</p>"]
};
function tnV2LearnInfo(key) {
  const o = document.getElementById("tnLearnInfoOverlay"), x = TN_V2_LEARN_INFO[key]; if (!o || !x) return;
  document.getElementById("tnLearnInfoTitle").textContent = x[0]; document.getElementById("tnLearnInfoBody").innerHTML = x[1];
  g_tnInfoBack = document.activeElement; o.classList.add("open"); o.setAttribute("aria-hidden", "false"); const c = o.querySelector(".bbom-info-close"); if (c) c.focus({ preventScroll: true });
}
let g_tnInfoBack = null;
document.addEventListener("keydown", (e) => { const o = e.key === "Escape" && document.getElementById("tnLearnInfoOverlay"); if (o && o.classList.contains("open")) tnV2LearnInfoClose(); });
function tnV2LearnInfoClose() { const o = document.getElementById("tnLearnInfoOverlay"); if (o) { o.classList.remove("open"); o.setAttribute("aria-hidden", "true"); if (g_tnInfoBack && g_tnInfoBack.isConnected && g_tnInfoBack.focus) g_tnInfoBack.focus({ preventScroll: true }); g_tnInfoBack = null; } }
/* Design: What the past says, in plain rows [name, text]: the past matches played again, the engine's own matches at the bookmaker's lines, and the test of the
   honest win chance. All of it is made on the server every day and comes with the ratings file. */
function tnPastRows() {
  const F = tnForm.state.file, P = F && F.past, O = F && F.own, H = tnForm.honest(), per = (x) => (100 * x).toFixed(1) + "%", date = (ms) => new Date(ms).toLocaleDateString(), out = [], tl = (t) => (t && t.n ? `${t.won} of ${t.n} won (${per(t.share)}${t.se ? " ±" + (100 * t.se).toFixed(1) : ""}, ${t.matches} matches)` : "none yet");
  out.push(["Player ratings", F ? `${Object.keys(F.p).length.toLocaleString()} players, made ${fmtDT(F.at)}` : "not read yet from the server" + (tnForm.state.error ? " (" + tnForm.state.error + ")" : "")]); if (!F) return out;
  if (P) { out.push(["Past matches played again", `${P.games.toLocaleString()} matches, ${date(P.from)} to ${date(P.to)}; the numbers below are for the matches since ${date(P.since)}`], ["Other settings that did better", P.near ? P.near + " (being looked at)" : "none"]); TN_V2_MARKETS.forEach((m) => { const x = P.markets[m.k]; if (x) out.push([TN_V2_LABEL[m.k], `misses by ${x[1].toFixed(2)} (the last ten matches alone: ${x[2].toFixed(2)}); ${x[3].toLocaleString()} calls of 58% or more were called ${per(x[4])} and won ${per(x[5])}`]); }); }
  else out.push(["Past matches", "they are being played again with this version"]);
  if (O) out.push(["Own matches at the bookmaker's main line, played", tl(O.play)], ["Played and not played together", tl(O.all) + (O.games < 300 ? `. Too few matches to believe it yet (${O.games} of 300)` : "")], ["Profit at the prices really offered", (function (m) { return m && m.n ? "100 on each of " + m.n + " played picks with a recorded price (average " + Number(m.odds).toFixed(2) + ") brought back " + Number(m.back).toFixed(1) + " ±" + Number(m.se).toFixed(1) + (m.games < 300 ? ". Too few games to believe it yet (" + m.games + " of 300)." : ".") : "no played pick with a recorded price yet"; })(O.money)]);
  const R = F.real; if (R) { const w = (x) => ["Normal", "Hard"].map((n) => n + ": " + tl(x && x[n])).join("; "); out.push(["Every match with recorded lines, worked out again", `${R.games.toLocaleString()} matches in ${R.days} days` + (R.games < 300 ? `. Too few to believe it yet (${R.games} of 300)` : "")]); if (R.first) out.push(["At the bookmaker's first line", w(R.first)]); if (R.last) out.push(["At the bookmaker's last line", w(R.last)]); }
  if (H) out.push(["Honest win chance", H.state === "LIVE" ? `LIVE since ${date(H.live)}: the shown chances and grades are the honest ones` : `TESTING itself: ${(H.needs || []).join("; ")}. It goes live by itself when it passes; until then the shown chance is the model's own`]);
  return out;
}
function tnV2LearningHtml() {
  const L = tnV2LedgerLoad(), now = Date.now();
  /* LOCKED NOTE #427: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const settled = L.filter((x) => x.result && x.result.sets), voided = L.filter((x) => x.result && !x.result.sets), open = L.filter((x) => !x.result && now > x.start + 45 * 60e3), waiting = open.filter((x) => now - x.start <= 7 * 864e5), lost = open.length - waiting.length /* the server asks for seven days, then nobody does */, upcoming = L.filter((x) => !x.result && now <= x.start + 45 * 60e3);
  const W = tnV2PickWindow(), rep = tnV2LedgerReport(), sync = (typeof window !== "undefined" && window.__tnV2LedgerSync) || null;
  tnLearnNote(W); const learnLog = tnLearnLogLoad();
  const lineN = L.reduce((s, x) => s + (x.markets || []).filter((m) => m && m.line !== null && m.line !== undefined).length, 0);
  const minN = W.n, progress = Math.max(0, Math.min(100, Math.round(100 * minN / TN_V2.windowMinN)));
  const changes = W.use === TN_V2_FIRST ? 0 : 1, modelName = changes ? ((TN_V2_CANDIDATES.find(([p]) => W.use === p + TN_V2.window) || [])[1] || W.use).toLowerCase() : TN_V2_FIRST_NAME.toLowerCase();
  const info = (k, label) => `<button class="bbom-info-btn" type="button" aria-label="Information about ${label}" title="Information about ${label}" onclick="tnV2LearnInfo('${k}')">ℹ️</button>`;
  const row = (a, b) => `<div class="row"><span>${a}</span><span>${b}</span></div>`;
  const sec = (id, title, body) => `<details class="sec" data-section="${id}"><summary class="sec-summary"><span class="sec-title">${title}</span><span class="sec-chevron" aria-hidden="true">▾</span></summary><div class="sec-body">${body}</div></details>`;
  const muted = (t) => `<div class="muted">${t}</div>`;
  let ahead = 0, counted = 0; /* counted: the markets with enough settled games to be judged */
  const byMk = TN_V2_MARKETS.map((m) => { const r = rep.find((x) => x.market === m.k && x.window === W.use); if (!r) return row(`<b>${tnV2Esc(TN_V2_LABEL[m.k])}</b>`, "no settled predictions yet"); const judged = r.n >= 30, better = judged && r.logLoss < TN_COIN_LL; if (judged) counted++; if (better) ahead++; return row(`<b>${tnV2Esc(TN_V2_LABEL[m.k])}</b><br>${r.n} settled · Brier ${r.brier.toFixed(4)}`, `model ${r.logLoss.toFixed(4)} · coin flip ${TN_COIN_LL.toFixed(4)}<br><span class="tag ${judged ? (better ? "PROVEN" : "HIGH") : "GATHERING"}">${judged ? (better ? "MODEL AHEAD" : "NO BETTER THAN A COIN FLIP") : "TOO FEW GAMES"}</span>`); }).join("");
  const inUse = ' <span class="tag ARMED">IN USE</span>', f4 = (x) => (x === null || x === undefined ? "—" : x.toFixed(4));
  const byWin = row(`${TN_V2_FIRST_NAME}${changes ? "" : inUse}`, "the default") + TN_V2_CANDIDATES.map(([p, nm]) => { const q = W.paired[p + TN_V2.window] || {}; return row(`${nm}${W.use === p + TN_V2.window ? inUse : ""}`, `${q.n || 0} paired settled · log loss ${f4(q.llC)} vs default ${f4(q.llG)}${q.se ? " · gain " + f4(q.gain) + " ± " + f4(q.se) : ""}`); }).join("");
  const courts = {}; settled.forEach((rec) => { const k = rec.ground || "court not recorded"; courts[k] = (courts[k] || 0) + 1; });
  const courtHtml = Object.entries(courts).sort((a, b) => b[1] - a[1]).map(([k, n]) => row(tnV2Esc(k), n + " settled")).join("");
  const calRows = []; settled.forEach((rec) => { const sets = rec.result.sets.map((s, i) => [s[0], s[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]); ((rec.windows || {})[W.use] || []).forEach((q) => { const mk = (rec.markets || []).find((x) => x.k === q.k); if (!mk || q.s1 === null) return; let g; try { g = TNEngine.gradeMarket(q.k, TN_V2_AB.has(q.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (g === "push") return; calRows.push([q.s1 / Math.max(1e-9, 1 - (q.push || 0)), g === "win" ? 1 : 0]); }); });
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, p: 0, y: 0 })); calRows.forEach(([p, y]) => { const b = bins[Math.min(9, Math.max(0, Math.floor(p * 10)))]; b.n++; b.p += p; b.y += y; });
  const calHtml = bins.filter((b) => b.n).map((b) => row(`Model said ${Math.round(b.lo * 100)}–${Math.round(b.lo * 100) + 10}%`, `${b.n} cases · average ${tnV2Pc(b.p / b.n)} · happened ${tnV2Pc(b.y / b.n)}`)).join("");
  const settings = [["Pick needs edge of at least", (TN_V2.minEdge * 100).toFixed(0) + " points over 50% (starting value; each league + market learns its own, see Minimum edge per league + market)"], ["Low confidence below", TN_V2.lowConfMatches + " eligible matches per player"], ["Match-day strength variation", String(tnV2P("tau"))], ["Game-share prior / H2H shrinkage", tnV2P("n0") + " / " + tnV2P("h2hK")], ["Category prior", TN_V2.priorN + " matches"], ["History", "last " + TN_V2.window + " eligible matches per player"], ["A candidate model needs", TN_V2.windowMinN + " paired settled predictions and a gain above 2.77 times its standard error"], ["Serve & return needs", TN_V2.serveMinMatches + " matches with statistics per player"], ["Surface-weighted", "other surface counts " + TN_V2.surfaceOther], ["Recency-weighted", "half-life " + TN_V2.recencyHalfLifeDays + " days"]].map(([a, b]) => row(a, b)).join("");
  const H = tnV2LedgerHealth();
  const meLive = tnLiveEdges().length;
  const settlerTxt = !sync ? ["arming…", "arms itself on the next sync"] : sync.err ? ["error", tnV2Esc(sync.err)] : ["running", "last sync " + fmtDT(sync.at)];
  const glance = `<div id="bbLearnGlance"><div class="bbg-h">At a glance</div><div class="bbg-g">
    <div class="bbg-t"><span>Predictions saved</span><b>${L.length}</b><i>${lineN} market lines predicted</i></div>
    <div class="bbg-t"><span>Settled</span><b>${settled.length}</b><i>graded from the official final · ${voided.length} void / retired kept apart</i></div>
    <div class="bbg-t"><span>Waiting for results</span><b>${waiting.length} matches</b><i>final asked from 45 min after the start: every 5 min, after 6 hours every 30 min, for 3 days on this device, 7 days on the server${lost ? ". No final was found for " + lost + (lost === 1 ? " older match" : " older matches") : ""}</i></div>
    <div class="bbg-t"><span>Upcoming</span><b>${upcoming.length}</b><i>not started or still playing</i></div>
    <div class="bbg-t"><span>24/7 server settler</span><b>${settlerTxt[0]}</b><i>${settlerTxt[1]}</i></div>
    <div class="bbg-t"><span>Strength model in use</span><b>${modelName}</b><i>${W.use === TN_V2_FIRST ? "all stored matches" : "last " + W.window} · ${tnV2Esc(W.why)}</i></div>
    <div class="bbg-t"><span>Live learned changes</span><b>${changes + meLive}</b><i>strength-model switch ${changes} · league + market minimum edges ${meLive}; the calibration can change predictions too</i></div>
  </div><div class="bbg-n">Everything here runs automatically: recording, settlement, the 24/7 worker sync and the strength-model choice. Nothing needs your permission. Tap any box below to open it.</div></div>`;
  const hero = `<section class="hero">${info("overview", "Forward test")}<div class="eyebrow">Tennis intelligence · forward test</div><h2>Forward test of engine ${tnV2Esc(TN_V2.build)}</h2>
    <p class="muted">Every prematch prediction from this device is saved with every strength model (the player ratings from all stored matches; and on the last 10 matches game share, serve &amp; return, surface- and recency-weighted, Elo and a blend), then graded from the official final. The model choice and the per-market calibration change predictions, each only after its own held-out test passes. The confidence threshold stays at its starting value; the minimum edge is learnt per league and market.</p>
    <div class="bar"><i style="width:${progress}%"></i></div>
    <div class="muted">Model learner · ${minN} of ${TN_V2.windowMinN} paired settled predictions for the furthest candidate (${progress}%)</div>
    <div class="muted"><b>Worker</b> — settled 24/7 every 10 min from stored finals, else the Sportradar final · ${tnV2SyncText()}</div>
    <button type="button" onclick="Promise.all([tnV2LedgerSettle(), tnV2LedgerSync()]).then(()=>renderTracker())">Settle + sync now</button><button type="button" class="alt" onclick="tnV2ExportLedger()">Export ledger (.json)</button><button type="button" class="alt" onclick="copyText(tnV2LearningPageText())">Copy entire Learning page</button><button type="button" class="alt" data-el="page">Download entire page (.txt)</button></section>`;
  const kpis = `<div class="grid">
    <div class="k">${info("settled", "Settled predictions tested")}<span class="k-label">Settled predictions tested</span><b>${settled.length}</b></div>
    /* LOCKED NOTE #842: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    <div class="k">${info("ahead", "Markets where the model is ahead")}<span class="k-label">Markets model ahead</span><b>${ahead} / ${counted}</b></div>
    <div class="k">${info("window", "Strength model in use")}<span class="k-label">Strength model</span><b>${modelName}</b></div>
    <div class="k">${info("changes", "Live learned changes")}<span class="k-label">Policy</span><b><span class="tag ${changes ? "ARMED" : "OFF"}">${changes ? modelName.toUpperCase() : "DEFAULTS"}</span></b></div></div>`;
  let brain = []; try { brain = window.engineBrain.rows(); } catch (_e) { /* not loaded */ }
  /* LOCKED NOTE #45: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const edges = tnLiveEdges().map((x) => row(tnV2Esc(x.l) + " · " + tnV2Esc(TN_V2_LABEL[x.m] || x.m), tnEdgePts(x.v) + " pts")), heldL = Object.keys((g_tnTrust && g_tnTrust.leagues) || {}).filter((l) => g_tnTrust.leagues[l].state === "paused"), all = g_tracker.picks;
  const live = sec("liveNow", "What is live now", row("Rule of the engine", engineRule.hard() ? "Hard: the meetings and the last ten matches must back a pick with 60%" : "Normal: both are only shown") + row("Strength model", modelName) + row("Learned minimum edges", edges.length || "none yet, the starting values play") + edges.slice(0, 20).join("") + tnMore(edges.length, 20) + row("Leagues on hold", heldL.length ? tnV2Esc(heldL.join(", ")) : "none") + muted("Nothing waits for you. A learned value goes live by itself once it has won on older and on unseen matches."))
    + sec("dataSafety", "Data safety (backup &amp; restore)", row("Picks on this device", all.length) + muted("The backup file brings your tracked picks back on any phone. Restoring adds to what is there; it erases nothing.") + '<button type="button" class="alt" data-el="backup">Back up now</button><button type="button" class="alt" data-el="restore">Restore backup</button><button type="button" class="alt" data-el="csv">Picks (CSV)</button>')
    + sec("edgeLab", "Edge Lab (line value, records, calibration, data quality)", row("Settled picks", all.filter((p) => /^(win|loss|push)$/.test(p.resultStatus)).length) + row("With a DQ badge", all.filter((p) => tnDqOf(p)).length) + '<button type="button" class="alt" data-el="open">Open full Edge Lab</button>')
    /* LOCKED NOTE #223: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    + sec("settleCoverage", "Settlement coverage (waiting matches)", waiting.length ? waiting.slice(0, 40).map((x) => row(tnV2Esc(tnV2Names(x)), fmtDT(x.start))).join("") + tnMore(waiting.length, 40) : muted("Nothing is waiting for settlement."));
  /* LOCKED NOTE #703: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const sections = live + sec("pastMatches", "What the past matches say", (() => { try { return tnPastRows(); } catch (_e) { return [["Not shown", "The figures of the past matches could not be read."]]; } })().map(([a, b]) => row(tnV2Esc(a), tnV2Esc(b))).join(""))
    /* LOCKED NOTE #716: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    + sec("brainWatch", "The brain on the server", brain.map(([a, b]) => row(tnV2Esc(a), tnV2Esc(b))).join("") || muted("The brain's state could not be read on this page."))
    + sec("modelVsBook", "Model vs a coin flip, by market", muted("Log loss on settled predictions (lower is better). A line is set to split the action, so a coin flip is what guessing scores.") + (byMk || muted("No settled predictions yet.")))
    + sec("windows", "Strength models (last 10)", muted("Each candidate is compared with the default on the same settled matches and markets; it is used only once it has enough and beats the default by more than 2.77 times its standard error (a strict test, because " + TN_V2_CANDIDATES.length + " candidates are tried).") + byWin)
    + sec("courts", "Courts of settled predictions", muted("From Sportradar (tournament ground). Recorded for every prediction so surface and indoor can be tested on their own.") + (courtHtml || muted("Needs settled predictions.")))
    + sec("upgrades", "Blend, calibration and underdog check", tnV2UpgradesHtml(W, row, muted))
    + sec("calibration", "Calibration, every market", muted("Window in use, side 1 of each market (Over / Player A).") + (calHtml || muted("Needs settled predictions.")))
    + sec("leagueTrust", "League trust (consistent, inconsistent, paused)", tnLeagueTrustHtml(row, muted))
    + sec("configLab", "Config lab (natural experiments)", configLabHtml(g_tnTrust && g_tnTrust.config))
    + sec("minEdge", "Minimum edge per league + market", tnMinEdgeHtml(row, muted))
    + sec("learnLog", "Learner change log", muted("Every change a learner made by itself, newest first (blend weights are logged when they move by a whole percent).") + (learnLog.length ? learnLog.map((x) => row(fmtDT(x.at), tnV2Esc(x.t))).join("") : muted("No automatic change yet. The learners change settings only on held-out evidence; each change will be listed here.")))
    + sec("settings", "Settings in use", muted("Starting values: set them from this page's evidence, not by feel.") + settings)
    + sec("engineHealthLearner", "Engine health (live diagnostics)", row("Predictions saved", H.saved) + row("Settled", H.settled) + row("Waiting for a final", H.waiting) + row("Strength model", H.model) + '<button type="button" class="alt" onclick="typeof toggleTrackerHealthView===&quot;function&quot;&&toggleTrackerHealthView()">Open full Engine Health view</button>')
    + sec("retired", "Previous learner (Tennis GOD, retired)", muted("It was built for four markets and for gates that no longer exist. Its saved data stays on this device and is not used."));
  const overlay = `<div class="bbom-info-overlay" id="tnLearnInfoOverlay" aria-hidden="true" onclick="if(event.target===this)tnV2LearnInfoClose()"><section class="bbom-info-card" role="dialog" aria-modal="true" aria-labelledby="tnLearnInfoTitle"><div class="bbom-info-head"><h3 id="tnLearnInfoTitle">Information</h3><button type="button" class="bbom-info-close" onclick="tnV2LearnInfoClose()">Close ✕</button></div><div class="bbom-info-body" id="tnLearnInfoBody"></div></section></div>`;
  return `<style id="tnLearnCss">${TN_V2_LEARN_CSS}</style>${glance}<div class="bbom">${hero}${kpis}${sections}${overlay}</div>`;
}
function tnV2UpgradesHtml(W, row, muted) {
  const f4 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(4)), pc = (a, b) => (b ? Math.round(100 * a / b) + "%" : "—");
  const BW = tnV2BlendWeights(), names = Object.fromEntries([[TN_V2_FIRST, TN_V2_FIRST_NAME]].concat(TN_V2_CANDIDATES.map(([p, nm]) => [p + TN_V2.window, nm])));
  const blend = Object.entries(BW.w).sort((a, b) => b[1] - a[1]).map(([k, w]) => row(tnV2Esc(names[k] || k), Math.round(w * 1000) / 10 + "%")).join("");
  /* LOCKED NOTE #458: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const CB = tnV2Calibration(W.use), cal = TN_V2_MARKETS.map((m) => { const r = CB.report[m.k] || {}; return row(tnV2Esc(TN_V2_LABEL[m.k] || m.k), r.passes ? `IN USE · a ${f4(r.a)}, b ${f4(r.b)} · held-out gain ${f4(r.gain)} ± ${f4(r.se)}` : r.n >= TN_V2.calibMinN ? `not used: held-out gain ${f4(r.gain)} ± ${f4(r.se)} is not above twice its standard error` + (r.bend ? `; chances above 70% are still corrected by the factor ${r.bend}, learnt from the past matches` : "") : `${r.n || 0} of ${TN_V2.calibMinN} settled predictions` + (r.bend ? `; until then chances above 70% are corrected by the factor ${r.bend}, learnt from the past matches` : "")); }).join("");
  const D = tnV2UnderdogLean(), decided = D.won + D.lost;
  const dog = row("Handicap picks on the underdog", `${D.dog} of ${D.n} (${pc(D.dog, D.n)})`) + row("Handicap picks settled", `${D.won} won · ${D.lost} lost · ${D.push} push (hit rate ${pc(D.won, decided)})`)
    + row("Underdog picks settled", `${D.dogWon} won · ${D.dogLost} lost (hit rate ${pc(D.dogWon, D.dogWon + D.dogLost)})`)
    + row("Handicap lines: model vs a coin flip", `${D.lines} settled lines · model ${f4(D.modelLogLoss)} · coin flip ${f4(TN_COIN_LL)}${D.lines >= 100 ? (D.modelLogLoss < TN_COIN_LL ? " · model ahead" : " · no better") : " · too few to judge (needs 100)"}`);
  return muted(`Blend: every strength model mixed into one scoreline distribution. Weights learned on ${BW.n} settled predictions (they start equal and move to the learned ones as the count grows). The blend prices matches only after it beats the default in the forward test above.`) + blend
    + muted(`Calibration of the model in use (${tnV2Esc(names[W.use] || W.use)}), per market: fitted on the first 70% of its settled predictions, tested on the last 30%. Used only with ${TN_V2.calibMinN}+ predictions and a held-out gain above twice its standard error.`) + cal
    + muted("Underdog check: a handicap pick is on the underdog when it is the side getting games.") + dog;
}
function tnV2Names(x) { const n = Array.isArray(x.players) ? x.players : [x.home || x.A, x.away || x.B]; return (n[0] || "?") + " vs " + (n[1] || "?"); }
function tnV2LearningPageText() {
  const box = document.createElement("div"); box.innerHTML = tnV2LearningHtml();
  /* every piece of text by itself, so a name and its number do not stick together */
  const words = (n) => (n.nodeType === 3 ? n.nodeValue : Array.from(n.childNodes, words).join(/^(b|i|em|strong|small)$/i.test(n.tagName || "") ? "" : " "));
  box.querySelectorAll("style,button,.bbom-info-overlay").forEach((e) => e.remove());
  box.querySelectorAll(".row").forEach((r) => { const sp = r.querySelectorAll(":scope > span"); if (sp.length === 2) r.textContent = sp[0].textContent + ": " + sp[1].textContent; });
  /* LOCKED NOTE #294: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const out = []; box.querySelectorAll(".bbg-h,.bbg-t,.bbg-n,.eyebrow,h2,.hero p,.hero .muted,.k,.sec-title,.sec-body > .muted,.row").forEach((e) => { const t = words(e).replace(/\s+/g, " ").trim(); if (t) out.push(e.classList.contains("sec-title") ? "\n== " + t + " ==" : t); });
  return "TheBetCeo tennis · Self-Learning Engine · " + TN_V2.build + " · " + new Date().toISOString() + "\n\n" + out.join("\n");
}
function tnV2ExportLedger() {
  try { const blob = new Blob([JSON.stringify({ build: TN_V2.build, exportedAt: new Date().toISOString(), ledger: tnV2LedgerLoad(), report: tnV2LedgerReport() }, null, 1)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "tennis-ledger-" + new Date().toISOString().slice(0, 10) + ".json"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } catch (e) { addIssue("Ledger export failed: " + (e && e.message || e)); }
}
function tnV2LedgerHealth() {
  const L = tnV2LedgerLoad(), now = Date.now();
  /* LOCKED NOTE #520: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { saved: L.length, settled: L.filter((x) => x.result && x.result.sets).length, waiting: L.filter((x) => !x.result && now > x.start + 45 * 60e3 && now - x.start <= 7 * 864e5).length, window: TN_V2.window, model: (() => { const W = tnV2PickWindow(); return W.use === TN_V2_FIRST ? TN_V2_FIRST_NAME.toLowerCase() : ((TN_V2_CANDIDATES.find(([p]) => W.use === p + TN_V2.window) || [])[1] || W.use).toLowerCase(); })() };
}



function tnV2SyncText() {
  const x = window.__tnV2LedgerSync; if (!x) return "Worker sync: not run yet.";
  return "Worker sync " + fmtDT(x.at) + ": " + (x.err ? "error (" + tnV2Esc(x.err) + ")" : `${x.pushed} sent, ${x.results} results and ${x.pulled} new rows received`) + ".";
}
/* what stands under WIN or LOSS; a pick settled before the score was kept shows its number or the margin */
function tnResultText(p) {
  if (!p || /^(void|pending)$/.test(String(p.resultStatus || "pending").toLowerCase())) return ""; if (p.score) return TableView.score(p.score);
  const a = Number(p.actual), k = p.marketKey; if (!isFiniteVal(p.actual)) return "";
  return k !== "sh" && k !== "gh" && k !== "fh" ? String(a) : a === 0 ? "level" : ((a > 0 ? p.homeTeam : p.awayTeam) || "Player") + " by " + Math.abs(a);
}
/* LOCKED NOTE #649: fixed for good, do not review or change. See LOCKED-NOTES.md. */
function tnV2SrcFilterHtml() {
  const src = window.__tnTrkSrc || "all";
  /* LOCKED NOTE #843: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const b = (k, t) => `<button type="button" data-tn-src="${k}" aria-pressed="${src === k}" style="font-size:11px;font-weight:800;padding:3px 10px;border-radius:12px;border:1px solid var(--muted);cursor:pointer;${src === k ? "background:var(--tracker-strong, #333);color:var(--panel, #fff);" : "background:transparent;color:inherit;"}">${t}</button>`;
  return `<div id="bbAutoFilterBar" style="display:flex;gap:6px;margin:6px 0 2px;flex-wrap:wrap;">${b("all", "All")}${b("my", "My picks")}${b("auto", "Auto")}</div>`;
}
if (typeof document !== "undefined") document.addEventListener("click", (e) => { const t = e.target && e.target.closest && e.target.closest("[data-tn-src]"); if (!t) return; window.__tnTrkSrc = t.getAttribute("data-tn-src"); try { renderTracker(); } catch (_e) {} });

let g_tnV2LedgerSyncBusy = false;
function tnSyncState(kind, v) { const k = "TN_SYNC_AT_" + kind; try { if (v) { localStorage.setItem(k, JSON.stringify(v)); return v; } const o = JSON.parse(localStorage.getItem(k) || "null"); return { full: Number(o && o.full) || 0, day: Number(o && o.day) || 0, at: Number(o && o.at) || 0 }; } catch (_e) { return { full: 0, day: 0, at: 0 }; } }
async function tnV2LedgerSync() {
  if (TN_TEST_MODE || g_tnV2LedgerSyncBusy) return { skipped: true }; g_tnV2LedgerSyncBusy = true;
  const out = { pushed: 0, pulled: 0, results: 0, err: "" };
  try {
    const L = tnV2LedgerLoad(), asked = new Set();
    /* 200 at a time until all are sent; each match is sent once in a turn */
    /* LOCKED NOTE #720: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    for (let round = 0; round < 20; round++) { const todo = tnV2LedgerLoad().filter((x) => !x.synced && !asked.has(x.eventId)).slice(0, 200); if (!todo.length) break; todo.forEach((x) => asked.add(x.eventId));
      const r = await fetch(TN_V2.cbUrl + "/tn/ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: todo }) });
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok) { const sent = new Map(todo.map((x) => [x.eventId, JSON.stringify(x)])); const L2 = tnV2LedgerLoad(); L2.forEach((x) => { if (sent.get(x.eventId) === JSON.stringify(x)) x.synced = true; }); tnV2LedgerSave(L2); out.pushed += todo.length; }
      else { out.err = "push: " + (j && (j.error || j.message) || "HTTP " + r.status); break; }
    }
    /* Design: small downloads. A device reads the last 45 days once; after that it asks only for rows stored or settled
       since its last sync (2 h overlap), and once a day it compares the last 8 days with what it holds. */
    const now2 = Date.now(), P = tnSyncState("ledger"), first = !L.length || !(P.full > 0), daily = !first && now2 - P.day > 864e5, whole = first || daily;
    /* LOCKED NOTE #428: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const since = now2 - (first ? 45 : Math.min(45, 8 + Math.floor(Math.max(0, now2 - P.at) / 864e5))) * 864e5; /* after a pause the days in between are asked too */
    const r2 = await fetch(TN_V2.cbUrl + "/tn/ledger?since=" + since + (whole ? "" : "&after=" + (P.at - 2 * 3600e3)), { cache: "no-store" }); const j2 = await r2.json().catch(() => null);
    if (j2 && j2.ok && Array.isArray(j2.rows)) {
      const L3 = tnV2LedgerLoad(); const byId = new Map(L3.map((x) => [x.eventId, x])); let changed = false;
      j2.rows.forEach((w) => { if (!w || !w.eventId) return; const mine = byId.get(w.eventId);
        /* LOCKED NOTE #701: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        if (!mine) { const row = Object.assign({}, w, { synced: true }); L3.push(row); byId.set(w.eventId, row); /* the same match twice in one answer is one row */ out.pulled++; changed = true; }
        else {
          /* a newer prediction of another device takes the place of the older one, as on the server */
          /* LOCKED NOTE #286: fixed for good, do not review or change. See LOCKED-NOTES.md. */
          if (Number(w.at) > Number(mine.at) && Array.isArray(w.markets)) { const had = mine.result; Object.keys(mine).forEach((k) => { delete mine[k]; }); Object.assign(mine, w, { synced: true }); if (had && !mine.result) { mine.result = had; mine.synced = false; } else if (!had && mine.result) out.results++; out.pulled++; changed = true; }
          else if (!mine.result && w.result) { mine.result = w.result; out.results++; changed = true; }
        } });
      if (whole) {
      const got = new Set(j2.rows.map((w) => w && w.eventId));
      L3.forEach((x) => { if (x.synced && Number(x.start) >= since && Number(x.start) < Date.now() + 7 * 864e5 && !got.has(x.eventId)) { x.synced = false; changed = true; } });
      }
      let kept = true; if (changed) { L3.sort((a, b) => a.start - b.start); kept = tnV2LedgerSave(L3); }
      /* LOCKED NOTE #721: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (kept) /* what could not be saved is asked for again */ tnSyncState("ledger", { full: first ? now2 : P.full, day: whole ? now2 : P.day, at: now2 });
    } else if (!out.err) out.err = "pull: " + (j2 && (j2.error || j2.message) || "HTTP " + r2.status);
  } catch (e) { out.err = String(e && e.message || e); }
  finally { g_tnV2LedgerSyncBusy = false; }
  window.__tnV2LedgerSync = Object.assign({ at: Date.now() }, out);
  return out;
}

if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  setTimeout(() => { tnV2LedgerSync().catch(() => {}); }, 25000);
  setTimeout(() => { tnPullSaved(true).catch(() => {}); }, 1200);
  setInterval(() => { if (document.hidden) return; tnV2LedgerSync().catch(() => {}); tnPullSaved(false).catch(() => {}); }, 10 * 60000);
  if ("serviceWorker" in navigator && /^https:/.test(location.protocol)) { try { navigator.serviceWorker.register("sw-app.js?v=20261221b").catch(() => {}); } catch (_e) {} }
}
