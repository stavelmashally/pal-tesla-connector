import { guardStub, handleAdmin } from "./admin.ts";
import {
  createAuthorizationServer,
  createResourceServer,
  handleAuthorize,
  mcpResource,
} from "./auth.ts";
import { type BaseEnv, type Config, loadConfig } from "./config.ts";
import { handleMcp } from "./mcp.ts";
import type { GateProvider } from "./palgate.ts";

/** The two deployments differ only in the provider. See index.mock.ts and index.live.ts. */
export function createWorker<Env extends BaseEnv>(
  providerFor: (env: Env) => GateProvider,
): { fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> } {
  return {
    async fetch(request, env, ctx) {
      let config: Config;
      let provider: GateProvider;
      try {
        config = loadConfig(env);
        provider = providerFor(env);
      } catch (error) {
        console.error(error instanceof Error ? error.message : "Invalid configuration");
        return new Response("Service is not configured", { status: 503 });
      }

      const url = new URL(request.url);
      if (url.origin !== config.origin) return new Response("Unknown host", { status: 421 });

      if (url.pathname.startsWith("/admin/")) return handleAdmin(request, env, config);

      const authorizationServer = createAuthorizationServer(config);
      if (url.pathname === "/authorize") {
        return handleAuthorize(request, env, config, authorizationServer);
      }
      if (
        url.pathname === "/mcp" ||
        url.pathname.startsWith("/.well-known/oauth-protected-resource")
      ) {
        if (!isAllowedOrigin(request, config)) {
          return new Response("Origin is not allowed", { status: 403 });
        }
        const resourceServer = createResourceServer(config, authorizationServer, (authorized) =>
          handleMcp(authorized, {
            registry: config.registry,
            guard: () => guardStub(env),
            provider,
          }),
        );
        return resourceServer.fetch(request, env, ctx);
      }
      return authorizationServer.fetch(request, env, ctx);
    },
  };
}

/** Server clients send no Origin. A browser page must be on the allow list. */
function isAllowedOrigin(request: Request, config: Config): boolean {
  const origin = request.headers.get("origin");
  return (
    origin === null ||
    origin === new URL(mcpResource(config)).origin ||
    config.allowedOrigins.includes(origin)
  );
}
