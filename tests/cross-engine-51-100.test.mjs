/* Basketball audit issues 51-100 checked in tennis: the ones tennis had too (57, 90, 92, 98).
   Made-up data only, no network. Run: node tests/cross-engine-51-100.test.mjs */
import fs from "node:fs"; import vm from "node:vm"; import { createRequire } from "node:module";
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 400))); } };
const HERE = new URL("../", import.meta.url), text = (f) => fs.readFileSync(new URL(f, HERE), "utf8");

/* 57: a slower older fetchJson must not overwrite the fresher answer in the cache */
{
  const html = text("index.html");
  /* LOCKED NOTE #157: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const seg = html.slice(html.indexOf("const _cache = new Map();"), html.indexOf("/* END LOCKED INPUT */", html.indexOf("async function fetchJson")));
  let call = 0; const delays = [60, 5];
  const ctx = { console, AbortController, setTimeout, clearTimeout, window: {}, engineDebug() {}, g_fetchLog: [], AFDB: { log() {} },
    fetch: async () => { const n = ++call; await new Promise((r) => setTimeout(r, delays[n - 1])); return { ok: true, status: 200, text: async () => JSON.stringify({ v: n }) }; } };
  vm.createContext(ctx); vm.runInContext(seg + ";globalThis.__f = fetchJson; globalThis.__c = _cache;", ctx);
  const p1 = ctx.__f("https://x.test/a", "t", 60000);
  await new Promise((r) => setTimeout(r, 10));
  const p2 = ctx.__f("https://x.test/a", "t", 60000);
  ok("57 fresher answer wins the cache", (await p2).v === 2 && (await p1).v === 1 && ctx.__c.get("https://x.test/a").d.v === 2, ctx.__c.get("https://x.test/a"));
}

