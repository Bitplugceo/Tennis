/* Regression checks for the audit fixes on the worker, engine and pool tools (Issues 11, 12, 16, 23, 46, 47, 51, 54, 64,
   65, 70), and on the texts, docs and workflows (Issues 13, 19, 25, 33, 42, 49, 50, 52, 57, 59, 62, 66, 72, 73).
   No network: every input is built here or read from tests/fixtures.   node tests/audit-fixes.test.mjs */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { finalOf } from "../worker/results.js";
import * as S from "../worker/sb-lines.js";
import * as P from "../tools/pool-fit.mjs";
import * as BT from "../tools/backtest.mjs";
import { writeRows, purgeRows, readRange } from "../worker/shards.js";
import { backendRoute } from "../worker/backend.js";
import { putJson } from "../worker/store.js";
import { nameKey, shardOf } from "../worker/results.js";
import { spawnSync } from "node:child_process";
import os from "node:os";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = createRequire(import.meta.url)("../engine/tn-engine.js");
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log("FAIL: " + name); } };

/* Issue 64: one rule for a final score (normal sets 6-0..6-4, 7-5, 7-6; only the deciding set may be longer) */
const fin = (c) => { const s = c.split(" ").map((x) => x.split("-").map(Number)), sa = s.filter((x) => x[0] > x[1]).length; return finalOf({ st: "Ended", g: s, ss: sa + ":" + (s.length - sa) }); };
for (const c of ["6-4 4-6 8-6", "6-4 4-6 1-0", "6-4 4-6 10-8", "6-3 4-6 6-4", "6-4 4-6 6-4 4-6 13-12"]) ok("final accepted: " + c, !!fin(c));
for (const c of ["6-0 6-0 10-8", "6-4 10-8", "6-4 6-4 4-6 8-6", "6-4 4-6 15-9", "6-0 6-0 8-6"]) ok("final refused: " + c, fin(c) === null);
ok("a match tiebreak decider counts as one game", fin("6-4 4-6 10-8") && fin("6-4 4-6 10-8").total === 21);

/* Issue 65: a quarter line is refused by the SportyBet parser; half and whole lines still map */
const mk = (spec) => { const L = spec.split("=")[1]; return { id: "189", specifier: spec, status: 0, outcomes: [{ id: "12", desc: "Over " + L, odds: "1.90", isActive: 1 }, { id: "13", desc: "Under " + L, odds: "1.90", isActive: 1 }] }; };
ok("quarter line total=22.25 is refused with a named issue", /quarter line/.test(String((S.mapMarket(mk("total=22.25")) || {}).issue)));
ok("total=22.5 still maps", (S.mapMarket(mk("total=22.5")) || {}).line === 22.5);
ok("total=22 still maps", (S.mapMarket(mk("total=22")) || {}).line === 22);

/* Issue 70: one outcome without a label gives an issue for that market only; the snapshot is still built */
const body = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "sb-list-186-187-189.json"), "utf8"));
const base = S.mergeSnapshotPage(null, body, 1, Date.now(), 100);
const b2 = JSON.parse(JSON.stringify(body)); let done = false;
for (const t of (Array.isArray(b2.data) ? b2.data : b2.data.tournaments)) for (const e of t.events || []) for (const m of e.markets || []) if (!done && String(m.id) === "189") { const o = (m.outcomes || []).find((x) => String(x.id) === "12"); if (o) { delete o.desc; done = true; } }
let snap = null, err = null; try { snap = S.mergeSnapshotPage(null, b2, 1, Date.now(), 100); } catch (e) { err = e; }
ok("an unlabelled outcome does not stop the snapshot", done && !err && snap && snap.n === base.n && snap.issues.length === base.issues.length + 1);

