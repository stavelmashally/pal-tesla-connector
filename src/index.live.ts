import { type BaseEnv, parseJson } from "./config.ts";
import { createWorker } from "./index.ts";
import { PalGateCloud } from "./palgate-cloud.ts";
import { sessionSchema } from "./palgate-protocol.ts";

export { ExecutionGuard } from "./execution-guard.ts";

interface LiveEnv extends BaseEnv {
  PALGATE_SESSION?: string;
}

export default createWorker<LiveEnv>((env) => {
  const session = sessionSchema.safeParse(parseJson(env.PALGATE_SESSION ?? ""));
  if (!session.success) throw new Error("Invalid configuration: PALGATE_SESSION");
  return new PalGateCloud(session.data);
});
