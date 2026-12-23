import { z } from "zod";

import { hasBearer } from "./auth.ts";
import type { BaseEnv, Config } from "./config.ts";
import type { ExecutionGuard } from "./execution-guard.ts";

const ReviewInput = z.object({ requestId: z.uuid() }).strict();

export function guardStub(env: BaseEnv): DurableObjectStub<ExecutionGuard> {
  return env.EXECUTION_GUARD.getByName("owner");
}

/** Owner recovery for scripts/guard.ts. No route here can open a gate. */
export async function handleAdmin(
  request: Request,
  env: BaseEnv,
  config: Config,
): Promise<Response> {
  if (!(await hasBearer(request, config.adminToken))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const route = `${request.method} ${new URL(request.url).pathname}`;

  if (route === "GET /admin/ledger") {
    const entries = await guardStub(env).ledger();
    return Response.json({
      entries: entries.map(({ targetKey, ...entry }) => ({
        ...entry,
        gateName: config.registry.findByTargetKey(targetKey)?.spokenName ?? "(not in the registry)",
      })),
    });
  }

  if (route === "POST /admin/review") {
    const input = ReviewInput.safeParse(await request.json().catch(() => undefined));
    if (!input.success) return Response.json({ error: "invalid request" }, { status: 400 });
    const reviewed = await guardStub(env).markReviewed(input.data.requestId);
    return Response.json({ reviewed }, { status: reviewed ? 200 : 409 });
  }

  return Response.json({ error: "not found" }, { status: 404 });
}
