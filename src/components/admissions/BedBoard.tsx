import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { PAGE_LIST, WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { codeStatus } from "@/lib/code-status";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { useBedBoard, type BedPatient, type BedRow } from "./useBedBoard";

type Use = "occupied" | "available" | "turnover";
interface Row {
  bed: BedRow;
  /** Null: the bed has no status. */
  use: Use | null;
  patient: BedPatient | null;
  /** When the patient came, or when the bed got its present status. */
  since: string | null;
}

const bedName = (b: BedRow) => `${b.room_number}-${b.bed_letter}`;
const bedUse = (status: string | null): Use | null =>
  !status
    ? null
    : /^available/i.test(status)
      ? "available"
      : /^occupied/i.test(status)
        ? "occupied"
        : "turnover";
/** "Making Bed" as "Making bed"; a bed in "Discharged" is waiting to be cleaned. */
const statusText = (status: string | null) =>
  !status
    ? "Not recorded"
    : /^discharged/i.test(status)
      ? "To be cleaned"
      : status
          .replace(/\B[A-Z]/g, (c) => c.toLowerCase())
          .replace(/ [A-Z]/g, (c) => c.toLowerCase());

/** Every bed of the facility: who is in it, or how far it is from being usable. */
export function BedBoard({
  facility,
  onOpenChart,
  onAdmit,
}: {
  facility: string;
  onOpenChart: (mrn: string) => void;
  /** Starts an admission to this bed. Leave out where nobody is admitted from. */
  onAdmit?: (bed: string) => void;
}) {
  const { data, error, reload } = useBedBoard(facility);
  const [tab, setTab] = useState<"all" | Use>("all");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const rows = useMemo(
    () =>
      (data?.beds ?? []).map((bed): Row => {
        const patient = data?.patients?.get(bed.current_patient_mrn ?? "") ?? null;
        const use = bedUse(bed.status);
        return {
          bed,
          use,
          patient,
          since: (use === "occupied" && patient?.admission_time) || bed.status_updated_at,
        };
      }),
    [data],
  );
  const count = (use: Use) => (data ? rows.filter((r) => r.use === use).length : null);
  const shown = tab === "all" ? rows : rows.filter((r) => r.use === tab);
  const precautions = data?.precautions;

  const time = (
    id: string,
    header: string,
    at: (r: Row) => string | null | undefined,
  ): DataTableColumn<Row> => ({
    id,
    header,
    value: at,
    text: (r) => formatDateTime(at(r), { empty: "" }),
    cell: (r) => (at(r) ? formatCellTime(at(r), now) : ""),
    className: "whitespace-nowrap",
  });
  const columns: DataTableColumn<Row>[] = [
    {
      id: "bed",
      header: "Bed",
      value: (r) => bedName(r.bed),
      hideable: false,
      className: "whitespace-nowrap font-semibold text-ink",
    },
    {
      id: "status",
      header: "Status",
      value: (r) => statusText(r.bed.status),
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "patient",
      header: "Patient",
      value: (r) =>
        r.patient ? listName(r.patient) : r.bed.current_patient_mrn ? "Name not read" : null,
      cell: (r) =>
        r.patient ? listName(r.patient) : r.bed.current_patient_mrn ? "Name not read" : "",
      hideable: false,
      className: "whitespace-nowrap font-semibold text-ink",
    },
    {
      id: "agesex",
      header: "Age, sex",
      value: (r) => r.patient && bannerAgeSex(r.patient.age, r.patient.gender),
      cell: (r) => r.patient && bannerAgeSex(r.patient.age, r.patient.gender),
      className: "whitespace-nowrap",
    },
    {
      id: "mrn",
      header: "MRN",
      value: (r) => r.bed.current_patient_mrn,
      cell: (r) => r.bed.current_patient_mrn,
      className: "whitespace-nowrap",
    },
    {
      id: "service",
      header: "Service",
      value: (r) => r.patient && (r.patient.assigned_department ?? "Not recorded"),
      cell: (r) => r.patient && (r.patient.assigned_department ?? "Not recorded"),
      className: "whitespace-nowrap",
    },
    {
      id: "isolation",
      header: "Isolation",
      value: (r) => (r.patient ? (precautions ? precautions[r.patient.mrn] : "Not known") : null),
      cell: (r) =>
        r.patient &&
        (!precautions ? (
          "Not known"
        ) : (
          <span className="font-semibold text-warning">{precautions[r.patient.mrn]}</span>
        )),
      className: "whitespace-nowrap",
    },
    {
      id: "code",
      header: "Code status",
      value: (r) => r.patient && codeStatus(r.patient.code_status).text,
      cell: (r) => {
        if (!r.patient) return null;
        const c = codeStatus(r.patient.code_status);
        return c.alert ? <strong className="text-critical">{c.text}</strong> : c.text;
      },
      className: "whitespace-nowrap",
    },
    time("since", "Since", (r) => r.since),
    {
      id: "for",
      header: "For",
      align: "right",
      value: (r) => (r.since ? now - Date.parse(r.since) : null),
      text: (r) => (r.since ? formatElapsed(r.since, now) : ""),
      cell: (r) => (r.since ? formatElapsed(r.since, now) : ""),
      className: "whitespace-nowrap",
    },
    time("planned", "Planned discharge", (r) => r.patient?.target_discharge_at),
    {
      id: "action",
      header: "Action",
      cell: (r) =>
        r.bed.current_patient_mrn ? (
          <Button
            size="sm"
            variant="link"
            className="h-6 px-0"
            aria-label={`Open the chart of the patient in ${bedName(r.bed)}`}
            onClick={() => onOpenChart(r.bed.current_patient_mrn!)}
          >
            Open chart
          </Button>
        ) : r.use === "available" && onAdmit ? (
          <Button
            size="sm"
            variant="link"
            className="h-6 px-0"
            aria-label={`Admit a patient to ${bedName(r.bed)}`}
            onClick={() => onAdmit(bedName(r.bed))}
          >
            Admit here
          </Button>
        ) : null,
      className: "whitespace-nowrap",
    },
  ];

  return (
    <WorkQueue
      label="Beds"
      tabs={[
        { id: "all", label: "All beds", count: data ? rows.length : null },
        { id: "occupied", label: "Occupied", count: count("occupied") },
        { id: "available", label: "Available", count: count("available") },
        { id: "turnover", label: "Being cleaned", count: count("turnover") },
      ]}
      tab={tab}
      onTab={(id) => setTab(id as typeof tab)}
      note={
        data?.patients?.size && precautions === null
          ? "Isolation is not known: there is no published list of isolation diagnoses, or it could not be read"
          : null
      }
      detailLabel="Bed"
    >
      <DataTable
        id="beds"
        label="Beds"
        columns={columns}
        rows={shown}
        rowKey={(r) => r.bed.id}
        loading={!data}
        error={error}
        onRetry={() => void reload()}
        filter="Find bed, patient, MRN or service"
        csvName="beds"
        onRowActivate={(r) => {
          if (r.bed.current_patient_mrn) onOpenChart(r.bed.current_patient_mrn);
          else if (r.use === "available") onAdmit?.(bedName(r.bed));
        }}
        severity={(r) => (r.patient && precautions?.[r.patient.mrn] ? "warning" : "none")}
        scrollClassName={PAGE_LIST}
        empty={
          <EmptyState
            className="border-0"
            title={
              tab === "available"
                ? "No free bed"
                : tab === "turnover"
                  ? "No bed is being cleaned"
                  : tab === "occupied"
                    ? "No bed is occupied"
                    : "No beds"
            }
            description={
              tab === "all"
                ? `No beds are set up at ${facility}.`
                : `${rows.length} beds at ${facility}.`
            }
          />
        }
      />
    </WorkQueue>
  );
}
