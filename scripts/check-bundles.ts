import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Proves that the built mock has no path to PalGate and the live build has no mock. */
const rules = {
  mock: {
    config: "wrangler.mock.jsonc",
    forbidden: ["pal-es.com", "open-gate", "x-bt-token", "cloudflare:sockets"],
  },
  live: { config: "wrangler.live.jsonc", forbidden: ["MockCallLog", "mock-calls"] },
};

const directory = mkdtempSync(join(tmpdir(), "gate-bundles-"));
try {
  for (const [mode, { config, forbidden }] of Object.entries(rules)) {
    const outdir = join(directory, mode);
    const build = spawnSync(
      "wrangler",
      ["deploy", "--dry-run", "--config", config, "--outdir", outdir],
      { encoding: "utf8" },
    );
    if (build.status !== 0) throw new Error(`The ${mode} build failed\n${build.stderr}`);
    const bundle = readFileSync(join(outdir, `index.${mode}.js`), "utf8");
    const found = forbidden.filter((text) => bundle.includes(text));
    if (found.length > 0) throw new Error(`The ${mode} bundle contains: ${found.join(", ")}`);
    console.log(`${mode}: ${/Total Upload.*/.exec(build.stdout)?.[0] ?? "built"}`);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
