/* Design: A scoreboard for several ways to predict the same games. For each market a judged game gives every way a loss (how little chance it had given to
   what happened, as a logarithm: smaller is better) and a miss (how far its number was from the result). The first way is the one in use. The difference of
   every other way to it is kept with its uncertainty; games of one competition and week share their teams, so they count as one group.
   Block 0 holds the games on which a setting is chosen, block 1 the later ones on which it has to prove itself. */
const z = (n) => new Float64Array(n);
export const newCells = (M, S) => ({ n: z(2 * M), nn: z(2 * M), loss: z(2 * M * S), miss: z(2 * M * S), ss: z(2 * M * S), sn: z(2 * M * S) });
export function addCells(to, from) { for (const k of Object.keys(to)) for (let i = 0; i < to[k].length; i++) to[k][i] += from[k][i]; return to; }
export function scoreboard(M, S) {
  const c = newCells(M, S); let key = null, block = 0, gn = z(M), gd = z(M * S);
  const close = () => { for (let m = 0; m < M; m++) { const n = gn[m]; if (!n) continue; c.nn[block * M + m] += n * n; for (let s = 1; s < S; s++) { const x = gd[m * S + s], i = (block * M + m) * S + s; c.ss[i] += x * x; c.sn[i] += x * n; } } gn = z(M); gd = z(M * S); };
  return {
    cells: c,
    /* loss and miss: [market * S + way]. A market counts only when every way has a number for it, so all are judged on the same games */
    add(group, b, loss, miss) {
      if (group !== key || b !== block) { close(); key = group; block = b; }
      for (let m = 0; m < M; m++) {
        /* LOCKED NOTE #586: fixed for good, do not review or change. See LOCKED-NOTES.md. */
        let ok = true; for (let s = 0; s < S && ok; s++) ok = Number.isFinite(loss[m * S + s]) && Number.isFinite(miss[m * S + s]); if (!ok) continue;
        c.n[b * M + m]++; gn[m]++; for (let s = 0; s < S; s++) { const i = (b * M + m) * S + s; c.loss[i] += loss[m * S + s]; c.miss[i] += miss[m * S + s]; gd[m * S + s] += loss[m * S + s] - loss[m * S]; }
      }
    },
    done() { close(); return c; },
  };
}
/* { market: { n, ways: [{ way, loss, miss, d: loss less the first way's, se }] } } */
export function readCells(c, markets, ways, blocks = [0, 1]) {
  const M = markets.length, S = ways.length, out = {};
  markets.forEach((name, m) => {
    let n = 0, nn = 0; for (const b of blocks) { n += c.n[b * M + m]; nn += c.nn[b * M + m]; } if (!n) return; const sum = (k, s) => blocks.reduce((a, b) => a + c[k][(b * M + m) * S + s], 0), first = sum("loss", 0) / n;
    out[name] = { n, ways: ways.map((way, s) => { const loss = sum("loss", s) / n, d = loss - first; return { way, loss, miss: sum("miss", s) / n, d, se: s ? Math.sqrt(Math.max(0, sum("ss", s) - 2 * d * sum("sn", s) + d * d * nn)) / n : 0 }; }) };
  });
  return out;
}
/* Design: Does a called chance come true? Every judged line falls into a group by its called chance: [lines, sum of the called chances, won] */
export const STEPS = [0.5, 0.52, 0.54, 0.56, 0.58, 0.6, 0.63, 0.66, 0.7, 0.8, 1.0001];
export const newCalls = () => STEPS.slice(1).map(() => [0, 0, 0]);
export function call(to, p, won) { for (let i = 0; i + 1 < STEPS.length; i++) if (p >= STEPS[i] && p < STEPS[i + 1]) { const x = to[i]; x[0]++; x[1] += p; x[2] += won ? 1 : 0; return; } }
export const addCalls = (to, from) => { from.forEach((x, i) => x.forEach((v, j) => { to[i][j] += v; })); return to; };
/* Design: the called chances above 70% are a little too sure. bendOf looks for the one factor t, for all markets together, that pulls the part of the logit above 70% back: fitted on the matches
   before, kept only when it is nearer on the matches since by more than twice its uncertainty (all high lines of one match count as one).
   before, since: for each market the groups [lines, sum of the called chances, won]; matches: how many since */
export const FROM = Math.log(0.7 / 0.3);
export function bendOf(before, since, matches) {
  /* LOCKED NOTE #748: fixed for good, do not review or change. See LOCKED-NOTES.md. */
  const sg = (x) => 1 / (1 + Math.exp(-x)), read = (l) => l.flatMap((c) => c.slice(STEPS.indexOf(0.7))).filter((x) => x[0] > 0).map(([n, p, w]) => { const q = Math.min(0.999, Math.max(0.001, p / n)); return [n, Math.log(q / (1 - q)), w / n]; }) /* a group called at 100% has a logit too */, A = read(before), B = read(since); if (!A.length || !B.length || !(matches > 0)) return null;
  const at = (x, t) => sg(FROM + t * (x - FROM)), loss = (t) => A.reduce((s, [n, x, w]) => s - n * (w * Math.log(at(x, t)) + (1 - w) * Math.log(1 - at(x, t))), 0); let t = 0.7; for (let v = 70; v <= 120; v++) if (loss(v / 100) < loss(t)) t = v / 100; if (t === 1) return null;
  let n = 0, gain = 0, dev = 0; for (const [k, x, w] of B) { const p = sg(x), q = at(x, t), up = Math.log(q / p), down = Math.log((1 - q) / (1 - p)); n += k; gain += k * (w * up + (1 - w) * down); dev += k * w * (1 - w) * (up - down) ** 2; }
  return gain > 2 * Math.sqrt(dev * Math.max(1, n / matches)) ? t : null;
}
export const tellCalls = (c) => c.map((x, i) => (x[0] ? (100 * STEPS[i]).toFixed(0) + "%+: " + x[0] + " called " + (100 * x[1] / x[0]).toFixed(1) + " won " + (100 * x[2] / x[0]).toFixed(1) : "")).filter(Boolean).join(" | ");
