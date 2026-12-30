import { useId, type ReactNode } from "react";
import type { VsacPacket } from "@/lib/vsac-packets";
import { headCls } from "../packet-parts";

/** What every step needs: the packet, whose name the record gets, and how to run a write. */
export type SectionProps = {
  packet: VsacPacket;
  actor: string;
  busy: string | null;
  run: (key: string, fn: () => Promise<VsacPacket>, okText: string) => Promise<boolean>;
};

/** One step of the panel. */
export function SubSection({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  const hid = useId();
  return (
    <section aria-labelledby={hid} data-testid={`human-${id}`} className="border-t border-line">
      <h4 id={hid} className={headCls}>
        {title}
      </h4>
      <div className="space-y-2 px-3 py-2">
        {intro ? <div className="max-w-4xl text-xs text-ink-2">{intro}</div> : null}
        {children}
      </div>
    </section>
  );
}

export function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-semibold text-ink-2">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
