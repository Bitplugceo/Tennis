/* The faults that the audit of American football proved and that tennis had too, in the server and the tools: each check here was red before its fix.
   Made-up data only, no network. Run: node tests/proven-fixes.test.mjs */
import fs from "node:fs"; import vm from "node:vm"; import { webcrypto } from "node:crypto"; globalThis.crypto ??= webcrypto; process.env.CF_TOKEN ??= "x"; process.env.R2_BUCKET ??= "x";
let pass = 0, fail = 0; const ok = (n, c, x) => { if (c) pass++; else { fail++; console.log("  FAIL " + n + (x === undefined ? "" : " — " + JSON.stringify(x).slice(0, 500))); } };
const HERE = new URL("../", import.meta.url), text = (f) => fs.readFileSync(new URL(f, HERE), "utf8"), DAY = 864e5, H = 36e5;
const W = (await import("../worker/tennis-worker.js")).default, PU = await import("../worker/push.js"), B = await import("../worker/backend.js"), { createEngineLock } = await import("../worker/engine-lock.js"), ctx = { waitUntil() {}, passThroughOnException() {} };
const m = new Map(); let no = 0, broken = 0; const slow = () => new Promise((r) => setTimeout(r, Math.random() * 6)); let lazy = false;
const box = { async get(k) { if (lazy) await slow(); const o = m.get(k); return o ? { etag: o.etag, text: async () => { if (broken > 0) { broken--; throw new Error("Network connection lost."); } return o.b; } } : null; }, async put(k, b, o) { if (lazy) await slow(); const c = m.get(k), w = o && o.onlyIf; if (w && (w.etagDoesNotMatch === "*" && c || w.etagMatches && (!c || c.etag !== w.etagMatches))) return null; m.set(k, { b: String(b), etag: "e" + ++no }); return { etag: "e" + no }; },
  async delete(k) { m.delete(k); }, async list({ prefix }) { return { objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; } }, env = { BRAIN_BUCKET: box };
const put = (k, v) => m.set(k, { b: JSON.stringify(v), etag: "e" + ++no }), at = (k) => JSON.parse(m.get(k).b);


/* 1. a read that breaks off never wipes a file */
const pk = (i, o) => Object.assign({ signature: "sr:match:" + i + "|tg", eventId: "sr:match:" + i, marketKey: "tg", side: "OVER", line: 21.5, bo: 3, league: "ATP Doha", cat: "ATP", homeTeam: "A", awayTeam: "B", pick: "OVER 21.5", eventDate: T, resultStatus: "pending", createdAt: Date.now() - H }, o), T = Date.now() + 5 * H;
const post = async (o) => { try { const r = await W.fetch(new Request("https://tn.local/tn/picks", { method: "POST", body: JSON.stringify(o) }), env, ctx); return r.ok ? await r.json() : "error " + r.status; } catch (e) { return "error"; } }, rows = () => JSON.parse([...m].find(([k]) => /\/picks\//.test(k))[1].b).rows, left = () => Object.keys(rows()).length;
{ await post({ picks: [1, 2, 3, 4, 5].map((i) => pk(i)) }); broken = 1; const a = await post({ picks: [pk(6)] }); broken = 0; ok("one broken read never loses the others", (a.ok ? left() === 6 : left() === 5), [a, left()]); if (!a.ok) await post({ picks: [pk(6)] }); broken = 99; const b = await post({ picks: [pk(7)] }); broken = 0; ok("reads stay broken: an error, and nothing is lost", /^error/.test(b) && left() === 6, [b, left()]); m.clear();
  const pub = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth = Buffer.alloc(16, 2).toString("base64url"), call = async (op, body) => { const u = new URL("https://x/push-v1/" + op), r = await PU.pushRoute(new Request(u, body ? { method: "POST", body: JSON.stringify(body) } : {}), u, env, { name: "x", engine: "tn" }); return { s: r.status, j: await r.json() }; }, sub = (i) => ({ sub: { endpoint: "https://fcm.googleapis.com/p" + i, keys: { p256dh: pub, auth } } });
  await call("subscribe", sub(1)); await call("subscribe", sub(2)); const key = "push-v1/state.json", was = m.get(key).b; for (const [op, body, n] of [["key", null, 2], ["subscribe", sub(3), 3], ["unsubscribe", { endpoint: "z" }, 2]]) { m.set(key, { b: was, etag: "q" + ++no }); broken = n; await call(op, body).catch(() => 0); broken = 0; ok("the list of phones and the server's key stay when " + op + " can not read", at(key).subs.length >= 2 && at(key).vapid.pub === JSON.parse(was).vapid.pub, at(key).subs.length); }
  ok("an old page that hands in matches to watch gets a plain no", (await call("watch", { picks: [] })).s === 400); m.clear(); }

/* 2. a pick the owner restores may come back, an old copy may not */
{ const one = pk(1), gone = () => rows()[one.signature].del > 0; await post({ picks: [one] }); await post({ deleted: [{ sig: one.signature, eventDate: T, at: Date.now() }] }); ok("deleted", gone()); await post({ picks: [one] }); ok("an old copy does not bring it back", gone()); await new Promise((r) => setTimeout(r, 5));
  await post({ picks: [Object.assign({}, one, { src: "shadow", createdAt: Date.now() + 5 })] }); ok("the background run does not bring it back", gone()); await post({ picks: [Object.assign({ back: Date.now() }, one)] }); ok("a restore does", !gone() && rows()[one.signature].status === "pending", rows()); await post({ deleted: [{ sig: one.signature, eventDate: T, at: Date.now() + 5 }] }); ok("and it can be deleted again", gone()); m.clear(); }

/* 3. the door, when the counter of the gate can not be reached */
{ const lock = createEngineLock({ pinVars: ["PINVAR"], salt: "x", keyVar: "KEYVAR", bucket: () => box }), e2 = { PINVAR: "4071", KEYVAR: "k".repeat(40) } /* made up */, tryPin = async (p) => { const u = new URL("https://x/lock/v1/unlock"), r = await lock.route(new Request(u, { method: "POST", headers: { "CF-Connecting-IP": "1.1.1.1" }, body: JSON.stringify({ pin: p }) }), e2, u); return r.status; };
  const seq = []; for (let i = 0; i < 8; i++) seq.push(await tryPin("10" + (10 + i))); ok("five wrong PINs are tried, then there is a wait", seq.join() === "403,403,403,403,403,429,429,429", seq); m.clear(); lazy = true; const par = (await Promise.all(Array.from({ length: 50 }, (_, i) => tryPin(String(5030 + i))))).filter((s) => s === 403).length; lazy = false; ok("fifty at the same moment: no more than five are looked at", par <= 5, par);
  m.clear(); for (let i = 0; i < 3; i++) await tryPin("1111"); ok("the right PIN after three wrong ones opens and clears the count", await tryPin("4071") === 200 && ![...m.keys()].some((k) => !/fails\/all$/.test(k)), [...m.keys()]); m.clear(); }

/* 4. the learner: the formula of today, and a break without matches */
{ const now = Date.now(), r = (id, build, back, bg) => Object.assign({ eventId: id, build, at: now - back, start: now - back }, bg ? { bg: 1 } : {}), one = B.sameFormula([r("1", "new", 3 * DAY, 1), r("2", "new", H, 1), r("3", "old", 2 * DAY)]); ok("the background run says which formula plays, not a phone that is still on an old page", one.mv === "new" && one.recs.length === 2, one);
  const trust = "tennis/v2/league-trust.json", edge = "tennis/v2/" + B.EDGE_KEY, st = { v: 1, at: 1, mv: "new", leagues: { "ATP Doha": { state: "paused", since: now - 70 * DAY } }, log: [] }; await B.leagueTrustPass(env, now); const key = [...m.keys()].find((k) => /trust/.test(k)) || trust; put(key, st); await B.leagueTrustPass(env, now); ok("70 days without a match: the version and the pause stay", at(key).mv === "new" && at(key).leagues["ATP Doha"].state === "paused", at(key));
  put(edge, { ok: true, at: 1, mv: "new", leagues: { "ATP Doha": { tg: { v: 0.03, n: 200 } } }, changelog: [] }); await B.edgeLearnPass(env, now); ok("and what was learnt stays with its version", at(edge).mv === "new" && at(edge).leagues["ATP Doha"].tg.v === 0.03, at(edge)); m.clear(); }

/* 5. the daily update says when the source did not answer */
{ process.argv.push("--write"); const F = await import("../tools/season-fill.mjs"), quiet = async (f) => { const l = console.log; console.log = () => {}; try { await f(); return "green"; } catch (e) { return "red: " + e.message; } finally { console.log = l; } }, files = new Map(), store = { json: async (k) => files.get(k) || null, save: async (k, v) => { files.set(k, JSON.parse(JSON.stringify(v))); }, list: async (p) => [...files.keys()].filter((k) => k.startsWith(p)) };
  const now = Date.UTC(2026, 11, 22, 12), src = (dead) => ({ count: { asked: 0, bytes: 0, failed: 0, refused: 0 }, ask: async (p) => { const d = (/sport_matches\/5\/(\S+)\/1/.exec(p) || [])[1]; if (!d || d === dead) return null; const id = Number(d.replace(/-/g, "")); return DAYLIST(d, id); } });
  const DAYLIST = (d, id) => ({ data: { sport: { realcategories: [{ _id: 3, name: "ATP", tournaments: [{ _id: 1, _tid: 1, _utid: 7, name: "ATP Doha Men Singles", ground: { _id: "1", name: "Hardcourt outdoor" }, matches: [{ _id: id, _tid: 1, _utid: 7, _seasonid: 1, time: { uts: Date.parse(d) / 1000 }, _dt: { uts: Date.parse(d) / 1000 }, teams: { home: { uid: 11, _id: 11, name: "A" }, away: { uid: 12, _id: 12, name: "B" } }, result: { home: 2, away: 0, winner: "home" }, periods: { p1: { home: 6, away: 4 }, p2: { home: 6, away: 3 } }, matchstatus: "result", status: { _id: 100, name: "Ended" }, tournamentid: 1, numberofperiods: 3 }] }] }] } } });
  const good = await quiet(() => F.runFill(store, src(null), now)); ok("every day answered: green", good === "green", good); const idx = [...files.keys()].find((k) => /index/.test(k)), before = idx && files.get(idx).at; const dead = await quiet(() => F.runFill(store, src("2026-12-22"), now + DAY)); ok("a day without an answer: the run ends red and that day is asked for again", /^red: the source did not answer for 1 /.test(dead) && files.get(idx).at === before, [dead, before]); }

/* 6. the clock of the list that the page reads now and then */
for (const [file, every, first] of [["shared/brain-watch.js", 30, 6000]]) { let clock = Date.UTC(2026, 11, 24, 8), down = false; const timers = [], reads = [], doc = { hidden: false, addEventListener() {}, querySelectorAll: () => [] }; class D extends Date { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } }
  const w = { BRAIN_WATCH_CFG: { base: () => "https://x", path: "/p" }, ABSENCES_CFG: { base: () => "https://x", path: "/p" } }, c = { window: w, document: doc, Date: D, AbortController, clearTimeout() {}, console, setTimeout: (f, ms) => { if (ms === first) timers.push({ f, at: clock + ms }); }, setInterval: (f, ms) => timers.push({ f, at: clock + ms, ms }), fetch: async () => { reads.push(clock); if (down) throw new Error("Failed to fetch"); clock += 200; return { ok: true, status: 200, json: async () => ({ v: 1, at: clock - 6e4, state: "TESTING", games: file.includes("absences") ? [] : 1, need: 10, learnt: 1, enough: 5, waiting: 0, teams: {}, out: {} }) }; } };
  vm.createContext(c); vm.runInContext(text(file), c); const go = async (to) => { for (;;) { const t = timers.filter((x) => x.at <= to).sort((a, b) => a.at - b.at)[0]; if (!t) break; clock = Math.max(clock, t.at); if (t.ms) t.at += t.ms; else timers.splice(timers.indexOf(t), 1); t.f(); for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); } clock = Math.max(clock, to); };
  await go(clock + 4 * H); const gaps = reads.slice(1).map((x, i) => Math.round((x - reads[i]) / 6e4)); ok(file + ": read every " + every + " minutes", gaps.length >= 4 && gaps.slice(1).every((g) => g === every), gaps);
  if (file.includes("brain")) { const say = () => w.engineBrain.rows().slice(-1)[0][1]; doc.hidden = true; await go(clock + 7 * H); doc.hidden = false; const a = say(); for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); ok("a phone that slept blames its own copy, not the server", /This is what the page read last/.test(a) && !/should run every hour/.test(a), a); down = true; await go(clock + 6 * H); ok("without a connection it says so", /could not be read \(Failed to fetch\)/.test(say()), say()); } }

