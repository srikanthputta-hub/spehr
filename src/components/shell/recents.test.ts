import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalStore } from "./local-store";
import { MAX_RECENT_PATIENTS, parseRecentPatients, type RecentPatient } from "./recents";

const p = (n: number): RecentPatient => ({
  mrn: `MRN-${n}`,
  name: `Patient ${n}`,
  dob: null,
  facility: null,
});

function browser(storage: Partial<Storage>) {
  vi.stubGlobal("window", {
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

describe("recent patients", () => {
  let data: Record<string, string>;
  beforeEach(() => {
    data = {};
    vi.resetModules();
    browser({
      getItem: (k) => data[k] ?? null,
      setItem: (k, v) => void (data[k] = v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the last ten, newest first, each patient once", async () => {
    const { rememberPatient, recentPatientsStore } = await import("./recents");
    for (let i = 1; i <= 12; i++) rememberPatient(p(i));
    rememberPatient(p(5));
    const mrns = recentPatientsStore.get().map((x) => x.mrn);
    expect(mrns).toHaveLength(MAX_RECENT_PATIENTS);
    expect(mrns.slice(0, 3)).toEqual(["MRN-5", "MRN-12", "MRN-11"]);
    expect(mrns.filter((m) => m === "MRN-5")).toHaveLength(1);
    expect(JSON.parse(data["spehr.recentPatients"])).toHaveLength(10);
  });

  it("reads them back after a reload and tells its readers about a change", async () => {
    data["spehr.recentPatients"] = JSON.stringify([p(1)]);
    const { rememberPatient, recentPatientsStore } = await import("./recents");
    expect(recentPatientsStore.get()).toEqual([p(1)]);
    const seen = vi.fn();
    const stop = recentPatientsStore.subscribe(seen);
    rememberPatient(p(2));
    stop();
    rememberPatient(p(3));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("works in memory when storage is blocked", () => {
    const blocked = () => {
      throw new Error("denied");
    };
    browser({ getItem: blocked, setItem: blocked });
    const store = createLocalStore("k", (raw) => (Array.isArray(raw) ? (raw as number[]) : []));
    expect(store.get()).toEqual([]);
    store.set([1]);
    expect(store.get()).toEqual([1]);
  });

  it("ignores damaged data", async () => {
    data["spehr.recentPatients"] = "{not json";
    const { recentPatientsStore } = await import("./recents");
    expect(recentPatientsStore.get()).toEqual([]);
    expect(parseRecentPatients([null, 3, { name: "x" }, p(1), p(1)])).toEqual([p(1)]);
    expect(parseRecentPatients("x")).toEqual([]);
  });
});
