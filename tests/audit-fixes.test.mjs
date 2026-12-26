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
import { writeRows, purgeRows, readRange } from "../worker/shards.js";
import { backendRoute } from "../worker/backend.js";
import { putJson } from "../worker/store.js";
import { nameKey, shardOf } from "../worker/results.js";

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
ok("the worker's Elo rebuild passes the slam flag too", /slam: \/\\b\(australian open\|french open\|roland garros\|us open\|wimbledon\)\\b\/i\.test/.test(src("worker/backend.js")));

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
  const pick = (sig) => ({ signature: sig, eventId: "sr:match:4601", eventDate: Date.now() + 2 * 3600e3, marketKey: "tg", side: "OVER", line: 20.5, createdAt: Date.now() });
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

/* audit of the 19 Dec commits: the old sw.js keeps other engines' caches; /app-mirror/ refuses a malformed escape;
   a league paused on this pass shows 0 plays since the pause */
{
  const vm = await import("node:vm"), deleted = [], handlers = {};
  const ctx = { self: { addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} } },
    caches: { keys: async () => ["tn-shell-v2", "tn-shell-v3", "tn-app-v2", "bb-app-v2", "tt-shell-v1"], delete: async (k) => { deleted.push(k); return true; }, open: async () => ({ addAll: async () => {} }) } };
  vm.runInNewContext(src("sw.js"), ctx); let done = null; handlers.activate({ waitUntil: (p) => { done = p; } }); await done;
  ok("the old sw.js deletes only its own old shell caches: " + deleted.join(","), JSON.stringify(deleted) === JSON.stringify(["tn-shell-v2", "tn-shell-v3"]));
  /* LOCKED NOTE #246 (LOCKED #246) */ ok("the old sw.js answers no request and saves nothing", Object.keys(handlers).sort().join() === "activate,install");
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


