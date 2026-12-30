import seal from "@/assets/spehr-seal-small.webp";
import { useEffect, useState } from "react";
import { ChevronDown, CircleUserRound, DoorOpen, LogOut, Menu, Search } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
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
import { setTheme, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { SIGN_INS, type SignInId } from "./sign-in";
import { moduleLink, useShell } from "./shell-context";

/**
 * The date and time in UTC. Every clinical time in the app is UTC and this clock names the zone, so table cells do not
 * repeat it. Empty until mounted: the server's minute is not the viewer's.
 */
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
      title="All times in SPEHR are UTC"
      data-testid="utc-clock"
      className="shrink-0 whitespace-nowrap text-xs tabular-nums"
    >
      {now && (
        <>
          <span className="max-lg:hidden">{formatDate(now)} </span>
          {formatTime(now)}
        </>
      )}
    </time>
  );
}

const BAR_BUTTON =
  "flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs hover:bg-white/15 data-[state=open]:bg-white/15";

function FacilityMenu() {
  const { facility, setFacility } = useFacility();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="facility-menu"
        aria-label={`Facility: ${facility}. Change facility`}
        className={cn(BAR_BUTTON, "font-semibold max-sm:hidden")}
      >
        <span className="truncate">{facility}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-80" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <FacilityItems value={facility} onChange={setFacility} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FacilityItems({ value, onChange }: { value: Facility; onChange: (f: Facility) => void }) {
  return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">Facility</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as Facility)}>
        {FACILITIES.map((f) => (
          <DropdownMenuRadioItem key={f} value={f} className="cursor-pointer">
            {facilityShortLabel(f)}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

/** "Dr. Robert Patel" and "Sarah Jenkins, RN" are RP and SJ. */
const initials = (name: string) =>
  name
    .replace(/,.*$/, "")
    .replace(/^Dr\.?\s+/, "")
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2);

const THEMES: [ThemeChoice, string][] = [
  ["system", "Match device"],
  ["light", "Light"],
  ["dark", "Dark"],
];

function UserMenu() {
  const { signIn, role, staffName, switchRole, signOut } = useShell();
  const { facility, setFacility } = useFacility();
  const theme = useThemeChoice();
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger data-testid="user-menu" className={cn(BAR_BUTTON, "text-left")}>
        <span
          aria-hidden
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-fill text-2xs font-bold"
        >
          {initials(staffName)}
        </span>
        {/* The name is read from what the button shows; what does not fit stays in it for a screen reader. */}
        <span className="sr-only">Signed in as </span>
        <span className="truncate font-semibold max-sm:sr-only">{staffName}</span>{" "}
        <span className="truncate opacity-85 max-lg:sr-only">{role.label}</span>
        <span className="sr-only"> at {facility}. Change role or theme</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-80" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto"
      >
        <DropdownMenuLabel>
          <span className="block text-sm">{staffName}</span>
          <span className="block text-xs font-normal text-muted-foreground">
            {role.label} · {facility}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {/* On a phone the bar has no room for the facility menu. */}
        <div className="sm:hidden">
          <FacilityItems value={facility} onChange={setFacility} />
          <DropdownMenuSeparator />
        </div>
        <DropdownMenuLabel className="text-xs text-muted-foreground">Role</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={signIn.id} onValueChange={(v) => switchRole(v as SignInId)}>
          {SIGN_INS.map((r) => (
            <DropdownMenuRadioItem key={r.id} value={r.id} className="cursor-pointer">
              {r.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemeChoice)}>
          {THEMES.map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value} className="cursor-pointer">
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="cursor-pointer"
          onSelect={() => navigate({ to: "/" }).catch(() => {})}
        >
          <DoorOpen className="h-4 w-4" /> Change department
        </DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onSelect={signOut}>
          <LogOut className="h-4 w-4" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The application bar: navigation toggle, facility, the one global search, the clock and who is signed in. */
export function TopBar({ navOpen, onToggle }: { navOpen: boolean; onToggle: () => void }) {
  const { signIn, mrn, setPaletteOpen } = useShell();
  const home = signIn.home;
  const toggleLabel = mrn
    ? "Open navigation"
    : navOpen
      ? "Collapse navigation"
      : "Expand navigation";
  return (
    <header
      data-testid="top-bar"
      className="on-dark z-40 flex h-[var(--app-bar-h)] items-center gap-1 bg-bar px-2 text-white md:sticky md:top-[var(--sim-strip-h)] print:hidden"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={navOpen}
        aria-label={toggleLabel}
        title={toggleLabel}
        className={cn(BAR_BUTTON, "w-8 shrink-0 justify-center px-0 max-md:hidden")}
      >
        <Menu className="h-4 w-4" aria-hidden />
      </button>
      <Link
        {...moduleLink(home)}
        aria-label={`SPEHR home: ${home.label}`}
        className="flex h-8 shrink-0 items-center gap-2 rounded-md px-1.5 text-sm font-bold hover:bg-white/15"
      >
        <img
          src={seal}
          alt=""
          width={96}
          height={96}
          className="h-7 w-7 rounded-full ring-1 ring-white/30"
        />
        SPEHR
      </Link>
      <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-bar-line max-sm:hidden" />
      <FacilityMenu />
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        aria-keyshortcuts="Control+K Meta+K /"
        className="ml-auto flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md border border-white/35 bg-white/10 px-2 text-xs hover:bg-white/20 sm:w-64 lg:mx-auto lg:w-80"
      >
        <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="flex-1 truncate text-left max-sm:sr-only">Find patient or page</span>
        <kbd aria-hidden className="hidden font-sans text-2xs opacity-85 lg:block">
          Ctrl K
        </kbd>
      </button>
      <span className="px-1.5">
        <UtcClock />
      </span>
      <UserMenu />
    </header>
  );
}
