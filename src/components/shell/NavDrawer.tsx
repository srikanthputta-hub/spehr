import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { NavSections } from "./NavRail";
import { useShell } from "./shell-context";

/** Everything the navigation rail holds, over the page: on a phone, and on a chart, where the patient has its place. */
export function NavDrawer({
  open,
  onOpenChange,
  trigger,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactNode;
}) {
  const { role } = useShell();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trigger && <SheetTrigger asChild>{trigger}</SheetTrigger>}
      <SheetContent
        side="left"
        className="w-[min(320px,85vw)] overflow-y-auto p-2 pt-[calc(var(--sim-strip-h)+0.75rem)] [&>button]:top-[calc(var(--sim-strip-h)+0.75rem)]"
      >
        <SheetTitle className="px-3 text-base">SPEHR</SheetTitle>
        <SheetDescription className="sr-only">Pages for {role.label}</SheetDescription>
        <NavSections onNavigate={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}
