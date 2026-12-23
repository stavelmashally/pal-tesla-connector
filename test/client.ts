import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";

import { createWorker } from "../src/index.ts";
import type { MockEnv } from "../src/index.mock.ts";
import type { GateProvider } from "../src/palgate.ts";
import { testSettings } from "./settings.ts";

export const testEnv = env as unknown as MockEnv;
export const origin = testSettings.PUBLIC_URL;
export const redirectUri = "https://grok.com/connectors/callback";

type Fetch = (request: Request) => Promise<Response>;

/** The deployed entry point of the mock Worker. */
export const mockWorker: Fetch = (request) =>
  (exports as unknown as { default: Fetcher }).default.fetch(request);

/** The same Worker code with other settings or an other provider. */
export function workerWith(
  overrides: Partial<Record<keyof MockEnv, unknown>>,
  provider?: GateProvider,
): Fetch {
  return async (request) => {
    const ctx = createExecutionContext();
    const worker = createWorker<MockEnv>(() => {
      if (!provider) throw new Error("no provider");
      return provider;
    });
    const response = await worker.fetch(request, { ...testEnv, ...overrides } as MockEnv, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };
}

export async function register(...redirects: string[]): Promise<Response> {
  return mockWorker(
    new Request(`${origin}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Grok",
        redirect_uris: redirects.length > 0 ? redirects : [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );
}

export async function authorizeUrl(verifier: string): Promise<{ url: URL; clientId: string }> {
  const { client_id: clientId } = await (await register()).json<{ client_id: string }>();
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const url = new URL(`${origin}/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    scope: "gates",
    resource: `${origin}/mcp`,
  }).toString();
  return { url, clientId };
}

export function submitPassphrase(url: URL, passphrase: string): Promise<Response> {
  return mockWorker(
    new Request(url, {
      method: "POST",
      body: new URLSearchParams({ passphrase }),
      redirect: "manual",
    }),
  );
}

/** The full owner login, as Grok does it. */
export async function login(): Promise<string> {
  const verifier = "verifier-0123456789-0123456789-0123456789-0123456789";
  const { url, clientId } = await authorizeUrl(verifier);
  const approved = await submitPassphrase(url, testSettings.OWNER_PASSPHRASE);
  const code = new URL(approved.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const response = await mockWorker(
    new Request(`${origin}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    }),
  );
  const { access_token: token } = await response.json<{ access_token: string }>();
  if (!token) throw new Error("login failed");
  return token;
}

export async function connect(token: string, worker: Fetch = mockWorker): Promise<Client> {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: (input, init) => worker(new Request(input, init)),
    }),
  );
  return client;
}

export async function openGate(
  client: Client,
  gateName: string,
): Promise<Record<string, unknown> & { status: string }> {
  const result = await client.callTool({ name: "open_gate", arguments: { gateName } });
  return result.structuredContent as Record<string, unknown> & { status: string };
}

/** The exact simulated commands as "device:output". */
export async function mockCalls(): Promise<string[]> {
  const calls = await testEnv.MOCK_CALL_LOG.getByName("owner").calls();
  return calls.map((call) => `${call.deviceId}:${call.outputId}`);
}

export function guard(): ReturnType<MockEnv["EXECUTION_GUARD"]["getByName"]> {
  return testEnv.EXECUTION_GUARD.getByName("owner");
}
