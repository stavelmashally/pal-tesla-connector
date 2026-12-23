import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

import { testSettings } from "./test/settings.ts";

export default defineConfig({
  test: { globalSetup: "./test/tcp-origin.ts" },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.mock.jsonc" },
      miniflare: { bindings: { ...testSettings } },
    }),
  ],
});
