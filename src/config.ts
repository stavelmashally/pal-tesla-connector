import { z } from "zod";

import type { ExecutionGuard } from "./execution-guard.ts";
import { type GateRegistry, parseRegistry } from "./registry.ts";

export interface BaseEnv {
  OAUTH_KV: KVNamespace;
  EXECUTION_GUARD: DurableObjectNamespace<ExecutionGuard>;
  PUBLIC_URL?: string;
  OWNER_PASSPHRASE?: string;
  ADMIN_TOKEN?: string;
  GATE_REGISTRY?: string;
  ALLOWED_REDIRECT_HOSTS?: string;
  ALLOWED_ORIGINS?: string;
}

const secretSchema = z.string().min(32);
const listSchema = z
  .string()
  .default("")
  .transform((value) => value.split(",").map((item) => item.trim()))
  .transform((items) => items.filter((item) => item.length > 0));

const settingsSchema = z
  .object({
    PUBLIC_URL: z
      .url()
      .transform((value) => new URL(value))
      .refine(
        (url) => url.protocol === "https:" || url.hostname === "localhost",
        "PUBLIC_URL must use HTTPS",
      ),
    OWNER_PASSPHRASE: secretSchema,
    ADMIN_TOKEN: secretSchema,
    GATE_REGISTRY: z.string().min(1),
    ALLOWED_REDIRECT_HOSTS: listSchema,
    ALLOWED_ORIGINS: listSchema,
  })
  .refine((settings) => settings.OWNER_PASSPHRASE !== settings.ADMIN_TOKEN, {
    message: "OWNER_PASSPHRASE and ADMIN_TOKEN must be different",
  });

export interface Config {
  readonly origin: string;
  readonly ownerPassphrase: string;
  readonly adminToken: string;
  readonly registry: GateRegistry;
  readonly allowedRedirectHosts: readonly string[];
  readonly allowedOrigins: readonly string[];
}

/** Throws when a setting is missing or unsafe. The message never contains a value. */
export function loadConfig(env: BaseEnv): Config {
  const parsed = settingsSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".") || issue.message);
    throw new Error(`Invalid configuration: ${names.join(", ")}`);
  }
  const settings = parsed.data;
  return {
    origin: settings.PUBLIC_URL.origin,
    ownerPassphrase: settings.OWNER_PASSPHRASE,
    adminToken: settings.ADMIN_TOKEN,
    registry: parseRegistry(parseJson(settings.GATE_REGISTRY)),
    allowedRedirectHosts: settings.ALLOWED_REDIRECT_HOSTS,
    allowedOrigins: settings.ALLOWED_ORIGINS,
  };
}

/** The error of JSON.parse can quote the input, so it does not leave this function. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid configuration: a setting is not valid JSON");
  }
}
