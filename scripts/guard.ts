import { createInterface } from "node:readline/promises";

import { z } from "zod";

import { parseMode, readPrivate, run } from "./lib/private-files.ts";

const accessSchema = z.object({ publicUrl: z.url(), adminToken: z.string() });
const ledgerSchema = z.object({
  entries: z.array(
    z.object({
      requestId: z.string(),
      gateName: z.string(),
      reservedAt: z.number(),
      state: z.string(),
    }),
  ),
});
const callsSchema = z.object({
  calls: z.array(z.object({ deviceId: z.string(), outputId: z.string(), at: z.number() })),
});

run(async () => {
  const [modeName, command = "status"] = process.argv.slice(2);
  const mode = parseMode(modeName);
  const stored = readPrivate(`access.${mode}.json`);
  if (stored === undefined) throw new Error(`No ${mode} deployment. Run pnpm deploy:${mode}`);
  const access = accessSchema.parse(stored);

  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const response = await fetch(`${access.publicUrl}/admin/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${access.adminToken}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`The connector refused the request (HTTP ${response.status})`);
    return response.json();
  };

  if (command === "calls" && mode === "mock") {
    const { calls } = callsSchema.parse(await call("mock-calls"));
    console.table(calls.map((entry) => ({ ...entry, at: new Date(entry.at).toISOString() })));
    return;
  }

  const { entries } = ledgerSchema.parse(await call("ledger"));
  if (command === "status") {
    console.table(
      entries.map((entry) => ({ ...entry, reservedAt: new Date(entry.reservedAt).toISOString() })),
    );
    return;
  }
  if (command !== "review")
    throw new Error('Give a command: "status", "review" or, for mock, "calls"');

  const uncertain = entries.filter((entry) => entry.state === "uncertain");
  if (uncertain.length === 0) console.log("No command waits for review.");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  for (const entry of uncertain) {
    const time = new Date(entry.reservedAt).toLocaleString();
    const answer = await terminal.question(
      `${entry.gateName}, ${time}: the result is unknown. Look at the gate. Type "reviewed" to permit new commands: `,
    );
    if (answer.trim() !== "reviewed") continue;
    await call("review", { requestId: entry.requestId });
    console.log("The gate can receive new commands.");
  }
  terminal.close();
});
