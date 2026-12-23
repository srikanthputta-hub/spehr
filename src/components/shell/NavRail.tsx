import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, History, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import spehrLogo from "@/assets/spehr-logo.png";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import type { NavModule } from "./nav-config";
import { roleHome } from "./nav-config";
import { useLocalStore } from "./local-store";
import { recentPatientsStore } from "./recents";
import { moduleLink, useShell } from "./shell-context";

const ROW =
  "flex w-full items-center gap-3 rounded-md text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer";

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
          "relative h-9",
          collapsed ? "justify-center px-0" : "px-3",
          active &&
            "bg-teal-soft font-semibold text-foreground hover:bg-teal-soft before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-teal",
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        {!collapsed && <span className="truncate">{m.label}</span>}
      </Link>
    </Tip>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="px-3 pb-1 pt-4 text-[11px] font-semibold text-muted-foreground">{children}</h2>
);

/** The rail's contents with labels, shared by the expanded rail and the mobile drawer. */
export function NavSections({ onNavigate }: { onNavigate?: () => void }) {
  const { role, own, other, active, mrn } = useShell();
  const recent = useLocalStore(recentPatientsStore);
  return (
    <>
      <nav aria-label="Main">
        <Heading>{role.label}</Heading>
        <ul className="space-y-0.5">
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
          <p className="px-3 py-1 text-xs text-muted-foreground">Charts you open appear here.</p>
        ) : (
          <ul className="space-y-0.5">
            {recent.map((p) => (
              <li key={p.mrn}>
                <Link
                  to="/patient/$mrn"
                  params={{ mrn: p.mrn }}
                  onClick={onNavigate}
                  className={cn(ROW, "px-3 py-1", p.mrn === mrn && "bg-muted text-foreground")}
                >
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate text-foreground">{p.name}</span>
                    <span className="block truncate text-[11px] tabular-nums">
                      {p.mrn} · {formatDate(p.dob)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <nav aria-label="Other workspaces" className="mt-4">
        <Collapsible>
          <CollapsibleTrigger className={cn(ROW, "group mt-1 h-9 px-3")}>
            <ChevronDown
              className="h-4 w-4 shrink-0 -rotate-90 transition-transform group-data-[state=open]:rotate-0"
              aria-hidden
            />
            Other workspaces
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-0.5">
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

export function NavRail({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { role, own, active, setPaletteOpen } = useShell();
  const home = roleHome(role.role);
  const toggleLabel = collapsed ? "Expand navigation" : "Collapse navigation";
  return (
    <TooltipProvider delayDuration={200}>
      <div
        data-testid="nav-rail"
        data-collapsed={collapsed}
        className={cn(
          "sticky top-[var(--sim-strip-h)] z-40 hidden h-[calc(100vh-var(--sim-strip-h))] shrink-0 flex-col border-r border-border bg-card md:flex print:hidden",
          collapsed ? "w-14" : "w-56",
        )}
      >
        <Link
          {...moduleLink(home)}
          aria-label={`SPEHR home: ${home.label}`}
          className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3"
        >
          <img src={spehrLogo} alt="" className="h-7 w-8 shrink-0 object-contain" />
          {!collapsed && <span className="text-sm font-semibold text-foreground">SPEHR</span>}
        </Link>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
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
                  className={cn(ROW, "h-9 justify-center")}
                >
                  <Search className="h-4 w-4" aria-hidden />
                </button>
              </Tip>
              <Tip label="Recent patients" show>
                <button
                  type="button"
                  aria-label="Recent patients"
                  onClick={() => setPaletteOpen(true)}
                  className={cn(ROW, "h-9 justify-center")}
                >
                  <History className="h-4 w-4" aria-hidden />
                </button>
              </Tip>
            </nav>
          ) : (
            <NavSections />
          )}
        </div>
        <div className="shrink-0 border-t border-border p-2">
          <Tip label={toggleLabel} show={collapsed}>
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={!collapsed}
              aria-label={toggleLabel}
              className={cn(ROW, "h-9", collapsed ? "justify-center" : "px-3")}
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden />
              ) : (
                <>
                  <PanelLeftClose className="h-4 w-4" aria-hidden /> Collapse
                </>
              )}
            </button>
          </Tip>
        </div>
      </div>
    </TooltipProvider>
  );
}
