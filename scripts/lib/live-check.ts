import type { PalGateSession } from "../../src/palgate-cloud.ts";
import type { GateRegistry } from "../../src/registry.ts";
import { listGates } from "./palgate-account.ts";
import { readRegistry, readSession } from "./private-files.ts";
import { findDrift, maskTarget } from "./provisioning.ts";

/** Read-only. Throws when a mapping needs an owner review. */
export async function checkLiveMappings(): Promise<{
  session: PalGateSession;
  registry: GateRegistry;
}> {
  const session = readSession();
  const registry = readRegistry("live");
  if (!session || !registry) throw new Error("No linked account. Run pnpm palgate:link");

  const drift = findDrift(registry.bindings, await listGates(session));
  for (const gate of registry.bindings) {
    const problem = drift.find((item) => item.gate === gate)?.problem;
    const state = problem ?? (gate.enabled ? "correct" : "not confirmed by the owner");
    console.log(`${gate.spokenName}: ${maskTarget(gate.target)}: ${state}`);
  }
  if (drift.length > 0 || registry.enabled.length !== registry.bindings.length) {
    throw new Error("Review the mappings with pnpm palgate:link before live operation");
  }
  return { session, registry };
}