/* Issue 12: createEloPool uses the K settings it is given */
const m = { t: 1, a: "x", b: "y", winner: "a", surface: null, level: "main", slam: false, retired: false, walkover: false };
const step = (cfg) => { const pool = E.createEloPool(cfg); pool.update(Object.assign({}, m)); return pool.players.get("x").r - 1500; };
const d0 = step();
ok("Elo defaults unchanged (65.663195)", Math.abs(d0 - 65.663195) < 1e-6);
ok("Elo kNum is used", Math.abs(step({ kNum: 1000 }) - 4 * d0) < 1e-6);
ok("Elo kPow is used", Math.abs(step({ kPow: 0 }) - 125) < 1e-6);

/* Issue 54: ITF results never reach the pool ratings or Elo */
const D = 864e5, now = Date.UTC(2026, 11, 17);
const pr = (id, daysAgo, h, a, sets, itf) => ({ id: "sr:match:" + id, t: now - daysAgo * D, h, a, hid: 100 + id, aid: 200 + id, sets,
  lg: itf ? "ITF M15 Antalya" : "ATP Challenger Test, Country Men Singles", tourCat: itf ? "ITF" : "Challenger", gender: "men", ground: "Hardcourt outdoor" });
const tour = [], itf = []; let id = 10;
for (let k = 0; k < 6; k++) {
  tour.push(P.poolRowOf(pr(id++, 5 + k, "Strong, Sam", "Mid, Max", [[6, 2], [6, 3]])));
  tour.push(P.poolRowOf(pr(id++, 5 + k, "Mid, Max", "Weak, Will", [[6, 4], [7, 5]])));
  itf.push(P.poolRowOf(pr(id++, 5 + k, "Itfonly, Ivo", "Mid, Max", [[6, 0], [6, 0]], true)));
}
const A = P.fitPool(P.mergePool([], tour, now), now), B = P.fitPool(P.mergePool([], tour.concat(itf), now), now);
ok("ITF matches are not fitted", A.matches === B.matches);
ok("an ITF-only player gets no rating and no Elo", B.ratings["itfonly ivo"] === undefined && B.elo["itfonly ivo"] === undefined);
ok("tour ratings do not move when ITF rows are added", JSON.stringify(A.ratings["max mid"]) === JSON.stringify(B.ratings["max mid"]) && JSON.stringify(A.elo["max mid"]) === JSON.stringify(B.elo["max mid"]));

/* Issue 16: a Grand Slam match carries the Elo slam weight (1.1); a slam qualifying match does not */
const slamStep = (lg) => { const r = P.poolRowOf({ id: "sr:match:1601", t: now - 2 * D, h: "Slam, Sid", a: "Other, Oz", hid: 1, aid: 2, sets: [[6, 3], [6, 4]], lg, tourCat: "ATP", gender: "men", ground: "Grass" });
  const F = P.fitPool(P.mergePool([], [r], now), now), e = F.elo["sid slam"]; return (Array.isArray(e) ? e[0] : e && e.r) - 1500; };
const eN = slamStep("ATP Halle, Germany Men Singles"), eS = slamStep("Wimbledon, London, Great Britain Men Singles"), eQ = slamStep("Wimbledon, Qualification Men Singles");
ok("a Grand Slam win moves Elo by the slam weight 1.1 (Elo is stored to 0.1): " + [eN, eS, eQ].join(" "), eN > 0 && Math.abs(eS / eN - 1.1) < 0.01 && Math.abs(eQ - eN) < 1e-9);
const src = (f) => fs.readFileSync(path.join(here, "..", f), "utf8");
ok("the worker's Elo rebuild passes the slam flag too", /slam: \/\(australian open\|french open\|roland garros\|us open\|wimbledon\)\/i\.test/.test(src("worker/backend.js")));

