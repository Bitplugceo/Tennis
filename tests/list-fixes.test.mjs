/* Checks for the fixes made from the owner's list of 2,475 issues ("Audit issue N" in LOCKED-NOTES.md). Made-up data only, nothing is sent anywhere. */
/* LOCKED NOTE #251 (LOCKED #251): issue 168, two records of one Cloudbet game. */
/* LOCKED NOTE #250 (LOCKED #250): issue 1, no zoom on a tap. */
/* LOCKED NOTE #249 (LOCKED #249): issue 48, a live check that was put aside. */
/* LOCKED NOTE #248 (LOCKED #248): issue 13, the battery of Engine Health. */
/* LOCKED NOTE #247 (LOCKED #247): issue 12, the big table on a phone. */
import fs from "node:fs";
const file = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
const html = file("index.html");
let good = 0, bad = 0;
const ok = (what, cond) => { cond ? good++ : bad++; if (!cond) console.log("FAIL " + what); };
const same = (what, got, want) => { const a = JSON.stringify(got), b = JSON.stringify(want); ok(what + (a === b ? "" : " (got " + a + ", wanted " + b + ")"), a === b); };
/* the text of a function as it stands in the page (n: the how-manieth of that name) */
function text(name, n = 0) {
  const re = new RegExp("(?:async\\s+)?function\\s+" + name + "\\s*\\(", "g"); let m; for (let i = 0; i <= n; i++) m = re.exec(html);
  if (!m) throw new Error("no function " + name);
  for (let i = html.indexOf("}", m.index); i > 0; i = html.indexOf("}", i + 1)) { const t = html.slice(m.index, i + 1); try { new Function("return (" + t + "\n)"); return t; } catch (_e) { if (i - m.index > 90000) break; } }
  throw new Error("no end of function " + name);
}
/* the functions, with stand-ins for what they use */
function use(names, stand = {}) { return new Function(...Object.keys(stand), names.map((n) => text(n)).join("\n") + "\nreturn {" + names.join(",") + "};")(...Object.values(stand)); }
/* a page with boxes that are made when they are asked for */
function boxes(start = {}) { const m = new Map(); const el = (id) => { if (!m.has(id)) m.set(id, { id, value: start[id] ?? "", textContent: "", innerHTML: "", style: {}, dataset: {}, isConnected: true, classList: { add() {}, remove() {}, toggle() {} }, parentElement: { style: {} }, children: [], appendChild(c) { this.children.push(c); }, addEventListener() {}, remove() { m.delete(id); } }); return m.get(id); }; return { getElementById: el, createElement: () => ({ dataset: {}, style: {}, addEventListener() {} }), querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } }, all: m }; }
const has = (t, f = html) => f.includes(t);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* the battery is an inline element: without "block" its width is ignored; the big table is small on a phone */
{ const css = html;
  ok("the battery fill is a block", /\.engine-battery-fill \{\s*display: block;/.test(css));
  const at = css.indexOf(".tracker-analytics-table.tracker-gods-eye-table {"); ok("the phone size of the big table wins over the common one", at > 0 && /max-width: 560px/.test(css.slice(css.lastIndexOf("@media", at), at)) && /font-size: 8\.5px/.test(css.slice(at, at + 200))); }
ok("no zoom on a tap", /<meta[^>]*maximum-scale=1/.test(html));

/* the live matches: a check that was put aside by the raid writes nothing */
{ const gates = [], shown = []; const code = "let _liveClockPollTimer=null,_liveTickTimer=1,_liveClockPollPromise=null,_liveClockPollInFlight=false,_liveClockPollNo=0;const g_liveGameStatus=new Map(),TN_WORKER_URL='';const g_tracker={picks:[{eventId:'sr:match:1',resultStatus:'pending',eventDate:Date.now()-1000}]};function renderTracker(){shown.push([...g_liveGameStatus.values()].map((x)=>x.cur).join());} function stopLiveClockTicker(){} function startLiveClockTicker(){} function scheduleLiveClockPoll(){shown.push('plan');} function engineDebug(m,x){shown.push(x&&x.error);} function tnParseLive(e){return {cur:e.cur};} function tnSettleLiveDecided(){} function trackerSave(){} function fetchJson(){return new Promise((r)=>gates.push(r));}\n" + ["pollLiveGameClocks", "freshLiveGameClocks", "_pollLiveGameClocksImpl"].map((n) => text(n)).join("\n") + "\nreturn { a: pollLiveGameClocks, b: freshLiveGameClocks, busy: () => _liveClockPollInFlight };";
  const o = new Function("gates", "shown", code)(gates, shown), ans = (cur) => ({ bizCode: 10000, data: [{ events: [{ eventId: "sr:match:1", status: 1, cur }] }] });
  const one = o.a(); await wait(1); const two = o.b(); await wait(1); gates[0](ans("old")); await one; ok("the old check writes nothing and does not free the new one", !shown.length && o.busy() === true); gates[1](ans("new")); await two; ok("the new one is shown", shown.includes("new") && shown.filter((x) => x === "plan").length === 1 && !o.busy()); }

/* two records of one Cloudbet game */
{ const { joinCloudbet } = await import("../tools/lines-core.mjs"), T0 = Date.UTC(2026, 11, 20, 18), day = "2026-12-20", base = { t: T0, h: "Novak Djokovic", a: "Carlos Alcaraz", l: "X" };
  const go = (n1, n2) => { const days = new Map([[day, { 77: { ...base, cb: { n: n1, seen: 9e15, last: 9e15, first: 1, m: { 1: { o: [1, 5] } } } }, cb5: { ...base, cb: { n: n2, seen: 1, last: 1, first: 1, m: { 18: { o: [1, 6] } } } } }]]), st = { days, at: new Map([["77", day], ["cb5", day]]), alias: new Map(), changed: new Set() }; const r = joinCloudbet(st, { 5: "77" }); return [r.joined, Object.keys((days.get(day)[77].cb || {}).m).sort()]; };
  same("lines that only the smaller record has are kept", [go(5, 2), go(2, 5)], [[1, ["1", "18"]], [1, ["1", "18"]]]); }
console.log(good + " passed, " + bad + " failed"); process.exit(bad ? 1 : 0);
