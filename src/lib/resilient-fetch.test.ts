import { describe, expect, it, vi } from "vitest";
import { createResilientFetch, isRepeatable } from "@/lib/resilient-fetch";

const REST = "https://x.supabase.co/rest/v1/patients";
const UMLS = "https://x.supabase.co/functions/v1/umls-proxy";
const POST = { method: "POST" };
const make = (...steps: Array<number | "fail">) => {
  const fetchFn = vi.fn(async () => {
    const s = steps.shift();
    if (s === "fail") throw new TypeError("Failed to fetch");
    return new Response("{}", { status: s });
  });
  const sleep = vi.fn(async (_ms: number) => {});
  return { fetchFn, sleep, run: createResilientFetch({ fetchFn, sleep }) };
};

describe("resilient fetch", () => {
  it("repeats a look-up that failed, waiting longer each time", async () => {
    const t = make("fail", 503, 200);
    expect((await t.run(UMLS, POST)).status).toBe(200);
    expect(t.fetchFn).toHaveBeenCalledTimes(3);
    const [a, b] = t.sleep.mock.calls.map((c) => c[0]);
    expect(a).toBeLessThanOrEqual(500);
    expect(b).toBeGreaterThanOrEqual(600);
  });

  it("gives up after two repeats", async () => {
    const t = make("fail", "fail", "fail", 200);
    await expect(t.run(UMLS, POST)).rejects.toThrow("Failed to fetch");
    expect(t.fetchFn).toHaveBeenCalledTimes(3);
  });

  it("never repeats a write", async () => {
    const t = make("fail", 200);
    await expect(t.run(REST, POST)).rejects.toThrow();
    expect(t.fetchFn).toHaveBeenCalledTimes(1);
  });

  it("leaves table reads to supabase-js, which repeats them itself", () => {
    expect(isRepeatable(UMLS, "post")).toBe(true);
    expect(isRepeatable("https://x.supabase.co/functions/v1/fhir-proxy", "POST")).toBe(false);
    expect(isRepeatable(REST, "GET")).toBe(false);
    expect(isRepeatable(REST, "PATCH")).toBe(false);
  });

  it("does not repeat a cancelled request or a client error", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const t = make("fail", 200);
    await expect(t.run(UMLS, { ...POST, signal: ctrl.signal })).rejects.toThrow();
    const u = make(404, 200);
    expect((await u.run(UMLS, POST)).status).toBe(404);
  });
});
