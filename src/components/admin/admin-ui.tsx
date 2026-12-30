import { useId, type ReactNode, type SelectHTMLAttributes } from "react";
import { FACILITIES } from "@/lib/facility-context";
import { facilityOptionLabel } from "@/lib/facility-specialties";
import { cn } from "@/lib/utils";

/** A native select in the size of the other controls. */
export function NativeSelect({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-7 max-w-full cursor-pointer rounded-md border border-input bg-surface px-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

/** Which hospital a page is about. `all` adds "All facilities", whose value is "all". */
export function FacilitySelect({
  value,
  onChange,
  all = false,
}: {
  value: string;
  onChange: (facility: string) => void;
  all?: boolean;
}) {
  return (
    <NativeSelect
      aria-label="Facility"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-56 max-sm:w-32"
    >
      {all && <option value="all">All facilities</option>}
      {FACILITIES.map((f) => (
        <option key={f} value={f}>
          {facilityOptionLabel(f)}
        </option>
      ))}
    </NativeSelect>
  );
}

/** A label over its field; `children` gets the id that ties them together. */
export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-0.5 block text-xs font-semibold text-ink-2">
        {label}
      </label>
      {children(id)}
      {hint && <p className="mt-0.5 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

/** Source text such as a FHIR resource, in a box that scrolls by itself. */
export function CodeBox({ text, className }: { text: string; className?: string }) {
  return (
    <pre
      tabIndex={0}
      className={cn(
        "max-h-72 overflow-auto border border-line bg-surface-2 p-2 font-mono text-2xs text-ink",
        className,
      )}
    >
      {text}
    </pre>
  );
}
