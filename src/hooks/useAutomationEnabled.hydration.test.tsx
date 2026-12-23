import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoApiEnabled, useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { LiveClock } from "@/components/common/LiveClock";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/auto-api.functions", () => ({ updateSystemSettings: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

function Probe() {
  return <>{`${useAutomationEnabled()} ${useAutoApiEnabled()}`}</>;
}

it("hydrates with the server's value even when this browser has saved another one", () => {
  // The first client render uses the same server snapshot renderToString does.
  vi.stubGlobal("window", { localStorage: { getItem: () => "false" } });
  expect(renderToString(<Probe />)).toBe("null true"); // null: automation is not known yet, so nothing runs
});

it("renders the clock without a time, which the server and browser could never agree on", () => {
  expect(renderToString(<LiveClock />)).toContain("--:--:--");
});
