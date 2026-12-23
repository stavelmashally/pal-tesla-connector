import { describe, expect, it } from "vitest";

import { parseRegistry } from "../src/registry.ts";
import { gardenGate, streetGate } from "./settings.ts";

const registry = parseRegistry([gardenGate, streetGate]);
const target = (spoken: string) => {
  const resolution = registry.resolve(spoken);
  return resolution.kind === "match" ? resolution.gate.target.outputId : resolution.kind;
};

describe("name matching", () => {
  it.each([
    ["שער הגינה", "1"],
    ["  שער   הגינה ", "1"],
    ["GARDEN gate", "1"],
    ["הרחוב", "2"],
    ["street gate", "2"],
  ])("resolves %s to its own output", (spoken, output) => {
    expect(target(spoken)).toBe(output);
  });

  it("treats composed and decomposed Unicode as the same name", () => {
    const cafe = parseRegistry([{ ...gardenGate, spokenName: "Caf\u00e9" }, streetGate]);
    expect(cafe.resolve("cafe\u0301").kind).toBe("match");
  });

  it.each(["השער", "שער", "החניה", "Gate", "the gate", "שני השערים"])(
    "asks for clarification for %s",
    (spoken) => expect(target(spoken)).toBe("generic"),
  );

  it.each([
    "שער הגג",
    "הגינ",
    "שער הגינה והרחוב",
    "gardn gate",
    "garden",
    "DEVICE1",
    "DEVICE1:2",
    "*",
    "Garden",
  ])("does not match %s", (spoken) => expect(target(spoken)).toBe("unknown"));
});

const rejects = (first: object, second: object) =>
  expect(() =>
    parseRegistry([
      { ...gardenGate, ...first },
      { ...streetGate, ...second },
    ]),
  ).toThrow();

describe("unsafe configuration", () => {
  it("rejects the same spoken name", () => rejects({}, { spokenName: " שער  הגינה " }));
  it("rejects an alias that is the name of the other gate", () =>
    rejects({}, { aliases: ["GARDEN GATE"] }));
  it("rejects the same target", () => rejects({}, { target: gardenGate.target }));
  it("rejects the same target when the default output is not written", () =>
    rejects({}, { target: { deviceId: "DEVICE1" } }));
  it("rejects a generic reference as a name", () => rejects({ aliases: ["השער"] }, {}));
  it("rejects a provider identifier as a name", () => rejects({ aliases: ["device1"] }, {}));
  it("rejects an empty label", () => rejects({ aliases: ["  "] }, {}));
  it("rejects a control character", () => rejects({ appName: "Garden\u202e" }, {}));
  it("rejects a label that is too long", () => rejects({ spokenName: "a".repeat(129) }, {}));
  it("rejects an unsafe device identifier", () =>
    rejects({ target: { deviceId: "../users", outputId: "1" } }, {}));
  it("rejects one gate only", () => expect(() => parseRegistry([gardenGate])).toThrow());
  it("rejects an unknown field in a gate or a target", () => {
    rejects({ note: "x" }, {});
    rejects({ target: { ...gardenGate.target, note: "x" } }, {});
  });
  it("rejects output 0", () => rejects({ target: { deviceId: "D", outputId: "0" } }, {}));
  it("rejects three gates", () => {
    const third = { ...gardenGate, spokenName: "third", aliases: [], target: { deviceId: "D3" } };
    expect(() => parseRegistry([gardenGate, streetGate, third])).toThrow();
  });
  it("does not put private values in the error", () => {
    const unsafe = { ...gardenGate, target: { DEVICE77: "1" } };
    expect(() => parseRegistry([unsafe, streetGate])).toThrow(/^(?!.*DEVICE77)/);
  });
});
