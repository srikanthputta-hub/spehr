import type { ReactNode } from "react";
import { medName, medState, orderStatusText } from "@/components/chart/logic/mar";
import { parseResult, RESULT_FLAG_TEXT } from "@/components/chart/logic/results";
import type { GivenDoseRow, MedOrderRow } from "@/components/chart/types";
import type { PrintPatient } from "@/components/print/PrintDocument";
import { PrintTable } from "@/components/print/PrintDocument";
import { formatDateTime } from "@/lib/format";
import { resultForSex } from "@/lib/sex-specific-labs";

export const CHART_DOCUMENTS = {
  mar: "Medication administration record",
  results: "Results report",
} as const;
export type ChartDocument = keyof typeof CHART_DOCUMENTS;

export type MarOrder = Pick<
  MedOrderRow,
  | "id"
  | "medication_name"
  | "drug_name"
  | "medication"
  | "dose"
  | "route"
  | "frequency"
  | "status"
  | "administered_at"
  | "administered_by"
  | "verified_by"
  | "created_at"
  | "stopped_at"
  | "stopped_by"
>;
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
const NOT_RECORDED = "Not recorded";
const byTime = <T,>(rows: T[], at: (r: T) => string | null) =>
  [...rows].sort((a, b) => (at(a) ?? "").localeCompare(at(b) ?? ""));
const drugCells = (m: MarOrder): ReactNode[] => [
  <strong key="drug">{medName(m)}</strong>,
  m.dose ?? NOT_RECORDED,
  m.route ?? NOT_RECORDED,
  m.frequency ?? NOT_RECORDED,
];

/** `repeats` are the doses after the first, which is recorded on the order itself. */
export function MarPrint({ orders, repeats }: { orders: MarOrder[]; repeats: GivenDoseRow[] }) {
  const home = orders.filter((m) => medState(m.status) === "home");
  const given = orders.filter((m) => medState(m.status) === "active");
  const rest = orders.filter((m) => !home.includes(m) && !given.includes(m));
  const doses = given.flatMap((m) => [
    { key: m.id, m, at: m.administered_at, by: m.administered_by },
    ...repeats
      .filter((r) => r.medication_order_id === m.id)
      .map((r) => ({ key: r.id, m, at: r.given_at, by: r.given_by })),
  ]);
  return (
    <>
      <PrintTable
        caption="Doses given"
        head={["Given at", "Medication", "Dose", "Route", "Frequency", "Given by"]}
        empty="No dose has been recorded as given."
        rows={byTime(doses, (d) => d.at).map((d) => ({
          key: d.key,
          cells: [
            formatDateTime(d.at, { empty: "Time not recorded" }),
            ...drugCells(d.m),
            d.by ?? NOT_RECORDED,
          ],
        }))}
      />
      <PrintTable
        caption="Orders"
        head={["Ordered at", "Medication", "Dose", "Route", "Frequency", "Status", "Verified by"]}
        empty="None."
        rows={byTime(given, (m) => m.created_at).map((m) => ({
          key: m.id,
          cells: [
            formatDateTime(m.created_at),
            ...drugCells(m),
            orderStatusText(m),
            m.verified_by ?? NOT_RECORDED,
          ],
        }))}
      />
      <PrintTable
        caption="Orders not given"
        head={["Ordered at", "Medication", "Dose", "Route", "Frequency", "Status"]}
        empty="No other medication order is on the chart."
        rows={byTime(rest, (m) => m.created_at).map((m) => ({
          key: m.id,
          cells: [formatDateTime(m.created_at), ...drugCells(m), orderStatusText(m)],
        }))}
      />
      {home.length > 0 && (
        <PrintTable
          caption="Home medications, not ordered in hospital"
          head={["Medication", "Dose", "Route", "Frequency"]}
          empty=""
          rows={home.map((m) => ({ key: m.id, cells: drugCells(m) }))}
        />
      )}
    </>
  );
}

/** Value, flag and reference range of a result. A report that holds more than its own value is printed as written. */
function resultCells(l: LabOrder, sex: string | null | undefined): ReactNode[] {
  const text = resultForSex(l.test_type, l.result_value, sex)?.trim() ?? "";
  const [first, ...rest] = text.split("\n");
  const r = parseResult(l.test_type, l.result_value, sex);
  if (r.value === null || !first.toLowerCase().startsWith(l.test_type.trim().toLowerCase()))
    return [
      <span key="text" className="whitespace-pre-wrap">
        {text}
      </span>,
      "",
      "",
    ];
  return [
    <span key="value" className="whitespace-pre-wrap">
      {r.text} {r.unit}
      {rest.length > 0 && `\n${rest.join("\n")}`}
    </span>,
    <strong key="flag">{r.flag ? RESULT_FLAG_TEXT[r.flag] : ""}</strong>,
    r.ref ? `${r.ref} ${r.unit}` : "Not given",
  ];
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
        head={["Resulted at", "Test", "Result", "Flag", "Reference", "Ordered by"]}
        empty="No laboratory result has been released."
        rows={byTime(released, (l) => l.resulted_at ?? l.created_at).map((l) => ({
          key: l.id,
          cells: [
            formatDateTime(l.resulted_at ?? l.created_at),
            <strong key="test">{l.test_type}</strong>,
            ...resultCells(l, patient.gender),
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
            formatDateTime(r.resulted_at ?? r.ordered_at),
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
        <p className="text-xs">
          {waiting} {waiting === 1 ? "order is" : "orders are"} still waiting for a result and not
          shown.
        </p>
      )}
    </>
  );
}
