import type { ReactNode } from "react";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { Breadcrumbs } from "@/components/shell/Breadcrumbs";

/**
 * The page bar: where this page sits, its name, a short note and the page's own actions, on one line. Facility, role
 * and sign-out are in the application bar (components/shell). The automation state shows only when it changes what a
 * person has to do: off, or not known yet.
 */
export function BoardHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  const automation = useAutomationEnabled();
  return (
    <header className="flex min-h-9 items-center gap-3 border-b border-line bg-surface px-3 py-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <Breadcrumbs />
        <h1 className="shrink-0 text-lg font-semibold text-ink max-sm:shrink max-sm:truncate">
          {title}
        </h1>
        {subtitle && <p className="truncate text-xs text-ink-3 max-sm:hidden">{subtitle}</p>}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {automation !== true && (
          <span
            title={
              automation === null
                ? "Reading the automation setting; nothing runs by itself until it is known"
                : "Nothing runs by itself: every order, result and task needs a person"
            }
            className="text-xs font-semibold text-ink-2"
          >
            {automation === null ? "Checking automation" : "Automation off"}
          </span>
        )}
        {actions}
      </div>
    </header>
  );
}
