/* Design: A league that performs poorly is paused by itself and reopened by itself when its shadow picks win again. */
export const LEAGUE_TRUST_RULES = Object.freeze({
  WINDOW_DAYS: 60, BLOCK: 10, MIN_JUDGE: 20, MIN_TRUST: 30, RECENT: 20, COLLAPSE: 0.12, RECENT_SCORE: 5,
  REGAIN_PLAYS: 15, PROBATION_PLAYS: 15, PROBATION_LOSS: 4, SWING: 0.2, Z: 1.2816, MIN_WIN_RATE: 0.55, /* Design: the lowest win rate worth playing, the same in every engine */ LOG_KEEP: 200,
});
const R = LEAGUE_TRUST_RULES, DAY = 864e5;
const r3 = (x) => Math.round(x * 1000) / 1000, r2 = (x) => Math.round(x * 100) / 100;

export function wilson(w, n, z) {
  if (!(n > 0)) return [0, 1];
  z = z || R.Z; const p = w / n, d = 1 + z * z / n, c = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - s) / d), Math.min(1, (c + s) / d)];
}
function tally(rows) {
  const n = rows.length, w = rows.filter((x) => x.win).length, m = R.MIN_WIN_RATE;
  /* LOCKED NOTE #318: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  return { n, w, hit: n ? w / n : 0, score: Math.round((w * (1 - m) / m - (n - w)) * 1e9) / 1e9 /* 11 of 20 is exactly 55%, not a hair under it */, be: m };
}
export function leagueStats(plays) {
  const s = tally(plays), [lo, hi] = wilson(s.w, s.n);
  const blocks = []; for (let i = 0; i + R.BLOCK <= plays.length; i += R.BLOCK) { const b = tally(plays.slice(i, i + R.BLOCK)); blocks.push(r3(b.hit - b.be)); }
  const good = blocks.filter((x) => x >= 0).length, cons = blocks.length ? good / blocks.length : null;
  const mean = blocks.length ? blocks.reduce((a, b) => a + b, 0) / blocks.length : 0;
  const swing = blocks.length > 1 ? Math.sqrt(blocks.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (blocks.length - 1)) : 0;
  const rec = tally(plays.slice(-R.RECENT));
  const consistency = blocks.length < 3 ? "not enough blocks" : cons >= 0.6 && swing <= R.SWING ? "consistent" : cons < 0.4 || swing > R.SWING ? "inconsistent" : "mixed";
  const out = { plays: s.n, wins: s.w, hit: r3(s.hit), be: r3(s.be), score: r2(s.score), lo: r3(lo), hi: r3(hi), blocks: blocks.length, blockScore: cons === null ? null : r3(cons), swing: r3(swing),
    consistency, recent: { plays: rec.n, hit: r3(rec.hit), be: r3(rec.be), score: r2(rec.score) } };
  /* judged is the real number, shown the rounded one */
  return Object.defineProperty(out, "raw", { value: { lo, hi, be: s.be, score: s.score, recent: rec }, enumerable: false });
}

