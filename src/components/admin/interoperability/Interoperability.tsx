import { useEffect, useState } from "react";
import { FacilitySelect } from "@/components/admin/admin-ui";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { WorkQueue } from "@/components/common/WorkQueue";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { BundlePane } from "./BundlePane";
import type { Encounter } from "./encounter-bundle";
import { useSendOutcomes, type SendOutcome } from "./send-outcomes";

const LIMIT = 50;
const SENT_LABEL: Record<SendOutcome, string> = { ok: "Sent", err: "Failed" };
const NOT_SENT = "Not sent from here";

type Tab = "all" | SendOutcome | "none";

const admissionStatus = (e: Encounter) =>
  /^discharged$/i.test(e.status ?? "") || e.discharge_time
    ? "Discharged"
    : (e.status ?? (e.admission_time ? "Admitted" : "Not recorded"));

const columns = (sent: Record<string, SendOutcome>): DataTableColumn<Encounter>[] => [
  {
    id: "patient",
    header: "Patient",
    value: (e) => e.name,
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "mrn", header: "MRN", value: (e) => e.mrn, className: "whitespace-nowrap" },
  {
    id: "admitted",
    header: "Admitted",
    value: (e) => e.admission_time,
    text: (e) => formatDateTime(e.admission_time),
    cell: (e) => formatCellTime(e.admission_time),
    className: "whitespace-nowrap",
  },
  { id: "status", header: "Status", value: admissionStatus, className: "whitespace-nowrap" },
  { id: "complaint", header: "Reason", value: (e) => e.chief_complaint, className: "min-w-40" },
  { id: "facility", header: "Facility", value: (e) => e.facility_name },
  {
    id: "sent",
    header: "FHIR server",
    value: (e) => (sent[e.mrn] ? SENT_LABEL[sent[e.mrn]] : NOT_SENT),
    cell: (e) =>
      sent[e.mrn] === "err" ? (
        <StatusBadge status="critical" label={SENT_LABEL.err} />
      ) : sent[e.mrn] ? (
        SENT_LABEL.ok
      ) : (
        <span className="text-ink-3">{NOT_SENT}</span>
      ),
    className: "whitespace-nowrap",
  },
];

/** Admissions as FHIR records: whether each was sent to the FHIR server, and beside the list what is sent. */
export function Interoperability() {
  const [facility, setFacility] = useState("all");
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<Encounter[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [selected, setSelected] = useState<Encounter | null>(null);
  const outcomes = useSendOutcomes();

  useEffect(() => {
    let current = true;
    setRows(null);
    setError(null);
    void fetchWithTimeout<{ data: Encounter[] | null; error: { message: string } | null }>(
      async () => {
        const q = supabase
          .from("patients")
          .select(
            "mrn, name, facility_name, admission_time, discharge_time, status, chief_complaint",
          )
          .order("admission_time", { ascending: false })
          .limit(LIMIT);
        return await (facility === "all" ? q : q.eq("facility_name", facility));
      },
      { data: null, error: DATABASE_TIMEOUT },
    ).then(({ data, error }) => {
      if (!current) return;
      if (error) setError(`Could not load the admissions: ${error.message}`);
      else setRows((data ?? []).filter((e) => e.mrn));
    });
    return () => {
      current = false;
    };
  }, [facility, attempt]);

  const sent = outcomes ?? {};
  const inTab = (e: Encounter, t: Tab) =>
    t === "all" || (t === "none" ? !sent[e.mrn] : sent[e.mrn] === t);
  const count = (t: Tab) => (rows && outcomes ? rows.filter((e) => inTab(e, t)).length : null);

  return (
    <>
      <BoardHeader
        title="FHIR Interoperability"
        subtitle="What is sent to the outside FHIR server"
        actions={
          <FacilitySelect
            all
            value={facility}
            onChange={(f) => {
              setFacility(f);
              setSelected(null);
            }}
          />
        }
      />
      <WorkQueue
        label="Admissions"
        tabs={[
          { id: "all", label: "All", count: count("all") },
          { id: "ok", label: "Sent", count: count("ok") },
          { id: "err", label: "Failed", count: count("err") },
          { id: "none", label: NOT_SENT, count: count("none") },
        ]}
        tab={tab}
        onTab={(id) => setTab(id as Tab)}
        note={
          rows?.length === LIMIT
            ? `Latest ${LIMIT} admissions. Sending is recorded in this browser only.`
            : "Sending is recorded in this browser only."
        }
        detailLabel={selected ? `FHIR record of ${selected.name ?? selected.mrn}` : "FHIR record"}
        onCloseDetail={() => setSelected(null)}
        detail={selected && <BundlePane key={selected.mrn} encounter={selected} />}
      >
        <DataTable
          id="fhir-encounters"
          label="Admissions as FHIR records"
          columns={columns(sent)}
          rows={(rows ?? []).filter((e) => inTab(e, tab))}
          rowKey={(e) => e.mrn}
          loading={!rows}
          error={error}
          onRetry={() => setAttempt((n) => n + 1)}
          onRowActivate={setSelected}
          selectedKey={selected?.mrn}
          filter="Find patient, MRN or reason"
          csvName="fhir-admissions"
          scrollClassName="max-h-none"
          empty={<EmptyState className="border-0" description="No admissions in this list." />}
        />
      </WorkQueue>
    </>
  );
}
