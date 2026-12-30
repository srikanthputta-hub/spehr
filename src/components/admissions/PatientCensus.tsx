import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { PAGE_LIST, WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { matchesCensus } from "@/lib/census-search";
import { codeStatus } from "@/lib/code-status";
import { formatCellTime, formatDate, formatDateTime, formatElapsed } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";

type CensusPatient = Pick<
  Database["public"]["Tables"]["patients"]["Row"],
  | "mrn"
  | "first_name"
  | "last_name"
  | "age"
  | "gender"
  | "dob"
  | "address"
  | "admission_time"
  | "discharge_time"
  | "room"
  | "chief_complaint"
  | "diagnosis"
  | "assigned_department"
  | "code_status"
  | "insurance_provider"
>;
type Tab = "admitted" | "discharged";
type Column = DataTableColumn<CensusPatient>;

const COLUMNS =
  "mrn, first_name, last_name, age, gender, dob, address, admission_time, discharge_time, room, chief_complaint, diagnosis, assigned_department, code_status, insurance_provider";
/** The most patients each list reads. */
const LIMIT = 150;

async function readPatients(facility: string, tab: Tab) {
  return fetchWithTimeout<{ data: CensusPatient[] | null; error: { message: string } | null }>(
    async () => {
      const all = supabase.from("patients").select(COLUMNS).eq("facility_name", facility);
      const { data, error } = await (
        tab === "discharged"
          ? all.eq("status", "Discharged").order("discharge_time", { ascending: false })
          : all
              .or("status.neq.Discharged,status.is.null")
              .order("admission_time", { ascending: false })
      ).limit(LIMIT);
      return { data, error };
    },
    { data: null, error: DATABASE_TIMEOUT },
  );
}

function censusColumns(tab: Tab, facility: string, now: number): Column[] {
  const discharged = tab === "discharged";
  const time = (id: string, header: string, at: (p: CensusPatient) => string | null): Column => ({
    id,
    header,
    value: at,
    text: (p) => formatDateTime(at(p)),
    cell: (p) => formatCellTime(at(p), now),
    className: "whitespace-nowrap",
  });
  const bed: Column = {
    id: "bed",
    header: discharged ? "Last bed" : "Bed",
    value: (p) => p.room,
    className: "whitespace-nowrap font-semibold text-ink",
  };
  const end = (p: CensusPatient) => (discharged ? p.discharge_time : now);
  return [
    ...(discharged ? [time("discharged", "Discharged", (p) => p.discharge_time)] : [bed]),
    {
      id: "patient",
      header: "Patient",
      value: (p) => listName(p, p.mrn),
      cell: (p) => (
        <Link
          to="/patient/$mrn"
          params={{ mrn: p.mrn }}
          className="font-semibold text-ink hover:underline"
        >
          {listName(p, p.mrn)}
        </Link>
      ),
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "agesex",
      header: "Age, sex",
      value: (p) => bannerAgeSex(p.age, p.gender),
      className: "whitespace-nowrap",
    },
    {
      id: "mrn",
      header: "MRN",
      value: (p) => p.mrn,
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "dob",
      header: "Born",
      value: (p) => p.dob,
      text: (p) => formatDate(p.dob),
      cell: (p) => formatDate(p.dob),
      className: "whitespace-nowrap",
    },
    {
      id: "diagnosis",
      header: "Diagnosis",
      value: (p) => p.diagnosis ?? p.chief_complaint ?? "Not recorded",
      cell: (p) => (
        <span title={p.chief_complaint ?? undefined}>
          {p.diagnosis ?? p.chief_complaint ?? "Not recorded"}
        </span>
      ),
      className: "whitespace-nowrap",
    },
    {
      id: "service",
      header: "Service",
      value: (p) => p.assigned_department ?? "Not recorded",
      className: "whitespace-nowrap",
    },
    ...(discharged
      ? []
      : [
          {
            id: "code",
            header: "Code status",
            value: (p: CensusPatient) => codeStatus(p.code_status).text,
            cell: (p: CensusPatient) => {
              const c = codeStatus(p.code_status);
              return c.alert ? <strong className="text-critical">{c.text}</strong> : c.text;
            },
            className: "whitespace-nowrap",
          },
        ]),
    time("admitted", "Admitted", (p) => p.admission_time),
    {
      id: "stay",
      header: "Stay",
      align: "right",
      value: (p) =>
        p.admission_time && end(p)
          ? new Date(end(p)!).getTime() - new Date(p.admission_time).getTime()
          : null,
      text: (p) => (end(p) ? formatElapsed(p.admission_time, end(p)) : "—"),
      cell: (p) => (end(p) ? formatElapsed(p.admission_time, end(p)) : "—"),
      className: "whitespace-nowrap",
    },
    {
      id: "attending",
      header: "Attending",
      value: (p) => attendingFor(facility, p.mrn, p.assigned_department).name,
      className: "whitespace-nowrap",
    },
    {
      id: "payer",
      header: "Payer",
      value: (p) => p.insurance_provider || "Not recorded",
      className: "whitespace-nowrap",
    },
    ...(discharged ? [bed] : []),
    {
      id: "address",
      header: "Address",
      value: (p) => p.address,
      className: "whitespace-nowrap",
    },
  ];
}

const byBed = (a: CensusPatient, b: CensusPatient) =>
  (a.room || "\uffff").localeCompare(b.room || "\uffff", undefined, { numeric: true });

/** Everyone in the house in bed order, and the latest discharges. */
export function PatientCensus({ facility }: { facility: string }) {
  const [tab, setTab] = useState<Tab>("admitted");
  const [read, setRead] = useState<Record<Tab, CensusPatient[]> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const loadedRef = useRef("");
  const navigate = useNavigate();

  useEffect(() => {
    let current = true;
    if (loadedRef.current !== facility) setRead(null);
    const load = async () => {
      const [a, d] = await Promise.all([
        readPatients(facility, "admitted"),
        readPatients(facility, "discharged"),
      ]);
      if (!current) return;
      const failed = a.error ?? d.error;
      // A failed read keeps the patients that are on the screen, under the message.
      setError(failed ? `The census could not be read: ${failed.message}` : null);
      setNow(Date.now());
      if (failed) return;
      loadedRef.current = facility;
      setRead({ admitted: (a.data ?? []).sort(byBed), discharged: d.data ?? [] });
    };
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ch = supabase
      .channel(`reception-roster-${facility}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "patients", filter: `facility_name=eq.${facility}` },
        () => {
          clearTimeout(timer);
          timer = setTimeout(() => void load(), 300);
        },
      )
      .subscribe();
    return () => {
      current = false;
      clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [facility, attempt]);

  const all = read?.[tab];
  const rows = useMemo(
    () =>
      (all ?? []).filter((p) =>
        matchesCensus(
          [
            p.mrn,
            p.first_name,
            p.last_name,
            p.room,
            p.address,
            formatDate(p.dob),
            p.dob,
            p.chief_complaint,
            p.diagnosis,
            p.assigned_department,
          ],
          query,
        ),
      ),
    [all, query],
  );
  const capped = (t: Tab) => (read?.[t].length ?? 0) >= LIMIT;

  return (
    <WorkQueue
      label="Patient census"
      tabs={[
        { id: "admitted", label: "Admitted", count: read ? read.admitted.length : null },
        { id: "discharged", label: "Discharged", count: read ? read.discharged.length : null },
      ]}
      tab={tab}
      onTab={(id) => setTab(id as Tab)}
      note={
        capped(tab) &&
        `Only the latest ${LIMIT} ${tab === "admitted" ? "admissions" : "discharges"} are listed; there may be more`
      }
      detailLabel="Patient"
    >
      <DataTable
        key={tab}
        id={`census-${tab}`}
        label="Patient census"
        columns={censusColumns(tab, facility, now)}
        rows={rows}
        rowKey={(p) => p.mrn}
        loading={!read}
        error={error}
        onRetry={() => setAttempt((n) => n + 1)}
        csvName={`patient-census-${tab}`}
        onRowActivate={(p) => void navigate({ to: "/patient/$mrn", params: { mrn: p.mrn } })}
        scrollClassName={PAGE_LIST}
        toolbar={
          <>
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find name, MRN, bed or diagnosis"
              aria-label="Search the census by name, MRN, room, diagnosis, complaint or address"
              className="h-7 w-full text-xs sm:w-72"
            />
            <Button
              size="sm"
              variant="ghost"
              className="px-2"
              onClick={() => setAttempt((n) => n + 1)}
              title="Read the census again"
              aria-label="Refresh the census"
            >
              <RefreshCw aria-hidden />
            </Button>
          </>
        }
        empty={
          <EmptyState
            className="border-0"
            description={
              all?.length
                ? `No patient matches “${query.trim()}”.`
                : tab === "admitted"
                  ? "No one is admitted. A new admission appears here by itself."
                  : "No one has been discharged."
            }
          />
        }
      />
    </WorkQueue>
  );
}
