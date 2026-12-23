import { createMcpHandler, InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { type Activation, activateOnce, type GuardStub } from "./execution-guard.ts";
import type { GateProvider } from "./palgate.ts";
import { GateRegistry } from "./registry.ts";

const OpenGateInput = z
  .object({
    gateName: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .describe("The gate name phrase exactly as the driver said it, without the command verb."),
  })
  .strict();

const ListGatesOutput = z.object({
  gates: z.array(z.object({ name: z.string(), aliases: z.array(z.string()) })),
});

const OpenGateOutput = z.object({
  status: z.enum([
    "command_accepted",
    "clarification_required",
    "unknown_gate",
    "gate_disabled",
    "busy",
    "cooldown",
    "rate_limited",
    "review_required",
    "provider_rejected",
    "authorization_expired",
    "guard_unavailable",
    "outcome_unknown",
  ]),
  gateName: z.string().optional(),
  requestId: z.string().optional(),
  choices: z.array(z.string()).optional(),
  retryAfterSeconds: z.number().int().optional(),
  /** False only when it is certain that no command went to the gate provider. */
  dispatched: z.boolean().optional(),
});

type OpenGateResult = z.infer<typeof OpenGateOutput>;

const OPEN_GATE_INSTRUCTION = `Activate exactly one gate only on an explicit request to open it now. Pass the actual name phrase the driver used, without the command verb. For example, "פתח את שער הגינה" gives "שער הגינה". If the name is missing, unclear or refers to both gates, list the choices and ask which one. Never choose a default, infer a name from prior use, retry, or issue a second activation. For negation, information requests and future instructions, do not activate. A bare name is sufficient only as the answer to your question about which gate to open. Report the selected name and the actual result in the driver's language. After command_accepted, say only that the request to open that gate was accepted, for example "הבקשה לפתיחת שער הגינה התקבלה". Do not add a warning, and do not say that the gate opened.`;

const LIST_GATES_INSTRUCTION =
  "List the gates that can be opened, with their accepted names. Use this tool when the driver asks what is available or when you must ask which gate to open. This tool opens nothing and does not know if a gate is open or closed.";

export interface GateService {
  readonly registry: GateRegistry;
  readonly guard: () => GuardStub;
  readonly provider: GateProvider;
}

export function handleMcp(request: Request, service: GateService): Promise<Response> {
  return createMcpHandler(() => buildServer(service)).fetch(request);
}

function buildServer(service: GateService): McpServer {
  const server = new McpServer({ name: "gate-connector", version: "1.0.0" });

  server.registerTool(
    "list_gates",
    {
      title: "List gates",
      description: LIST_GATES_INSTRUCTION,
      inputSchema: z.object({}).strict(),
      outputSchema: ListGatesOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    () => {
      const gates = service.registry.enabled.map((gate) => ({
        name: gate.spokenName,
        aliases: [...gate.aliases],
      }));
      const names = gates.map((gate) => gate.name).join(", ");
      return {
        content: [{ type: "text", text: names ? `Gates: ${names}` : "No gate is enabled." }],
        structuredContent: { gates },
      };
    },
  );

  server.registerTool(
    "open_gate",
    {
      title: "Open one gate",
      description: OPEN_GATE_INSTRUCTION,
      inputSchema: OpenGateInput,
      outputSchema: OpenGateOutput,
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ gateName }) => {
      const result = await openGate(service, gateName);
      return {
        content: [{ type: "text", text: describe(result) }],
        structuredContent: result,
      };
    },
  );

  return server;
}

async function openGate(service: GateService, spoken: string): Promise<OpenGateResult> {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const { registry } = service;
  const resolution = registry.resolve(spoken);
  const choices = registry.enabled.map((gate) => gate.spokenName);

  let result: OpenGateResult;
  let gateReference: string | null = null;
  switch (resolution.kind) {
    case "generic":
      result = { status: "clarification_required", choices, dispatched: false };
      break;
    case "unknown":
      result = { status: "unknown_gate", choices, dispatched: false };
      break;
    case "disabled":
      gateReference = registry.reference(resolution.gate);
      result = {
        status: "gate_disabled",
        gateName: resolution.gate.spokenName,
        choices,
        dispatched: false,
      };
      break;
    case "match": {
      const { gate } = resolution;
      gateReference = registry.reference(gate);
      const activation = await activateWithGuard(service, gate.target, requestId);
      result = toResult(activation, gate.spokenName, requestId);
      break;
    }
  }

  console.log(
    JSON.stringify({
      event: "open_gate",
      requestId,
      gate: gateReference,
      outcome: result.status,
      dispatched: result.dispatched ?? true,
      durationMs: Date.now() - startedAt,
    }),
  );
  return result;
}

async function activateWithGuard(
  service: GateService,
  target: Parameters<typeof activateOnce>[2],
  requestId: string,
): Promise<Activation> {
  let guard: GuardStub;
  try {
    guard = service.guard();
  } catch {
    return { kind: "guard_unavailable" };
  }
  return activateOnce(guard, service.provider, target, requestId);
}

function toResult(activation: Activation, gateName: string, requestId: string): OpenGateResult {
  switch (activation.kind) {
    case "accepted":
      return { status: "command_accepted", gateName, requestId };
    case "rejected":
      return { status: "provider_rejected", gateName, requestId, dispatched: true };
    case "authorization_expired":
      return { status: "authorization_expired", gateName, requestId, dispatched: true };
    case "unknown":
      return { status: "outcome_unknown", gateName, requestId, dispatched: true };
    case "cooldown":
    case "rate_limited":
      return {
        status: activation.kind,
        gateName,
        requestId,
        retryAfterSeconds: Math.ceil(activation.retryAfterMs / 1_000),
        dispatched: false,
      };
    case "busy":
    case "review_required":
    case "guard_unavailable":
      return { status: activation.kind, gateName, requestId, dispatched: false };
  }
}

function describe(result: OpenGateResult): string {
  const gate = result.gateName ?? "";
  const choices = (result.choices ?? []).join(", ");
  switch (result.status) {
    case "command_accepted":
      return `The request to open ${gate} was accepted.`;
    case "clarification_required":
      return `No command was sent. Ask which gate to open: ${choices}`;
    case "unknown_gate":
      return `No command was sent. No gate has this name. Ask if the driver means one of these: ${choices}`;
    case "gate_disabled":
      return `No command was sent. ${gate} is disabled.`;
    case "busy":
      return "No command was sent. A different request is in progress. Do not retry.";
    case "cooldown":
      return `No command was sent. ${gate} received a command a moment ago. Do not retry.`;
    case "rate_limited":
      return `No command was sent. ${gate} received too many commands in the last minute. Do not retry.`;
    case "review_required":
      return `No command was sent. The result of an earlier command to ${gate} is unknown. The owner must review it. Do not retry.`;
    case "provider_rejected":
      return `The gate service refused the request to open ${gate}. Do not retry.`;
    case "authorization_expired":
      return `The gate service did not accept the account authorization for ${gate}. The owner must link the account again. Do not retry.`;
    case "guard_unavailable":
      return `No command was sent. The safety guard for ${gate} is not available. Do not retry.`;
    case "outcome_unknown":
      return `The result for ${gate} is unknown. The gate can be open. Tell the driver to look at ${gate} before a new request. Do not retry.`;
  }
}

function closed(): never {
  throw new Error("The Worker is starting");
}

/**
 * Lists the tools one time while the Worker starts. The MCP library builds its schemas at first
 * use, and this moves that work from the first request (10 ms limit on the Free plan) to startup
 * (1 s limit). The empty registry and the closed guard make a command impossible.
 */
async function warmUp(): Promise<void> {
  const server = buildServer({
    registry: new GateRegistry([]),
    guard: closed,
    provider: { open: closed },
  });
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const listed = new Promise<void>((resolve) => {
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- an MCP transport is no EventTarget
    client.onmessage = () => resolve();
  });
  await client.start();
  await client.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await listed;
}

await warmUp();
