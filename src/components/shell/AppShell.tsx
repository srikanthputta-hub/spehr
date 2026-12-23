import { useSyncExternalStore, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Breadcrumbs } from "./Breadcrumbs";
import { CommandPalette } from "./CommandPalette";
import { MobileNav } from "./MobileNav";
import { NavRail } from "./NavRail";
import { TopBar } from "./TopBar";
import { ShellProvider } from "./shell-context";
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
 * Rail, top bar and breadcrumbs around every clinical page. The role gateway has none, nor does a chart shown inside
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
  return (
    <div className="flex items-start print:block">
      <a
        href="#page-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-8 focus:z-[70] focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
      >
        Skip to page content
      </a>
      <NavRail collapsed={collapsed} onToggle={() => railCollapsedStore.set(!collapsed)} />
      <div className="min-w-0 flex-1">
        <TopBar />
        {/* A page's sticky header stops below --sim-strip-h. From md the top bar is pinned under the strip too, so
            here the variable is the height of both; the wall display covers the bar and keeps the strip's own. The
            network dashboard's filter row pins itself to the window's top edge, so it is moved down as well. */}
        <div
          id="page-content"
          tabIndex={-1}
          className="app-screen pb-[calc(3.5rem+env(safe-area-inset-bottom))] outline-none md:pb-0 md:[--sim-strip-h:4.5rem] md:[&_.nd-wall]:[--sim-strip-h:1.5rem] md:[&_.nd-root:not(.nd-wall)_.z-20.flex-wrap]:top-[var(--sim-strip-h)] print:pb-0"
        >
          <Breadcrumbs />
          {children}
        </div>
      </div>
      <MobileNav />
      <CommandPalette />
    </div>
  );
}
