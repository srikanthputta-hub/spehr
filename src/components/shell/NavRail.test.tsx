import { renderToString } from "react-dom/server";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";
import { FacilityProvider } from "@/lib/facility-context";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
const { NavRail } = await import("./NavRail");
const { TopBar } = await import("./TopBar");
const { ShellProvider } = await import("./shell-context");

async function render(path: string, collapsed: boolean) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <FacilityProvider>
          <ShellProvider>
            <NavRail collapsed={collapsed} />
            <TopBar navOpen={!collapsed} onToggle={() => {}} />
          </ShellProvider>
        </FacilityProvider>
      ),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

describe("navigation rail", () => {
  it("shows the role's pages with the open one marked, and one page only", async () => {
    const out = await render("/admissions-board?tab=beds", false);
    expect(out).toContain("Admissions / Reception");
    for (const label of ["Admit patient", "Patient census", "Scheduling"]) {
      expect(out).toContain(label);
    }
    expect(out).toContain('href="/admissions-board?tab=beds"');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(out).toMatch(/<a[^>]*aria-current="page"[^>]*>.*?Bed management/);
  });

  it("keeps a name on every icon when collapsed", async () => {
    const out = await render("/finance-board", true);
    expect(out).toContain('aria-label="Finance &amp; accounts"');
    expect(out).toContain('aria-label="Expand navigation"');
    expect(out).toContain('aria-expanded="false"');
  });

  it("names the signed-in person, role and facility in the top bar", async () => {
    const out = await render("/physician-board", false);
    const text = out.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "");
    expect(text).toContain(
      "Signed in as Dr. Robert Patel Attending Physician at Memorial Hospital",
    );
  });
});
