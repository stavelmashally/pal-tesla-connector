import { z } from "zod";

import {
  type GateBinding,
  type GateTarget,
  isLabel,
  isTarget,
  targetKey,
} from "../../src/registry.ts";

export interface DiscoveredGate {
  readonly target: GateTarget;
  /** Undefined when PalGate gives no usable name. The owner then types it from the app. */
  readonly appName: string | undefined;
  /** PalGate permits this gate only near the device. The cloud must not open it. */
  readonly localOnly: boolean;
}

const devicesSchema = z.object({
  devices: z.array(z.looseObject({ id: z.string() })),
});

/** One gate for each output that the linked account can use, in a stable order. */
export function discoverGates(payload: unknown): DiscoveredGate[] {
  const { devices } = devicesSchema.parse(payload);
  return devices
    .flatMap((device) =>
      Object.keys(device).flatMap((field) => {
        const outputId = /^output([1-9][0-9]?)$/.exec(field)?.[1];
        const target = { deviceId: device.id, outputId };
        if (!outputId || !device[field] || !isTarget(target)) return [];
        const name = [device[`customName${outputId}`], device[`name${outputId}`]].find(isLabel);
        return [{ target, appName: name, localOnly: Boolean(device["localOnly"]) }];
      }),
    )
    .toSorted((a, b) => targetKey(a.target).localeCompare(targetKey(b.target)));
}

export interface MappingProblem {
  readonly gate: GateBinding;
  readonly problem: "missing" | "renamed" | "local_only" | "not_confirmed";
}

/** Live operation is permitted only when this returns no problem. Compares by target identity. The order and the names of discovered gates do not matter. */
export function findMappingProblems(
  bindings: readonly GateBinding[],
  discovered: readonly DiscoveredGate[],
): MappingProblem[] {
  const byTarget = new Map(discovered.map((gate) => [targetKey(gate.target), gate]));
  return bindings.flatMap((gate): MappingProblem[] => {
    const found = byTarget.get(targetKey(gate.target));
    if (!found) return [{ gate, problem: "missing" }];
    if (found.localOnly) return [{ gate, problem: "local_only" }];
    if (found.appName !== undefined && found.appName !== gate.appName) {
      return [{ gate, problem: "renamed" }];
    }
    return gate.enabled ? [] : [{ gate, problem: "not_confirmed" }];
  });
}

export function maskTarget(target: GateTarget): string {
  return `…${target.deviceId.slice(-4)}, output ${target.outputId ?? "1"}`;
}

/** The same names with simulated targets, so the mock never holds a real identifier. */
export function toMockBindings(bindings: readonly GateBinding[]): GateBinding[] {
  return bindings.map((gate, index) => ({
    ...gate,
    target: { deviceId: `mock-${index + 1}`, outputId: "1" },
    enabled: true,
  }));
}
