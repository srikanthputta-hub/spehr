import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDown,
  ClipboardList,
  FilePen,
  FlaskConical,
  Keyboard,
  LogOut,
  PenLine,
  Printer,
  RefreshCw,
  Users,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePendingChanges } from "@/components/chart/pending-store";
import { CHART_TABS } from "@/components/chart/tabs";

const ACTION_ICON = "text-teal max-xl:hidden";

/** What can be done in this chart: order, write, discharge, sign, and the menu. Sits at the end of the tab row. */
export function ChartToolbar({
  workloadCount,
  automationEnabled,
  goTo,
  onOrders,
  onDischarge,
  onSign,
  onWorkload,
  onRefresh,
  onPrintSummary,
  onHelp,
}: {
  workloadCount: number;
  automationEnabled: boolean | null;
  goTo: (anchor: string) => void;
  onOrders: () => void;
  onDischarge: () => void;
  onSign: () => void;
  onWorkload: () => void;
  onRefresh: () => void;
  onPrintSummary: () => void;
  onHelp: () => void;
}) {
  const navigate = useNavigate();
  const pending = usePendingChanges();

  return (
    <div
      role="toolbar"
      aria-label="Chart actions"
      className="flex shrink-0 items-center gap-1 px-2 max-md:h-11 max-md:border-b max-md:border-line md:border-l md:border-line print:hidden"
    >
      <Button size="sm" onClick={onOrders}>
        <FlaskConical aria-hidden className="max-xl:hidden" />
        Orders
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          goTo("notes");
          toast.info("Opened Provider Notes — add or sign a note");
        }}
      >
        <FilePen aria-hidden className={ACTION_ICON} />
        Document
      </Button>
      <Button size="sm" variant="ghost" className="max-lg:hidden" onClick={onDischarge}>
        <LogOut aria-hidden className={ACTION_ICON} />
        Discharge
      </Button>
      <CountButton icon={PenLine} label="Sign" count={pending.length} onClick={onSign} />
      <CountButton
        icon={ClipboardList}
        label="Workload"
        count={workloadCount}
        onClick={onWorkload}
        className="max-lg:hidden"
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost">
            More
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-60 overflow-y-auto"
        >
          <DropdownMenuItem onSelect={onRefresh}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh chart
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onPrintSummary}>
            <Printer className="h-3.5 w-3.5" /> Print chart summary
          </DropdownMenuItem>
          {/* after the menu has closed, so it is not on the printed page */}
          <DropdownMenuItem onSelect={() => setTimeout(() => window.print(), 150)}>
            <Printer className="h-3.5 w-3.5" /> Print this section
          </DropdownMenuItem>
          <DropdownMenuItem className="lg:hidden" onSelect={onDischarge}>
            <LogOut className="h-3.5 w-3.5" /> Discharge patient
          </DropdownMenuItem>
          <DropdownMenuItem className="lg:hidden" onSelect={onWorkload}>
            <ClipboardList className="h-3.5 w-3.5" /> Workload ({workloadCount})
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate({ to: "/physician-board" }).catch(() => {})}>
            <Users className="h-3.5 w-3.5" /> Physician workspace
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setTimeout(onHelp, 0)}>
            <Keyboard className="h-3.5 w-3.5" /> Keyboard shortcuts
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            Jump to section
          </DropdownMenuLabel>
          {CHART_TABS.map((t) => (
            <DropdownMenuItem key={t.key} onSelect={() => goTo(t.key)}>
              {t.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
            Automation: {automationEnabled === null ? "checking" : automationEnabled ? "on" : "off"}
          </DropdownMenuLabel>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function CountButton({
  icon: Icon,
  label,
  count,
  onClick,
  className,
}: {
  icon: LucideIcon;
  label: string;
  count: number;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button size="sm" variant="ghost" className={className} onClick={onClick}>
      <Icon aria-hidden className={ACTION_ICON} />
      {label} {count > 0 && <span className="font-semibold tabular-nums">({count})</span>}
    </Button>
  );
}
