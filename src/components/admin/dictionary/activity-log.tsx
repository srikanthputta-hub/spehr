import { useCallback, useEffect, useState } from "react";
import { InlineError } from "@/components/common/InlineError";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { formatDateTime } from "@/lib/format";

type Entry = Pick<Tables<"terminology_activity_log">, "id" | "created_at" | "actor" | "message">;
type Feature = "library" | "crossmap";
const LIMIT = 50;

/** Adds a line to the log of a part of the dictionary. A line that cannot be written must not stop the work itself. */
export function logActivity(
  feature: Feature,
  action: string,
  message: string,
  ref_id: string | null = null,
): void {
  void supabase.from("terminology_activity_log").insert({
    feature,
    actor: "S.P.E.H.R. Terminology Services",
    action,
    message,
    ref_id,
  });
}

/** The latest lines of that log, closed until someone wants them. */
export function ActivityLog({ feature, title }: { feature: Feature; title: string }) {
  const [log, setLog] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("terminology_activity_log")
      .select("id, created_at, actor, message")
      .eq("feature", feature)
      .order("created_at", { ascending: false })
      .limit(LIMIT);
    setFailed(!!error);
    if (!error) setLog(data);
  }, [feature]);

  useEffect(() => {
    void load();
    const channel = supabase
      .channel(`terminology-activity-${feature}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "terminology_activity_log",
          filter: `feature=eq.${feature}`,
        },
        (payload) => setLog((l) => [payload.new as Entry, ...(l ?? [])].slice(0, LIMIT)),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [feature, load]);

  return (
    <details className="border-b border-line bg-surface">
      <summary className="cursor-pointer bg-surface-3 px-3 py-1 text-sm font-semibold text-ink">
        {title}{" "}
        <span className="font-normal text-ink-2">
          {log && (log.length === LIMIT ? `latest ${LIMIT}` : log.length)}
        </span>
      </summary>
      {failed ? (
        <div className="p-2">
          <InlineError message="Could not read the activity log." onRetry={() => void load()} />
        </div>
      ) : !log?.length ? (
        <p className="px-3 py-2 text-sm text-ink-3">{log ? "No activity yet." : "Loading…"}</p>
      ) : (
        <ul className="max-h-60 overflow-y-auto text-xs text-ink-2">
          {log.map((e) => (
            <li
              key={e.id}
              className="grid gap-x-3 border-b border-line px-3 py-0.5 last:border-b-0 sm:grid-cols-[9rem_1fr_auto]"
            >
              <span className="tabular-nums">{formatDateTime(e.created_at)}</span>
              <span className="min-w-0 break-words text-ink">{e.message}</span>
              <span className="text-ink-3">{e.actor}</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
