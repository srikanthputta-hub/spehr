import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: { automation_enabled: boolean } | null; error: Error | null };
const read = vi.fn<() => Promise<Reply>>();
const from = vi.fn(() => ({
  select: () => ({ eq: () => ({ maybeSingle: read }) }),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from, rpc: vi.fn() } }));
vi.mock("@/lib/auto-api.functions", () => ({ updateSystemSettings: vi.fn() }));

/** The module keeps the setting for the life of the page; each test is a new page. */
const load = () => import("./useAutomationEnabled");

function browserRemembers(value: string) {
  const store = new Map([["spehr_automation_enabled", value]]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    },
  });
}

beforeEach(() => {
  vi.resetModules();
  read.mockReset();
  from.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("getAutomationEnabled", () => {
  it("returns the saved setting", async () => {
    read.mockResolvedValue({ data: { automation_enabled: false }, error: null });
    expect(await (await load()).getAutomationEnabled()).toBe(false);
    vi.resetModules();
    read.mockResolvedValue({ data: { automation_enabled: true }, error: null });
    expect(await (await load()).getAutomationEnabled()).toBe(true);
  });

  it("is unknown, never on, when the setting cannot be read, and reads again next time", async () => {
    browserRemembers("true");
    const { getAutomationEnabled } = await load();
    read.mockResolvedValueOnce({ data: null, error: new Error("down") });
    expect(await getAutomationEnabled()).toBeNull();
    read.mockResolvedValueOnce({ data: null, error: null });
    expect(await getAutomationEnabled()).toBeNull();
    read.mockResolvedValueOnce({ data: { automation_enabled: true }, error: null });
    expect(await getAutomationEnabled()).toBe(true);
  });

  it("keeps a switch flipped while the read was under way", async () => {
    const { getAutomationEnabled, setLocalAutomationEnabled } = await load();
    let answer!: (r: Reply) => void;
    read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const pending = getAutomationEnabled();
    setLocalAutomationEnabled(false);
    answer({ data: { automation_enabled: true }, error: null });
    expect(await pending).toBe(false);
  });
});

describe("runWatchdogCycle", () => {
  it("touches no orders and logs nothing while the setting is unknown", async () => {
    read.mockResolvedValue({ data: null, error: new Error("down") });
    const { runWatchdogCycle } = await import("./useAutomationWatchdog");
    await runWatchdogCycle();
    expect(from.mock.calls).toEqual([["system_settings"]]);
  });
});
