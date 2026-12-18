/* the tennis worker's lock (ENGINE-LOCK-V3, worker/engine-lock.js): PIN secret TN_ENGINE_PIN */
import { createEngineLock } from "./engine-lock.js";
export const TN_LOCK = createEngineLock({ pinVars: ["TN_ENGINE_PIN"], salt: "tn" });
