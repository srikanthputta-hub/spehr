// Server-only. Request-scoped access to the Cloudflare Workers bindings
// this app reads via `process.env.SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`
// / `SUPABASE_SERVICE_ROLE_KEY` today.
//
// Why this exists (what's confirmed, not guessed — see the PR description
// for the full writeup):
//
// This app runs on Cloudflare Workers via Nitro's `cloudflare-module`
// preset under the `nodejs_compat` compatibility flag (vite.config.ts,
// wrangler.jsonc). Nitro's own Cloudflare deploy docs
// (node_modules/nitro/dist/docs/1.deploy/2.providers/5.cloudflare.md)
// say plainly: "Make sure to only access environment variables within the
// event lifecycle and not in global contexts since Cloudflare only makes
// them available during the request lifecycle and not before" — reading
// `process.env.SECRET` at module/global scope is documented to silently
// return `undefined`. `process.env` under nodejs_compat is not a plain,
// always-populated object: it's workerd's own native implementation,
// wired up by Cloudflare's Node compat layer
// (@cloudflare/unenv-preset/dist/runtime/node/process.mjs captures
// `globalProcess.env` — workerd's built-in `process.env` — once, and is
// not something this codebase bridges in JS). Nitro's own
// `cloudflare-module` runtime handler
// (node_modules/nitro/dist/presets/cloudflare/runtime/_module-handler.mjs)
// separately bridges the Workers `env` bindings via `globalThis.__env__`,
// a single mutable global reassigned at the top of every `fetch()`
// invocation — not scoped per request via AsyncLocalStorage at that layer.
//
// Rather than depend on exactly when/how workerd's internal process.env
// population lines up with a given request, read the binding straight off
// the request itself. The very same `_module-handler.mjs` attaches the
// live Cloudflare `env` object directly onto the raw `Request` instance
// as `request.runtime.cloudflare.env`, synchronously, before any app code
// runs and before any `await`. TanStack Start keeps a reference to that
// exact Request in a real, per-request `AsyncLocalStorage` context
// (`@tanstack/start-server-core`'s `request-response.js`:
// `eventStorage.run({ h3Event }, ...)`), so `getRequest()` resolves it
// correctly no matter how many `await`s separate this call from the start
// of the request — unlike `process.env`, it never depends on workerd's
// internal I/O-context bookkeeping still being attached to the current
// continuation. `auth-middleware.ts` already calls `getRequest()`
// successfully today, confirming this resolves correctly from inside a
// `createServerFn`/`createMiddleware` handler in this app.
//
// Falls back to `process.env` when there's no active request (local
// scripts, Vitest, `supabase/functions/*` Deno runtime if this module were
// ever imported there, or a non-Workers environment) so this keeps working
// anywhere `process.env` already did.
import { getRequest } from "@tanstack/react-start/server";

type CloudflareEnvRecord = Record<string, string | undefined>;

function cloudflareEnvForCurrentRequest(): CloudflareEnvRecord | undefined {
  let request: Request | undefined;
  try {
    // Throws "No StartEvent found in AsyncLocalStorage" outside an active
    // server-function/middleware/route-handler request (e.g. a plain
    // script or a cron-triggered path with no HTTP request behind it).
    request = getRequest();
  } catch {
    return undefined;
  }

  const env = (request as unknown as { runtime?: { cloudflare?: { env?: unknown } } })?.runtime
    ?.cloudflare?.env;
  return env && typeof env === "object" ? (env as CloudflareEnvRecord) : undefined;
}

/**
 * Read a server-side env var, preferring the current request's live
 * Cloudflare binding over `process.env`. Safe to call from anywhere
 * (module scope included) — it never throws.
 */
export function readServerEnv(name: string): string | undefined {
  const fromCloudflareBinding = cloudflareEnvForCurrentRequest()?.[name];
  if (typeof fromCloudflareBinding === "string" && fromCloudflareBinding.length > 0) {
    return fromCloudflareBinding;
  }
  return process.env[name];
}

/**
 * The Supabase publishable (anon) key for server code. It is a public key, the same one the browser bundle ships, so
 * when the Worker has no SUPABASE_PUBLISHABLE_KEY binding (the live deployment lists SUPABASE_URL, the service-role
 * key and a few others, but not this one: the Cohort Query failed with "Missing Supabase environment variable(s):
 * SUPABASE_PUBLISHABLE_KEY") it falls back to the VITE_ copy that the build inlines for the browser client.
 */
export function readPublishableKey(): string | undefined {
  return (
    readServerEnv("SUPABASE_PUBLISHABLE_KEY") ||
    readServerEnv("VITE_SUPABASE_PUBLISHABLE_KEY") ||
    (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
    undefined
  );
}

/**
 * TEMPORARY diagnostic, added after readServerEnv() was deployed and the
 * Cohort Query env-var error still reproduced live — meaning the
 * request.runtime.cloudflare.env lookup this module was built around isn't
 * actually resolving against the real production Worker the way the
 * _module-handler.mjs source read suggested it would. Returns only
 * booleans/key-name lists (never secret values) so the failure's own error
 * message can carry real production evidence back out, since this sandbox
 * cannot reach spehr.live directly. Remove once the real mechanism is
 * confirmed and fixed.
 */
export function debugServerEnvContext(): string {
  let request: Request | undefined;
  let getRequestError: string | undefined;
  try {
    request = getRequest();
  } catch (e) {
    getRequestError = e instanceof Error ? e.message : String(e);
  }
  const runtime = (request as unknown as { runtime?: unknown })?.runtime;
  const cloudflare = (runtime as { cloudflare?: unknown } | undefined)?.cloudflare;
  const cfEnv = (cloudflare as { env?: unknown } | undefined)?.env;
  const parts = [
    `getRequest=${request ? "ok" : `failed(${getRequestError ?? "no request"})`}`,
    `request.runtime keys=[${runtime && typeof runtime === "object" ? Object.keys(runtime).join(",") : "n/a"}]`,
    `runtime.cloudflare keys=[${cloudflare && typeof cloudflare === "object" ? Object.keys(cloudflare).join(",") : "n/a"}]`,
    `cloudflare.env keys=[${cfEnv && typeof cfEnv === "object" ? Object.keys(cfEnv as object).join(",") : "n/a"}]`,
    `globalThis.__env__ keys=[${typeof (globalThis as any).__env__ === "object" && (globalThis as any).__env__ ? Object.keys((globalThis as any).__env__).join(",") : "n/a"}]`,
    `process.env has SUPABASE_URL=${Boolean(process.env.SUPABASE_URL)} SUPABASE_PUBLISHABLE_KEY=${Boolean(process.env.SUPABASE_PUBLISHABLE_KEY)}`,
    `process.env key count=${Object.keys(process.env ?? {}).length}`,
  ];
  return parts.join(" | ");
}
