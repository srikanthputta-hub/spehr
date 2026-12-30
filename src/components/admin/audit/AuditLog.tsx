import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { WorkQueue } from "@/components/common/WorkQueue";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatCellTime, formatDateTime } from "@/lib/format";
import {
  LATEST_ROWS,
  MAX_EVENTS,
  readAuditLog,
  searchedMrn,
  type AuditEvent,
  type AuditKind,
  type AuditRead,
} from "./audit-events";

const KINDS: Record<AuditKind, string> = {
  clinical: "Clinical",
  simulation: "Simulation",
  access: "Permissions",
};

/** Tables whose changes add to the log. */
const WATCHED = [
  "patients",
  "lab_orders",
  "medication_orders",
  "radiology_orders",
  "allergies",
  "role_permissions",
  "system_settings",
];

const time = (e: AuditEvent) => formatDateTime(e.time, { seconds: true });

const COLUMNS: DataTableColumn<AuditEvent>[] = [
  {
    id: "time",
    header: "Time",
    value: (e) => e.time,
    text: time,
    cell: (e) => <span title={time(e)}>{formatCellTime(e.time)}</span>,
    hideable: false,
    className: "whitespace-nowrap",
  },
  {
    id: "details",
    header: "Event",
    value: (e) => e.what,
    hideable: false,
    className: "min-w-64 text-ink",
  },
  {
    id: "patient",
    header: "Patient",
    value: (e) => e.mrn,
    cell: (e) =>
      e.mrn ? (
        <Link
          to="/patient/$mrn"
          params={{ mrn: e.mrn }}
          className="text-teal underline-offset-2 hover:underline"
        >
          {e.mrn}
        </Link>
      ) : null,
    className: "whitespace-nowrap",
  },
  { id: "actor", header: "By", value: (e) => e.who, className: "whitespace-nowrap" },
  {
    id: "category",
    header: "Kind",
    value: (e) => KINDS[e.kind],
    className: "whitespace-nowrap",
  },
  {
    id: "facility",
    header: "Facility",
    value: (e) => e.facility ?? "Not recorded",
    className: "whitespace-nowrap",
  },
];

const matches = (e: AuditEvent, q: string) =>
  [time(e), KINDS[e.kind], e.who, e.facility, e.mrn, e.what].some((v) =>
    v?.toLowerCase().includes(q),
  );

/** What happened across the network, newest first, read from the records themselves. */
export function AuditLog() {
  const [read, setRead] = useState<AuditRead | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | AuditKind>("all");
  const mrn = searchedMrn(query);
  const wanted = useRef(mrn);
  wanted.current = mrn;

  const load = useCallback(async () => {
    const of = wanted.current;
    const next = await readAuditLog(of);
    if (wanted.current === of) setRead(next);
  }, []);

  // One patient's records are looked up on their own, so the newer events of others cannot push them out.
  useEffect(() => void load(), [load, mrn]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 500);
    };
    const channel = supabase.channel("audit-log-live");
    for (const table of WATCHED)
      channel.on("postgres_changes", { event: "*", schema: "public", table }, soon);
    channel.subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [load]);

  const q = query.trim().toLowerCase();
  // With an MRN in the box every event already belongs to that patient.
  const found = (read?.events ?? []).filter((e) => !q || mrn || matches(e, q));
  const shown = tab === "all" ? found : found.filter((e) => e.kind === tab);
  const count = (kind: AuditKind) => read && found.filter((e) => e.kind === kind).length;
  const allFailed = !!read && read.events.length === 0 && read.failed.length > 0;
  const failure =
    read && read.failed.length > 0
      ? `Could not read ${read.failed.join(", ")}, so events are missing from this log.`
      : null;

  return (
    <>
      <BoardHeader
        title="Audit log"
        subtitle={
          read?.automation
            ? `Automation is ${read.automation.on ? "on" : "off"}, ${read.automation.by ? `set by ${read.automation.by}` : "who set it is not recorded"}`
            : undefined
        }
      />
      <WorkQueue
        label="Kind of event"
        tabs={[
          { id: "all", label: "All events", count: read && found.length },
          { id: "clinical", label: KINDS.clinical, count: count("clinical") },
          { id: "simulation", label: KINDS.simulation, count: count("simulation") },
          { id: "access", label: KINDS.access, count: count("access") },
        ]}
        tab={tab}
        onTab={(id) => setTab(id as typeof tab)}
        note={
          mrn
            ? `Everything recorded about ${mrn}`
            : `Newest ${LATEST_ROWS} records of each kind, ${MAX_EVENTS} events at most. Search an MRN for one patient.`
        }
        detailLabel="Event"
      >
        {failure && !allFailed && (
          <div className="p-2">
            <InlineError message={failure} onRetry={() => void load()} />
          </div>
        )}
        <DataTable
          id="audit-log"
          label="Audit log"
          columns={COLUMNS}
          rows={shown}
          rowKey={(e) => e.key}
          loading={!read}
          error={allFailed ? failure : null}
          onRetry={() => void load()}
          csvName="audit-log"
          scrollClassName="max-h-none"
          toolbar={
            <Input
              type="search"
              placeholder="Find MRN, event, person or facility"
              aria-label="Filter the audit log by MRN, event, person, kind, facility or time"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 w-full text-xs sm:w-72"
            />
          }
          empty={
            <EmptyState
              className="border-0"
              description={q ? "No event matches the search." : "Nothing has been recorded yet."}
            />
          }
        />
      </WorkQueue>
    </>
  );
}