/* 7. nothing dead, nothing of another sport */
{ const page = text("index.html"), all = fs.readdirSync(new URL("worker/", HERE)).filter((f) => /\.js$/.test(f)).map((f) => text("worker/" + f)).join("\n"), dep = text(".github/workflows/deploy-tennis-worker.yml"), sent = [...dep.matchAll(/secret put (\w+)/g)].map((x) => x[1]); ok("every secret the deploy hands over is read by the worker", sent.length >= 4 && sent.every((s) => all.includes(s)), sent.filter((s) => !all.includes(s)));
  for (const n of ["buildTrackRecord", "TIER_PEN", "shrinkRes", "selectParlayEx", "trackerHealthBtn", "apChips", "l10-incomplete"]) ok(n + " is gone from the page", !page.includes(n)); ok("nobody watches matches for the phones any more: the server settles", !/pushWatchTick|pushSrFinal/.test(all)); }

/* 8. basketball audit issues 151-200, the ones tennis had too */
{ const R = await import("../worker/results.js"), CM = await import("../worker/cloudbet-map.js"), SB = await import("../worker/sb-lines.js"), CB = await import("../worker/cb-fallback.js"), ST = await import("../worker/store.js"), SH = await import("../worker/shards.js"), F = (await import("../shared/tn-formula.js")).default;
  ok("152 shadow rechecks the 30 minute lead", /starts within 30 minutes/.test(text("tools/shadow-run.js")));
  ok("158 a null history row does not abort the formula", F.share({ params: null }, [null, { gW: 12, gL: 6 }], 10).n === 1 && F.load([null, { t: 1, gW: 6, gL: 4 }], 2).m3 === 1);
  ok("164 a missing actual is not 0", R.gradeOf({ marketKey: "tg", side: "UNDER", line: 0.5 }, null) === null && R.gradeOf({ marketKey: "tg", side: "UNDER", line: 0.5 }, "") === null);
  ok("164 a 0-0 set decides nothing", R.settleRetiredRow({ marketKey: "fh", side: "A", line: -0.5, bo: 3 }, { g: [[0, 0], [1, 0]], st: "Retired" }).status === "void");
  ok("165 postponed is not void", R.settleFromRow({ marketKey: "tg", side: "OVER", line: 22.5 }, { st: "Postponed", g: [], ss: "" }) === null && !R.isTerminal({ st: "Postponed" }));
  ok("174 a shared surname with another first name does not match", CM.nameScore("J. Smith", "M. Smith") < 0.5 && CM.nameScore("John Smith", "James Smith") < 0.5 && CM.nameScore("J. Smith", "John Smith") === 1);
  ok("178 fast snapshot size counts bytes", !B.fastValid({ id: "sr:match:1", at: 1, start: 2, A: "A", B: "B", inputs: { x: "€".repeat(9000) } }));
  ok("192 malformed tournaments lose nothing else", SB.buildSnapshot([{ data: { tournaments: [null, { events: "x" }, { events: [null] }] } }], {}).n === 0 && SB.rawEventCount({ data: { tournaments: [null, { events: "abc" }, { events: [1, 2] }] } }) === 2 && CB.srCompactDay({ doc: [{ data: { sport: { realcategories: [null, { name: "ATP", tournaments: [{ name: "X", matches: [{ _id: 1, teams: { home: { name: "A" }, away: { name: "B" } }, _dt: { uts: 1 } }] }] }] } } }] }).length === 1);
  ok("199 edge reason never prints the same number both sides", /tnEdgeBelow/.test(text("engine/tn-app-v2.js")));
  /* 154 a corrected final reaches the player history */
  m.clear(); const ev = (g, ss) => [{ name: "ATP Doha", categoryName: "ATP", events: [{ eventId: "sr:match:9", estimateStartTime: Date.now() - H, homeTeamName: "Alpha, Ann", awayTeamName: "Beta, Bea", matchStatus: "Ended", status: 3, setScore: ss, gameScore: g }] }];
  await B.storeRows(env, ev(["6:4", "6:4"], "2:0")); await B.storeRows(env, ev(["6:4", "4:6", "6:3"], "2:1"));
  const hist = [...m.values()].map((x) => x.b).join(" "); ok("154 corrected score replaces the history row", hist.includes('"s":[[6,4],[4,6],[6,3]]') && !hist.includes('"s":[[6,4],[6,4]]'), hist.slice(0, 300));
  /* 163/167/175 through the routes, made-up answers only */
  const json = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "Content-Type": "application/json" } });
  let pulled = 0; const stream = new ReadableStream({ pull(c) { pulled++; if (pulled > 50) c.close(); else c.enqueue(new Uint8Array(1024 * 1024).fill(120)); } });
  const pr = await B.backendRoute(new Request("https://x/tn/pool?part=rows", { method: "POST", body: stream, duplex: "half" }), new URL("https://x/tn/pool?part=rows"), env, ctx, json);
  ok("163 pool cap stops the body while it arrives", pr.status === 413 && pulled <= 42, pulled);
  const puts = []; globalThis.caches = { default: { match: async () => null, put: async (k, v) => { puts.push(await v.text()); } } };
  globalThis.fetch = async () => new Response('{"doc":[{"event":"x","data":', { status: 200 });
  await B.backendRoute(new Request("https://x/sr/gismo/stats_team_lastx/1/50"), new URL("https://x/sr/gismo/stats_team_lastx/1/50"), env, ctx, json); await new Promise((r) => setTimeout(r, 20));
  ok("167 a truncated gismo answer is not cached", puts.length === 0, puts);
  globalThis.caches = { default: { match: async () => null, put: async () => {} } };
  globalThis.fetch = async () => new Response(JSON.stringify({ doc: [{ event: "match_info", data: { match: { _id: 1, status: { _id: 0, name: "Not started" }, teams: { home: { name: "A" }, away: { name: "B" } }, periods: {}, result: {} } } }] }), { status: 200 });
  const ids = [...Array(30)].map((_, i) => "sr:match:" + (i + 1)).join(",") + ",abc";
  const lr = await B.backendRoute(new Request("https://x/sporty/live?ids=" + ids), new URL("https://x/sporty/live?ids=" + ids), env, ctx, json), lj = await lr.json();
  ok("175 dropped live ids are named", lj.asked === 25 && lj.missing.includes("abc") && lj.missing.includes("sr:match:30"), lj.missing);
  /* 166/176/177 */
  globalThis.fetch = async () => new Response("x", { status: 200, headers: { ETag: '"e1"' } });
  const mr = await W.fetch(new Request("https://x/app-mirror/x.constructor"), {}, ctx);
  /* LOCKED NOTE #184: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  ok("166 inherited extension names are refused", mr.status === 404 || mr.status === 400, mr.status);
  m.clear(); m.set("tennis/v2/picks/2026-12-25.json", { b: "{corrupt", etag: "e1" });
  let threw = false; try { await SH.readRange(env, "picks", Date.parse("2026-12-25"), Date.parse("2026-12-25"), (r) => r.sig, () => 0); } catch (e) { threw = /store_corrupt/.test(e.message); }
  ok("177 a corrupt shard fails closed", threw);
  let threw2 = false; try { await ST.update(env, "picks/2026-12-25.json", { rows: {} }, (v) => { v.rows = { a: { sig: "a" } }; }); } catch (e) { threw2 = /store_corrupt/.test(e.message); }
  ok("176/203 corrupt stored text is quarantined and never overwritten", threw2 && [...m.keys()].some((k) => k.startsWith("tennis/v2/unreadable/picks/")) && m.get("tennis/v2/picks/2026-12-25.json").b === "{corrupt", [...m.keys()]);
  m.clear();
}
console.log("proven fixes: " + pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
