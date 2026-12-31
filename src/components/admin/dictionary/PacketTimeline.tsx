import { InlineError } from "@/components/common/InlineError";
import { readFailed } from "@/lib/read-error";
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
  const [attempt, setAttempt] = useState(0);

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
  }, [packet.id, packet.slug, packet.updated_at, packet.status, packet.version, attempt]);

  return (
    <section
      aria-labelledby="packet-timeline-heading"
      data-testid="packet-timeline"
      data-field="timeline"
      className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
    >
      <h3 id="packet-timeline-heading" className="text-sm font-semibold text-slate-900">
        Event timeline
      </h3>
      <p className="text-xs text-slate-500">
        Append-only audit trail and recorded decisions for this packet, newest first. The names
        shown are claimed identities: this app has no sign-in.
      </p>
      {error ? (
        <div className="mt-2">
          <InlineError
            message={readFailed("The timeline", error)}
            onRetry={() => setAttempt((n) => n + 1)}
          />
        </div>
      ) : events === null ? (
        <p role="status" className="mt-2 text-sm text-slate-500">
          Loading timeline…
        </p>
      ) : events.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500 italic">No events recorded yet.</p>
      ) : (
        <ol className="mt-2 space-y-2">
          {events.map((e) => (
            <li
              key={e.key}
              data-testid="timeline-event"
              data-operation={e.operation}
              className="rounded-md border border-slate-100 bg-slate-50/60 p-2 text-sm"
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-semibold text-slate-900">
                  {OPERATION_LABELS[e.operation] ?? e.operation}
                </span>
                <span className="text-xs text-slate-600">by {e.actor || "unknown"}</span>
                <time className="text-xs text-slate-500" dateTime={e.at}>
                  {formatWhen(e.at)}
                </time>
              </div>
              {e.summary && <p className="mt-0.5 break-words text-slate-800">{e.summary}</p>}
              {e.detail &&
              typeof e.detail === "object" &&
              Object.keys(e.detail as object).length > 0 ? (
                <details className="mt-0.5">
                  <summary className="cursor-pointer text-xs text-slate-500">Details</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-700">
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