/* Issues 11 and 23: the backtest's category centres use only matches before the held-out window, and a rated pair is scored on the rating gap */
const btRow = (i, t, g) => { const sa = g.filter((x) => x[0] > x[1]).length; return { id: "sr:match:11" + i, t, cat: "ATP", tn: "ATP Test", h: ["Aa, A", "Bb, B", "Cc, C", "Dd, D"][i % 4], a: ["Bb, B", "Cc, C", "Dd, D", "Aa, A"][i % 4], g, st: "Ended", ss: sa + ":" + (g.length - sa) }; };
const cutT = now - 30 * D, early = Array.from({ length: 48 }, (_x, i) => btRow(i, cutT - (60 - i) * 3600e3, i % 4 === 3 ? [[6, 3], [3, 6], [6, 4]] : [[6, 3], [6, 4]])), late = Array.from({ length: 30 }, (_x, i) => btRow(100 + i, cutT + (i + 1) * 3600e3, [[7, 6], [6, 7], [7, 6]]));
const c1 = BT.prepare(early, cutT), c2 = BT.prepare(early.concat(late), cutT);
ok("backtest: centres of the training matches do not change when held-out matches are added (Issue 11)", c1.length > 5 && JSON.stringify(c1.map((x) => x.C)) === JSON.stringify(c2.slice(0, c1.length).map((x) => x.C)));
const base1 = c1[c1.length - 1], lA = BT.losses([base1], BT.DEFAULTS)[0], lB = BT.losses([Object.assign({}, base1, { rg: 2.5 })], BT.DEFAULTS)[0];
ok("backtest: a case with a rating gap is scored on that gap (Issue 23)", Number.isFinite(lA) && Number.isFinite(lB) && Math.abs(lA - lB) > 1e-6);

/* a fake R2 bucket that honours onlyIf.etagMatches and takes 5 ms a call, so two requests overlap and update() retries */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fakeEnv = () => { let seq = 0; const store = new Map(); return { store, BRAIN_BUCKET: {
  async get(k) { await sleep(5); const o = store.get(k); return o ? { etag: o.etag, text: async () => o.body, json: async () => JSON.parse(o.body) } : null; },
  async put(k, body, opts) { await sleep(5); const cur = store.get(k), want = opts && opts.onlyIf && opts.onlyIf.etagMatches;
    if (cur && opts && opts.onlyIf && opts.onlyIf.etagDoesNotMatch === "*") return null; if (want !== undefined && want !== null && (!cur || cur.etag !== want)) return null; const o = { etag: "e" + (++seq), body: typeof body === "string" ? body : JSON.stringify(body) }; store.set(k, o); return o; },
  async list({ prefix }) { return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; },
  async delete() {} } }; };

/* Issue 46: a retried update() does not count a row twice */
{
  const env = fakeEnv(), t = Date.now() + 864e5, row = (sig, mk) => ({ sig, p: { signature: sig, eventId: "sr:match:46", eventDate: t, marketKey: mk } });
  const key = (r) => r.sig, time = (r) => r.p.eventDate;
  await writeRows(env, "picks46", [row("a|ts", "ts"), row("b|tg", "tg")], key, time, (_ex, r) => r);
  const [res] = await Promise.all([sleep(1).then(() => purgeRows(env, "picks46", (r) => (r.p.marketKey === "ts" ? null : r))), writeRows(env, "picks46", [row("c|gh", "gh")], key, time, (_ex, r) => r)]);
  const left = await readRange(env, "picks46", t - 864e5, t + 864e5, key, () => 0);
  ok("purgeRows reports each removed row once after a retry: " + JSON.stringify(res), res && res.removed === 1 && left.length === 2);
  const json = (b, st) => new Response(JSON.stringify(b), { status: st || 200, headers: { "content-type": "application/json" } });
  const pick = (sig) => ({ signature: sig, eventId: "sr:match:4601", eventDate: Date.now() + 2 * 3600e3, marketKey: "tg", side: "over", line: 20.5, createdAt: Date.now() });
  const post = async (sig) => { const u = new URL("https://worker.invalid/tn/picks"); const r = await backendRoute(new Request(u, { method: "POST", body: JSON.stringify({ picks: [pick(sig)] }) }), u, env, { waitUntil() {} }, json); return r.json(); };
  await post("seed|tg"); const [a, b] = await Promise.all([post("devA|tg"), sleep(1).then(() => post("devB|tg"))]);
  ok("two overlapping pick uploads each report one added row: " + JSON.stringify([a, b]), a.added === 1 && b.added === 1 && a.updated === 0 && b.updated === 0);
}