/* 90: a fixture with no player names is not listed */
{
  const { compactSbEvent, buildSnapshot } = await import("../worker/sb-lines.js");
  const ev = { eventId: "sr:match:9", status: 0, estimateStartTime: Date.now() + 9e7, homeTeamName: "", awayTeamName: "  ",
    sport: { category: { name: "ATP", tournament: { name: "ATP Doha Men Singles" } } },
    markets: [{ id: "189", specifier: "total=21.5", status: 0, outcomes: [{ id: "12", desc: "Over (21.5)", odds: 1.9, isActive: 1 }, { id: "13", desc: "Under (21.5)", odds: 1.9, isActive: 1 }] }] };
  /* LOCKED NOTE #159: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  ok("90 no-name event skipped", compactSbEvent(ev, null).skip === "no name" && buildSnapshot([{ data: { tournaments: [{ events: [ev] }] } }], {}).events.length === 0);
  const named = Object.assign({}, ev, { homeTeamName: "A", awayTeamName: "B" });
  ok("90 named event kept", !!compactSbEvent(named, null).ev);
}

/* 92: set scores do not shift when a middle set is missing or blank */
{
  const { srSets, srRowOf } = await import("../worker/sr.js");
  /* LOCKED NOTE #160: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  ok("92 missing p2 gives no sets, not shifted sets", JSON.stringify(srSets({ periods: { p1: { home: 6, away: 4 }, p3: { home: 6, away: 3 } } })) === "[]");
  ok("92 blank p2 gives no sets, not a 0-0 set", JSON.stringify(srSets({ periods: { p1: { home: 6, away: 4 }, p2: { home: "", away: "" }, p3: { home: 6, away: 3 } } })) === "[]");
  ok("92 whole sets kept in order", JSON.stringify(srSets({ periods: { p1: { home: 6, away: 4 }, p2: { home: 3, away: 6 }, p3: { home: 6, away: 3 } } })) === "[[6,4],[3,6],[6,3]]");
  ok("92 ended row with a missing set is not a final", srRowOf({ status: { _id: 100, name: "Ended" }, result: { home: 2, away: 0, winner: "home" }, teams: { home: { name: "A" }, away: { name: "B" } }, _dt: { uts: 1 }, periods: { p1: { home: 6, away: 4 }, p3: { home: 6, away: 3 } } }, "sr:match:1") === null);
  const { settleRetiredRow } = await import("../worker/results.js");
  const r = settleRetiredRow({ marketKey: "ft", side: "OVER", line: 9.5 }, { g: [[6, 4], ["x", "y"], [6, 3]] });
  ok("92 retired row with a broken middle set is void, not shifted", r && r.status === "void", r);
}

/* 98: the why box invents no 0.0 projection or 0.0 edge from empty fields, and a NO PLAY row shows no grade */
{
  const src = text("engine/tn-app-v2.js");
  const seg = src.slice(src.indexOf("function tnV2Explain"), src.indexOf("\n}\n", src.indexOf("function tnV2Explain")) + 3);
  const el = () => ({ children: [], style: {}, className: "", textContent: "", appendChild(c) { this.children.push(c); } });
  const ctx = { console, NaNv: Number.NaN, window: {}, AppState: { nameA: "A", nameB: "B", fixture: null }, TN_V2: { minEdge: 0.03 },
    isFiniteVal: (v) => typeof v === "number" ? Number.isFinite(v) : typeof v === "string" ? v.trim() !== "" && Number.isFinite(Number(v)) : false,
    document: { createElement: el }, TableView: createRequire(import.meta.url)("../shared/table-view.js") };
  vm.createContext(ctx); vm.runInContext(seg + ";globalThis.__x = tnV2Explain;", ctx);
  const facts = (p) => ctx.__x(p).children[1].children[0].children.map((li) => li.textContent).join(" | ");
  const empty = facts({ pick: "NO PLAY", grade: "C", reason: "NO PLAY — Edge too small.", marketKey: "tg", eval: { projection: "" }, edge: "", line: "", minEdge: "", pSide: "" });
  ok("98 empty fields invent nothing and NO PLAY shows no grade C", !/Projection|0\.0|Grade: C/.test(empty) && /Grade: NO PLAY/.test(empty) && /Required: win chance 53\.0%/.test(empty), empty);
  const real = facts({ pick: "OVER 21.5", grade: "B", reason: "", marketKey: "tg", eval: { projection: 23.4 }, edge: 1.9, line: 21.5, minEdge: 0.03, pSide: 0.6 });
  ok("98 real numbers still shown", /Projection 23\.4 vs line 21\.5 · edge \+1\.9 games/.test(real) && /Grade: B/.test(real), real);
}

/* 12: an older successful request must not clear a fresh 429 cooldown */
{
  const html = text("index.html");
  const seg = html.slice(html.indexOf("const _cache = new Map();"), html.indexOf("/* END LOCKED INPUT */", html.indexOf("async function fetchJson")));
  let call = 0;
  const ctx = { console, AbortController, setTimeout, clearTimeout, window: {}, engineDebug() {}, g_fetchLog: [], AFDB: { log() {} },
    fetch: async () => { const n = ++call;
      if (n === 1) { await new Promise((r) => setTimeout(r, 60)); return { ok: true, status: 200, text: async () => "{}" }; }
      if (n === 2) { await new Promise((r) => setTimeout(r, 5)); return { ok: false, status: 429, text: async () => "{}" }; }
      return { ok: true, status: 200, text: async () => "{}" }; } };
  vm.createContext(ctx); vm.runInContext(seg + ";globalThis.__f = fetchJson;", ctx);
  const pA = ctx.__f("https://x.workers.dev/a", "t", 0);
  await new Promise((r) => setTimeout(r, 10));
  await ctx.__f("https://x.workers.dev/b", "t", 0).catch(() => {});
  await pA;
  ok("12 older OK leaves the 429 cooldown standing", ctx.window.__tnRate429Until > Date.now(), ctx.window.__tnRate429Until - Date.now());
  ctx.window.__tnRate429Until = Date.now() - 1; /* cooldown expires */
  await ctx.__f("https://x.workers.dev/c", "t", 0);
  /* LOCKED NOTE #150: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  ok("12 fresh OK after the 429 clears the cooldown", ctx.window.__tnRate429Ms === 0 && ctx.window.__tnRate429Until === 0);
}

console.log("cross-engine 51-100: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
