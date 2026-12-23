import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type PalGateSession, sessionSchema } from "../../src/palgate-protocol.ts";
import { type GateRegistry, parseRegistry } from "../../src/registry.ts";

export type Mode = "mock" | "live";

const DIRECTORY = join(import.meta.dirname, "../../.private");

export function privatePath(name: string): string {
  return join(DIRECTORY, name);
}

export function writePrivate(name: string, value: unknown): void {
  mkdirSync(DIRECTORY, { recursive: true, mode: 0o700 });
  writeFileSync(privatePath(name), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(privatePath(name), 0o600);
}

export function readPrivate(name: string): unknown {
  if (!existsSync(privatePath(name))) return undefined;
  try {
    return JSON.parse(readFileSync(privatePath(name), "utf8"));
  } catch {
    throw new Error(`.private/${name} is not valid JSON`);
  }
}

export function readSession(): PalGateSession | undefined {
  const stored = readPrivate("session.json");
  if (stored === undefined) return undefined;
  const session = sessionSchema.safeParse(stored);
  if (!session.success) throw new Error(".private/session.json is not valid. Link again.");
  return session.data;
}

export function readRegistry(mode: Mode): GateRegistry | undefined {
  const stored = readPrivate(`registry.${mode}.json`);
  return stored === undefined ? undefined : parseRegistry(stored);
}

export function parseMode(value: string | undefined): Mode {
  if (value === "mock" || value === "live") return value;
  throw new Error('Give the deployment: "mock" or "live"');
}

export function run(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The command failed");
    process.exitCode = 1;
  });
}
