/* TN-APP-V2 — wires TNEngine into the existing app (fixtures, history, tracker stay as they were).
   Replaces: computeModel, evaluate, the 7/10 + H2H veto, the basketball UNDER surcharge / mismatch
   multiplier, the fixed 0.6 probability shrink, the 1.87 default price, the tier-X league block and
   SportyBet line fetching. Copied into index.html by tools/build.js. */
const TN_V2 = Object.freeze({
  build: "tn-engine-v2.1.0-sportybet-20261217", /* keep equal to TN_BUILD in index.html: tracked picks are stamped with it */
  cbUrl: TN_WORKER_URL,     /* one worker address for the whole page: change it only in TN_WORKER_URL (index.html) */
  window: 10,               /* history window used until the forward test can choose: 5/10/15/20 are all logged for every prediction */
  windowMinN: 200,          /* settled, non-push market predictions each window needs before the ledger may switch windows */
  windows: [5, 10, 15, 20],
  priorN: 300,              /* category averages shrink toward their gender pool with this many pseudo-matches */
  n0: 4, k1: 1.0, opp: 0.85, h2hK: 8, ratingMinN: 5, /* strength constants carried over from v1: starting values */
  tau: 0.35,                /* match-day strength variation in hold-logit units: starting value, tune by backtest */
  minEdge: 0.03,            /* model (no-push) probability minus bookmaker fair probability needed for a pick: starting value */
  minEV: 0.02,              /* expected value per unit needed for a pick: starting value */
  lowConfMatches: 10,       /* fewer eligible matches than this (in the 20 kept) = low confidence: starting value */
});
const TN_V2_MARKETS = [
  { k: "mw", label: "Match winner",            line: null,       s: ["A", "B"] },
  { k: "tg", label: "Total match games",       line: "tgMarket", s: ["OVER", "UNDER"] },
  { k: "gh", label: "Game handicap (A line)",  line: "ghMarket", s: ["A", "B"] },
  { k: "pa", label: "Player A games",          line: "paMarket", s: ["OVER", "UNDER"] },
  { k: "pb", label: "Player B games",          line: "pbMarket", s: ["OVER", "UNDER"] },
  { k: "sh", label: "Set handicap (A line)",   line: "shMarket", s: ["A", "B"] },
  { k: "ts", label: "Total sets",              line: "tsMarket", s: ["OVER", "UNDER"] },
  { k: "fw", label: "First set winner",        line: null,       s: ["A", "B"] },
  { k: "ft", label: "First set total games",   line: "ftMarket", s: ["OVER", "UNDER"] },
  { k: "fh", label: "First set handicap (A line)", line: "fhMarket", s: ["A", "B"] },
];
const TN_V2_AB = new Set(["mw", "gh", "sh", "fw", "fh"]);
const tnV2El = (id) => document.getElementById(id);
function tnV2Num(id, signed) {
  const v = String((tnV2El(id) || {}).value || "").trim(); if (!v) return null;
  if (!(signed ? /^[+-]?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(v)) return NaN;
  return Number(v);
}
function tnV2Odds(id) { const n = tnV2Num(id, false); return n === null ? null : (Number.isFinite(n) && n > 1 && n < 1000 ? n : NaN); }

/* ---------------- category baselines (no league is blocked; thin categories shrink to their gender pool) ---------------- */
function tnV2CatGender(cat) {
  if (/women|wta|billie jean/i.test(cat)) return "women";
  if (/^(atp|challenger|utr men|davis cup)$/i.test(cat)) return "men";
  return "";
}
function tnV2Pool(gender) {
  let n = 0, t = 0, p = 0, m = 0;
  Object.entries(TN_DATA.cats || {}).forEach(([k, c]) => { if (!c || !(c.n > 0) || /simulated|^itf/i.test(k) || (gender && tnV2CatGender(k) !== gender)) return; n += c.n; t += c.n * c.avgTotal; p += c.n * c.p3; m += c.n * (Number(c.mtb) || 0); });
  return n ? { n, avgTotal: t / n, p3: p / n, mtb: m / n } : null;
}
function tnV2Category(lg) {
  const own = catStats(lg), gender = tnGenderKeyFromLabel(lg.name, lg.cat) || tnV2CatGender(lg.cat);
  const pool = tnV2Pool(gender) || tnV2Pool("");
  const notes = [];
  if (/simulated/i.test(lg.cat)) notes.push("Simulated Reality events are computer-simulated, not real matches.");
  if (!own) { notes.push(`${lg.cat}: no category results in the data window; using the ${gender || "all-tour"} pool (${pool.n} matches).`); return { cat: lg.cat, n: 0, avgTotal: pool.avgTotal, p3: pool.p3, mtb: 0, gender, pooled: true, notes }; }
  const w = own.n / (own.n + TN_V2.priorN);
  if (w < 0.75) notes.push(`${lg.cat}: ${own.n} matches in the data window, shrunk ${Math.round((1 - w) * 100)}% toward the ${gender || "all-tour"} pool.`);
  return { cat: lg.cat, n: own.n, avgTotal: w * own.avgTotal + (1 - w) * pool.avgTotal, p3: w * own.p3 + (1 - w) * pool.p3, mtb: Number(own.mtb) || 0, gender, pooled: false, raw: own, notes };
}
const g_tnV2Cal = new Map();
function tnV2Calibrate(C) {
  const key = C.cat + "|" + C.avgTotal.toFixed(3) + "|" + C.p3.toFixed(4);
  if (!g_tnV2Cal.has(key)) g_tnV2Cal.set(key, TNEngine.calibrateCategory(C.avgTotal, C.p3, "bo3-tb7"));
  return g_tnV2Cal.get(key);
}

/* ---------------- match format (actual competition rules where the name identifies them) ---------------- */
function tnV2Format(lg, bo, C) {
  const name = String(lg && lg.name || "");
  const slam = /(australian open|french open|roland garros|us open|wimbledon)/i.test(name) && !/qualif/i.test(name);
  if (bo === 5) return { mix: [{ fmt: slam ? "bo5-tb10" : "bo5-tb7", w: 1 }], label: slam ? "Best of 5, 10-point final-set tiebreak (Grand Slam rule)" : "Best of 5, tiebreak in every set", known: slam };
  if (mtbRateOf(lg) === 1) return { mix: [{ fmt: "bo3-mtb", w: 1 }], label: "Best of 3, match tiebreak instead of a third set (ITF qualifying rule)", known: true };
  if (slam) return { mix: [{ fmt: "bo3-tb10", w: 1 }], label: "Best of 3, 10-point final-set tiebreak (Grand Slam rule)", known: true };
  const r = Math.max(0, Math.min(1, Number(C && C.mtb) || 0));
  if (r > 0.005) return { mix: [{ fmt: "bo3-tb7", w: 1 - r }, { fmt: "bo3-mtb", w: r }], label: `Best of 3; ${Math.round(r * 100)}% of this category's deciding sets were match tiebreaks, so both formats are weighted`, known: false };
  return { mix: [{ fmt: "bo3-tb7", w: 1 }], label: "Best of 3, tiebreak in every set (standard; not confirmed by the feed)", known: false };
}

/* ---------------- strength from history (game share, worker ratings, H2H) ---------------- */
function tnV2Share(hist, win) {
  const g = (hist || []).slice(0, win); let w = 0, l = 0;
  g.forEach((m) => { w += m.gW; l += m.gL; });
  const s = (w + TN_V2.n0 * 6) / (w + l + TN_V2.n0 * 12);
  return { s, n: g.length, games: w + l, v: 1 / ((w + l + TN_V2.n0 * 12) * s * (1 - s)) };
}
function tnV2Strength(win) {
  const H = AppState.histFull || AppState.hist || {}, a = tnV2Share(H.A, win), b = tnV2Share(H.B, win);
  let d = TN_V2.k1 * (logit(a.s) - logit(b.s)), src = `game share, last ${win} (not opponent-adjusted)`;
  const seD = TN_V2.k1 * Math.sqrt(a.v + b.v);
  const R = AppState.ratings; let rA = null, rB = null;
  if (R && R.A && R.B && R.A[1] >= TN_V2.ratingMinN && R.B[1] >= TN_V2.ratingMinN) { rA = R.A[0]; rB = R.B[0]; d = TN_V2.opp * (rA - rB); src = "opponent-adjusted worker rating gap " + (rA - rB).toFixed(2); }
  let h2hTerm = 0, h2hN = 0;
  if (Array.isArray(AppState.h2h) && AppState.h2h.length) {
    const base = rA !== null ? rA - rB : logit(a.s) - logit(b.s);
    const res = AppState.h2h.map((m) => Math.log((m.gW + 0.5) / (m.gL + 0.5)) - base);
    h2hN = res.length; h2hTerm = (rA !== null ? TN_V2.opp : TN_V2.k1) * res.reduce((s, x) => s + x, 0) / (res.length + TN_V2.h2hK); d += h2hTerm;
  }
  return { d, seD, src, a, b, rA, rB, h2hTerm, h2hN };
}

/* ---------------- one exact distribution -> every market ---------------- */
function tnV2Distribution(cal, d, sigR, format) {
  const parts = format.mix.map((x) => ({ d: TNEngine.gapDistribution(cal.c, d, sigR, x.fmt, null), w: x.w }));
  return parts.length === 1 ? parts[0].d : TNEngine.mixDistributions(parts);
}
function tnV2ReadInputs() {
  const out = {};
  TN_V2_MARKETS.forEach((m) => {
    const line = m.line ? tnV2Num(m.line, TN_V2_AB.has(m.k)) : null;
    out[m.k] = { line, o1: tnV2Odds(m.k + "O1"), o2: tnV2Odds(m.k + "O2"), meta: (AppState.lineMeta || {})[m.k] || null };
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
function tnV2Evaluate(M, inputs, conf) {
  return TN_V2_MARKETS.map((m) => {
    const inp = inputs[m.k];
    const badLine = Number.isNaN(inp.line), badOdds = Number.isNaN(inp.o1) || Number.isNaN(inp.o2);
    const r = TNEngine.evaluateMarket(m.k, M, m.line && !badLine ? inp.line : null, { s1: badOdds ? null : inp.o1, s2: badOdds ? null : inp.o2 });
    const label = m.k === "pa" ? (AppState.nameA || "Player A") + " games" : m.k === "pb" ? (AppState.nameB || "Player B") + " games" : m.label;
    const row = { marketKey: m.k, name: label, line: m.line ? (badLine ? NaNv : inp.line) : null, proj: r.projection, fairLine: r.fairLine, eval: r, meta: inp.meta, conf: conf.level, pick: "NO PLAY", grade: "", side: "", reason: "" };
    if (badLine) { row.reason = "The line is not a number."; return row; }
    if (badOdds) { row.reason = "An odds value is not a valid decimal price (> 1.00)."; return row; }
    if (m.line && inp.line === null) { row.reason = "No bookmaker line: projection only."; return row; }
    if (!r.edge) { row.reason = r.notes.join(" ") || "No prices: no edge calculated."; return row; }
    const best = r.edge.best, sideIdx = best === r.edge.s1 ? 0 : 1, side = m.s[sideIdx];
    Object.assign(row, { side, pSide: best.pModel, pFair: best.pFair, diff: best.diff, ev: best.ev, odds: best.odds, push: r.model.push, pRaw: best.pModel, priced: true, noVig: best.pFair, mEdge: best.diff });
    row.edge = TN_V2_AB.has(m.k) ? (m.k === "mw" || m.k === "fw" ? best.diff : (sideIdx === 0 ? 1 : -1) * ((m.k === "sh" ? TNEngine.meanOf(M.SM) : m.k === "fh" ? TNEngine.meanOf(M.FM) : TNEngine.meanOf(M.M)) + inp.line)) : r.projection - inp.line;
    if (inp.meta && inp.meta.suspended) { row.reason = (inp.meta.source || "The bookmaker") + " lists this line as suspended: no live price."; return row; }
    const verdict = [];
    if (best.diff < TN_V2.minEdge) verdict.push(`edge ${(best.diff * 100).toFixed(1)} pts is below ${(TN_V2.minEdge * 100).toFixed(0)} pts`);
    if (best.ev < TN_V2.minEV) verdict.push(`EV ${(best.ev * 100).toFixed(1)}% is below ${(TN_V2.minEV * 100).toFixed(0)}%`);
    if (conf.level === "Very low" || conf.level === "Low") verdict.push(`${conf.level.toLowerCase()} confidence`);
    if (inp.meta && inp.meta.verified === false) verdict.push((inp.meta.source || "bookmaker") + " market mapping not yet verified");
    const sideText = side === "A" ? (AppState.nameA || "Player A") : side === "B" ? (AppState.nameB || "Player B") : side;
    const lineText = m.line ? " " + (TN_V2_AB.has(m.k) ? (side === "B" ? (inp.line > 0 ? "-" : "+") + Math.abs(inp.line) : (inp.line > 0 ? "+" : "") + inp.line) : inp.line) : "";
    const desc = `${sideText}${lineText}: model ${(best.pModel * 100).toFixed(1)}% vs bookmaker fair ${(best.pFair * 100).toFixed(1)}% at ${best.odds}; EV ${(best.ev * 100).toFixed(1)}%`;
    if (verdict.length) { row.reason = desc + ". No pick: " + verdict.join("; ") + "."; return row; }
    row.pick = (TN_V2_AB.has(m.k) ? sideText : side) + lineText;
    row.grade = best.ev >= 0.08 ? "A" : best.ev >= 0.04 ? "B" : "C";
    row.reason = desc + ".";
    return row;
  });
}

/* ---------------- run ---------------- */
let g_tnV2Last = null;
function tnV2RunEngine() {
  setEngineAlert(false);
  const table = tnV2El("results"); const lg = curLeague();
  const nameA = tnV2El("teamAName").value.trim(), nameB = tnV2El("teamBName").value.trim();
  AppState.nameA = nameA.split(",")[0] || "Player A"; AppState.nameB = nameB.split(",")[0] || "Player B";
  const stop = (why) => { table.style.display = "table"; table.innerHTML = '<tr><th>Market</th><th>Result</th></tr><tr><td colspan="2" class="pred-noplay"></td></tr>'; table.rows[1].cells[0].textContent = why; addIssue(why); };
  if (!lg) return stop("No league selected.");
  if (isDoubles(lg.name) || /\//.test(nameA + nameB)) return stop("Doubles are not modelled: the singles model would mix singles and doubles statistics.");
  if (!nameA || !nameB) return stop("Player names missing.");
  if (!AppState.lastFetch || AppState.lastFetch.league !== lg.key || normName(AppState.lastFetch.A) !== normName(nameA) || normName(AppState.lastFetch.B) !== normName(nameB)) return stop("Player history was not fetched for these players in this league. Press Fetch Stats.");
  if (AppState.fixture && Number(AppState.fixture.start) <= Date.now()) return stop("Match already started. The model is prematch only.");
  const bo = isFiniteVal(AppState.bo) ? Number(AppState.bo) : defaultBo(lg);
  const C = tnV2Category(lg), cal = tnV2Calibrate(C), format = tnV2Format(lg, bo, C);
  const W = tnV2PickWindow(), st = tnV2Strength(W.window), sigR = Math.sqrt(st.seD * st.seD + TN_V2.tau * TN_V2.tau);
  const D = tnV2Distribution(cal, st.d, sigR, format), M = TNEngine.marginals(D);
  const conf = tnV2Confidence(st, C, format), inputs = tnV2ReadInputs();
  const rows = tnV2Evaluate(M, inputs, conf);
  const pts = TNEngine.pointsFromGap(cal.c, st.d);
  /* every history window, for the forward test (overlapping windows are logged, never pooled as evidence) */
  const byWindow = {};
  TN_V2.windows.forEach((w) => { const s2 = tnV2Strength(w); const D2 = tnV2Distribution(cal, s2.d, Math.sqrt(s2.seD * s2.seD + TN_V2.tau * TN_V2.tau), format); byWindow[w] = { d: s2.d, n: [s2.a.n, s2.b.n], probs: tnV2Evaluate(TNEngine.marginals(D2), inputs, conf).map((r) => ({ k: r.marketKey, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj })) }; });
  const model = { build: TN_V2.build, engine: TNEngine.VERSION, C, cal, format, st, sigR, pts, M, conf, byWindow, lost: D.lost, W };
  g_tnV2Last = { lg, nameA, nameB, model, rows, at: Date.now() };
  window.__tnLastModel = { league: lg.name, bo, model, C };
  rows.forEach((r) => { r.model = model; });
  tnV2RenderRows(table, rows, lg, nameA, nameB, model);
  tnV2LedgerRecord(lg, nameA, nameB, model, rows, inputs);
  setTimeout(() => { try { table.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_e) {} }, 300);
}
const tnV2Pct = (p) => (p === null || p === undefined || !Number.isFinite(p) ? "–" : (p * 100).toFixed(1) + "%");
const tnV2F1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "–" : (Math.round(x * 10) / 10).toFixed(1));
function tnV2RenderRows(table, rows, lg, nameA, nameB, model) {
  table.style.display = "table";
  table.innerHTML = "<tr><th>Market</th><th>Line</th><th>Projection</th><th>Model</th><th>Book fair</th><th>Odds</th><th>Pick</th></tr>";
  const toTrack = [];
  let lock = null; rows.forEach((p) => { if (p.pick !== "NO PLAY" && (!lock || p.ev > lock.ev)) lock = p; });
  rows.forEach((p) => {
    const e = p.eval, tr = table.insertRow(), isNo = p.pick === "NO PLAY"; p.isLock = p === lock;
    const cells = [
      p.name,
      p.line === null ? "" : Number.isFinite(p.line) ? String(p.line) : "invalid",
      e.kind === "winner" || e.kind === "winner1" ? tnV2Pct(e.projection) + " A" : tnV2F1(e.projection) + (e.fairLine !== null ? " (median " + e.fairLine + ")" : ""),
      e.model ? tnV2Pct(e.modelNoPush ? e.modelNoPush.s1 : e.model.s1) + " / " + tnV2Pct(e.modelNoPush ? e.modelNoPush.s2 : e.model.s2) + (e.model.push > 0.0005 ? " · push " + tnV2Pct(e.model.push) : "") : "–",
      e.book ? tnV2Pct(e.book.p1) + " / " + tnV2Pct(e.book.p2) : "–",
      (e.odds.s1 || "–") + " / " + (e.odds.s2 || "–"),
      "",
    ];
    cells.forEach((t, i) => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
    const td = tr.cells[6]; td.className = isNo ? "pred-noplay" : (p.side === "UNDER" || p.side === "B") ? "pred-under" : "pred-over"; td.style.fontSize = "11px";
    const sp = document.createElement("span"); sp.textContent = isNo ? "NO PLAY ⓘ" : p.pick + " (" + p.grade + ")" + (p.isLock ? " 🔒" : ""); sp.style.cursor = "pointer";
    const det = tnV2Explain(p, model); sp.addEventListener("click", (ev) => { ev.stopPropagation(); det.open = !det.open; });
    td.appendChild(sp); td.appendChild(det); td.title = p.reason;
    if (!isNo) toTrack.push(p);
  });
  const info = table.insertRow(); const td = document.createElement("td"); td.colSpan = 7; td.style.fontSize = "11px"; info.appendChild(td);
  const m = model, notes = [
    `Model ${m.build} · engine ${m.engine}. Confidence: ${m.conf.level}${m.conf.why.length ? " (" + m.conf.why.join("; ") + ")" : ""}.`,
    `Format: ${m.format.label}. First server unknown: both orders weighted 50/50.`,
    `Strength: ${m.st.src}${m.st.h2hN ? `; H2H ${m.st.h2hN} meeting(s) add ${m.st.h2hTerm.toFixed(3)}` : ""}. Samples: ${nameA} ${m.st.a.n} matches / ${m.st.a.games} games, ${nameB} ${m.st.b.n} matches / ${m.st.b.games} games.`,
    `History window: last ${m.W.window} (${m.W.why}).`,
    `Hold: ${nameA} ${tnV2Pct(TNEngine.holdProb(m.pts.pA))}, ${nameB} ${tnV2Pct(TNEngine.holdProb(m.pts.pB))}; serve points won ${tnV2Pct(m.pts.pA)} / ${tnV2Pct(m.pts.pB)}.`,
    `${m.C.cat}: ${m.C.n} matches in the data window; baseline fitted to ${m.C.avgTotal.toFixed(2)} games and ${tnV2Pct(m.C.p3)} deciding sets (model reproduces ${m.cal.fitTotal.toFixed(2)} and ${tnV2Pct(m.cal.fitP3)}).`,
    ...m.C.notes,
    "Edges use the line's own two prices with the bookmaker margin removed; a market without both prices shows the projection only. Pick thresholds are starting values until the forward test has enough settled matches.",
  ];
  td.innerHTML = "<ul style='margin:4px 0;padding-left:16px'>" + notes.map((x) => "<li>" + escapeHtml(x) + "</li>").join("") + "</ul>";
  tnPublishPicks(rows.map((r) => Object.assign({}, r, { edge: Number.isFinite(r.edge) ? r.edge : NaNv, prob: Number.isFinite(r.pSide) ? r.pSide * (1 - (r.push || 0)) : null })), AppState.fixture, nameA, nameB);
  if (lg && (toTrack.length || AppState.fixture)) trackPicks(toTrack, lg, nameA, nameB);
}
function tnV2Explain(p, m) {
  const d = document.createElement("details"); d.className = "why-pick-details"; const s = document.createElement("summary"); s.style.display = "none"; d.appendChild(s);
  const ul = document.createElement("ul"); ul.className = "why-pick-list";
  const meta = p.meta;
  const lines = [p.reason,
    meta ? `Line source: ${meta.source}${meta.cbKey ? " (" + meta.cbKey + (meta.verified ? "" : ", mapping unverified") + ")" : ""}${meta.at ? ", " + fmtDT(meta.at) : ""}.` : "Line source: none.",
    `Forward-test windows (P side 1): ` + TN_V2.windows.map((w) => { const x = (m.byWindow[w].probs.find((q) => q.k === p.marketKey) || {}); return `last ${w}: ${x.s1 === null || x.s1 === undefined ? "–" : tnV2Pct(x.s1)}`; }).join(", ") + ".",
    tnV2EloText()];
  lines.filter(Boolean).forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  const b = document.createElement("div"); b.className = "why-pick-body"; b.appendChild(ul); d.appendChild(b); return d;
}

/* ---------------- SportyBet lines from the line snapshot [TN-SB-SNAP] ----------------
   The worker's cron stores the whole tennis slate with all 9 SportyBet markets every 5 minutes; this reads THAT file
   (shared with fixtures, Auto Parlay and booking), so selecting or predicting a match never sends a request to SportyBet.
   The fixture and its lines come from the same snapshot by SportyBet event id, so the match is always the right one.
   An old snapshot still fills the lines (the age is shown): a moved line shows up in the booking code and is fixed by hand. */
async function tnV2FetchLines() {
  const f = AppState.fixture; const lg = curLeague();
  if (!lg || !f) { marketStatus("Choose the matching fixture above.", true); return; }
  marketStatus("SportyBet lines: reading the line snapshot for " + f.home + " v " + f.away + "…");
  let snap = null, err = "";
  try { snap = await tnSbSnapshot(); } catch (e) { err = String(e && e.message || e); }
  if (AppState.fixture !== f) return;
  if (!snap) { marketStatus("SportyBet lines unavailable (" + err + "). Type the lines and prices you have; edges only appear for priced lines.", true); return; }
  let c = tnSbEvent(snap, f.eventId);
  if (!c && Date.now() - g_sbSnapAt > 60000) { try { snap = await tnSbSnapshot(true); } catch (_e) {} if (AppState.fixture !== f) return; c = tnSbEvent(snap, f.eventId); }
  if (!c) { marketStatus("This match is not in the SportyBet line snapshot (it has started, or SportyBet took it off). Type lines manually if you have them.", true); return; }
  const lines = tnSbLines(c), main = lines.main, at = snap.at, age = tnSbAgeMin(snap);
  AppState.cloudbet = null;
  AppState.sportyEvent = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0 };
  window.__bbSportyRaw = { eventId: c.id, homeTeamName: c.h, awayTeamName: c.a, status: 0, sbMain: main, sbAll: lines.all, at };
  AppState.lineMeta = {}; AppState.autoLines = {}; AppState.autoOdds = {};
  const filled = [], missing = [], susp = [];
  TN_V2_MARKETS.forEach((m) => {
    const L = main[m.k];
    if (!L) { if (m.k !== "ts") missing.push(m.label); return; }
    if (m.line) { setVal(m.line, L.line); AppState.autoLines[m.k] = L.line; }
    setVal(m.k + "O1", L.s1.odds || ""); setVal(m.k + "O2", L.s2.odds || "");
    AppState.autoOdds[m.k] = [L.s1.odds || null, L.s2.odds || null];
    AppState.lineMeta[m.k] = { source: "SportyBet", at, verified: true, suspended: !!L.suspended, mainBy: L.mainBy, sb: { eventId: c.id, marketId: L.marketId, specifier: L.specifier, line: L.line, o1: L.s1.outcomeId, o2: L.s2.outcomeId } };
    if (L.suspended) susp.push(m.label);
    tnV2SetSrc(m.k); filled.push(m.label + (m.line ? " " + L.line : ""));
  });
  setTag("mAutoTag", filled.length > 0);
  const ageText = age === null ? "" : age > 15 ? " (snapshot " + age + " min old: lines may have moved, check the booking code)" : " (snapshot " + age + " min old)";
  marketStatus((filled.length ? "SportyBet lines loaded" + ageText + ": " + filled.join("; ") + "." : "SportyBet lists this match without any of the engine's markets.") + (susp.length ? " Suspended (no price): " + susp.join(", ") + "." : "") + (missing.length ? " Not offered: " + missing.join(", ") + "." : "") + " Total sets: SportyBet does not offer it, projection only.", !filled.length);
}

/* ---------------- Cloudbet lines (kept as a backup reader; not wired: SportyBet is the line source) ---------------- */
async function tnV2FetchLinesCloudbet() {
  const f = AppState.fixture; const lg = curLeague();
  if (!lg || !f) { marketStatus("Choose the matching fixture above.", true); return; }
  marketStatus("Cloudbet: looking up " + f.home + " v " + f.away + "…");
  let j = null, err = "";
  try { j = await fetchJson(TN_V2.cbUrl + "/tn-cb/match?home=" + encodeURIComponent(f.home) + "&away=" + encodeURIComponent(f.away) + "&start=" + Number(f.start), "Cloudbet(worker)", 60000, 20000); } catch (e) { err = String(e && e.message || e); }
  if (AppState.fixture !== f) return;
  if (!j || !j.ok) { marketStatus("Cloudbet lines unavailable (" + (err || (j && j.error) || "no response") + "). Type the lines and prices you have; edges only appear for priced lines.", true); return; }
  if (!j.found) { marketStatus("Cloudbet has no matching event for this fixture (" + (j.reason || "not listed") + "). Type lines manually if you have them.", true); return; }
  AppState.cloudbet = { id: j.cloudbetId, swapped: j.swapped, at: j.quoteFetchedAt, stale: j.stale };
  AppState.lineMeta = {}; AppState.autoLines = {}; AppState.autoOdds = {};
  const filled = [], missing = [];
  TN_V2_MARKETS.forEach((m) => {
    const L = j.main && j.main[m.k];
    if (!L) { missing.push(m.label); return; }
    if (m.line) { setVal(m.line, L.line); AppState.autoLines[m.k] = L.line; }
    setVal(m.k + "O1", L.s1 && L.s1.odds ? L.s1.odds : ""); setVal(m.k + "O2", L.s2 && L.s2.odds ? L.s2.odds : "");
    AppState.autoOdds[m.k] = [L.s1 && L.s1.odds || null, L.s2 && L.s2.odds || null];
    AppState.lineMeta[m.k] = { source: "Cloudbet" + (j.stale ? " (stale copy)" : ""), cbKey: L.cbKey, at: j.quoteFetchedAt, verified: !!L.verified, suspended: !!L.suspended };
    tnV2SetSrc(m.k); filled.push(m.label + (m.line ? " " + L.line : ""));
  });
  if (j.main && j.main.ts && isFiniteVal(j.main.ts.line)) { const b = j.main.ts.line >= 3.5 ? 5 : 3; if (b !== AppState.bo) { AppState.bo = b; engineDebug("Best of " + b + " detected from the Total Sets line " + j.main.ts.line); } }
  setTag("mAutoTag", filled.length > 0);
  marketStatus((filled.length ? "Cloudbet lines loaded at " + fmtT(j.quoteFetchedAt) + ": " + filled.join("; ") + "." : "Cloudbet lists this event but none of the 10 markets.") + (missing.length ? " Not offered: " + missing.join(", ") + "." : "") + (j.swapped ? " Cloudbet lists the players the other way round; lines were re-oriented to Player A." : ""), !filled.length);
}
function tnV2SetSrc(k) {
  const el = tnV2El(k + "Src"); if (!el) return; const m = (AppState.lineMeta || {})[k];
  el.textContent = m ? m.source + (m.at ? " · " + fmtT(m.at) : "") + (m.suspended ? " · suspended" : "") + (m.mainBy && m.mainBy !== "main" && !m.suspended ? " · " + (m.mainBy === "closest" ? "nearest open line" : m.mainBy) : "") + (m.verified === false && m.source.indexOf("Cloudbet") === 0 ? " · mapping unverified" : "") : "";
}
/* A typed change makes that market "manual" with its own time stamp; a Cloudbet price is never kept for a changed line. */
function tnV2BindInputs() {
  TN_V2_MARKETS.forEach((m) => {
    [m.line, m.k + "O1", m.k + "O2"].filter(Boolean).forEach((id) => {
      const el = tnV2El(id); if (!el || el.dataset.v2Bound) return; el.dataset.v2Bound = "1";
      el.addEventListener("input", () => {
        AppState.lineMeta = AppState.lineMeta || {};
        const auto = AppState.autoOdds && AppState.autoOdds[m.k];
        const sameLine = !m.line || (AppState.autoLines && Number(AppState.autoLines[m.k]) === tnV2Num(m.line, TN_V2_AB.has(m.k)));
        const sameOdds = auto && auto[0] === tnV2Odds(m.k + "O1") && auto[1] === tnV2Odds(m.k + "O2");
        if (!(sameLine && sameOdds)) {
          if (!sameLine && id === m.line && auto) { setVal(m.k + "O1", ""); setVal(m.k + "O2", ""); }
          AppState.lineMeta[m.k] = { source: "Manual", at: Date.now(), verified: true };
        }
        tnV2SetSrc(m.k);
      });
    });
  });
}

/* ---------------- settlement helpers for the 10 markets ---------------- */
function tnV2Actual(mk, r) {
  if (!r) return NaNv;
  if (mk === "tg") return r.total; if (mk === "ts") return r.nsets; if (mk === "pa") return r.gA; if (mk === "pb") return r.gB;
  if (!Array.isArray(r.sets) || !r.sets.length) return NaNv;
  if (mk === "mw" || mk === "sh") return Number.isFinite(r.sa) ? r.sa - r.sb : NaNv;
  if (mk === "gh") return r.gA - r.gB;
  const f = r.sets[0]; if (!f || (r.mtb && r.sets.length === 1)) return NaNv;
  if (mk === "ft") return f[0] + f[1]; if (mk === "fw" || mk === "fh") return f[0] - f[1];
  return NaNv;
}
function tnV2Grade(p, actual) {
  if (!Number.isFinite(Number(actual))) return null;
  const a = Number(actual);
  if (p.side === "OVER" || p.side === "UNDER") return Math.abs(a - p.line) < 1e-9 ? "push" : (a > p.line) === (p.side === "OVER") ? "win" : "loss";
  if (p.marketKey === "mw" || p.marketKey === "fw") return (a > 0) === (p.side === "A") ? "win" : "loss";
  const x = a + Number(p.line); if (Math.abs(x) < 1e-9) return "push"; return (x > 0) === (p.side === "A") ? "win" : "loss";
}

/* ---------------- prediction ledger: every prematch prediction, graded after the match ---------------- */
const TN_V2_LEDGER_KEY = "TN_V2_LEDGER";
function tnV2LedgerLoad() { try { return JSON.parse(localStorage.getItem(TN_V2_LEDGER_KEY) || "[]") || []; } catch (_e) { return []; } }
function tnV2LedgerSave(a) { try { localStorage.setItem(TN_V2_LEDGER_KEY, JSON.stringify(a.slice(-3000))); } catch (_e) {} }
function tnV2LedgerRecord(lg, A, B, m, rows, inputs) {
  const f = AppState.fixture; if (TN_TEST_MODE || !f || !f.eventId || Number(f.start) <= Date.now()) return;
  const L = tnV2LedgerLoad(); const i = L.findIndex((x) => x.eventId === String(f.eventId));
  const rec = { eventId: String(f.eventId), start: Number(f.start), at: Date.now(), build: TN_V2.build, league: lg.name, cat: lg.cat, gender: m.C.gender, surface: (AppState.historyContext || {}).surface || "", bo: AppState.bo, format: m.format.mix, players: [A, B], conf: m.conf.level, src: m.st.src,
    markets: rows.map((r) => ({ k: r.marketKey, line: r.line, s1: r.eval.model ? r.eval.model.s1 : null, push: r.eval.model ? r.eval.model.push : null, proj: r.proj, o1: inputs[r.marketKey].o1, o2: inputs[r.marketKey].o2, fair1: r.eval.book ? r.eval.book.p1 : null, pick: r.pick, side: r.side })),
    windows: Object.fromEntries(Object.entries(m.byWindow).map(([w, x]) => [w, x.probs])), result: null };
  if (i >= 0 && L[i].result) return; if (i >= 0) L[i] = rec; else L.push(rec); tnV2LedgerSave(L);
}
/* Settle ledger rows from a validated final (same source the tracker uses). */
async function tnV2LedgerSettle() {
  const L = tnV2LedgerLoad(); let changed = false;
  for (const rec of L.filter((x) => !x.result && Date.now() > x.start + 3 * 3600e3).slice(0, 15)) {
    try { const f = await srFinal(rec.eventId); if (!f) continue; if (f.kind === "void") rec.result = { void: f.name }; else if (f.kind === "retired") rec.result = { retired: f.name }; else rec.result = { sets: f.r.sets, mtb: !!f.r.mtb, sa: f.r.sa, sb: f.r.sb }; changed = true; } catch (_e) {}
  }
  if (changed) tnV2LedgerSave(L);
}
/* Out-of-sample scores per market and window (forward test). A market needs a line and a settled final. */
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
      const key = q.k + "|" + w; const o = out[key] = out[key] || { k: q.k, w: Number(w), ps: [], ys: [], book: [] };
      o.ps.push(p); o.ys.push(y); if (mk.fair1 !== null && Number(w) === TN_V2.window) o.book.push([mk.fair1, y]);
    }));
  });
  return Object.values(out).map((o) => ({ market: o.k, window: o.w, n: o.ps.length, logLoss: TNEngine.metrics.logLoss(o.ps, o.ys), brier: TNEngine.metrics.brier(o.ps, o.ys), bookN: o.book.length, bookLogLoss: o.book.length ? TNEngine.metrics.logLoss(o.book.map((x) => x[0]), o.book.map((x) => x[1])) : null }));
}