/* the very first write of a file too: two at once must both stay */
{ const { update, getJson } = await import("../worker/store.js"), env = fakeEnv(); await Promise.all(["a", "b", "c"].map((x) => update(env, "new.json", { n: [] }, (v) => { v.n.push(x); }))); const v = (await getJson(env, "new.json", null)).value; ok("three first writes at once: none is lost " + JSON.stringify(v), v.n.slice().sort().join("") === "abc"); }

/* Issue 47: one ratings answer never mixes the pool fit with the finals fit */
{
  const env = fakeEnv(), kA = nameKey("Pool, Pat"), kB = nameKey("Finals, Fay");
  await putJson(env, "pool-meta.json", { at: 1 }); await putJson(env, "ratings/" + shardOf(kA) + ".json", { r: { [kA]: [0.5, 12] } });
  await putJson(env, "derived.json", { at: 1, ratings: { [kB]: [0.2, 12] } });
  const json = (b, st) => new Response(JSON.stringify(b), { status: st || 200, headers: { "content-type": "application/json" } });
  const ask = async (names) => { const u = new URL("https://worker.invalid/tn/ratings?names=" + encodeURIComponent(names)); return (await backendRoute(new Request(u), u, env, { waitUntil() {} }, json)).json(); };
  const both = await ask("Pool, Pat|Finals, Fay"), fin = await ask("Finals, Fay");
  ok("a pool rating is never paired with a finals rating: " + JSON.stringify(both.rows), both.rows && both.rows["Pool, Pat"] && !both.rows["Finals, Fay"]);
  ok("with no pool rating the finals fit answers", fin.rows && fin.rows["Finals, Fay"] && fin.rows["Finals, Fay"][0] === 0.2);
}

/* Issue 51: a refused pool read stops the weekly backtest with an error and writes no report */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tn-bt-")), stub = path.join(dir, "stub.cjs"), out = path.join(dir, "report.md");
  fs.writeFileSync(stub, 'globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: "pin_required", locked: true }), { status: 401, headers: { "content-type": "application/json" } });\n');
  const env = Object.assign({}, process.env, { TN_WORKER_URL: "https://worker.invalid", BACKTEST_OUT: out }); delete env.GITHUB_STEP_SUMMARY; delete env.ENGINE_LOCK_TOKEN; delete env.BACKTEST_APPLY;
  const r = spawnSync(process.execPath, ["--require", stub, path.join(here, "..", "tools", "backtest.mjs")], { env, encoding: "utf8", timeout: 60000 });
  ok("backtest exits with an error on a refused pool read (exit " + r.status + ")", r.status !== 0 && /pool read failed/.test(r.stderr || "") && !fs.existsSync(out));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* audit of the 19 Dec commits: the old sw.js keeps other engines' caches; /app-mirror/ refuses a malformed escape;
   a league paused on this pass shows 0 plays since the pause */
{
  const vm = await import("node:vm"), deleted = [], handlers = {};
  const ctx = { self: { addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} } },
    caches: { keys: async () => ["tn-shell-v2", "tn-shell-v3", "tn-app-v2", "bb-app-v2", "tt-shell-v1"], delete: async (k) => { deleted.push(k); return true; }, open: async () => ({ addAll: async () => {} }) } };
  vm.runInNewContext(src("sw.js"), ctx); let done = null; handlers.activate({ waitUntil: (p) => { done = p; } }); await done;
  ok("the old sw.js deletes only its own old shell cache: " + deleted.join(","), JSON.stringify(deleted) === JSON.stringify(["tn-shell-v2"]));
  const TW = (await import("../worker/tennis-worker.js")).default;
  const r = await TW.fetch(new Request("https://worker.invalid/app-mirror/%E0%A4%A.html"), {}, { waitUntil() {} }).catch((e) => ({ status: "threw " + e.message }));
  ok("/app-mirror/ answers 400 to a malformed escape (got " + r.status + ")", r.status === 400);
  const LT = await import("../worker/league-trust.js"), t0 = Date.UTC(2026, 11, 10);
  const plays = Array.from({ length: 25 }, (_x, i) => ({ lg: "L", t: t0 + i * 6 * 3600e3, win: i % 3 === 0, play: true }));
  const st = LT.evaluateLeagues(plays, null, t0 + 8 * 864e5).leagues.L;
  ok("a league paused on this pass has 0 plays since the pause: " + JSON.stringify([st.state, st.sincePlays, st.sinceScore]), st.state === "paused" && st.sincePlays === 0 && st.sinceScore === 0);
}

