import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox, RefreshCw } from "lucide-react";
import {
  PacketApiError,
  groupPacketsForInbox,
  listPackets,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { EngineHealthStrip } from "@/components/admin/dictionary/EngineHealthStrip";
import {
  MigrationMissingNotice,
  PacketLink,
  PriorityChip,
  StatusChip,
  ageLabel,
  btnNeutral,
} from "@/components/admin/dictionary/packet-ui";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; packets: VsacPacket[] }
  | { kind: "missing"; detail: string }
  | { kind: "error"; message: string };

/**
 * Steward Inbox: every authoring packet that needs a person, grouped by what the
 * person has to do next. Read-only: opening a packet is a link; nothing on this
 * list changes anything.
 */
export function StewardInbox() {
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const packets = await listPackets();
      setState({ kind: "ready", packets });
    } catch (e) {
      if (e instanceof PacketApiError && e.migrationMissing) {
        setState({ kind: "missing", detail: e.message });
      } else {
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const grouped = useMemo(
    () => (state.kind === "ready" ? groupPacketsForInbox(state.packets) : null),
    [state],
  );

  const open = grouped
    ? grouped.groups.reduce((n, g) => n + (g.id === "draft" ? 0 : g.packets.length), 0)
    : 0;

  return (
    <section
      aria-labelledby="steward-inbox-heading"
      data-testid="steward-inbox"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="steward-inbox-heading"
            className="flex items-center gap-2 text-lg font-semibold text-[#0c2340]"
          >
            <Inbox className="h-5 w-5" aria-hidden />
            Steward Inbox
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            VSAC authoring packets waiting on a person. Sorted by priority (errors first), then by
            patients affected.
            {grouped ? ` ${open} open.` : ""}
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnNeutral}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          Refresh inbox
        </button>
      </div>

      <EngineHealthStrip />

      {state.kind === "loading" && (
        <p className="text-sm text-slate-500" data-testid="inbox-loading" role="status">
          Loading packets…
        </p>
      )}
      {state.kind === "missing" && <MigrationMissingNotice detail={state.detail} />}
      {state.kind === "error" && (
        <div
          role="alert"
          data-testid="inbox-error"
          className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          Could not load packets: {state.message}
        </div>
      )}

      {grouped && state.kind === "ready" && state.packets.length === 0 && (
        <p
          data-testid="inbox-empty"
          className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600"
        >
          No authoring packets yet. They appear here when the migration's seed packets are loaded or
          the Auto Terminologist drafts one.
        </p>
      )}

      {grouped &&
        grouped.groups.map((g) => {
          if (g.packets.length === 0 && g.id === "draft") return null;
          return (
            <section
              key={g.id}
              aria-labelledby={`inbox-group-${g.id}`}
              data-testid={`inbox-group-${g.id}`}
              data-count={g.packets.length}
            >
              <h3
                id={`inbox-group-${g.id}`}
                className="flex flex-wrap items-baseline gap-2 text-sm font-semibold text-slate-800"
              >
                {g.label}
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                  {g.packets.length}
                </span>
              </h3>
              <p className="text-[11px] text-slate-500">{g.hint}</p>
              {g.packets.length === 0 ? (
                <p className="mt-1 text-xs text-slate-400">Nothing here.</p>
              ) : (
                <ul className="mt-1.5 divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {g.packets.map((p) => (
                    <li
                      key={p.id}
                      data-testid={`inbox-row-${p.slug}`}
                      className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2.5 text-sm"
                    >
                      <div className="min-w-[12rem] flex-1">
                        <div className="font-semibold text-slate-900 break-words">
                          <PacketLink slug={p.slug}>{p.title}</PacketLink>
                        </div>
                        <div className="text-xs text-slate-600 break-words">
                          Consumer: {p.consumer ?? "not recorded"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip status={p.status} />
                        <PriorityChip priority={p.priority} />
                      </div>
                      <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-600">
                        <div className="flex gap-1">
                          <dt>Impact:</dt>
                          <dd className="font-semibold text-slate-800" data-field="patient_impact">
                            {p.patient_impact} patient{p.patient_impact === 1 ? "" : "s"}
                          </dd>
                        </div>
                        <div className="flex gap-1">
                          <dt>Age:</dt>
                          <dd className="font-semibold text-slate-800">{ageLabel(p.created_at)}</dd>
                        </div>
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}

      {grouped && grouped.closedCount > 0 && (
        <p className="text-xs text-slate-500" data-testid="inbox-closed-count">
          {grouped.closedCount} closed packet{grouped.closedCount === 1 ? "" : "s"} (bound, rejected
          or withdrawn) are not listed.
        </p>
      )}
    </section>
  );
}
