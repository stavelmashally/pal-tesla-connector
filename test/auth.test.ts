import { reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import {
  authorizeUrl,
  connect,
  guard,
  login,
  mockCalls,
  mockWorker,
  openGate,
  origin,
  register,
  submitPassphrase,
  workerWith,
} from "./client.ts";
import { testSettings } from "./settings.ts";

afterEach(() => reset());

const openRequest = (headers: Record<string, string>, base = origin) =>
  new Request(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "open_gate", arguments: { gateName: "הגינה" } },
    }),
  });

const provider = { open: async () => ({ kind: "accepted" as const }) };

describe("MCP access", () => {
  it.each([
    {},
    { authorization: "Bearer wrong" },
    { authorization: `Bearer ${testSettings.OWNER_PASSPHRASE}` },
  ])("rejects %o and tells the client where to sign in", async (headers) => {
    const response = await mockWorker(openRequest(headers as Record<string, string>));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
    expect(await mockCalls()).toEqual([]);
  });

  it("rejects an other host and an other browser origin", async () => {
    const authorization = `Bearer ${await login()}`;
    const wrongHost = await mockWorker(openRequest({ authorization }, "https://other.example"));
    expect(wrongHost.status).toBe(421);
    const wrongOrigin = await mockWorker(
      openRequest({ authorization, origin: "https://evil.example" }),
    );
    expect(wrongOrigin.status).toBe(403);
    expect(await mockCalls()).toEqual([]);
  });

  it("stops old tokens when the owner changes the passphrase", async () => {
    const authorization = `Bearer ${await login()}`;
    const rotated = workerWith(
      { OWNER_PASSPHRASE: "a-new-passphrase-0123456789-0123456789" },
      provider,
    );
    expect((await rotated(openRequest({ authorization }))).status).toBe(401);
    expect((await mockWorker(openRequest({ authorization }))).status).toBe(200);
  });

  it("rejects a token that was made for a different server", async () => {
    const authorization = `Bearer ${await login()}`;
    const other = workerWith({ PUBLIC_URL: "https://other.example" }, provider);
    const response = await other(openRequest({ authorization }, "https://other.example"));
    expect(response.status).toBe(401);
  });

  it("accepts a browser origin from the allow list", async () => {
    const authorization = `Bearer ${await login()}`;
    const response = await mockWorker(openRequest({ authorization, origin: "https://grok.com" }));
    expect(response.status).toBe(200);
  });

  it.each([
    ["HTTP", { PUBLIC_URL: "http://gates.example" }],
    ["a short passphrase", { OWNER_PASSPHRASE: "short" }],
    ["one secret for two uses", { ADMIN_TOKEN: testSettings.OWNER_PASSPHRASE }],
  ])("does not operate with %s", async (_, settings) => {
    expect((await workerWith(settings, provider)(openRequest({}))).status).toBe(503);
  });

  it.each(["PUBLIC_URL", "OWNER_PASSPHRASE", "ADMIN_TOKEN", "GATE_REGISTRY"] as const)(
    "does not operate without %s",
    async (name) => {
      const response = await workerWith({ [name]: undefined }, provider)(openRequest({}));
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("Service is not configured");
    },
  );
});

describe("owner login", () => {
  const verifier = "verifier-0123456789-0123456789-0123456789-0123456789";

  it("publishes the metadata that a connector needs", async () => {
    const resource = await mockWorker(
      new Request(`${origin}/.well-known/oauth-protected-resource/mcp`),
    );
    expect(await resource.json()).toMatchObject({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
    });
    const server = await mockWorker(
      new Request(`${origin}/.well-known/oauth-authorization-server`),
    );
    expect(await server.json()).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      registration_endpoint: `${origin}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("gives no code for a wrong passphrase", async () => {
    const { url } = await authorizeUrl(verifier);
    const response = await submitPassphrase(url, "wrong");
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  });

  it("shows the destination and blocks frames", async () => {
    const { url } = await authorizeUrl(verifier);
    const response = await mockWorker(new Request(url));
    expect(await response.text()).toContain("<strong>grok.com</strong>");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it.each([
    ["https://evil.example/cb"],
    ["https://grok.com.evil.example/cb"],
    ["http://grok.com/cb"],
    ["https://user@grok.com/cb"],
    ["https://grok.com/cb", "https://evil.example/cb"],
  ])("refuses to register %s", async (...redirects) =>
    expect((await register(...redirects)).status).toBe(400),
  );
});

const admin = (path: string, token: string, body?: unknown) =>
  mockWorker(
    new Request(`${origin}/admin/${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );

describe("owner administration", () => {
  it("does not accept an MCP token or the passphrase", async () => {
    const token = await login();
    for (const secret of [token, testSettings.OWNER_PASSPHRASE, ""]) {
      for (const path of ["ledger", "mock-calls"]) {
        expect((await admin(path, secret)).status).toBe(401);
      }
    }
  });

  it("clears only an uncertain command and shows no identifier", async () => {
    const id = crypto.randomUUID();
    await guard().reserve(id, "DEVICE1:1");
    expect((await admin("review", testSettings.ADMIN_TOKEN, { requestId: id })).status).toBe(409);
    await guard().settle(id, "uncertain");

    const ledger = await (await admin("ledger", testSettings.ADMIN_TOKEN)).text();
    expect(JSON.parse(ledger).entries).toMatchObject([
      { gateName: "שער הגינה", state: "uncertain" },
    ]);
    expect(ledger).not.toContain("DEVICE1");

    expect((await admin("review", testSettings.ADMIN_TOKEN, { requestId: id })).status).toBe(200);
    const client = await connect(await login());
    expect((await openGate(client, "הגינה")).status).toBe("cooldown");
  });
});