/* texts, docs and workflows */
const page = src("index.html"), app = src("engine/tn-app-v2.js"), wf = (f) => src(".github/workflows/" + f);
ok("no text gives 10 engine markets (Issue 13)", ![page, app, src("engine/tn-engine.js")].some((x) => /all 10 markets|none of the 10 markets/.test(x)));
ok("the ledger help gives the settle timing and Sportradar finals (Issue 13)", /rechecked every 5 minutes/.test(app) && /stored Sportradar finals/.test(app));
const dep = wf("deploy-tennis-worker.yml");
ok("the post-deploy check fails on a bad /health (Issue 19)", /curl -fsS[^\n]*\/health/.test(dep) && /grep -q '"ok":true'[^\n]*exit 1/.test(dep));
ok("the retired v1 final gate is not stated as a rule (Issue 25)", !/Final gate: each required player needs at least 7\/10/.test(page) && /There is no 7\/10 form gate/.test(page));
ok("the 70/30 snapshot note says 31+ (Issue 33)", /Needs 31\+ settled picks/.test(page) && !/Needs 30\+ settled picks/.test(page));
ok("Auto Parlay has no dead spread-cap or age-limit code (Issue 42)", !/dropCap|dropStale|relaxHtml|function legOf\(x, stage\)/.test(page));
ok("deploys pin wrangler (Issue 49)", !/wrangler@latest/.test(dep) && !/npx --yes/.test(dep) && /npm ci/.test(dep) && /"wrangler": "\d+\.\d+\.\d+"/.test(src("worker/package.json")));
ok("the deploy runs every worker-side suite first (Issue 50)", ["usage", "engine", "pool", "lock", "audit-fixes"].every((t) => new RegExp("tests/" + t + "\\.test\\.").test(dep)));
ok("the reports give the hourly whole-slate run (Issue 52)", !/every 3 hours|every 3 h;/.test(src("docs/ENGINE-V2-REPORT.md") + src("docs/PARITY-AUDIT.md")));
ok("Auto Parlay calls no basketball-app helpers (Issue 57)", !/typeof (getLocalDateKey|bbFmt12Time|bbConditionalWinProbability|formatMarginPickForDisplay|normalizeLeagueKey|isAutoFetchLeague|getCurrentModelVersion|renderTrackedPicks) ===/.test(page));
ok("deploy, tests and usage workflows read-only (Issue 59)", ["deploy-tennis-worker.yml", "tests.yml", "cf-usage.yml"].every((f) => /\npermissions:\s*\n\s+contents: read/.test(wf(f))));
const bud = src("docs/CLOUDFLARE-BUDGET.md");
ok("the budget doc does not promise the guard can never push the day over (Issue 62)", !/can never be what pushes the day over/.test(bud));
ok("the budget doc's worst day uses the hourly run's own figure (Issue 66)", !/288 \+ 4,200/.test(bud));
ok("no empty relabel function (Issue 72)", !/function relabel\(/.test(page) && !/relabel\(\)/.test(page));
ok("no EV gate leftovers (NO-EV-V1): no minEV setting and no EV table", !/minEV|tnV2EvBucket/.test(app + page) && !/EV 2-4%\) is the floor/.test(page));
ok("no live code for the removed Total Sets and Winner & Total markets (Issue 73)", !/marketKey [!=]== "wt"|mk [!=]== "wt"|k [!=]== "wt"/.test(page + app));

console.log(`audit-fix tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
