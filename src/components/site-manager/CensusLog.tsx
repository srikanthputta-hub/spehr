import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { PAGE_LIST } from "@/components/common/WorkQueue";
import { PrintMenu } from "@/components/print/PrintMenu";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { formatLengthOfStay } from "@/lib/invoices";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { DischargeSummaryDialog } from "./DischargeSummaryDialog";
import type { CensusPatient } from "./useDischargeChart";

/** The most admissions the log reads. */
export const LOG_LIMIT = 150;
const COLUMNS =
  "id, mrn, first_name, last_name, name, chief_complaint, status, admission_time, discharge_time, discharge_summary, dob, allergies, environmental_allergies, age, gender, icd10_codes, snomed_codes, diagnosis, past_medical_history, past_surgical_history, primary_care_physician";

const nameOf = (p: CensusPatient) =>
  p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "Name not recorded";
/** Without a discharge time: still here, or discharged at a time nobody wrote down. */
const discharged = (p: CensusPatient, text: (at: string) => string) =>
  p.discharge_time
    ? text(p.discharge_time)
    : p.status === "Admitted"
      ? "Still admitted"
      : "Not recorded";

const logColumns = (open: (p: CensusPatient) => void): DataTableColumn<CensusPatient>[] => [
  {
    id: "name",
    header: "Patient",
    value: (p) => listName(p, nameOf(p)),
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "mrn", header: "MRN", value: (p) => p.mrn, className: "whitespace-nowrap" },
  {
    id: "age",
    header: "Age, sex",
    value: (p) => bannerAgeSex(p.age, p.gender),
    className: "whitespace-nowrap",
  },
  {
    id: "complaint",
    header: "Chief complaint",
    value: (p) => presentingComplaint(p.chief_complaint) || "Not recorded",
    className: "whitespace-nowrap",
  },
  {
    id: "admitted",
    header: "Admitted",
    value: (p) => p.admission_time,
    text: (p) => formatDateTime(p.admission_time),
    cell: (p) => formatCellTime(p.admission_time),
    className: "whitespace-nowrap",
  },
  {
    id: "discharged",
    header: "Discharged",
    value: (p) => p.discharge_time,
    text: (p) => discharged(p, formatDateTime),
    cell: (p) => discharged(p, formatCellTime),
    className: "whitespace-nowrap",
  },
  {
    id: "stay",
    header: "Length of stay",
    // Of a patient who is still here: until now.
    value: (p) =>
      p.discharge_time || p.status === "Admitted"
        ? formatLengthOfStay(p.admission_time, p.discharge_time)
        : "Not recorded",
    className: "whitespace-nowrap",
  },
  {
    id: "documents",
    header: "Documents",
    cell: (p) => (
      <span className="flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-teal"
          aria-label={`Open the summary for ${nameOf(p)}`}
          onClick={() => open(p)}
        >
          {p.discharge_time ? "Discharge summary" : "Draft summary"}
        </Button>
        {p.mrn && <PrintMenu mrn={p.mrn} name={nameOf(p)} />}
      </span>
    ),
  },
];

/** The latest admissions of a facility with their discharges and documents. */
export function CensusLog({ facility }: { facility: string }) {
  const [read, setRead] = useState<{ facility: string; rows: CensusPatient[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<CensusPatient | null>(null);
  const columns = useMemo(() => logColumns(setSelected), []);
  const facilityRef = useRef(facility);

  const load = useCallback(async () => {
    facilityRef.current = facility;
    const { data, error: failed } = await fetchWithTimeout<{
      data: CensusPatient[] | null;
      error: { message: string } | null;
    }>(
      async () => {
        const res = await supabase
          .from("patients")
          .select(COLUMNS)
          .eq("facility_name", facility)
          .order("admission_time", { ascending: false })
          .limit(LOG_LIMIT);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    if (facilityRef.current !== facility) return;
    setError(failed ? `The census log could not be read: ${failed.message}` : null);
    if (data) setRead({ facility, rows: data });
  }, [facility]);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ch = supabase
      .channel(`patient-flow-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "patients",
          filter: `facility_name=eq.${facility}`,
        },
        () => {
          clearTimeout(timer);
          timer = setTimeout(() => void load(), 300);
        },
      )
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [facility, load]);

  const rows = read?.facility === facility ? read.rows : null;
  return (
    <>
      <DataTable
        id="patient-flow"
        label="Census log"
        columns={columns}
        rows={rows ?? []}
        rowKey={(p) => p.id}
        loading={!rows && !error}
        error={error}
        onRetry={() => void load()}
        filter="Find name, MRN or complaint"
        csvName="census-log"
        scrollClassName={PAGE_LIST}
        empty={
          <EmptyState
            className="border-0"
            description={`No patient is on record at ${facility}.`}
          />
        }
      />
      {rows && rows.length >= LOG_LIMIT && (
        <p className="px-3 py-1 text-xs text-ink-2">
          The latest {LOG_LIMIT} admissions; older ones are not listed.
        </p>
      )}
      {selected && (
        <DischargeSummaryDialog
          patient={selected}
          name={nameOf(selected)}
          facility={facility}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}
