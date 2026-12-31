import type { ReactNode } from "react";
import type { PrintPatient } from "@/components/print/PrintDocument";
import { PrintTable } from "@/components/print/PrintDocument";
import { formatDateTime } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";

export const CHART_DOCUMENTS = {
  mar: "Medication Administration Record",
  results: "Results Report",
} as const;
export type ChartDocument = keyof typeof CHART_DOCUMENTS;

export interface MarOrder {
  id: string;
  medication_name: string | null;
  drug_name: string | null;
  medication: string | null;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  status: string | null;
  administered_at: string | null;
  administered_by: string | null;
  verified_by: string | null;
  created_at: string;
  stopped_at?: string | null;
}
export interface LabOrder {
  id: string;
  test_type: string;
  loinc_code: string | null;
  loinc_display: string | null;
  status: string | null;
  result_value: string | null;
  requested_by: string;
  resulted_at: string | null;
  created_at: string;
}
export interface ImagingStudy {
  id: string;
  exam_type: string;
  modality: string | null;
  status: string;
  impression: string | null;
  report_text: string | null;
  resulted_at: string | null;
  ordered_at: string;
}

const is = (status: string | null, ...any: string[]) => any.includes((status ?? "").toLowerCase());
const drugOf = (m: MarOrder) => m.medication_name ?? m.drug_name ?? m.medication ?? "—";
const byTime = <T,>(rows: T[], at: (r: T) => string | null) =>
  [...rows].sort((a, b) => (at(a) ?? "").localeCompare(at(b) ?? ""));

/** Dates and codes stay on one line. */
const OneLine = ({ children }: { children: ReactNode }) => (
  <span className="whitespace-nowrap">{children}</span>
);

export function MarPrint({ orders }: { orders: MarOrder[] }) {
  const given = byTime(
    orders.filter((m) => is(m.status, "administered")),
    (m) => m.administered_at,
  );
  const rest = byTime(
    orders.filter((m) => !is(m.status, "administered")),
    (m) => m.created_at,
  );
  return (
    <>
      <PrintTable
        caption="Doses given"
        head={["Given at", "Medication", "Dose", "Route", "Frequency", "Given by"]}
        empty="No dose has been recorded as given."
        rows={given.map((m) => ({
          key: m.id,
          cells: [
            <OneLine key="at">
              {formatDateTime(m.administered_at, { empty: "Time not recorded" })}
            </OneLine>,
            <strong key="drug">{drugOf(m)}</strong>,
            <OneLine key="dose">{m.dose ?? "—"}</OneLine>,
            m.route ?? "—",
            m.stopped_at
              ? `${m.frequency ?? "—"}, stopped ${formatDateTime(m.stopped_at)}`
              : (m.frequency ?? "—"),
            m.administered_by ?? "Not recorded",
          ],
        }))}
      />
      <PrintTable
        caption="Orders not given"
        head={["Ordered at", "Medication", "Dose", "Route", "Frequency", "Status"]}
        empty="No other medication order is on the chart."
        rows={rest.map((m) => ({
          key: m.id,
          cells: [
            <OneLine key="at">{formatDateTime(m.created_at)}</OneLine>,
            <strong key="drug">{drugOf(m)}</strong>,
            <OneLine key="dose">{m.dose ?? "—"}</OneLine>,
            m.route ?? "—",
            m.frequency ?? "—",
            <span key="status" className="block first-letter:uppercase">
              {(m.status ?? "Unknown").replace(/_/g, " ").toLowerCase()}
            </span>,
          ],
        }))}
      />
    </>
  );
}

export function ResultsPrint({
  labs,
  imaging,
  patient,
}: {
  labs: LabOrder[];
  imaging: ImagingStudy[];
  patient: PrintPatient;
}) {
  // The same rule as the chart: only released results that carry a value.
  const released = labs.filter(
    (l) => is(l.status, "reported", "resulted", "completed") && l.result_value,
  );
  const read = imaging.filter((r) => is(r.status, "reported", "resulted", "completed", "final"));
  const waiting = labs.length - released.length + (imaging.length - read.length);
  return (
    <>
      <PrintTable
        caption="Laboratory"
        head={["Resulted at", "Test", "LOINC", "Result", "Ordered by"]}
        empty="No laboratory result has been released."
        rows={byTime(released, (l) => l.resulted_at ?? l.created_at).map((l) => ({
          key: l.id,
          cells: [
            <OneLine key="at">{formatDateTime(l.resulted_at ?? l.created_at)}</OneLine>,
            <strong key="test">{l.test_type}</strong>,
            <OneLine key="loinc">{labLoincFor(l)?.code ?? "Not coded"}</OneLine>,
            resultForSex(l.test_type, l.result_value, patient.gender),
            l.requested_by,
          ],
        }))}
      />
      <PrintTable
        caption="Imaging"
        head={["Reported at", "Study", "Report"]}
        empty="No imaging report has been released."
        rows={byTime(read, (r) => r.resulted_at ?? r.ordered_at).map((r) => ({
          key: r.id,
          cells: [
            <OneLine key="at">{formatDateTime(r.resulted_at ?? r.ordered_at)}</OneLine>,
            <strong key="exam">{r.exam_type}</strong>,
            <div key="report" className="whitespace-pre-wrap">
              {r.impression && <p>Impression: {r.impression}</p>}
              {r.report_text && r.report_text !== r.impression && <p>{r.report_text}</p>}
              {!r.impression && !r.report_text && "No report text on file."}
            </div>,
          ],
        }))}
      />
      {waiting > 0 && (
        <p className="text-sm">
          {waiting} {waiting === 1 ? "order is" : "orders are"} still waiting for a result and not
          shown.
        </p>
      )}
    </>
  );
}
