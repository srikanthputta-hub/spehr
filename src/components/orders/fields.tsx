import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const inputCls =
  "w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-[13px] text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:bg-slate-100 disabled:text-slate-500";
export const btnCls =
  "inline-flex items-center justify-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50";
export const primaryCls = cn(
  btnCls,
  "border-[#0c2340] bg-[#0c2340] text-white hover:bg-[#0c2340]/90",
);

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
    <label className={cn("block min-w-0 text-[11px] font-medium text-slate-600", className)}>
      {label}
      <div className="mt-0.5">{children}</div>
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
