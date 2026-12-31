import { useState } from "react";
import { Menu, Search } from "lucide-react";
import { Link } from "@tanstack/react-router";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { NavSections } from "./NavRail";
import { moduleLink, useShell } from "./shell-context";

const CELL =
  "flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] text-muted-foreground cursor-pointer";

/** Phone navigation: the role's first pages, search, and a drawer with everything the rail holds. */
export function MobileNav() {
  const { role, own, active, setPaletteOpen } = useShell();
  const [open, setOpen] = useState(false);
  return (
    <nav
      aria-label="Quick navigation"
      data-testid="mobile-nav"
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
    >
      {own.slice(0, 3).map((m) => {
        const Icon = m.icon;
        const on = m.id === active?.id;
        return (
          <Link
            key={m.id}
            {...moduleLink(m)}
            {...(on ? { "aria-current": "page" as const } : {})}
            className={cn(CELL, on && "font-semibold text-foreground")}
          >
            <Icon className={cn("h-5 w-5", on && "text-teal")} aria-hidden />
            <span className="max-w-full truncate">{m.short ?? m.label}</span>
          </Link>
        );
      })}
      <button type="button" className={CELL} onClick={() => setPaletteOpen(true)}>
        <Search className="h-5 w-5" aria-hidden />
        Search
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger className={CELL}>
          <Menu className="h-5 w-5" aria-hidden />
          Menu
        </SheetTrigger>
        <SheetContent
          side="left"
          className="w-[min(320px,85vw)] overflow-y-auto p-2 pt-[calc(var(--sim-strip-h)+0.75rem)] [&>button]:top-[calc(var(--sim-strip-h)+0.75rem)]"
        >
          <SheetTitle className="px-3 text-base">SPEHR</SheetTitle>
          <SheetDescription className="sr-only">Pages for {role.label}</SheetDescription>
          <NavSections onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </nav>
  );
}
