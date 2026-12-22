/**
 * Builds the app against the mocked Supabase address and serves it with plain Node.
 *
 * The build goes to .e2e-app, never .output, so a bundle that points at a mock can not be deployed by mistake.
 * E2E_SKIP_BUILD=1 reuses the last build, which is what you want while writing tests.
 */
import { spawnSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const APP = resolve(".e2e-app");
const ENTRY = resolve(APP, "server/index.mjs");

if (!process.env.E2E_SKIP_BUILD || !existsSync(ENTRY)) {
  rmSync(APP, { recursive: true, force: true });
  const built = spawnSync("npx", ["vite", "build", "--logLevel", "error"], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, NITRO_PRESET: "node-server" },
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
  renameSync(resolve(".output"), APP);
}
await import(pathToFileURL(ENTRY).href);
