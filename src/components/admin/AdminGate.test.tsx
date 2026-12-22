import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { AdminGate } from "./AdminGate";

describe("AdminGate", () => {
  it("does not render, or even build, what is behind it while locked", () => {
    const inside = vi.fn(() => <p>development task notes</p>);
    const out = renderToStaticMarkup(<AdminGate description="Internal">{inside}</AdminGate>);
    expect(out).toContain("IT Admin Access Required");
    expect(out).not.toContain("development task notes");
    expect(inside).not.toHaveBeenCalled();
  });
});
