/* The list page read next is the one whose last try is the longest ago: a page SportyBet refuses never keeps the others waiting. Run: node tests/next-page.test.mjs */
import { refreshSnapshot } from "../worker/sporty.js"; import { _resetLocalGate } from "../worker/gate.js";
let pass = 0, fail = 0; const ok = (m, c, x) => { if (c) pass++; else { fail++; console.log("FAIL:", m, x || ""); } };
const store = new Map(), env = { BRAIN_BUCKET: { get: async (k) => (store.has(k) ? { text: async () => store.get(k), json: async () => JSON.parse(store.get(k)), etag: "1", httpEtag: '"1"' } : null), put: async (k, v) => { store.set(k, String(v)); return { etag: "1" }; } } };
globalThis.__TN_GATE_GAP_MS = 0; let T = Date.now(); const realNow = Date.now; Date.now = () => (T += 1000);
const asked = []; let bad = 2;
globalThis.fetch = async (u) => { const p = Number(/pageNum=(\d+)/.exec(String(u))[1]); asked.push(p); if (p === bad) return new Response('{"bizCode":19411,"message":"rate limit exceeded"}', { status: 200 });
  const start = T + 864e5; return new Response(JSON.stringify({ bizCode: 10000, data: { totalNum: 250, tournaments: [{ id: "sr:tournament:9001", name: "ATP Test", categoryName: "ATP", events: Array.from({ length: p < 3 ? 100 : 50 }, (_, i) => ({ eventId: "sr:match:" + (p * 1000 + i), homeTeamName: "A" + i, awayTeamName: "B" + i, estimateStartTime: start, status: 0, sport: { category: { id: "sr:category:3", name: "ATP", tournament: { id: "sr:tournament:9001", name: "ATP Test" } } }, markets: [] })) }] } }), { status: 200 }); };
const meta = {}, results = [], pages = []; for (let i = 0; i < 7; i++) { _resetLocalGate(); results.push(await refreshSnapshot(env, meta, undefined, async (p) => { pages.push(p); if (i === 3) throw new Error("the recorder fails"); })); }
ok("page 2 is refused each time, pages 1 and 3 are still read in turn", asked.join() === "1,2,3,1,2,3,1", asked.join());
ok("the refused page is reported, the others are merged", results[1].ok === false && /gate_limited/.test(results[1].error) && results[2].ok && results[2].pages === 2 && results[6].pages === 2, JSON.stringify(results[2]).slice(0, 200));
ok("every page SportyBet answered with is handed to the line recorder as it came, and a recorder that fails stops nothing", pages.map((p) => p.page).join() === "1,3,1,3,1" && pages.every((p) => JSON.parse(p.text).data.totalNum === 250 && p.at > 0) && results[3].ok && !JSON.stringify(results).includes("bizCode"), pages.map((p) => p.page).join());
bad = 0; for (let i = 0; i < 2; i++) { _resetLocalGate(); results.push(await refreshSnapshot(env, meta)); }
ok("once SportyBet answers it again, the list is complete", asked.slice(7).join() === "2,3" && results[8].partial === false && results[8].pages === 3, asked.join() + " " + JSON.stringify(results[8]).slice(0, 160));
/* a read the gate did not send is no try */
{ _resetLocalGate(); bad = 1; await refreshSnapshot(env, meta); const n = asked.length, r = await refreshSnapshot(env, meta); ok("while the gate pauses nothing is sent and nothing counts as tried", asked.length === n && r.error === "gate_paused" && (await (async () => { _resetLocalGate(); bad = 0; await refreshSnapshot(env, meta); return asked[asked.length - 1]; })()) === 2, asked.join() + " " + r.error); }
Date.now = realNow; delete globalThis.__TN_GATE_GAP_MS;
console.log("next page tests: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
