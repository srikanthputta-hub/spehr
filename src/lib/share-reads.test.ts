import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atMostEvery, everyWhileVisible, shareReads } from "./share-reads";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("shareReads", () => {
  it("reads once for callers inside the window, again after it, and separately per key", async () => {
    const read = vi.fn(async () => 1);
    const share = shareReads<number>(1000);
    await Promise.all([share("a", read), share("a", read), share("b", read)]);
    expect(read).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1001);
    await share("a", read);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("does not keep a failed read", async () => {
    const share = shareReads<number | null>(1000, (v) => v !== null);
    expect(await share("a", async () => null)).toBeNull();
    expect(await share("a", async () => 5)).toBe(5);
    await expect(share("b", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await share("b", async () => 6)).toBe(6);
  });
});

describe("everyWhileVisible", () => {
  it("does nothing in a hidden tab and catches up once on return", () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    const job = vi.fn();
    const stop = everyWhileVisible(job, 1000);
    vi.advanceTimersByTime(2000);
    expect(job).toHaveBeenCalledTimes(2);
    doc.visibilityState = "hidden";
    vi.advanceTimersByTime(5000);
    expect(job).toHaveBeenCalledTimes(2);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(job).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(5000);
    expect(job).toHaveBeenCalledTimes(3);
  });
});

describe("atMostEvery", () => {
  it("runs the first call at once and joins the rest into one", () => {
    const job = vi.fn();
    const t = atMostEvery(job, 1000);
    for (let i = 0; i < 20; i++) t.call();
    expect(job).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(job).toHaveBeenCalledTimes(2);
    t.call();
    t.cancel();
    vi.advanceTimersByTime(5000);
    expect(job).toHaveBeenCalledTimes(2);
  });
});
