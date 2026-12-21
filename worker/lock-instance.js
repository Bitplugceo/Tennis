import { createEngineLock } from "./engine-lock.js";
const lockDO = (env) => (env && env.SB_GATE && typeof env.SB_GATE.idFromName === "function" ? env.SB_GATE.get(env.SB_GATE.idFromName("lock")) : null);
export const TN_LOCK = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn", keyVar: "TN_LOCK_KEY", tries: lockDO, keyStore: lockDO });
