import { expect, it } from "vitest";

import { discoverGates, findMappingProblems, toMockBindings } from "../scripts/lib/provisioning.ts";
import { parseRegistry } from "../src/registry.ts";
import { gardenGate, streetGate } from "./settings.ts";

const twoOutputs = {
  id: "DEVICE1",
  output1: true,
  output2: true,
  output3: false,
  name1: "Factory name",
  customName1: "Garden",
  name2: "Street",
};
const other = { id: "DEVICE2", output1: true, name1: "Office" };
const bindings = [gardenGate, streetGate];

it("finds one gate for each permitted output and prefers the custom name", () => {
  expect(discoverGates({ devices: [twoOutputs, other] })).toEqual([
    { target: { deviceId: "DEVICE1", outputId: "1" }, appName: "Garden", localOnly: false },
    { target: { deviceId: "DEVICE1", outputId: "2" }, appName: "Street", localOnly: false },
    { target: { deviceId: "DEVICE2", outputId: "1" }, appName: "Office", localOnly: false },
  ]);
});

it("keeps both mappings when PalGate changes the order", () => {
  const forward = discoverGates({ devices: [twoOutputs, other] });
  const reversed = discoverGates({
    devices: [other, Object.fromEntries(Object.entries(twoOutputs).toReversed())],
  });
  expect(reversed).toEqual(forward);
  expect(findMappingProblems(bindings, forward.toReversed())).toEqual([]);
});

it.each([
  ["renamed", { customName1: "Roof" }],
  ["missing", { output1: false }],
  ["missing", { id: "DEVICE9" }],
  ["local_only", { localOnly: true }],
])("reports a %s gate", (problem, change) => {
  const discovered = discoverGates({ devices: [{ ...twoOutputs, ...change }] });
  expect(findMappingProblems([gardenGate], discovered)).toEqual([{ gate: gardenGate, problem }]);
});

it("reports a gate that the owner did not confirm", () => {
  const unconfirmed = { ...gardenGate, enabled: false };
  expect(findMappingProblems([unconfirmed], discoverGates({ devices: [twoOutputs] }))).toEqual([
    { gate: unconfirmed, problem: "not_confirmed" },
  ]);
});

it("does not use a label with control characters", () => {
  const [gate] = discoverGates({ devices: [{ ...twoOutputs, customName1: "a\u0007", name1: "" }] });
  expect(gate?.appName).toBeUndefined();
});

it("makes a valid mock registry without real identifiers", () => {
  const mock = toMockBindings(bindings);
  expect(() => parseRegistry(mock)).not.toThrow();
  expect(JSON.stringify(mock)).not.toContain("DEVICE1");
});
