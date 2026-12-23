import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Client } from "@modelcontextprotocol/client";

import {
  connect,
  login,
  mockCalls,
  mockWorker,
  openGate,
  origin,
  testEnv,
  workerWith,
} from "./client.ts";
import { gardenGate, streetGate } from "./settings.ts";

let token: string;
let client: Client;

beforeEach(async () => {
  token = await login();
  client = await connect(token);
});
afterEach(() => reset());

const acceptingProvider = (calls: string[]) => ({
  open: async (target: { deviceId: string }) => {
    calls.push(target.deviceId);
    return { kind: "accepted" as const };
  },
});

describe("tool discovery", () => {
  it("shows two tools with strict inputs and truthful annotations", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual(["list_gates", "open_gate"]);
    const open = tools.find((tool) => tool.name === "open_gate");
    expect(open?.inputSchema).toMatchObject({
      required: ["gateName"],
      additionalProperties: false,
    });
    expect(Object.keys(open?.inputSchema.properties ?? {})).toEqual(["gateName"]);
    expect(open?.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
    expect(tools.find((tool) => tool.name === "list_gates")?.annotations).toMatchObject({
      readOnlyHint: true,
      idempotentHint: true,
    });
  });

  it("lists names and aliases without private identifiers and without a command", async () => {
    const result = await client.callTool({ name: "list_gates", arguments: {} });
    expect(result.structuredContent).toEqual({
      gates: [
        { name: "שער הגינה", aliases: ["הגינה", "Garden Gate"] },
        { name: "שער הרחוב", aliases: ["הרחוב", "Street Gate"] },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("DEVICE1");
    expect(await mockCalls()).toEqual([]);
  });
});

describe("open_gate", () => {
  it.each([
    ["שער הגינה", "DEVICE1:1", "שער הגינה"],
    ["הגינה", "DEVICE1:1", "שער הגינה"],
    ["garden gate", "DEVICE1:1", "שער הגינה"],
    ["שער הרחוב", "DEVICE1:2", "שער הרחוב"],
    ["הרחוב", "DEVICE1:2", "שער הרחוב"],
    ["Street gate", "DEVICE1:2", "שער הרחוב"],
  ])("%s sends one command to %s", async (spoken, target, name) => {
    const result = await openGate(client, spoken);
    expect(result).toEqual({
      status: "command_accepted",
      gateName: name,
      requestId: expect.any(String),
    });
    expect(await mockCalls()).toEqual([target]);
  });

  it("asks which gate, then opens only the gate in the answer", async () => {
    expect(await openGate(client, "השער")).toEqual({
      status: "clarification_required",
      choices: ["שער הגינה", "שער הרחוב"],
      dispatched: false,
    });
    expect(await mockCalls()).toEqual([]);
    expect((await openGate(client, "שער הרחוב")).status).toBe("command_accepted");
    expect(await mockCalls()).toEqual(["DEVICE1:2"]);
  });

  it.each(["שער הגג", "הגינ", "gardn gate", "DEVICE1", "DEVICE1:1", "שער הגינה ושער הרחוב"])(
    "%s sends no command",
    async (spoken) => {
      expect(await openGate(client, spoken)).toMatchObject({
        status: "unknown_gate",
        dispatched: false,
      });
      expect(await mockCalls()).toEqual([]);
    },
  );

  it.each([
    ["an extra field", { gateName: "שער הגינה", deviceId: "DEVICE1" }],
    ["a list of names", { gateName: ["שער הגינה", "שער הרחוב"] }],
    ["an empty name", { gateName: "  " }],
    ["no name", {}],
    ["a long name", { gateName: "a".repeat(129) }],
  ])("rejects %s and sends no command", async (_, input) => {
    const failed = await client.callTool({ name: "open_gate", arguments: input }).then(
      (result) => result.isError === true,
      () => true,
    );
    expect(failed).toBe(true);
    expect(await mockCalls()).toEqual([]);
  });

  it("does not open a disabled gate and does not offer it", async () => {
    const calls: string[] = [];
    const settings = {
      GATE_REGISTRY: JSON.stringify([gardenGate, { ...streetGate, enabled: false }]),
    };
    const limited = await connect(token, workerWith(settings, acceptingProvider(calls)));
    expect(await openGate(limited, "שער הרחוב")).toMatchObject({
      status: "gate_disabled",
      choices: ["שער הגינה"],
    });
    expect(calls).toEqual([]);
  });

  it("sends one command for ten concurrent calls with different aliases", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => openGate(client, i % 2 ? "הגינה" : "Garden gate")),
    );
    expect(results.filter((result) => result.status === "command_accepted")).toHaveLength(1);
    expect(await mockCalls()).toEqual(["DEVICE1:1"]);
  });

  it("sends one command for simultaneous requests for the two gates", async () => {
    const results = await Promise.all([openGate(client, "הגינה"), openGate(client, "הרחוב")]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["busy", "command_accepted"]);
    expect(await mockCalls()).toHaveLength(1);
  });

  it("reports an unknown result one time and then blocks that gate", async () => {
    let calls = 0;
    const failing = await connect(
      token,
      workerWith(
        {},
        {
          open: () => {
            calls += 1;
            return Promise.reject(new Error("connection lost"));
          },
        },
      ),
    );
    expect(await openGate(failing, "הגינה")).toMatchObject({
      status: "outcome_unknown",
      dispatched: true,
    });
    expect(await openGate(failing, "הגינה")).toMatchObject({
      status: "review_required",
      dispatched: false,
    });
    expect(calls).toBe(1);
  });

  it("sends no command when the guard is not available", async () => {
    const calls: string[] = [];
    const broken = {
      EXECUTION_GUARD: {
        getByName: () => ({ reserve: () => Promise.reject(new Error("down")) }),
      },
    };
    const unguarded = await connect(token, workerWith(broken, acceptingProvider(calls)));
    expect(await openGate(unguarded, "הגינה")).toMatchObject({
      status: "guard_unavailable",
      dispatched: false,
    });
    expect(calls).toEqual([]);
  });

  it("sends no command when the guard can not be reached", async () => {
    const calls: string[] = [];
    const missing = {
      EXECUTION_GUARD: {
        getByName: () => {
          throw new Error("down");
        },
      },
    };
    const unguarded = await connect(token, workerWith(missing, acceptingProvider(calls)));
    expect((await openGate(unguarded, "הגינה")).status).toBe("guard_unavailable");
    expect(calls).toEqual([]);
  });

  it.each([
    ["accepted", "command_accepted", undefined, /The request to open שער הגינה was accepted\./],
    ["rejected", "provider_rejected", true, /refused/],
    ["authorization_expired", "authorization_expired", true, /link the account again/],
    ["unknown", "outcome_unknown", true, /can be open/],
  ] as const)("reports %s truthfully", async (kind, status, dispatched, text) => {
    const reporting = await connect(token, workerWith({}, { open: async () => ({ kind }) }));
    const result = await reporting.callTool({
      name: "open_gate",
      arguments: { gateName: "הגינה" },
    });
    const structured = result.structuredContent as { status: string; dispatched?: boolean };
    expect(structured.status).toBe(status);
    expect(structured.dispatched).toBe(dispatched);
    const spoken = JSON.stringify(result.content);
    expect(spoken).toMatch(text);
    expect(spoken).not.toMatch(/No command was sent|is open/);
  });

  it("writes no name and no identifier in the log", async () => {
    const log = vi.spyOn(console, "log");
    await openGate(client, "שער הגינה");
    await openGate(client, "private words");
    const lines = log.mock.calls.flat().join("\n");
    log.mockRestore();
    expect(lines).toContain('"outcome":"command_accepted"');
    expect(lines).toContain('"gate":"gate-1"');
    expect(lines).not.toMatch(/DEVICE1|הגינה|private words/);
  });
});

it("a 2025 protocol client can initialize without a session", async () => {
  const response = await mockWorker(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "old", version: "1" },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("mcp-session-id")).toBeNull();
  expect(await response.text()).toContain('"protocolVersion":"2025-06-18"');
});

it("the mock refuses to start with live credentials", async () => {
  const { default: mock } = await import("../src/index.mock.ts");
  const response = await mock.fetch(
    new Request(`${origin}/mcp`),
    { ...testEnv, PALGATE_SESSION: "{}" },
    {} as ExecutionContext,
  );
  expect(response.status).toBe(503);
});
