import { DurableObject } from "cloudflare:workers";

import { hasBearer } from "./auth.ts";
import { type BaseEnv, loadConfig } from "./config.ts";
import { createWorker } from "./index.ts";
import type { GateProvider } from "./palgate.ts";
import { type GateTarget, targetOutput } from "./registry.ts";

export { ExecutionGuard } from "./execution-guard.ts";

export interface MockEnv extends BaseEnv {
  MOCK_CALL_LOG: DurableObjectNamespace<MockCallLog>;
  PALGATE_SESSION?: string;
}

export type MockCall = { deviceId: string; outputId: string; at: number };

/** Records each simulated command. It has no network access code. */
export class MockCallLog extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, device_id TEXT, output_id TEXT, at INTEGER)",
    );
  }

  record(deviceId: string, outputId: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO calls (device_id, output_id, at) VALUES (?, ?, ?)",
      deviceId,
      outputId,
      Date.now(),
    );
  }

  calls(): MockCall[] {
    return this.ctx.storage.sql
      .exec<MockCall>(
        "SELECT device_id AS deviceId, output_id AS outputId, at FROM calls ORDER BY id",
      )
      .toArray();
  }
}

class MockPalGate implements GateProvider {
  readonly #log: DurableObjectNamespace<MockCallLog>;

  constructor(log: DurableObjectNamespace<MockCallLog>) {
    this.#log = log;
  }

  async open(target: GateTarget): Promise<{ kind: "accepted" }> {
    await this.#log.getByName("owner").record(target.deviceId, targetOutput(target));
    return { kind: "accepted" };
  }
}

const worker = createWorker<MockEnv>((env) => {
  if (env.PALGATE_SESSION) throw new Error("The mock deployment must not hold live credentials");
  return new MockPalGate(env.MOCK_CALL_LOG);
});

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== "/admin/mock-calls") {
      return worker.fetch(request, env, ctx);
    }
    let adminToken: string;
    try {
      ({ adminToken } = loadConfig(env));
    } catch {
      return new Response("Service is not configured", { status: 503 });
    }
    if (!(await hasBearer(request, adminToken))) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    return Response.json({ calls: await env.MOCK_CALL_LOG.getByName("owner").calls() });
  },
} satisfies ExportedHandler<MockEnv>;
