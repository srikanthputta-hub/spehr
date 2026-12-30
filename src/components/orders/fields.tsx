import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const inputCls =
  "h-7 w-full min-w-0 rounded-md border border-input bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60";

export function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={cn("block min-w-0 text-xs text-ink-2", className)}>
      {label}
      <div className="mt-px">{children}</div>
    </label>
  );
}

/** A fixed list that still shows a value from an order set that is not in it ("per protocol"). */
export function Choice({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: string;
  options: readonly string[];
  /** Its name, where no Field around it gives one. */
  label?: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const all = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select
      value={value}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={inputCls}
    >
      {!value && <option value="">Choose…</option>}
      {all.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

const CONTRAST = { with: true, without: false, "": null } as const;

export function ContrastChoice({
  value,
  onChange,
  disabled,
}: {
  value: boolean | null;
  onChange: (v: boolean | null) => void;
  disabled?: boolean;
}) {
  return (
    <select
      value={value === null ? "" : value ? "with" : "without"}
      disabled={disabled}
      onChange={(e) => onChange(CONTRAST[e.target.value as keyof typeof CONTRAST])}
      className={inputCls}
    >
      <option value="without">Without contrast</option>
      <option value="with">With contrast</option>
      <option value="">Radiologist decides</option>
    </select>
  );
}
