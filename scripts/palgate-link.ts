import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import qrcode from "qrcode-terminal";

import type { PalGateSession } from "../src/palgate-protocol.ts";
import {
  type GateBinding,
  isGenericReference,
  isLabel,
  parseRegistry,
  targetKey,
} from "../src/registry.ts";
import { listGates, waitForLink } from "./lib/palgate-account.ts";
import { readRegistry, readSession, run, writePrivate } from "./lib/private-files.ts";
import { type DiscoveredGate, maskTarget, toMockBindings } from "./lib/provisioning.ts";

const terminal = createInterface({ input: process.stdin, output: process.stdout });

async function ask(question: string, fallback = ""): Promise<string> {
  const answer = (
    await terminal.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)
  ).trim();
  return answer || fallback;
}

async function confirm(question: string): Promise<boolean> {
  return (await ask(`${question} Type "yes" to confirm`)).toLowerCase() === "yes";
}

async function link(): Promise<PalGateSession> {
  const linkId = randomUUID();
  console.log("On the iPhone, open PalGate, select Device Linking, and scan this code:\n");
  qrcode.generate(JSON.stringify({ id: linkId }), { small: true });
  const session = await waitForLink(linkId);
  writePrivate("session.json", session);
  console.log("The account is linked.\n");
  return session;
}

async function chooseTwo(gates: readonly DiscoveredGate[]): Promise<DiscoveredGate[]> {
  for (;;) {
    const answer = await ask("Type the numbers of the two gates, for example 1,2");
    const numbers = new Set(answer.split(",").map(Number));
    const chosen = [...numbers].flatMap((number) => gates[number - 1] ?? []);
    if (numbers.size === 2 && chosen.length === 2) return chosen;
    console.log("Select two different numbers from the list.");
  }
}

async function askLabel(question: string, fallback = ""): Promise<string> {
  for (;;) {
    const answer = await ask(question, fallback);
    if (isLabel(answer)) return answer;
    console.log("Type a name with 1 to 128 visible characters.");
  }
}

async function describeGate(
  gate: DiscoveredGate,
  previous: GateBinding | undefined,
): Promise<GateBinding> {
  console.log(`\nGate ${maskTarget(gate.target)}`);
  const appName =
    gate.appName ??
    (await askLabel("PalGate gave no name. Copy the name from the iPhone", previous?.appName));
  console.log(`Name in the app: ${appName}`);
  if (previous && previous.appName !== appName) {
    console.log(`The name in the app changed. It was: ${previous.appName}`);
  }
  const suggestion = previous?.spokenName ?? (isGenericReference(appName) ? "" : appName);
  const spokenName = await askLabel("Spoken name", suggestion);
  const aliases = await ask(
    "Other accepted names in Hebrew or English, with commas (- for none)",
    previous?.aliases.join(", "),
  );
  return {
    appName,
    spokenName,
    aliases:
      aliases === "-"
        ? []
        : aliases
            .split(",")
            .map((alias) => alias.trim())
            .filter(Boolean),
    target: gate.target,
    enabled: false,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { relink: { type: "boolean", default: false } } });
  const previous = readRegistry("live");
  const session = (values.relink ? undefined : readSession()) ?? (await link());

  const discovered = await listGates(session);
  const eligible = discovered.filter((gate) => !gate.localOnly);
  for (const gate of discovered.filter((candidate) => candidate.localOnly)) {
    console.log(
      `Not available: ${gate.appName ?? "(no name)"}, ${maskTarget(gate.target)}. PalGate permits it only near the gate.`,
    );
  }
  eligible.forEach((gate, index) => {
    console.log(`${index + 1}. ${gate.appName ?? "(no name)"}, ${maskTarget(gate.target)}`);
  });
  if (eligible.length < 2) {
    throw new Error(
      `Two gates are necessary, but the account can use ${eligible.length} through the cloud. Ask the gate administrator for access and for the Linked Device permission. The mock mode stays available.`,
    );
  }

  const chosen = await chooseTwo(eligible);
  let bindings: GateBinding[];
  for (;;) {
    bindings = [];
    for (const gate of chosen) {
      bindings.push(await describeGate(gate, previous?.findByTargetKey(targetKey(gate.target))));
    }
    try {
      parseRegistry(bindings);
    } catch (error) {
      console.log(`\n${error instanceof Error ? error.message : "Invalid names"}. Try again.`);
      continue;
    }
    if (await confirm("\nDo the two spoken names sound clearly different?")) break;
  }

  console.table(
    bindings.map((gate) => ({
      "Spoken name": gate.spokenName,
      "Name in the app": gate.appName,
      "Other names": gate.aliases.join(", "),
      Target: maskTarget(gate.target),
    })),
  );
  const reviewed: GateBinding[] = [];
  for (const gate of bindings) {
    const enabled = await confirm(`Is ${gate.spokenName} the gate ${maskTarget(gate.target)}?`);
    reviewed.push({ ...gate, enabled });
  }
  writePrivate("registry.live.json", reviewed);
  writePrivate("registry.mock.json", toMockBindings(reviewed));
  console.log("\nSaved in .private/. No gate received a command. Next: pnpm palgate:verify");
}

run(() => main().finally(() => terminal.close()));