/* bind the manual-entry listeners once the market grid exists */
if (typeof document !== "undefined") { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tnV2BindInputs); else tnV2BindInputs(); }

/* Window learner: the forward-test ledger picks the history window with the lowest out-of-sample log loss, once every window
   has windowMinN settled predictions. Until then the default stays. Each match counts once per window (windows overlap, so
   they are compared on the same matches, never pooled). */
function tnV2PickWindow() {
  let rep = []; try { rep = tnV2LedgerReport(); } catch (_e) {}
  const agg = {}; rep.forEach((r) => { const a = agg[r.window] = agg[r.window] || { n: 0, ll: 0 }; a.n += r.n; a.ll += r.logLoss * r.n; });
  const ready = TN_V2.windows.every((w) => agg[w] && agg[w].n >= TN_V2.windowMinN);
  if (!ready) { const n = Math.min(...TN_V2.windows.map((w) => (agg[w] ? agg[w].n : 0))); return { window: TN_V2.window, why: `default; forward test has ${n} of ${TN_V2.windowMinN} settled predictions per window` }; }
  let best = null; TN_V2.windows.forEach((w) => { const ll = agg[w].ll / agg[w].n; if (!best || ll < best.ll) best = { w, ll }; });
  return { window: best.w, why: `chosen by forward-test log loss ${best.ll.toFixed(4)} over ${agg[best.w].n} settled predictions` };
}
if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  window.TN_V2_REPORT = () => tnV2LedgerReport();
  setTimeout(() => { tnV2LedgerSettle().catch(() => {}); }, 20000);
  setInterval(() => { tnV2LedgerSettle().catch(() => {}); }, 10 * 60000);
}

