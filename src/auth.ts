import {
  AuthorizationError,
  type AuthRequest,
  OAuthAuthorizationServer,
  OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";

import type { BaseEnv, Config } from "./config.ts";

const SCOPE = "gates";
const OWNER_ID = "owner";
const DAY_SECONDS = 24 * 60 * 60;

interface GrantProps {
  /** Fingerprint of the passphrase at login. A new passphrase stops all old grants. */
  readonly passphraseId: string;
}

export function mcpResource(config: Config): string {
  return `${config.origin}/mcp`;
}

export function createAuthorizationServer(config: Config): OAuthAuthorizationServer<BaseEnv> {
  return new OAuthAuthorizationServer<BaseEnv>({
    issuer: config.origin,
    resources: [mcpResource(config)],
    clientRegistrationEndpoint: `${config.origin}/oauth/register`,
    scopesSupported: [SCOPE],
    accessTokenTTL: 60 * 60,
    refreshTokenTTL: 90 * DAY_SECONDS,
    refreshTokenIdleTTL: 90 * DAY_SECONDS,
    clientRegistrationCallback: ({ clientMetadata }) => {
      const uris = clientMetadata["redirect_uris"];
      const allowed =
        Array.isArray(uris) &&
        uris.length > 0 &&
        uris.every((uri) => typeof uri === "string" && isAllowedRedirect(uri, config));
      return allowed
        ? undefined
        : { code: "invalid_redirect_uri", description: "The redirect host is not allowed" };
    },
  });
}

export function createResourceServer(
  config: Config,
  authorizationServer: OAuthAuthorizationServer<BaseEnv>,
  handler: (request: Request) => Promise<Response>,
): OAuthResourceServer<BaseEnv, GrantProps> {
  return new OAuthResourceServer<BaseEnv, GrantProps>({
    resourceMetadata: {
      resource: mcpResource(config),
      authorization_servers: [config.origin],
      resource_name: "Gate connector",
    },
    requiredScopes: [SCOPE],
    validateToken: (env) => async (resource, token) => {
      const validation = await authorizationServer.validateToken<GrantProps>(resource, token, env);
      if (!validation) return null;
      const current = await fingerprint(config.ownerPassphrase);
      return validation.props.passphraseId === current ? validation : null;
    },
    handler: { fetch: handler },
  });
}

export async function handleAuthorize(
  request: Request,
  env: BaseEnv,
  config: Config,
  authorizationServer: OAuthAuthorizationServer<BaseEnv>,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });
  }
  const oauth = authorizationServer.getOAuthApi(env);
  let authRequest: AuthRequest;
  try {
    // The form posts to the same URL. The request is parsed and validated again each time.
    authRequest = await oauth.parseAuthRequest(new Request(request.url));
  } catch (error) {
    if (error instanceof AuthorizationError) return page("Invalid authorization request", 400);
    throw error;
  }
  if (!isAllowedRedirect(authRequest.redirectUri, config)) {
    return page("The redirect host is not allowed", 400);
  }
  const redirectHost = new URL(authRequest.redirectUri).host;

  if (request.method === "GET") return loginPage(redirectHost);

  const form = await request.formData();
  const passphrase = form.get("passphrase");
  if (typeof passphrase !== "string" || !(await secretsMatch(passphrase, config.ownerPassphrase))) {
    return loginPage(redirectHost, "The passphrase is not correct.", 403);
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request: authRequest,
    userId: OWNER_ID,
    metadata: {},
    scope: [SCOPE],
    props: { passphraseId: await fingerprint(config.ownerPassphrase) } satisfies GrantProps,
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectTo,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function hasBearer(request: Request, secret: string): Promise<boolean> {
  const presented = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  return presented !== undefined && (await secretsMatch(presented, secret));
}

/** Compares digests, so the time does not depend on the secret or on its length. */
async function secretsMatch(presented: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([digest(presented), digest(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function digest(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

async function fingerprint(passphrase: string): Promise<string> {
  const bytes = new Uint8Array(await digest(`grant:${passphrase}`), 0, 12);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isAllowedRedirect(uri: string, config: Config): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    config.allowedRedirectHosts.includes(url.host)
  );
}

function loginPage(redirectHost: string, error = "", status = 200): Response {
  // The host comes from the allow list, so it needs no HTML escape.
  return page(
    `<h1>Connect gate control</h1>
<p>Access will go to <strong>${redirectHost}</strong>. That service can then open your gates.</p>
${error ? `<p role="alert">${error}</p>` : ""}
<form method="post">
<label>Owner passphrase
<input type="password" name="passphrase" autocomplete="current-password" required autofocus></label>
<button type="submit">Allow</button>
</form>`,
    status,
  );
}

function page(body: string, status: number): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Gate connector</title>
<style>body{font:1rem system-ui;max-width:26rem;margin:3rem auto;padding:0 1rem}input,button{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.6rem;margin:.5rem 0 1rem}</style>
</head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    },
  );
}
