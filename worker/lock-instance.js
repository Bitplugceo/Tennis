/* the tennis worker's lock (ENGINE-LOCK-V3, worker/engine-lock.js): PIN secret TN_ENGINE_PIN */
import { createEngineLock } from "./engine-lock.js";
export const TN_LOCK = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", tries: (env) => (env && env.SB_GATE && typeof env.SB_GATE.idFromName === "function" ? env.SB_GATE.get(env.SB_GATE.idFromName("lock")) : null) });