/* ======================================================================================================
   v2 learning, money and closing-price views (replace the retired Tennis GOD pages)
   ====================================================================================================== */
if (typeof window !== "undefined") window.TN_GOD_RETIRED = true; /* Tennis GOD was built for 4 markets and the removed gates: not installed; its stored data stays on the device, unused */
const TN_V2_LABEL = Object.fromEntries(TN_V2_MARKETS.map((m) => [m.k, m.label.replace(/ \(A line\)$/, "")]));
const tnV2Esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tnV2Dash = (v, f) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : f(Number(v)));
const tnV2Pc = (v, d = 1) => tnV2Dash(v, (x) => (x * 100).toFixed(d) + "%");
const tnV2U = (v) => tnV2Dash(v, (x) => (x >= 0 ? "+" : "") + x.toFixed(2) + "u");

/* profit of one settled pick at the price actually taken (1 unit stake); null when no real price was recorded */
function tnV2Units(p) {
  const o = Number(p && p.odds); if (!(o > 1)) return null;
  if (p.resultStatus === "win") return o - 1; if (p.resultStatus === "loss") return -1; if (p.resultStatus === "push" || p.resultStatus === "void") return 0; return null;
}
function tnV2Money(list) {
  let n = 0, units = 0, w = 0, l = 0, pu = 0, oddsSum = 0;
  list.forEach((p) => { const u = tnV2Units(p); if (u === null) return; n++; units += u; oddsSum += Number(p.odds); if (p.resultStatus === "win") w++; else if (p.resultStatus === "loss") l++; else pu++; });
  const staked = w + l; /* pushes and voids return the stake */
  return { n, w, l, pu, units, roi: staked ? units / staked : null, avgOdds: n ? oddsSum / n : null, beWin: n ? 1 / (oddsSum / n) : null, winRate: w + l ? w / (w + l) : null };
}
function tnV2EvBucket(p) { const e = Number(p.ev); if (!Number.isFinite(e) || p.ev === null || p.ev === undefined) return "no price (v1 pick)"; return e < 0.02 ? "EV < 2%" : e < 0.04 ? "EV 2–4%" : e < 0.08 ? "EV 4–8%" : "EV 8%+"; }
function tnV2MoneyTable(groups, head) {
  const rows = groups.map(([label, list]) => { const m = tnV2Money(list); return m.n ? `<tr><td>${tnV2Esc(label)}</td><td class="num">${m.n}</td><td class="num">${m.w}-${m.l}-${m.pu}</td><td class="num">${tnV2Dash(m.avgOdds, (x) => x.toFixed(2))}</td><td class="num">${tnV2Pc(m.winRate)} / ${tnV2Pc(m.beWin)}</td><td class="num">${tnV2U(m.units)}</td><td class="rate">${tnV2Pc(m.roi)}</td></tr>` : ""; }).join("");
  return _table(`<th>${head}</th><th class="num">Priced</th><th class="num">W-L-P</th><th class="num">Avg odds</th><th class="num">Win % / needed</th><th class="num">Profit</th><th class="rate">ROI</th>`, rows, "No settled picks with a recorded price yet.", 7);
}
function tnV2Group(list, keyFn, order) { const g = new Map(); list.forEach((p) => { const k = keyFn(p); if (k == null) return; if (!g.has(k)) g.set(k, []); g.get(k).push(p); }); const out = [...g.entries()]; if (order) out.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])); return out; }
function tnV2Clv(list) {
  const xs = list.filter((p) => Number(p.odds) > 1 && Number(p.closeFair) > 0 && Number(p.closeFair) < 1).map((p) => Number(p.odds) * Number(p.closeFair) - 1);
  return { n: xs.length, avg: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null, beat: xs.length ? xs.filter((x) => x > 0).length / xs.length : null };
}
function tnV2Calib(rows) { /* rows: [p, y] */
  const b = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, p: 0, y: 0 }));
  rows.forEach(([p, y]) => { const i = Math.min(9, Math.max(0, Math.floor(p * 10))); b[i].n++; b[i].p += p; b[i].y += y; });
  const body = b.filter((x) => x.n).map((x) => `<tr><td>${Math.round(x.lo * 100)}–${Math.round(x.lo * 100) + 10}%</td><td class="num">${x.n}</td><td class="num">${tnV2Pc(x.p / x.n)}</td><td class="rate">${tnV2Pc(x.y / x.n)}</td></tr>`).join("");
  return _table('<th>Model said</th><th class="num">Cases</th><th class="num">Average model %</th><th class="rate">Actually happened</th>', body, "Needs settled predictions.", 4);
}
/* Engine Report additions: money at real prices, EV buckets, closing-line value, calibration of tracked picks */
function tnV2ReportCards(settledAll) {
  const priced = settledAll.filter((p) => tnV2Units(p) !== null), m = tnV2Money(priced), clv = tnV2Clv(settledAll.concat(g_tracker.picks.filter((p) => p.resultStatus === "pending")));
  const mk = tnV2Group(priced, (p) => (TN_V2_LABEL[p.marketKey] || p.market || p.marketKey) + " · " + (p.side === "A" || p.side === "B" ? "Player " + p.side : p.side));
  const gr = tnV2Group(priced, (p) => "Grade " + (p.grade || "—"), ["Grade A", "Grade B", "Grade C"]);
  const evb = tnV2Group(priced, tnV2EvBucket, ["EV < 2%", "EV 2–4%", "EV 4–8%", "EV 8%+"]);
  const cal = settledAll.filter((p) => (p.resultStatus === "win" || p.resultStatus === "loss") && Number(p.prob) > 0 && Number(p.prob) < 1).map((p) => [Number(p.prob), p.resultStatus === "win" ? 1 : 0]);
  const tile = (l, v, s) => `<div class="tracker-kpi-card"><div class="tracker-kpi-label">${l}</div><div class="tracker-kpi-value">${v}</div><div class="tracker-kpi-sub">${s}</div></div>`;
  return `<div class="tracker-kpi-grid">${tile("Profit at real prices", tnV2U(m.units), m.n + " priced settled picks · 1 unit each")}${tile("ROI", tnV2Pc(m.roi), "profit ÷ units staked (pushes and voids return the stake)")}${tile("Win rate vs needed", tnV2Pc(m.winRate) + " / " + tnV2Pc(m.beWin), "needed = 1 ÷ average price taken (" + tnV2Dash(m.avgOdds, (x) => x.toFixed(2)) + ")")}${tile("Closing-line value", tnV2Pc(clv.avg), clv.n ? `${clv.n} picks with a closing price · ${tnV2Pc(clv.beat, 0)} beat the close` : "closing prices are recorded in the 30 minutes before each match")}</div>
    ${_card("Money by market", "Real prices only: picks without a recorded price are left out", tnV2MoneyTable(mk, "Market · side"))}
    <div class="tracker-analytics-grid two">${_card("Money by grade", "Grade A = EV 8%+, B = 4–8%, C = 2–4%", tnV2MoneyTable(gr, "Grade"))}${_card("Money by expected value", "Do bigger expected values really pay more?", tnV2MoneyTable(evb, "EV bucket"))}</div>
    ${_card("Calibration of tracked picks", "When the model said 60%, did it happen 60% of the time? (pushes left out)", tnV2Calib(cal))}`;
}

