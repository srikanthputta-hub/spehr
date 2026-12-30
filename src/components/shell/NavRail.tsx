import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, History, Search } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import type { NavModule } from "./nav-config";
import { useLocalStore } from "./local-store";
import { recentPatientsStore } from "./recents";
import { moduleLink, useShell } from "./shell-context";

const ROW =
  "flex w-full items-center gap-2.5 rounded-md text-sm text-ink-2 hover:bg-muted hover:text-foreground cursor-pointer";

function Tip({ label, show, children }: { label: string; show: boolean; children: ReactNode }) {
  if (!show) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function ModuleLink({
  module: m,
  active,
  collapsed = false,
  onNavigate,
}: {
  module: NavModule;
  active: boolean;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const Icon = m.icon;
  return (
    <Tip label={m.label} show={collapsed}>
      <Link
        {...moduleLink(m)}
        onClick={onNavigate}
        aria-label={collapsed ? m.label : undefined}
        {...(active ? { "aria-current": "page" as const } : {})}
        data-active={active}
        className={cn(
          ROW,
          "relative h-7",
          collapsed ? "justify-center px-0" : "px-2.5",
          active &&
            "bg-teal-soft font-semibold text-foreground hover:bg-teal-soft before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-teal",
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        {!collapsed && <span className="truncate">{m.label}</span>}
      </Link>
    </Tip>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="px-2.5 pb-1 pt-3 text-2xs font-semibold text-muted-foreground">{children}</h2>
);

/** The rail's contents with labels, shared by the expanded rail and the mobile drawer. */
export function NavSections({ onNavigate }: { onNavigate?: () => void }) {
  const { role, own, other, active, mrn } = useShell();
  const recent = useLocalStore(recentPatientsStore);
  return (
    <>
      <nav aria-label="Main">
        <Heading>{role.label}</Heading>
        <ul>
          {own.map((m) => (
            <li key={m.id}>
              <ModuleLink module={m} active={m.id === active?.id} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
      </nav>
      <nav aria-label="Recent patients" data-testid="recent-patients">
        <Heading>Recent patients</Heading>
        {recent.length === 0 ? (
          <p className="px-2.5 py-1 text-xs text-muted-foreground">Charts you open appear here.</p>
        ) : (
          <ul>
            {recent.map((p) => (
              <li key={p.mrn}>
                <Link
                  to="/patient/$mrn"
                  params={{ mrn: p.mrn }}
                  onClick={onNavigate}
                  className={cn(ROW, "px-2.5 py-0.5", p.mrn === mrn && "bg-muted text-foreground")}
                >
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate text-foreground">{p.name}</span>
                    <span className="block truncate text-2xs tabular-nums">
                      {p.mrn} · {formatDate(p.dob)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <nav aria-label="Other workspaces" className="mt-2">
        <Collapsible>
          <CollapsibleTrigger className={cn(ROW, "group h-7 px-2.5")}>
            <ChevronDown
              className="h-4 w-4 shrink-0 -rotate-90 transition-transform group-data-[state=open]:rotate-0"
              aria-hidden
            />
            Other workspaces
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul>
              {other.map((m) => (
                <li key={m.id}>
                  <ModuleLink module={m} active={false} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      </nav>
    </>
  );
}

export function NavRail({ collapsed }: { collapsed: boolean }) {
  const { own, active, setPaletteOpen } = useShell();
  return (
    <TooltipProvider delayDuration={200}>
      <div
        data-testid="nav-rail"
        data-collapsed={collapsed}
        className={cn(
          "sticky top-[calc(var(--sim-strip-h)+var(--app-bar-h)+var(--tab-row-h))] z-30 hidden h-[calc(100vh-var(--sim-strip-h)-var(--app-bar-h)-var(--tab-row-h))] shrink-0 flex-col border-r border-border bg-card md:flex print:hidden",
          collapsed ? "w-12" : "w-[200px]",
        )}
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
          {collapsed ? (
            <nav aria-label="Main" className="space-y-0.5 pt-2">
              {own.map((m) => (
                <ModuleLink key={m.id} module={m} active={m.id === active?.id} collapsed />
              ))}
              <Tip label="Other workspaces" show>
                <button
                  type="button"
                  aria-label="Search other workspaces"
                  onClick={() => setPaletteOpen(true)}
                  className={cn(ROW, "h-7 justify-center")}
                >
                  <Search className="h-4 w-4" aria-hidden />
                </button>
              </Tip>
              <Tip label="Recent patients" show>
                <button
                  type="button"
                  aria-label="Recent patients"
                  onClick={() => setPaletteOpen(true)}
                  className={cn(ROW, "h-7 justify-center")}
                >
                  <History className="h-4 w-4" aria-hidden />
                </button>
              </Tip>
            </nav>
          ) : (
            <NavSections />
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
