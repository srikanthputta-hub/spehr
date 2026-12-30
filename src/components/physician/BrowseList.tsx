import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** A list of things to order that opens under its title, for those who would rather look than search. */
export function BrowseList({
  title,
  open,
  onOpen,
  children,
}: {
  title: string;
  open: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="border-b border-line text-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className="flex h-7 w-full cursor-pointer items-center gap-1 px-2 text-left font-semibold text-ink hover:bg-surface-3"
      >
        <ChevronRight
          className={cn("h-4 w-4 text-ink-3", open && "rotate-90")}
          aria-hidden="true"
        />
        {title}
      </button>
      {open && <ul className="divide-y divide-line border-t border-line">{children}</ul>}
    </div>
  );
}
