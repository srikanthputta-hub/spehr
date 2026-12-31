import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ClipboardList,
  FileText,
  FlaskConical,
  Home,
  Keyboard,
  LogOut,
  PenLine,
  Power,
  Printer,
  RefreshCw,
  Settings,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { supabase } from "@/integrations/supabase/client";
import { usePendingChanges } from "@/components/chart/pending-store";
import { CHART_TABS } from "@/components/chart/tabs";
import { ToolbarBtn } from "@/components/chart/ToolbarBtn";

/** The bar over the chart: leaving it, writing, ordering, signing, and the menu. */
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
  const handleSuspend = async () => {
    if (!confirm("Suspend session and sign out?")) return;
    await supabase.auth.signOut().catch(() => {});
    toast.success("Session suspended");
    navigate({ to: "/" }).catch(() => {});
  };

  return (
    <div className="on-dark flex items-stretch bg-[#2c2c2c] text-white print:hidden">
      <Link
        to="/nursing-board"
        className="flex flex-col items-center justify-center px-2 py-1.5 border-r border-white/10 hover:bg-white/10 transition min-w-[56px] xl:min-w-[64px]"
      >
        <ArrowLeft className="h-4 w-4 text-emerald-400 mb-0.5" />
        <span className="text-[10px] tracking-wide">Return To</span>
      </Link>
      <ToolbarBtn
        wideOnly
        label="Home"
        icon={<Home className="h-4 w-4" />}
        onClick={() => navigate({ to: "/" }).catch(() => {})}
      />
      <ToolbarBtn
        wideOnly
        label="Trackers"
        icon={<ClipboardList className="h-4 w-4" />}
        onClick={() => navigate({ to: "/nursing-board" }).catch(() => {})}
      />
      <ToolbarBtn
        label="Chart"
        icon={<FileText className="h-4 w-4" />}
        active
        onClick={() => goTo("summary")}
      />
      <ToolbarBtn
        label="Document"
        icon={<PenLine className="h-4 w-4" />}
        onClick={() => {
          goTo("notes");
          toast.info("Opened Provider Notes — add or sign a note");
        }}
      />
      <ToolbarBtn label="Orders" icon={<FlaskConical className="h-4 w-4" />} onClick={onOrders} />
      <ToolbarBtn
        wideOnly
        label="Discharge"
        icon={<LogOut className="h-4 w-4" />}
        onClick={onDischarge}
      />
      <div className="hidden flex-1 md:block" />
      <ToolbarBtn
        side="right"
        label="Sign"
        icon={<PenLine className="h-4 w-4" />}
        badge={pending.length}
        onClick={onSign}
      />
      <ToolbarBtn
        side="right"
        label="Workload"
        icon={<ClipboardList className="h-4 w-4" />}
        badge={workloadCount}
        onClick={onWorkload}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <ToolbarBtn side="right" label="Menu" icon={<Settings className="h-4 w-4" />} />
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
          <DropdownMenuItem
            className="md:hidden"
            onSelect={() => navigate({ to: "/nursing-board" }).catch(() => {})}
          >
            <ClipboardList className="h-3.5 w-3.5" /> Trackers
          </DropdownMenuItem>
          <DropdownMenuItem
            className="md:hidden"
            onSelect={() => navigate({ to: "/" }).catch(() => {})}
          >
            <Home className="h-3.5 w-3.5" /> Home
          </DropdownMenuItem>
          <DropdownMenuItem className="md:hidden" onSelect={onDischarge}>
            <LogOut className="h-3.5 w-3.5" /> Discharge patient
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate({ to: "/physician-board" }).catch(() => {})}>
            <Users className="h-3.5 w-3.5" /> Physician workspace
          </DropdownMenuItem>
          <DropdownMenuItem className="md:hidden" onSelect={() => void handleSuspend()}>
            <Power className="h-3.5 w-3.5" /> Suspend session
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
      <ToolbarBtn
        wideOnly
        side="right"
        label="Suspend"
        icon={<Power className="h-4 w-4 text-red-400" />}
        onClick={handleSuspend}
      />
    </div>
  );
}
