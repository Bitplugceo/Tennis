const SR = process.env.SR_BASE || "https://stats.fn.sportradar.com/sportradar/en/Etc:UTC/gismo/";
/* the source, asked politely: a few at the same time, two more tries after an error, and an end when it refuses */
export function source(opt = {}) {
  const get = opt.fetch || fetch, wait = opt.wait || ((ms) => new Promise((f) => setTimeout(f, ms))), count = { asked: 0, failed: 0, bytes: 0, refused: 0 };
  const ask = async (path) => {
    for (let i = 0; i < 3; i++) {
      if (count.refused >= 5) throw new Error("the source refuses this machine");
      if (i) await wait(1500 * i);
      count.asked++;
      try {
        const r = await get(SR + path, { signal: AbortSignal.timeout(30000) }); if (r.status === 403 || r.status === 429) { count.refused++; continue; }
        if (!r.ok) continue; const t = await r.text(); count.bytes += t.length; const d = JSON.parse(t).doc[0]; if (d.event === "exception") break; return d;
      } catch (_e) { /* asked again */ }
    }
    count.failed++; return null;
  };
  return { ask, count };
}

