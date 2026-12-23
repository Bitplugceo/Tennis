/* Design: Looks once whether the source still gives old days of tennis with everything the replay needs. Prints totals only, stores nothing. */
import { source } from "./season-store.mjs";
const days = process.argv.slice(2).length ? process.argv.slice(2) : ["2022-09-07", "2023-05-31", "2024-07-03", "2025-01-15", "2025-10-15", "2026-09-02"], src = source();
const add = (o, k) => { o[k] = (o[k] || 0) + 1; }, top = (o, n) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, n).map((x) => x.join(":")).join(" ");
for (const day of days) {
  const t0 = Date.now(), b0 = src.count.bytes, d = await src.ask("sport_matches/5/" + day + "/1"), n = { matches: 0, singles: 0, itf: 0, finished: 0, sets: 0, bo: 0, ground: 0, hour: 0 }, cats = {}, how = {}, keys = {}, tkeys = {}, grounds = {}, flags = {}; let ex = null;
  for (const c of (d && d.data && d.data.sport && d.data.sport.realcategories) || []) for (const t of c.tournaments || []) {
    Object.keys(t).forEach((k) => add(tkeys, k)); if (t.ground != null) add(grounds, "T " + JSON.stringify(t.ground).slice(0, 60));
    for (const m of t.matches || []) {
      n.matches++; add(cats, c.name); const names = [m.teams && m.teams.home && m.teams.home.name, m.teams && m.teams.away && m.teams.away.name].join(" "); if (/\//.test(names) || /doubles/i.test([c.name, t.name].join(" "))) continue; n.singles++; if (/^itf/i.test(c.name)) n.itf++;
      Object.keys(m).forEach((k) => add(keys, k)); add(how, (m.status && m.status._id) + "/" + (m.status && m.status.name)); if (m.ground != null) { n.ground++; add(grounds, JSON.stringify(m.ground).slice(0, 60)); }
      if (m.bestofsets) n.bo++; for (const k of ["walkover", "retired", "disqualified", "abandoned", "canceled", "cancelled", "postponed", "tobeannounced"]) if (m[k]) add(flags, k);
      if (m.result && m.result.home != null) n.finished++; if (m.periods && m.periods.p1 && m.periods.p1.home != null) n.sets++; if (m.time && m.time.uts % 86400) n.hour++; if (!ex && m.periods && m.periods.p2 && !/^itf/i.test(c.name)) ex = m;
    }
  }
  console.log(day + ": " + JSON.stringify(n) + ", " + (Date.now() - t0) + " ms, " + ((src.count.bytes - b0) / 1e6).toFixed(2) + " MB\n   categories " + top(cats, 14) + "\n   status " + top(how, 8) + "; marks " + top(flags, 8) + "\n   surfaces " + top(grounds, 8) + "\n   match fields " + Object.keys(keys).join(",") + "\n   tournament fields " + Object.keys(tkeys).join(","));
  if (ex) { const x = JSON.parse(JSON.stringify(ex)); console.log("   one match: " + JSON.stringify({ time: x.time, periods: x.periods, result: x.result, status: x.status, tb: x.tiebreaks || null, team: x.teams.home, comment: x.comment, round: x.roundname, bo: x.bestofsets, ground: x.ground, sets: x.numberofperiods }).slice(0, 1200)); }
}
console.log("asked " + src.count.asked + ", refused " + src.count.refused);
