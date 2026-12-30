import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A control under its name, as on a registration form. The name is the control's label. */
export function Field({
  label,
  required,
  hint,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  /** Under the control, e.g. what the choice means. */
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <label className="block">
        <span className="mb-0.5 block text-xs text-ink-2">
          {label}
          {required && (
            <span className="font-semibold text-critical" title="Required">
              {" "}
              *
            </span>
          )}
        </span>
        {children}
      </label>
      {hint && <p className="mt-0.5 text-xs text-ink-2">{hint}</p>}
    </div>
  );
}

/** The browser's own list, at the height of the other inputs. */
export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-8 w-full rounded-md border border-input bg-surface px-1.5 text-base text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm",
        className,
      )}
      {...props}
    />
  );
}