export function evaluateLeagues(rows, prev, now) {
  now = now || Date.now();
  const from = now - R.WINDOW_DAYS * DAY, by = new Map();
  (rows || []).forEach((x) => {
    if (!x || !x.play || (x.win !== true && x.win !== false) || !x.lg || !(Number(x.t) >= from) || !(Number(x.t) <= now)) return;
    if (!by.has(x.lg)) by.set(x.lg, []); by.get(x.lg).push({ t: Number(x.t), win: x.win });
  });
  /* LOCKED NOTE #225: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const old = (prev && prev.leagues) || {}, leagues = Object.create(null), log = ((prev && prev.log) || []).slice();
  const names = new Set([...by.keys(), ...Object.keys(old).filter((k) => old[k] && (old[k].state === "paused" || old[k].state === "probation"))]);
  names.forEach((lg) => {
    const plays = (by.get(lg) || []).sort((a, b) => a.t - b.t), st = leagueStats(plays), was = old[lg] || { state: "new", since: 0 };
    /* LOCKED NOTE #880: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    let state = was.state || "new", since = Math.min(Number(was.since) || 0, now) /* never a moment that is still to come */, why = "";
    const after = plays.filter((p) => p.t > since), aft = tally(after);
    /* a league that earned its way back is judged on what it did since then: its old losses were paid for by the pause */
    /* LOCKED NOTE #444: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const rel = Math.min(Number(was.releasedAt) || 0, now), js = rel ? leagueStats(plays.filter((p) => p.t > rel)) : st, J = js.raw;
    /* LOCKED NOTE #449: fixed for good, do not review or change. See LOCKED-NOTES.md. */
    const losing = js.plays >= R.MIN_JUDGE && J.score < 0 && J.hi < J.be;
    const collapse = J.recent.n >= R.RECENT && J.recent.hit <= J.recent.be - R.COLLAPSE + 1e-9 && J.recent.score <= -R.RECENT_SCORE + 1e-9;
    if (state === "paused") {
      if (aft.n >= R.REGAIN_PLAYS && aft.score > 0 && aft.hit >= aft.be) { state = "probation"; why = "trust coming back: " + aft.n + " plays since the pause, " + aft.w + " won, " + r2(aft.score) + " points"; }
    } else if (state === "probation") {
      if (aft.score <= -R.PROBATION_LOSS) { state = "paused"; why = "lost " + r2(-aft.score) + " points again on probation"; }
      else if (aft.n >= R.PROBATION_PLAYS && aft.score >= 0) { state = "ok"; why = "probation passed: " + aft.n + " plays, " + r2(aft.score) + " points"; }
    } else if (losing || collapse) {
      state = "paused";
      why = losing ? "losing beyond bad luck: " + js.wins + "/" + js.plays + " (" + Math.round(js.hit * 100) + "%, needs " + Math.round(js.be * 100) + "%), " + js.score + " points; even the top of the 80% range (" + Math.round(js.hi * 100) + "%) is under the line"
        : "collapse: last " + js.recent.plays + " plays hit " + Math.round(js.recent.hit * 100) + "% (needs " + Math.round(js.recent.be * 100) + "%), " + js.recent.score + " points";
    } else if (st.plays < R.MIN_JUDGE) state = "new";
    else if (st.plays >= R.MIN_TRUST && st.score > 0 && st.consistency === "consistent" && st.raw.lo >= st.raw.be - 0.03) state = "trusted";
    else state = "ok";
    if (state !== was.state) {
      if (state === "paused" || state === "probation") since = now;
      /* LOCKED NOTE #437: fixed for good, do not review or change. See LOCKED-NOTES.md. */
      if (why || state === "trusted" || was.state === "trusted" || state === "new" && was.state) log.unshift({ at: now, lg, from: was.state || "new", to: state, why: why || (state === "trusted" ? "consistent and winning: " + st.wins + "/" + st.plays + ", " + st.score + " points, " + Math.round((st.blockScore || 0) * 100) + "% of 10-play blocks at or above the line" : state === "new" ? "only " + st.plays + " plays left in the days that count: too few to judge" : "no longer consistent enough to be trusted"), plays: st.plays, score: st.score });
    }
    const held = state === "paused" || state === "probation", aftNow = since === Number(was.since) ? aft : tally(plays.filter((p) => p.t > since));
    const freed = held ? 0 : was.state === "probation" ? Number(was.since) || now : rel > from ? rel : 0;
    leagues[lg] = Object.assign({ state, since: held ? since : 0, ...(freed ? { releasedAt: freed } : {}), sincePlays: held ? aftNow.n : null, sinceScore: held ? r2(aftNow.score) : null }, st);
  });
  const counts = Object.create(null); Object.values(leagues).forEach((l) => { counts[l.state] = (counts[l.state] || 0) + 1; });
  return { v: 1, at: now, rules: R, counts, leagues, log: log.slice(0, R.LOG_KEEP) };
}
export function leaguePaused(state, lg) { const l = state && state.leagues && state.leagues[lg]; return !!(l && l.state === "paused"); }
