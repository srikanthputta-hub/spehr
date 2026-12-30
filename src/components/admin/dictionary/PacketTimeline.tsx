import { useEffect, useState } from "react";
import { listPacketEvents, type TimelineEvent, type VsacPacket } from "@/lib/vsac-packets";
import { formatWhen } from "@/components/admin/dictionary/packet-ui";

const OPERATION_LABELS: Record<string, string> = {
  created: "Created",
  status_changed: "Status changed",
  fields_edited: "Fields edited",
  decision_recorded: "Decision recorded",
  vsac_result_recorded: "VSAC result recorded",
  import_linked: "Import linked",
  binding_linked: "Binding linked",
  decision: "Clinical decision",
};

/**
 * Append-only history for one packet: audit_events (every RPC writes one) merged
 * with terminology_decisions. Reloads whenever the packet row changes.
 */
export function PacketTimeline({ packet }: { packet: VsacPacket }) {
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    listPacketEvents(packet)
      .then((e) => {
        if (!cancelled) setEvents(e);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
    // Re-read whenever the packet changes (every write bumps updated_at).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packet.id, packet.slug, packet.updated_at, packet.status, packet.version]);

  return (
    <section
      aria-labelledby="packet-timeline-heading"
      data-testid="packet-timeline"
      data-field="timeline"
      className="border-b border-line bg-surface"
    >
      <h3
        id="packet-timeline-heading"
        className="border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink"
      >
        Event timeline
      </h3>
      <p className="px-3 py-1 text-xs text-ink-3">
        Append-only audit trail and recorded decisions for this packet, newest first. The names
        shown are claimed identities: this app has no sign-in.
      </p>
      {error ? (
        <p role="alert" className="px-3 py-1.5 text-sm text-critical">
          Could not load the timeline: {error}
        </p>
      ) : events === null ? (
        <p role="status" className="px-3 py-1.5 text-sm text-ink-3">
          Loading timeline…
        </p>
      ) : events.length === 0 ? (
        <p className="px-3 py-1.5 text-sm text-ink-3">No events recorded yet.</p>
      ) : (
        <ol className="border-t border-line">
          {events.map((e) => (
            <li
              key={e.key}
              data-testid="timeline-event"
              data-operation={e.operation}
              className="border-b border-line px-3 py-1 text-sm last:border-b-0"
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-semibold text-ink">
                  {OPERATION_LABELS[e.operation] ?? e.operation}
                </span>
                <span className="text-xs text-ink-2">by {e.actor || "unknown"}</span>
                <time className="text-xs text-ink-3" dateTime={e.at}>
                  {formatWhen(e.at)}
                </time>
              </div>
              {e.summary && <p className="break-words text-ink-2">{e.summary}</p>}
              {e.detail &&
              typeof e.detail === "object" &&
              Object.keys(e.detail as object).length > 0 ? (
                <details>
                  <summary className="cursor-pointer text-xs text-ink-3">Details</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-words text-xs text-ink-2">
                    {JSON.stringify(e.detail, null, 2)}
                  </pre>
                </details>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
