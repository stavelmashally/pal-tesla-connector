import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { z } from "zod";

import { checkLiveMappings } from "./lib/live-check.ts";
import {
  type Mode,
  parseMode,
  privatePath,
  readPrivate,
  readRegistry,
  run,
  writePrivate,
} from "./lib/private-files.ts";

const accessSchema = z.object({
  publicUrl: z.url({ protocol: /^https$/ }),
  ownerPassphrase: z.string().min(32),
  adminToken: z.string().min(32),
});

/** Keeps the access secrets between deployments. The first deployment makes them. */
function loadAccess(mode: Mode, url: string | undefined): z.infer<typeof accessSchema> {
  const name = `access.${mode}.json`;
  const stored = accessSchema.partial().parse(readPrivate(name) ?? {});
  const publicUrl = url ?? stored.publicUrl;
  if (!publicUrl) {
    throw new Error(
      `Give the public URL one time: pnpm deploy:${mode} --url https://gate-connector-${mode}.<account>.workers.dev`,
    );
  }
  const access = accessSchema.parse({
    publicUrl: new URL(publicUrl).origin,
    ownerPassphrase: stored.ownerPassphrase ?? randomBytes(32).toString("base64url"),
    adminToken: stored.adminToken ?? randomBytes(32).toString("base64url"),
  });
  writePrivate(name, access);
  return access;
}

async function confirmLive(): Promise<void> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(
    'After this deployment, Grok can open the two gates above. Type "deploy live" to continue: ',
  );
  terminal.close();
  if (answer.trim() !== "deploy live") throw new Error("The deployment was cancelled");
}

run(async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { url: { type: "string" } },
  });
  const mode = parseMode(positionals[0]);

  let liveSecrets = {};
  let registry = readRegistry(mode);
  if (mode === "live") {
    const live = await checkLiveMappings();
    await confirmLive();
    registry = live.registry;
    liveSecrets = { PALGATE_SESSION: JSON.stringify(live.session) };
  }
  if (!registry) {
    throw new Error("No .private/registry.mock.json. Run pnpm palgate:link, or see docs/guide.md.");
  }

  const access = loadAccess(mode, values.url);
  const secretsFile = `secrets.${mode}.json`;
  writePrivate(secretsFile, {
    PUBLIC_URL: access.publicUrl,
    OWNER_PASSPHRASE: access.ownerPassphrase,
    ADMIN_TOKEN: access.adminToken,
    GATE_REGISTRY: JSON.stringify(registry.bindings),
    ...liveSecrets,
  });
  try {
    const { status } = spawnSync(
      "wrangler",
      ["deploy", "--config", `wrangler.${mode}.jsonc`, "--secrets-file", privatePath(secretsFile)],
      { stdio: "inherit" },
    );
    if (status !== 0) throw new Error("Wrangler did not complete the deployment");
  } finally {
    rmSync(privatePath(secretsFile), { force: true });
  }
  console.log(`\nConnector URL: ${access.publicUrl}/mcp`);
  console.log(`The owner passphrase is in .private/access.${mode}.json`);
});
