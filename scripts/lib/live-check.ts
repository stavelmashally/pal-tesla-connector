import type { PalGateSession } from "../../src/palgate-protocol.ts";
import type { GateRegistry } from "../../src/registry.ts";
import { listGates } from "./palgate-account.ts";
import { readRegistry, readSession } from "./private-files.ts";
import { findMappingProblems, maskTarget } from "./provisioning.ts";

/** Read-only. Throws when a mapping needs an owner review. */
export async function checkLiveMappings(): Promise<{
  session: PalGateSession;
  registry: GateRegistry;
}> {
  const session = readSession();
  const registry = readRegistry("live");
  if (!session || !registry) throw new Error("No linked account. Run pnpm palgate:link");

  const problems = findMappingProblems(registry.bindings, await listGates(session));
  for (const gate of registry.bindings) {
    const problem = problems.find((item) => item.gate === gate)?.problem;
    console.log(`${gate.spokenName}: ${maskTarget(gate.target)}: ${problem ?? "correct"}`);
  }
  if (problems.length > 0) {
    throw new Error("Review the mappings with pnpm palgate:link before live operation");
  }
  return { session, registry };
}
