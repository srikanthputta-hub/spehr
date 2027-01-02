import { Link, useNavigate } from "@tanstack/react-router";
import { CircleDashed, LogOut, Users, Hand, Zap, MoreVertical } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { FacilitySwitcher, useFacility, type StaffRole } from "@/lib/facility-context";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import spehrLogo from "@/assets/spehr-logo.png";

import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

const ROLE_LINKS: { to: string; label: string; abbrev: string; staff: StaffRole | "EHR" }[] = [
  {
    to: "/admissions-board",
    label: "Admissions / Reception",
    abbrev: "Reception",
    staff: "Reception",
  },
  { to: "/nursing-board", label: "Registered Nurse", abbrev: "RN", staff: "RN" },
  { to: "/physician-board", label: "Attending Physician", abbrev: "MD", staff: "MD" },
  {
    to: "/ancillary-services",
    label: "Clinical Ancillary Services",
    abbrev: "Ancillary",
    staff: "PharmD",
  },
  { to: "/admin-dashboard", label: "Clinical Site Manager", abbrev: "Admin", staff: "Admin" },
  {
    to: "/finance-board",
    label: "Corporate Finance & Accounts",
    abbrev: "Finance",
    staff: "Finance",
  },
  {
    to: "/system-admin",
    label: "Command Center · System Administration",
    abbrev: "EHR",
    staff: "EHR",
  },
];

export function BoardHeader({
  title,
  subtitle,
  badge,
  hideFacilitySwitcher,
}: {
  title: string;
  subtitle?: string;
  badge?: string;
  hideFacilitySwitcher?: boolean;
}) {
  const navigate = useNavigate();
  const { facility, setActiveRole } = useFacility();
  const automationEnabled = useAutomationEnabled();
  // Notes and discharges are signed by the person signed in, so switching role changes that too.
  const switchTo = (r: (typeof ROLE_LINKS)[number]) => {
    if (r.staff !== "EHR") setActiveRole(r.staff);
    else {
      try {
        window.localStorage.setItem("spehr.activeRole", "EHR");
      } catch {
        /* storage blocked: the role lasts until the page is left */
      }
    }
    navigate({ to: r.to }).catch(() => {});
  };
  const logout = async () => {
    await supabase.auth.signOut().catch(() => {});
    navigate({ to: "/" }).catch(() => {});
  };
  return (
    <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1 md:gap-4 md:px-6 md:py-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 md:gap-3">
        <Link to="/" className="flex items-center shrink-0">
          <img src={spehrLogo} alt="S Group Private Network" className="h-6 w-auto md:h-8" />
        </Link>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="hidden truncate text-[10px] uppercase tracking-[0.22em] text-slate-500 md:block">
            S.P.E.H.R. · {badge ?? "Clinical"}
          </div>
          <h1 className="truncate text-sm font-semibold text-slate-900" title={title}>
            {title}
          </h1>
          {subtitle && (
            <div className="hidden truncate text-[11px] text-slate-500 md:block">{subtitle}</div>
          )}
          <div className="mt-0.5 hidden truncate text-[11px] text-slate-500 md:block">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 mr-1 align-middle" />
            {facility}
          </div>
        </div>
      </div>

      <div className="flex items-center shrink-0 gap-2 md:gap-3">
        {/* AI status pill: only the icon on a phone */}
        <span
          title={
            automationEnabled === null
              ? "Reading the automation setting; no AI engine runs until it is known"
              : automationEnabled
                ? "AI engines are running across the hospital network"
                : "All AI engines paused — every action must be performed manually"
          }
          className={`inline-flex h-10 min-w-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border text-[10px] font-bold uppercase tracking-wider sm:px-2.5 md:h-8 ${
            automationEnabled === null
              ? "bg-slate-50 text-slate-600 border-slate-200"
              : automationEnabled
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-amber-50 text-amber-800 border-amber-300"
          }`}
        >
          {automationEnabled === null ? (
            <CircleDashed className="h-3 w-3" aria-hidden />
          ) : automationEnabled ? (
            <Zap className="h-3 w-3" aria-hidden />
          ) : (
            <Hand className="h-3 w-3" aria-hidden />
          )}
          <span className="max-sm:sr-only">
            {automationEnabled === null
              ? "Checking mode"
              : automationEnabled
                ? "AI Engines"
                : "Manual Mode"}
          </span>
        </span>

        <div className="hidden md:flex items-center gap-3">
          {!hideFacilitySwitcher && (
            // Below 1280 px there is no room for the visible label; it stays the selector's accessible name.
            <FacilitySwitcher
              variant="light"
              className="max-xl:[&>span]:sr-only [&_select]:max-lg:w-40"
            />
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                <Users className="h-3.5 w-3.5" /> Switch Role
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6} className="w-80">
              <DropdownMenuLabel className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                Switch Clinical Role
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {ROLE_LINKS.map((r) => (
                <DropdownMenuItem
                  key={r.to}
                  onSelect={() => switchTo(r)}
                  className="flex cursor-pointer items-center justify-between gap-3 max-md:min-h-10"
                >
                  <span className="text-[max(0.8125rem,11px)] text-slate-800">{r.label}</span>
                  <span className="shrink-0 text-[11px] font-semibold text-teal">{r.abbrev}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            onClick={logout}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" /> Log Out
          </button>
        </div>

        <div className="md:hidden">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More options"
                className="inline-flex items-center justify-center h-10 w-10 rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={6}
              className="w-80 max-w-[calc(100vw-1.5rem)]"
            >
              <DropdownMenuLabel className="text-[10px] uppercase tracking-[0.18em] text-slate-500 flex items-center gap-1">
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {facility}
              </DropdownMenuLabel>
              {!hideFacilitySwitcher && (
                <div className="px-2 py-1.5">
                  <FacilitySwitcher
                    variant="light"
                    className="w-full flex-col !items-stretch [&_select]:w-full"
                  />
                </div>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[10px] uppercase tracking-[0.18em] text-slate-500">
                Switch Clinical Role
              </DropdownMenuLabel>
              {ROLE_LINKS.map((r) => (
                <DropdownMenuItem
                  key={r.to}
                  onSelect={() => switchTo(r)}
                  className="flex cursor-pointer items-center justify-between gap-3 max-md:min-h-10"
                >
                  <span className="text-[max(0.8125rem,11px)] text-slate-800">{r.label}</span>
                  <span className="shrink-0 text-[11px] font-semibold text-teal">{r.abbrev}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={logout}
                className="flex cursor-pointer items-center gap-1.5 text-[max(0.8125rem,11px)] text-slate-800 max-md:min-h-10"
              >
                <LogOut className="h-3.5 w-3.5" /> Log Out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
