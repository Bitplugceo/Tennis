/* Design: The old ratings against the new ones on the same past matches, before a change goes live. The old version is taken from the repository's own history
   (--old=<commit>), so nothing of it has to stay in the code. For all matches, men, women, every ground and every market it prints how much nearer the new one
   comes to the results, in thousandths, and how sure that is (more than 2 = hardly luck). Reads only, totals only.
   CF_TOKEN=... R2_BUCKET=... node tools/ratings-duel.mjs --old=<commit> */
import { Worker, isMainThread, parentPort, workerData } from "worker_threads"; import { fileURLToPath, pathToFileURL } from "url"; import { execFileSync } from "child_process"; import fs from "fs"; import os from "os"; import path from "path"; import { openStore } from "./r2-store.mjs"; import { openSeasons } from "./season-store.mjs"; import { MARKETS, LATER_FROM, actual } from "./backtest-core.mjs"; import { table, chance } from "./tn-fast.mjs";
const FROM = Date.UTC(2023, 3, 1) / 1000, MIX = { 3: [{ fmt: "bo3-tb7", w: 1 }], 5: [{ fmt: "bo5-tb10", w: 1 }] }, W = MARKETS.length;
export const GROUPS = { all: () => true, men: (m) => m.gender !== 2, women: (m) => m.gender === 2, hard: (m) => [1, 4].includes(m.surface & 7), clay: (m) => (m.surface & 7) === 2, grass: (m) => (m.surface & 7) === 3 };
/* the losses of every market for one version: [match index, market 1, ...]; core: that version's tools/ratings-core.mjs */
export function losses(rows, tours, core, part = 0, parts = 1) {
  const all = core.prepare(rows, tours), out = []; let n = 0;
  core.through(all, core.RATING, (m, S) => { if (!m.app || m.t < FROM) return; const i = n++; if (i % parts !== part) return; const r = S.rate(m); if (r.nA < 7 || r.nB < 7) return; const t = table(r.c, r.d, r.s, S.mix ? S.mix(m) : MIX[m.bo]), a = actual(m); out.push(m.id, ...MARKETS.map((k, h) => -Math.log(Math.max(1e-9, chance(t, k, a[h]))))); });
  return out;
}
/* { group: { "before"|"since": [[gain, how sure], ... one for each market, then all together], n } } */
export function duel(all, old, now) {
  const mine = new Map(), byId = new Map(all.map((m) => [m.id, m])); /* the same match on both sides, by its number */ for (let i = 0; i < old.length; i += W + 1) mine.set(old[i], i); const out = {};
  /* LOCKED NOTE #860: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (let i = 0; i < now.length; i += W + 1) { const j = mine.get(now[i]), m = byId.get(now[i]); if (j === undefined || !m) continue; const half = m.t >= LATER_FROM ? "since" : "before"; let sum = 0; const d = MARKETS.map((_k, h) => { const x = old[j + 1 + h] - now[i + 1 + h]; sum += x; return x; }); d.push(sum);
    for (const g in GROUPS) if (GROUPS[g](m)) { const o = ((out[g] = out[g] || {})[half] = out[g][half] || { n: 0, s: d.map(() => 0), q: d.map(() => 0) }); o.n++; d.forEach((x, h) => { o.s[h] += x; o.q[h] += x * x; }); } }
  /* LOCKED NOTE #617: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  for (const g in out) for (const h in out[g]) { const o = out[g][h]; out[g][h] = { n: o.n, r: o.s.map((s, k) => { const mean = s / o.n, se = Math.sqrt(Math.max(1e-18, o.q[k] / o.n - mean * mean) / o.n); return [mean, o.n > 1 ? mean / se : 0 /* one match says nothing about how sure it is */]; }) }; }
  return out;
}
if (!isMainThread) { const S = await openSeasons(openStore()), core = await import(workerData.core); parentPort.postMessage(losses(S.all(), S.tours, core, workerData.part, workerData.parts)); }
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sha = (process.argv.find((x) => x.startsWith("--old=")) || "").slice(6); if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error("--old=<commit> is missing"); const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "old-")), "old"), git = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: ["ignore", "pipe", "pipe"] });
  try { git("cat-file", "-e", sha + "^{commit}"); } catch (_e) { git("fetch", "--depth=1", "origin", sha); } git("worktree", "add", "--detach", dir, sha);
  /* the old version is put away also when the run fails */
  /* LOCKED NOTE #624: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  process.on("exit", () => { try { git("worktree", "remove", "--force", dir); } catch (_e) { /* gone already */ } fs.rmSync(path.dirname(dir), { recursive: true, force: true }); });
  const N = 4, run = (core) => Promise.all(Array.from({ length: N }, (_, part) => new Promise((ok, no) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { core, part, parts: N } }); w.on("message", ok); w.on("error", no); }))).then((x) => { const out = []; for (const l of x) for (const v of l) out.push(v); return out; });
  const S = await openSeasons(openStore()), { prepare, RATING } = await import("./ratings-core.mjs"), old = await run(pathToFileURL(path.join(dir, "tools/ratings-core.mjs")).href), now = await run(new URL("./ratings-core.mjs", import.meta.url).href), D = duel(prepare(S.all(), S.tours), old, now);
  console.log("The numbers that would play: " + JSON.stringify(RATING) + "\nHow much nearer than " + sha + ", in thousandths (how sure): " + MARKETS.join(", ") + ", all"); for (const g in D) for (const h of ["before", "since"]) if (D[g][h]) console.log("  " + (g + " " + h).padEnd(13) + String(D[g][h].n).padStart(6) + "  " + D[g][h].r.map(([a, z]) => (1e3 * a).toFixed(1) + " (" + z.toFixed(1) + ")").join("  ")); process.exit(0);
}