/* ---------------- closing prices (CLV): the last SportyBet snapshot price before the start, for every pending priced pick ---------------- */
let g_tnV2ClvBusy = false;
async function tnV2ClosingSweep() { /* [TN-SB-SNAP] closing prices from the line snapshot: no request per pick */
  if (g_tnV2ClvBusy || typeof g_tracker === "undefined") return; g_tnV2ClvBusy = true;
  try {
    const now = Date.now(), due = g_tracker.picks.filter((p) => p.resultStatus === "pending" && p.eventId && Number(p.odds) > 1 && Number(p.eventDate) > now && Number(p.eventDate) - now < 30 * 60000 && !(now - (p.closeCheckedAt || 0) < 4 * 60000));
    if (!due.length) return;
    let snap = null; try { snap = await tnSbSnapshot(); } catch (_e) { return; }
    due.forEach((p) => {
      p.closeCheckedAt = Date.now();
      const c = tnSbEvent(snap, p.eventId); if (!c) { p.closeNote = "not in the SportyBet line snapshot (started or taken off)"; return; }
      const L = tnSbLines(c).all.find((x) => x.tnKey === p.marketKey && (TN_V2_LINELESS.has(p.marketKey) || Math.abs(Number(x.line) - Number(p.line)) < 1e-9));
      const o1 = L && L.s1.odds, o2 = L && L.s2.odds, fair = L && !L.suspended ? TNEngine.noVig(o1, o2) : null;
      if (!fair) { p.closeNote = L ? "line listed without two live prices" : "this exact line is no longer offered"; return; }
      const first = p.side === "OVER" || p.side === "A";
      Object.assign(p, { closeOdds: first ? o1 : o2, closeFair: first ? fair.p1 : fair.p2, closeAt: snap.at || Date.now(), closeNote: "", synced: false });
    });
    try { trackerSave(); } catch (_e) {}
  } finally { g_tnV2ClvBusy = false; }
}
const TN_V2_LINELESS = new Set(["mw", "fw"]);