/* Cross-engine fixes from the basketball audit, issues 2-6, 9, 10, 26, 35, 42, 47 (made-up data only) */
{
  const req2 = createRequire(import.meta.url), vm = await import("node:vm");
  const TV = req2("../shared/table-view.js"), MO = req2("../shared/match-open.js"), DQ = req2("../shared/data-quality.js"), FM = req2("../shared/tn-formula.js");
  ok("why box names an unavailable form check (2)", TV.why({ grade: "A", chance: .7, h2h: "NONE", form: { status: "UNAVAILABLE", text: "Player A 3/3" }, required: "x" }).join(" ").includes("not enough games"));
  ok("match link of a missing match is plain text (3)", MO.link(null) === "? vs ?" && MO.link(null, "A vs B") === "A vs B");
  ok("data-quality tier refuses inherited names (4)", DQ.make("constructor", 1) === null && DQ.html({ dq: ["constructor", 1] }) === "" && DQ.make("full", 1)[0] === "full");
  ok("serve/hold rows refuse impossible counts (42)", FM.serveSide([{ home: true, m: { id: "sr:match:1" } }], { rows: { 1: { h: [30, 20, 5, 10] } } }) === null
    && FM.holdSide([{ home: true, m: { id: "sr:match:1" } }], { rows: { 1: { h: [...Array(10).fill(0), -2, 5], a: [...Array(10).fill(0), 3, 5] } } }) === null
    && FM.serveSide([{ home: true, m: { id: "sr:match:1" } }], { rows: { 1: { h: [12, 20, 5, 10] } } }).serveWon === 12);
  const grab = (name) => { const i = page.indexOf("function " + name); let d = 0; for (let k = page.indexOf("{", i); k < page.length; k++) { if (page[k] === "{") d++; if (page[k] === "}" && --d === 0) return page.slice(i, k + 1); } };
  const cx = { TableView: TV, _pct: (w, l) => w + l ? w / (w + l) * 100 : NaN, isFiniteVal: (v) => typeof v === "number" ? Number.isFinite(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)),
    gradeActual: (p, a) => Math.abs(a - p.line) < 1e-9 ? "push" : (a > p.line) === (p.side === "OVER") ? "win" : "loss" };
  vm.createContext(cx); vm.runInContext(grab("_rec") + ";" + grab("tnValidateManualSettlement") + ";this._rec=_rec;this.val=tnValidateManualSettlement", cx);
  const rec = cx._rec([{ resultStatus: "push", actualScore: "VOID" }]);
  ok("a void push is not a settled push (35)", rec.pushes === 0 && rec.settled === 0);
  ok("manual settlement needs the stored line, lineAtPick first (47)", !cx.val({ marketKey: "tg", side: "OVER", bo: 3 }, "loss", 22).ok
    && !cx.val({ marketKey: "tg", side: "OVER", bo: 3, lineAtPick: 21.5 }, "loss", 22).ok && cx.val({ marketKey: "tg", side: "OVER", bo: 3, line: 21.5 }, "win", 22).ok);
  /* phone-room on a fake phone: quota, a fake large storage, fake timers */
  const phone = ({ idbRows = {}, note = null, quota = 1e9, failTx = false, holdTx = false } = {}) => {
    class Storage { constructor() { this.m = new Map(); } get length() { return this.m.size; } key(i) { return [...this.m.keys()][i] ?? null; }
      getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
      setItem(k, v) { k = String(k); v = String(v); let n = k.length + v.length; for (const [a, b] of this.m) if (a !== k) n += a.length + b.length; if (n > quota) throw new Error("quota"); this.m.set(k, v); }
      removeItem(k) { this.m.delete(String(k)); } clear() { this.m.clear(); } }
    const ls = new Storage(), ss = new Storage(), idb = new Map(Object.entries(idbRows)), timers = []; let release = null;
    if (note !== null) ls.m.set("TN_PHONE_ROOM_V1", note);
    const db = { createObjectStore() {}, close() {}, transaction() { const t = { error: new Error("idb fail"), objectStore: () => ({
        openCursor() { const c = {}; queueMicrotask(() => { for (const [k, v] of idb) { c.result = { key: k, value: v, continue() {} }; c.onsuccess && c.onsuccess(); } c.result = null; c.onsuccess && c.onsuccess(); queueMicrotask(() => t.oncomplete && t.oncomplete()); }); return c; },
        put(v, k) { (t._put = t._put || []).push(() => idb.set(k, v)); }, delete(k) { (t._put = t._put || []).push(() => idb.delete(k)); } }) };
      queueMicrotask(() => { const done = () => { if (failTx) t.onerror && t.onerror(); else { (t._put || []).forEach((f) => f()); t.oncomplete && t.oncomplete(); } }; if (holdTx) release = done; else done(); }); return t; } };
    const sb = { console, Storage, Promise, Object, Array, JSON, Math, Date, String, Number, Error, queueMicrotask,
      setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => {}, document: { cookie: "", addEventListener() {} }, window: null };
    sb.window = { localStorage: ls, sessionStorage: ss, PHONE_ROOM_CFG: { name: "TN" }, location: { pathname: "/", reload() {} }, stop() {}, addEventListener() {},
      indexedDB: { open() { const rq = { result: db }; queueMicrotask(() => { rq.onupgradeneeded && rq.onupgradeneeded(); rq.onsuccess && rq.onsuccess(); }); return rq; } } };
    vm.createContext(sb); vm.runInContext(src("shared/phone-room.js"), sb);
    return { ls, idb, timers, pr: sb.window.phoneRoom, release: () => release && release() };
  };
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  { const p = phone({ idbRows: { TN_LOCK_TOKEN_V3: "tok", OLDKEY: "gone" }, note: '{"k":{},"d":{},"r":0}' + " ".repeat(1478) }); await p.pr.ready; await tick();
    p.timers.splice(0).forEach((t) => t.f()); await tick();
    ok("deleted large-storage copies do not come back, the unlock key least of all (6, 10)", p.ls.getItem("TN_LOCK_TOKEN_V3") === null && p.ls.getItem("OLDKEY") === null && p.idb.size === 0); }
  { const p = phone({ quota: 2000, holdTx: true }); await p.pr.ready; await tick(); p.ls.setItem("BIGKEY", "x".repeat(3000));
    const f1 = p.pr.flush(); await tick(); let second = "pending"; p.pr.flush().then((v) => second = v); await tick();
    ok("a second flush waits for the first (9)", second === "pending"); p.release(); const firstOk = await f1; await tick(); ok("both flushes then say saved (9)", firstOk === true && second === true); }
  { const p = phone({ quota: 2000, failTx: true }); await p.pr.ready; await tick(); p.ls.setItem("BIGKEY", "x".repeat(3000));
    let retries = 0; for (let i = 0; i < 8; i++) { await p.pr.flush(); await tick(); retries += p.timers.splice(0).filter((t) => t.ms >= 2000).length; }
    ok("a failed large-storage write keeps being retried (5)", retries >= 8); }
  { const store = new Map([["TN_LOCK_TOKEN_V3", JSON.stringify({ token: "madeup", exp: Date.now() + 3600e3 })]]);
    const sb = { console, JSON, Math, Date, String, Number, Promise, Object, TypeError, Error, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1,
      document: { addEventListener() {}, getElementById: () => null, body: null, head: null, createElement: () => ({ style: {}, querySelector: () => null }) },
      localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: () => { throw new Error("remove failed"); } }, window: null };
    sb.window = { ENGINE_LOCK_CFG: { base: "https://example.invalid", key: "TN_LOCK_TOKEN_V3", title: "T" }, addEventListener() {},
      fetch: async () => ({ status: 200, ok: true, json: async () => ({ ok: true, configured: true, valid: true }) }) };
    vm.createContext(sb); vm.runInContext(src("tools/engine-lock.client.js"), sb);
    sb.window.__engineLock.show("expired"); await tick();
    ok("a failed token delete does not bring the stale token back (26)", sb.window.__engineLock.token() === ""); }
  { let written = null;
    const cx2 = { console, TN_TEST_MODE: false, TRACKER_KEY: "TN_TRACKER_V1", TN_TRACKER_BAK_KEY: "B", TN_TRACKER_CORRUPT_KEY: "C",
      g_tracker: { picks: [{ signature: "old", resultStatus: "pending" }] }, g_tnPersist: {}, window: {},
      leanFix() {}, trackerDebug() {}, tnStampRevs() {}, tnTombReload() {}, tnParseSnap: (v) => { try { const j = JSON.parse(v || "null"); return j && j.picks; } catch { return null; } },
      tnMergeInto: () => ({ added: 0, replaced: 0 }), engineDebug() {}, tnPruneOldPicks() {}, tnSyncFp() {}, tnIdbSave() {}, tnPaintBadge() {}, tnScheduleRetry() {}, setEngineAlert() {},
      localStorage: { getItem(k) { if (k === "TN_TRACKER_V1") throw new Error("read failed"); return written; }, setItem(k, v) { written = v; }, removeItem() {} } };
    vm.createContext(cx2); vm.runInContext(grab("trackerSave") + ";trackerSave()", cx2);
    ok("a tracker copy that could not be read is not overwritten (34)", written === null); }
  { const now2 = Date.now(), m = P.mergePool([{ id: "1", t: now2, hid: "sr:competitor:5", ground: "Clay", cat: "ATP" }], [{ id: "1", t: now2, hid: null, ground: "", cat: "" }], now2)[0];
    ok("a duplicate pool row keeps the fields the later copy lacks (50)", m.hid === "sr:competitor:5" && m.ground === "Clay" && m.cat === "ATP"); }
}

console.log(`audit-fix tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
