import { useId, useState, type ReactNode } from "react";
import { AttentionLink, BoardLink, CopyButton, btnNeutral } from "./packet-ui";

/** Pieces shared by the pages of one packet. */
export const headCls = "border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink";
export const th =
  "border-b border-line bg-surface-2 px-2 py-1 text-left text-xs font-semibold text-ink-2";
export const td = "break-words border-b border-line px-2 py-0.5 align-top text-sm text-ink-2";
export const NOT_SET = <span className="text-ink-3">(not set)</span>;

/**
 * One line of the entry form: what the field is called, its value, and its own Copy button. `data-field` is the stable
 * name of the field. Nothing is cut off, and nothing needs a pointer over it to be seen.
 */
export function FieldRow({
  field,
  label,
  copy,
  copyLabel,
  copyWhat,
  children,
}: {
  field: string;
  label: string;
  copy: string;
  copyLabel?: string;
  copyWhat?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={`field-${field}`}
      data-field={field}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 border-b border-line px-3 py-1 md:grid-cols-[14rem_minmax(0,1fr)_auto]"
    >
      <h3 id={id} className="py-1 text-xs font-semibold text-ink-2">
        {label}
      </h3>
      <div className="py-0.5 max-md:order-3 max-md:col-span-2">{children}</div>
      <CopyButton text={copy} what={copyWhat ?? label} label={copyLabel} testId={`copy-${field}`} />
    </section>
  );
}

export function TextValue({ value }: { value: string | null | undefined }) {
  return value && value.trim() ? (
    <p className="whitespace-pre-wrap break-words text-sm text-ink-2">{value}</p>
  ) : (
    <p className="text-sm">{NOT_SET}</p>
  );
}

/**
 * A collapsible section whose content is NOT in the DOM until it is opened, so a browser
 * agent reading the page never sees it unless someone expands it.
 */
export function Reveal({
  testId,
  label,
  children,
}: {
  testId: string;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section
      data-testid={testId}
      data-open={String(open)}
      className="border-b border-line bg-surface"
    >
      <div className="px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={panelId}
          data-testid={`${testId}-toggle`}
          className={btnNeutral}
        >
          {open ? `Hide ${label.toLowerCase()}` : label}
        </button>
      </div>
      {open && (
        <div id={panelId} data-testid={`${testId}-content`} className="border-t border-line">
          {children}
        </div>
      )}
    </section>
  );
}

/** A titled block of a packet page. */
export function Block({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid={testId} className="border-b border-line bg-surface">
      <h3 id={id} className={headCls}>
        {title}
      </h3>
      <div className="px-3 py-2">{children}</div>
    </section>
  );
}

/** The way back to the list a packet was opened from. */
export function PacketNav({ toAttention = false }: { toAttention?: boolean }) {
  return (
    <nav
      aria-label="Packet navigation"
      className="border-b border-line bg-surface px-3 py-1 text-sm"
    >
      {toAttention ? (
        <AttentionLink>← Back to needs attention</AttentionLink>
      ) : (
        <BoardLink>← Back to the board</BoardLink>
      )}
    </nav>
  );
}