/* ---------------- Learning page (⚙️): everything the forward test knows, at a glance first ---------------- */
function tnV2LearningHtml() {
  const L = tnV2LedgerLoad(), now = Date.now();
  const settled = L.filter((x) => x.result && x.result.sets), voided = L.filter((x) => x.result && !x.result.sets), waiting = L.filter((x) => !x.result && now > x.start + 3 * 3600e3), upcoming = L.filter((x) => !x.result && now <= x.start + 3 * 3600e3);
  const W = tnV2PickWindow(), rep = tnV2LedgerReport();
  const priced = L.reduce((s, x) => s + (x.markets || []).filter((m) => m.o1 && m.o2).length, 0);
  const tile = (l, v, s) => `<div class="tracker-kpi-card"><div class="tracker-kpi-label">${l}</div><div class="tracker-kpi-value">${v}</div><div class="tracker-kpi-sub">${s}</div></div>`;
  const glance = `<div class="tracker-kpi-grid">${tile("Matches predicted", L.length, priced + " market lines had both prices")}${tile("Settled", settled.length, voided.length + " void / retired kept apart")}${tile("Waiting for results", waiting.length, "checked every 10 min from 3 h after the start")}${tile("Upcoming", upcoming.length, "not started or still playing")}${tile("History window in use", "last " + W.window, tnV2Esc(W.why))}${tile("Live changes from learning", W.window === TN_V2.window ? "0" : "1", "only the history window can change, and only on forward-test evidence")}</div>
    <div class="tracker-report-subtitle">Every prematch prediction from this device is saved with all four history windows, then graded from the official final. Nothing here changes a prediction except the window choice above. Thresholds stay at their starting values until there is enough evidence to set them.</div>`;
  const byMk = TN_V2_MARKETS.map((m) => { const r = rep.find((x) => x.market === m.k && x.window === W.window); if (!r) return ""; const better = r.bookN >= 30 && r.bookLogLoss !== null ? (r.logLoss < r.bookLogLoss ? "model ahead" : "bookmaker ahead") : "too few priced"; return `<tr><td>${tnV2Esc(TN_V2_LABEL[m.k])}</td><td class="num">${r.n}</td><td class="num">${r.logLoss.toFixed(4)}</td><td class="num">${r.bookN ? r.bookLogLoss.toFixed(4) + " (" + r.bookN + ")" : "—"}</td><td class="num">${r.brier.toFixed(4)}</td><td class="rate">${better}</td></tr>`; }).join("");
  const agg = {}; rep.forEach((r) => { const a = agg[r.window] = agg[r.window] || { n: 0, ll: 0 }; a.n += r.n; a.ll += r.logLoss * r.n; });
  const byWin = TN_V2.windows.map((w) => `<tr><td>Last ${w}${w === W.window ? " (in use)" : ""}</td><td class="num">${agg[w] ? agg[w].n : 0}</td><td class="rate">${agg[w] && agg[w].n ? (agg[w].ll / agg[w].n).toFixed(4) : "—"}</td></tr>`).join("");
  const calRows = []; settled.forEach((rec) => { const sets = rec.result.sets.map((s, i) => [s[0], s[1], rec.result.mtb && i === rec.result.sets.length - 1 ? "mtb" : ""]); ((rec.windows || {})[W.window] || []).forEach((q) => { const mk = (rec.markets || []).find((x) => x.k === q.k); if (!mk || q.s1 === null) return; let g; try { g = TNEngine.gradeMarket(q.k, TN_V2_AB.has(q.k) ? "A" : "OVER", mk.line, sets); } catch (_e) { return; } if (g === "push") return; calRows.push([q.s1 / Math.max(1e-9, 1 - (q.push || 0)), g === "win" ? 1 : 0]); }); });
  const settings = [["Pick needs edge of at least", (TN_V2.minEdge * 100).toFixed(0) + " points over the bookmaker's fair %"], ["Pick needs expected value of at least", (TN_V2.minEV * 100).toFixed(0) + "%"], ["Low confidence below", TN_V2.lowConfMatches + " eligible matches per player"], ["Match-day strength variation", String(TN_V2.tau)], ["Category prior", TN_V2.priorN + " matches"], ["Window switch needs", TN_V2.windowMinN + " settled predictions per window"]].map(([a, b]) => `<tr><td>${a}</td><td class="rate">${b}</td></tr>`).join("");
  return `<div class="tracker-analytics-shell"><div class="tracker-analytics-topbar"><div class="tracker-analytics-heading" style="flex:1;"><div class="tracker-analytics-kicker">Learning &amp; backtest</div><div class="tracker-analytics-title">Forward test of engine ${tnV2Esc(TN_V2.build)}</div><div class="tracker-analytics-subtitle">Recorded on every prematch run. Settled on this device and 24/7 by the worker (every 15 min, from stored SportyBet finals). ${tnV2SyncText()}</div></div><div class="tracker-analytics-actions"><button type="button" onclick="tnV2ExportLedger()">⬇️ Export ledger</button><button type="button" onclick="Promise.all([tnV2LedgerSettle(), tnV2LedgerSync()]).then(()=>renderTracker())">🔄 Settle + sync now</button></div></div>
    <div class="tracker-report-subtitle" style="font-weight:900">At a glance</div>${glance}
    ${_card("Model vs bookmaker, by market", "Log loss on settled predictions (lower is better). The bookmaker column uses its fair % with the margin removed", _table('<th>Market</th><th class="num">Settled</th><th class="num">Model</th><th class="num">Bookmaker (n)</th><th class="num">Brier</th><th class="rate">Verdict</th>', byMk, "No settled predictions yet.", 6))}
    <div class="tracker-analytics-grid two">${_card("History windows", "Compared on the same matches; the lowest log loss wins once every window has enough", _table('<th>Window</th><th class="num">Settled</th><th class="rate">Log loss</th>', byWin, "", 3))}${_card("Settings in use", "Starting values: set them from this page's evidence, not by feel", _table('<th>Setting</th><th class="rate">Value</th>', settings, "", 2))}</div>
    ${_card("Calibration, every market", "Window in use, side 1 of each market (Over / Player A)", tnV2Calib(calRows))}
    <div class="tracker-report-subtitle">The previous learner (Tennis GOD) is retired: it was built for four markets and for gates that no longer exist. Its saved data stays on this device and is not used.</div></div>`;
}
function tnV2ExportLedger() {
  try { const blob = new Blob([JSON.stringify({ build: TN_V2.build, exportedAt: new Date().toISOString(), ledger: tnV2LedgerLoad(), report: tnV2LedgerReport() }, null, 1)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "tennis-ledger-" + new Date().toISOString().slice(0, 10) + ".json"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } catch (e) { addIssue("Ledger export failed: " + (e && e.message || e)); }
}
function tnV2LedgerHealth() {
  const L = tnV2LedgerLoad(), now = Date.now();
  return { saved: L.length, settled: L.filter((x) => x.result).length, waiting: L.filter((x) => !x.result && now > x.start + 3 * 3600e3).length, window: tnV2PickWindow().window };
}

/* ---------------- error page: copy everything / clear (as in the basketball app) ---------------- */
function tnV2CopyErrors(btn) {
  const txt = ["TheBetCeo tennis " + TN_V2.build + " · " + new Date().toISOString(), "", "ISSUES:", ...(g_issues.length ? g_issues : ["(none)"]), "", "ENGINE LOG:", ...g_engineDebugLog.slice(0, 80), "", "FETCH LOG:", ...g_fetchLog.slice(0, 60)].join("\n");
  const done = (ok) => { if (btn) { const t = btn.textContent; btn.textContent = ok ? "✅ COPIED" : "❌ COPY FAILED"; setTimeout(() => { btn.textContent = t; }, 1500); } };
  try { navigator.clipboard.writeText(txt).then(() => done(true), () => done(false)); } catch (_e) { done(false); }
}
function tnV2ClearErrors() { g_issues.length = 0; try { setEngineAlert(false); } catch (_e) {} try { renderEngineErrorPage(); } catch (_e) {} try { closeEngineErrorPage(); } catch (_e) {} }

if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  setTimeout(() => { tnV2ClosingSweep().catch(() => {}); }, 30000);
  setInterval(() => { tnV2ClosingSweep().catch(() => {}); }, 5 * 60000);
}


/* ================= [TN-V2-BACKEND] worker-backed extras ================= */
/* Elo from the worker's stored finals: shown as a cross-check only. It does not move the price until a
   backtest shows it helps (the ledger's forward test is where that evidence will come from). */
function tnV2EloText() {
  const E = AppState.elo; if (!E || !E.A || !E.B) return "";
  const [rA, nA] = E.A, [rB, nB] = E.B; if (nA < 10 || nB < 10) return `Elo cross-check: not enough stored matches yet (${nA} / ${nB}; needs 10 each).`;
  const p = TNEngine.eloExpected(rA, rB);
  return `Elo cross-check (stored finals, not used in the price): ${Math.round(rA)} v ${Math.round(rB)} → Player A wins ${tnV2Pct(p)} (${nA} / ${nB} matches).`;
}
function tnV2SyncText() {
  const x = window.__tnV2LedgerSync; if (!x) return "Worker sync: not run yet.";
  return "Worker sync " + fmtDT(x.at) + ": " + (x.err ? "error (" + tnV2Esc(x.err) + ")" : `${x.pushed} sent, ${x.results} results and ${x.pulled} new rows received`) + ".";
}
/* Settled-status text under a tracked pick: margins carry a sign, totals say what they count. */
function tnV2ActualText(p) {
  const a = Number(p.actual), k = p.marketKey; if (!Number.isFinite(a)) return "";
  if (k === "ts") return a + " sets";
  if (k === "mw" || k === "sh") return (a > 0 ? "+" : "") + a + " sets (A)";
  if (k === "gh" || k === "fh" || k === "fw") return (a > 0 ? "+" : "") + a + " games (A)";
  return a + " games";
}
/* Tracked Picks: All / My picks / Auto (whole-slate run) */
function tnV2SrcFilterHtml(all) {
  const src = window.__tnTrkSrc || "all", nAuto = all.filter((p) => p.auto).length;
  const b = (k, t) => `<button type="button" data-tn-src="${k}" class="${src === k ? "on" : ""}">${t}</button>`;
  return `<span class="tn-src-filter">${b("all", "ALL")}${b("my", "MY PICKS")}${b("auto", "AUTO" + (nAuto ? " " + nAuto : ""))}</span>`;
}
if (typeof document !== "undefined") document.addEventListener("click", (e) => { const t = e.target && e.target.closest && e.target.closest("[data-tn-src]"); if (!t) return; window.__tnTrkSrc = t.getAttribute("data-tn-src"); try { renderTracker(); } catch (_e) {} });

/* Prediction ledger sync: rows go to the worker (which settles them 24/7 from stored finals); settled
   results and rows recorded on other devices or by the whole-slate run come back. */
let g_tnV2LedgerSyncBusy = false;
async function tnV2LedgerSync() {
  if (TN_TEST_MODE || g_tnV2LedgerSyncBusy) return { skipped: true }; g_tnV2LedgerSyncBusy = true;
  const out = { pushed: 0, pulled: 0, results: 0, err: "" };
  try {
    const L = tnV2LedgerLoad(); const todo = L.filter((x) => !x.synced).slice(0, 200);
    if (todo.length) {
      const r = await fetch(TN_V2.cbUrl + "/tn/ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: todo }) });
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok) { const ids = new Set(todo.map((x) => x.eventId)); const L2 = tnV2LedgerLoad(); L2.forEach((x) => { if (ids.has(x.eventId)) x.synced = true; }); tnV2LedgerSave(L2); out.pushed = todo.length; }
      else out.err = "push: " + (j && (j.error || j.message) || "HTTP " + r.status);
    }
    const r2 = await fetch(TN_V2.cbUrl + "/tn/ledger?since=" + (Date.now() - 45 * 864e5), { cache: "no-store" }); const j2 = await r2.json().catch(() => null);
    if (j2 && j2.ok && Array.isArray(j2.rows)) {
      const L3 = tnV2LedgerLoad(); const byId = new Map(L3.map((x) => [x.eventId, x])); let changed = false;
      j2.rows.forEach((w) => { if (!w || !w.eventId) return; const mine = byId.get(w.eventId);
        if (!mine) { L3.push(Object.assign({}, w, { synced: true })); out.pulled++; changed = true; }
        else if (!mine.result && w.result) { mine.result = w.result; out.results++; changed = true; } });
      if (changed) { L3.sort((a, b) => a.start - b.start); tnV2LedgerSave(L3); }
    } else if (!out.err) out.err = "pull: " + (j2 && (j2.error || j2.message) || "HTTP " + r2.status);
  } catch (e) { out.err = String(e && e.message || e); }
  finally { g_tnV2LedgerSyncBusy = false; }
  window.__tnV2LedgerSync = Object.assign({ at: Date.now() }, out);
  return out;
}

/* PIN gate. Only active when the worker has a TN_ENGINE_PIN secret: the token then rides on every write
   (picks, ledger) as X-TN-Lock. The page itself is public on GitHub Pages, so the gate protects the shared
   data on the worker, not the code. */
const TN_LOCK_KEY = "TN_LOCK_TOKEN";
function tnV2LockToken() { try { return localStorage.getItem(TN_LOCK_KEY) || ""; } catch (_e) { return ""; } }
if (typeof window !== "undefined" && typeof window.fetch === "function" && !window.__tnLockFetch) {
  window.__tnLockFetch = true; const base = window.fetch.bind(window);
  window.fetch = (input, init) => {
    try { const url = typeof input === "string" ? input : input && input.url; const m = String(init && init.method || (input && input.method) || "GET").toUpperCase();
      const tok = tnV2LockToken();
      if (tok && typeof input === "string" && m === "POST" && String(url || "").indexOf(TN_V2.cbUrl) === 0) { const h = new Headers(init && init.headers || {}); h.set("X-TN-Lock", tok); init = Object.assign({}, init, { headers: h }); } } catch (_e) {}
    return base(input, init);
  };
}
async function tnV2LockCheck() {
  if (TN_TEST_MODE) return;
  let j = null; try { const r = await fetch(TN_V2.cbUrl + "/lock/v1/check" + (tnV2LockToken() ? "?token=" + encodeURIComponent(tnV2LockToken()) : ""), { cache: "no-store" }); j = await r.json(); } catch (_e) { return; /* worker unreachable: never lock the user out of the page */ }
  if (!j || !j.locked || j.valid) return;
  if (document.getElementById("tnLockGate")) return;
  const g = document.createElement("div"); g.id = "tnLockGate";
  g.innerHTML = '<div class="box"><div style="font-weight:900;font-size:16px">🔒 TENNIS ENGINE</div><div style="font-size:12px;opacity:.75;margin-top:6px">Enter your PIN to sync picks and the ledger.</div><input id="tnLockPin" type="password" inputmode="numeric" autocomplete="off"><button id="tnLockGo" type="button">UNLOCK</button><div id="tnLockMsg" style="font-size:11px;margin-top:8px;color:#ff8a80"></div></div>';
  document.body.appendChild(g);
  const go = async () => { const pin = document.getElementById("tnLockPin").value.trim(); const msg = document.getElementById("tnLockMsg"); if (!pin) return; msg.textContent = "Checking…";
    try { const r = await fetch(TN_V2.cbUrl + "/lock/v1/check?pin=" + encodeURIComponent(pin), { cache: "no-store" }); const k = await r.json(); if (k && k.token) { localStorage.setItem(TN_LOCK_KEY, k.token); g.remove(); } else msg.textContent = "Wrong PIN."; } catch (e) { msg.textContent = "Could not reach the worker: " + (e && e.message || e); } };
  document.getElementById("tnLockGo").addEventListener("click", go); document.getElementById("tnLockPin").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

if (typeof window !== "undefined" && typeof setTimeout === "function" && !(typeof TN_TEST_MODE !== "undefined" && TN_TEST_MODE)) {
  setTimeout(() => { tnV2LockCheck().catch(() => {}); }, 500);
  setTimeout(() => { tnV2LedgerSync().catch(() => {}); }, 25000);
  setInterval(() => { tnV2LedgerSync().catch(() => {}); }, 10 * 60000);
  /* home-screen app: the service worker only caches the page shell; worker API calls always go to the network */
  if ("serviceWorker" in navigator && /^https:/.test(location.protocol)) { try { navigator.serviceWorker.register("sw.js").catch(() => {}); } catch (_e) {} }
}
