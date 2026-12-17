/* TN-APP-V2 — wires TNEngine into the existing app (fixtures, history, tracker stay as they were).
   Replaces: computeModel, evaluate, the 7/10 + H2H veto, the basketball UNDER surcharge / mismatch
   multiplier, the fixed 0.6 probability shrink, the 1.87 default price, the tier-X league block and
   SportyBet line fetching. Copied into index.html by tools/build.js. */
const TN_V2 = Object.freeze({
  build: "tn-engine-v2.0.0-20261217",
  cbUrl: "https://thebetceo-tennis.ridwantunde636.workers.dev",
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
  if (/^(atp|challenger|utr men|simulated reality|davis cup|itf men)$/i.test(cat)) return "men";
  return "";
}
function tnV2Pool(gender) {
  let n = 0, t = 0, p = 0, m = 0;
  Object.entries(TN_DATA.cats || {}).forEach(([k, c]) => { if (!c || !(c.n > 0) || /simulated/i.test(k) || (gender && tnV2CatGender(k) !== gender)) return; n += c.n; t += c.n * c.avgTotal; p += c.n * c.p3; m += c.n * (Number(c.mtb) || 0); });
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
    if (inp.meta && inp.meta.suspended) { row.reason = "Cloudbet lists this line as suspended: no live price."; return row; }
    const verdict = [];
    if (best.diff < TN_V2.minEdge) verdict.push(`edge ${(best.diff * 100).toFixed(1)} pts is below ${(TN_V2.minEdge * 100).toFixed(0)} pts`);
    if (best.ev < TN_V2.minEV) verdict.push(`EV ${(best.ev * 100).toFixed(1)}% is below ${(TN_V2.minEV * 100).toFixed(0)}%`);
    if (conf.level === "Very low" || conf.level === "Low") verdict.push(`${conf.level.toLowerCase()} confidence`);
    if (inp.meta && inp.meta.verified === false) verdict.push("Cloudbet market mapping not yet verified");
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
    `Forward-test windows (P side 1): ` + TN_V2.windows.map((w) => { const x = (m.byWindow[w].probs.find((q) => q.k === p.marketKey) || {}); return `last ${w}: ${x.s1 === null || x.s1 === undefined ? "–" : tnV2Pct(x.s1)}`; }).join(", ") + "."];
  lines.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  const b = document.createElement("div"); b.className = "why-pick-body"; b.appendChild(ul); d.appendChild(b); return d;
}

/* ---------------- Cloudbet lines (replaces SportyBet line fetching) ---------------- */
async function tnV2FetchLines() {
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
  el.textContent = m ? m.source + (m.at ? " · " + fmtT(m.at) : "") + (m.suspended ? " · suspended" : "") + (m.verified === false && m.source.indexOf("Cloudbet") === 0 ? " · mapping unverified" : "") : "";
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
