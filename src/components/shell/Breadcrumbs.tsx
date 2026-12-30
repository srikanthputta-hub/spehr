import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { moduleLink, useCrumbs } from "./shell-context";

/** Links to the pages above the open one, before its heading in the page bar. The open page itself is the heading. */
export function Breadcrumbs() {
  const above = useCrumbs().filter((c) => c.module);
  if (above.length === 0) return null;
  return (
    <nav
      aria-label="Breadcrumb"
      data-testid="breadcrumbs"
      className="shrink-0 text-xs max-sm:hidden"
    >
      <ol className="flex items-center gap-1">
        {above.map((c) => (
          <Fragment key={c.label}>
            <li>
              <Link
                {...moduleLink(c.module!)}
                className="text-ink-3 hover:text-ink hover:underline"
              >
                {c.label}
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight className="h-3 w-3 text-ink-3" />
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}
