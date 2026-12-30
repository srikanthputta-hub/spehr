import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { CommandPalette } from "./CommandPalette";
import { MobileNav } from "./MobileNav";
import { NavDrawer } from "./NavDrawer";
import { NavRail } from "./NavRail";
import { TopBar } from "./TopBar";
import { WorkspaceTabs } from "./WorkspaceTabs";
import { ShellProvider, useShell } from "./shell-context";
import { createLocalStore, useLocalStore } from "./local-store";

/** The person's own choice; null follows the window width. */
const railCollapsedStore = createLocalStore<boolean | null>("spehr.railCollapsed", (raw) =>
  typeof raw === "boolean" ? raw : null,
);

const WIDE = "(min-width: 1280px)";
const onWideChange = (fn: () => void) => {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
};
const never = () => () => {};

/**
 * The application bar, the tabs of open work and the navigation rail around every page. The role gateway has none, nor does a chart shown inside
 * another page's frame (the physician workspace).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const framed = useSyncExternalStore(
    never,
    () => window.self !== window.top,
    () => false,
  );
  if (pathname === "/" || framed) return <div className="app-screen">{children}</div>;
  return (
    <ShellProvider>
      <Shell>{children}</Shell>
    </ShellProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const wide = useSyncExternalStore(
    onWideChange,
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
  const collapsed = useLocalStore(railCollapsedStore) ?? !wide;
  const onChart = useShell().mrn !== null;
  const [drawer, setDrawer] = useState(false);
  return (
    <>
      <a
        href="#page-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-6 focus:z-[70] focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
      >
        Skip to page content
      </a>
      <TopBar
        navOpen={onChart ? drawer : !collapsed}
        onToggle={() => (onChart ? setDrawer(true) : railCollapsedStore.set(!collapsed))}
      />
      <WorkspaceTabs />
      {onChart && <NavDrawer open={drawer} onOpenChange={setDrawer} />}
      <div className="flex items-start print:block">
        {/* A chart has the patient on the left instead (PatientColumn). */}
        {!onChart && <NavRail collapsed={collapsed} />}
        {/* A page's sticky header stops below --sim-strip-h. From md the top bar and the tabs are pinned under the
            strip too, so here the variable is the height of all three; the wall display covers the bar and keeps the strip's own. The
            network dashboard's filter row pins itself to the window's top edge, so it is moved down as well. */}
        <div
          id="page-content"
          tabIndex={-1}
          className="app-screen min-w-0 flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] outline-none md:pb-0 md:[--sim-strip-h:5.5rem] md:[&_.nd-wall]:[--sim-strip-h:1.25rem] md:[&_.nd-root:not(.nd-wall)_.z-20.flex-wrap]:top-[var(--sim-strip-h)] print:pb-0"
        >
          {children}
        </div>
      </div>
      <MobileNav />
      <CommandPalette />
    </>
  );
}
