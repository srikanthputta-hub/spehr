import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A control under its name, as on a registration form. The name is the control's label. */
export function Field({
  label,
  required,
  hint,
  htmlFor,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  /** The id of the control, for one that must not stand inside its label: a list that opens under it. */
  htmlFor?: string;
  /** Under the control, e.g. what the choice means. */
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const caption = (
    <span className="mb-0.5 block text-xs text-ink-2">
      {label}
      {required && (
        <span className="font-semibold text-critical" title="Required">
          {" "}
          *
        </span>
      )}
    </span>
  );
  return (
    <div className={cn("min-w-0", className)}>
      {htmlFor ? (
        <>
          <label htmlFor={htmlFor}>{caption}</label>
          {children}
        </>
      ) : (
        <label className="block">
          {caption}
          {children}
        </label>
      )}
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

/** A part of a form under its own heading, which the list beside the form jumps to. */
export function FormSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="scroll-mt-28 border-b border-line bg-surface last:border-b-0"
    >
      <h2
        id={`${id}-title`}
        className="border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink"
      >
        {title}
      </h2>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-2 md:grid-cols-4">{children}</div>
    </section>
  );
}

/**
 * A caption over several controls. Not a `<label>`: a click on a label presses the first control in it, so a click on
 * the words "Environmental and food allergies" would record a latex allergy.
 */
export function FieldGroup({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="mb-0.5 text-xs text-ink-2">{label}</legend>
      {children}
    </fieldset>
  );
}

/** Any number of choices out of a short list. */
export function Checks({
  options,
  value,
  onChange,
}: {
  options: readonly string[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3 lg:grid-cols-5">
      {options.map((o) => (
        <label key={o} className="flex min-h-6 items-center gap-1.5 text-sm text-ink">
          <input
            type="checkbox"
            checked={value.includes(o)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, o] : value.filter((v) => v !== o))
            }
            className="size-4 shrink-0 accent-[var(--teal)]"
          />
          {o}
        </label>
      ))}
    </div>
  );
}
