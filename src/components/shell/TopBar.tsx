import { useEffect, useState } from "react";
import { ChevronDown, DoorOpen, LogOut, Search } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FACILITIES, useFacility, type Facility } from "@/lib/facility-context";
import { facilityShortLabel } from "@/lib/facility-specialties";
import { formatDate, formatTime } from "@/lib/format";
import { SIGN_INS, type SignInId } from "./sign-in";
import { useShell } from "./shell-context";

/** The time in UTC, like every clinical time in the app. Empty until mounted: the server's minute is not the viewer's. */
function UtcClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <time
      dateTime={now?.toISOString()}
      title={now ? formatDate(now) : undefined}
      data-testid="utc-clock"
      className="shrink-0 whitespace-nowrap text-xs font-medium tabular-nums text-foreground"
    >
      {now ? formatTime(now) : ""}
    </time>
  );
}

const initials = (name: string) =>
  name
    .replace(/^Dr\.\s+/, "")
    .replace(/,.*$/, "")
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("");

function UserMenu() {
  const { signIn, role, staffName, switchRole, signOut } = useShell();
  const { facility, setFacility } = useFacility();
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="user-menu"
        aria-label={`Signed in as ${staffName}, ${role.label}, ${facility}. Change facility or role`}
        className="flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left hover:bg-muted"
      >
        <span
          aria-hidden
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground"
        >
          {initials(staffName)}
        </span>
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-xs font-semibold text-foreground">{role.label}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{facility}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto"
      >
        <DropdownMenuLabel>
          <span className="block text-sm">{staffName}</span>
          <span className="block text-xs font-normal text-muted-foreground">
            {role.label} · {facility}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Facility</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={facility} onValueChange={(v) => setFacility(v as Facility)}>
          {FACILITIES.map((f) => (
            <DropdownMenuRadioItem key={f} value={f} className="cursor-pointer">
              {facilityShortLabel(f)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Role</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={signIn.id} onValueChange={(v) => switchRole(v as SignInId)}>
          {SIGN_INS.map((r) => (
            <DropdownMenuRadioItem key={r.id} value={r.id} className="cursor-pointer">
              {r.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="cursor-pointer"
          onSelect={() => navigate({ to: "/" }).catch(() => {})}
        >
          <DoorOpen className="h-4 w-4" /> Role gateway
        </DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onSelect={signOut}>
          <LogOut className="h-4 w-4" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TopBar() {
  const { setPaletteOpen } = useShell();
  return (
    <header
      data-testid="top-bar"
      className="z-40 flex h-12 items-center justify-between gap-3 border-b border-border bg-card px-3 md:sticky md:top-[var(--sim-strip-h)] md:px-4 print:hidden"
    >
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        aria-keyshortcuts="Control+K Meta+K /"
        aria-label="Search patients and pages"
        className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-2.5 text-xs text-muted-foreground hover:border-ring sm:w-72"
      >
        <Search className="h-4 w-4 shrink-0" aria-hidden />
        <span className="hidden flex-1 truncate text-left sm:block">Search patients and pages</span>
        <kbd className="hidden rounded border border-border bg-muted px-1.5 font-sans text-[11px] sm:block">
          Ctrl K
        </kbd>
      </button>
      <div className="flex min-w-0 items-center gap-3">
        <UtcClock />
        <UserMenu />
      </div>
    </header>
  );
}
