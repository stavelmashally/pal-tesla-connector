import { z } from "zod";

const MAX_LABEL_LENGTH = 128;

/** References that name no particular gate. They always lead to clarification. */
const GENERIC_REFERENCES = [
  "שער",
  "השער",
  "שערים",
  "השערים",
  "שני השערים",
  "שניהם",
  "חניה",
  "החניה",
  "חנייה",
  "החנייה",
  "gate",
  "the gate",
  "my gate",
  "gates",
  "the gates",
  "both",
  "both gates",
  "parking",
  "the parking",
];

/** One rule for registered labels and for spoken input. Only English letters are case folded. */
export function normalizeName(value: string): string {
  return value
    .normalize("NFC")
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

const genericNames = new Set(GENERIC_REFERENCES.map(normalizeName));

export function isGenericReference(value: string): boolean {
  return genericNames.has(normalizeName(value));
}

const labelSchema = z
  .string()
  .max(MAX_LABEL_LENGTH)
  .refine((value) => value.trim().length > 0, "label is empty")
  .refine((value) => !/\p{C}/u.test(value), "label contains control characters");

const identifierSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "unsafe provider identifier");

const targetSchema = z
  .object({
    deviceId: identifierSchema,
    outputId: z
      .string()
      .regex(/^[1-9][0-9]?$/, "output must be a number from 1 to 99")
      .optional(),
  })
  .strict();

const bindingSchema = z
  .object({
    appName: labelSchema,
    spokenName: labelSchema,
    aliases: z.array(labelSchema).max(20),
    target: targetSchema,
    enabled: z.boolean(),
  })
  .strict();

export function isLabel(value: unknown): value is string {
  return labelSchema.safeParse(value).success;
}

export function isTarget(value: unknown): value is GateTarget {
  return targetSchema.safeParse(value).success;
}

export type GateTarget = Readonly<z.infer<typeof targetSchema>>;

export interface GateBinding {
  readonly appName: string;
  readonly spokenName: string;
  readonly aliases: readonly string[];
  readonly target: GateTarget;
  readonly enabled: boolean;
}

/** PalGate opens output 1 when no output is given, so both spellings are one physical target. */
export function targetOutput(target: GateTarget): string {
  return target.outputId ?? "1";
}

export function targetKey(target: GateTarget): string {
  return `${target.deviceId}:${targetOutput(target)}`;
}

export type Resolution =
  | { readonly kind: "match"; readonly gate: GateBinding }
  | { readonly kind: "disabled"; readonly gate: GateBinding }
  | { readonly kind: "generic" }
  | { readonly kind: "unknown" };

export class GateRegistry {
  readonly bindings: readonly GateBinding[];
  readonly #byName: ReadonlyMap<string, GateBinding>;

  constructor(bindings: readonly GateBinding[]) {
    this.bindings = bindings;
    this.#byName = indexNames(bindings);
  }

  get enabled(): readonly GateBinding[] {
    return this.bindings.filter((gate) => gate.enabled);
  }

  resolve(spoken: string): Resolution {
    if (isGenericReference(spoken)) return { kind: "generic" };
    const gate = this.#byName.get(normalizeName(spoken));
    if (!gate) return { kind: "unknown" };
    return { kind: gate.enabled ? "match" : "disabled", gate };
  }

  /** A log label that carries no name and no provider identifier. */
  reference(gate: GateBinding): string {
    return `gate-${this.bindings.indexOf(gate) + 1}`;
  }

  findByTargetKey(key: string): GateBinding | undefined {
    return this.bindings.find((gate) => targetKey(gate.target) === key);
  }
}

function indexNames(bindings: readonly GateBinding[]): Map<string, GateBinding> {
  const targets = new Set(bindings.map((gate) => targetKey(gate.target)));
  if (targets.size !== bindings.length) {
    throw new Error("Unsafe registry: two gates use the same physical target");
  }

  const identifiers = new Set(
    bindings.flatMap((gate) => [gate.target.deviceId, targetKey(gate.target)]).map(normalizeName),
  );
  const index = new Map<string, GateBinding>();
  for (const gate of bindings) {
    for (const label of [gate.spokenName, ...gate.aliases]) {
      const name = normalizeName(label);
      if (genericNames.has(name)) {
        throw new Error("Unsafe registry: a generic reference cannot name one gate");
      }
      if (identifiers.has(name)) {
        throw new Error("Unsafe registry: a provider identifier cannot be a spoken name");
      }
      const owner = index.get(name);
      if (owner && owner !== gate) {
        throw new Error("Unsafe registry: two gates share a spoken name or alias");
      }
      index.set(name, gate);
    }
  }
  return index;
}

const registrySchema = z.array(bindingSchema).length(2, "the registry must hold exactly two gates");

export function parseRegistry(value: unknown): GateRegistry {
  const parsed = registrySchema.safeParse(value);
  if (!parsed.success) {
    // A Zod message can quote a private value, so the error has only the place and the code.
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.code}`);
    throw new Error(`Invalid registry: ${issues.join("; ")}`);
  }
  return new GateRegistry(parsed.data);
}
