import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => {
    throw new Error("No StartEvent found in AsyncLocalStorage");
  },
}));

import { readPublishableKey } from "./env.server";

describe("readPublishableKey", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers the server binding", () => {
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "server-key");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "vite-key");
    expect(readPublishableKey()).toBe("server-key");
  });

  it("falls back to the VITE_ copy the browser bundle already ships when the Worker has no binding", () => {
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "vite-key");
    expect(readPublishableKey()).toBe("vite-key");
  });

  it("is undefined when no copy exists, so the caller's clear 'missing variable' error still fires", () => {
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "");
    expect(readPublishableKey()).toBeUndefined();
  });
});
