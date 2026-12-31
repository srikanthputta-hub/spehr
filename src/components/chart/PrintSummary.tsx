import type { ReactNode } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { screeningRows } from "@/lib/care-gaps";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { codeStatus } from "@/lib/code-status";
import { formatDate, formatDateTime } from "@/lib/format";
import { attendingFor } from "@/lib/medical-staff";
import { FLAG_TEXT, VITAL_INFO, vitalFlag, vitalValue } from "@/lib/vitals";
import { useChart, useChartVitals, type Loaded } from "@/components/chart/chart-context";
import {
  alertFor,
  alertReason,
  givenTimes,
  marSections,
  medName,
  medState,
  orderStatusText,
} from "@/components/chart/logic/mar";
import { buildAnalytes, groupByPanel, RESULT_FLAG_TEXT } from "@/components/chart/logic/results";
import { signatureOf } from "@/components/chart/logic/notes";
import { sentence } from "@/components/chart/patient-fields";
import { readDraft } from "@/components/chart/discharge-draft";
import { FLOWSHEET_VITALS } from "@/components/chart/logic/trend";
import type { MedOrderRow } from "@/components/chart/types";

const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-4">
    <h2 className="mb-1 break-after-avoid border-b border-slate-400 pb-0.5 text-[13px] font-bold">
      {title}
    </h2>
    {children}
  </section>
);

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full min-w-[600px] border-collapse text-left text-[12px] print:min-w-0 print:text-[11px]">
        <thead>
          <tr>
            {head.map((h) => (
              <th
                key={h}
                className="whitespace-nowrap border-b border-slate-300 py-0.5 pr-2 font-semibold"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="break-inside-avoid">
              {r.map((c, j) => (
                <td key={j} className="border-b border-slate-200 py-0.5 pr-2 align-top">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** On paper a failed read must say so: a missing section would look like "none". */
function State({ of, what, none }: { of: Loaded<unknown>; what: string; none: string }) {
  if (of.error)
    return (
      <p className="text-[12px] print:text-[11px] font-bold">
        {what} could not be read or may be out of date.
      </p>
    );
  if (of.rows === null) return <p className="text-[12px] print:text-[11px]">Loading…</p>;
  return of.rows.length === 0 ? <p className="text-[12px] print:text-[11px]">{none}</p> : null;
}

/** The whole chart summary as one document, always black on white. Shown before printing so it can be checked. */
export function PrintSummary({ onClose }: { onClose: () => void }) {
  const c = useChart();
  const draft = readDraft(c.patient.mrn).trim();
  const filed = c.dischargedAt !== null ? c.patient.discharge_summary?.trim() : "";
  const { patient: p } = c;
  const { latest } = useChartVitals();
  const allergies = useAllergyStatus(p);
  const groups = groupByPanel(buildAnalytes(c.results ?? [], p.gender));
  const meds = c.meds.rows ?? [];
  const { current, stopped, home } = marSections(meds);
  const inpatient = [...current, ...stopped];
  const reported = (c.imaging.rows ?? []).filter((i) => i.impression || i.report_text);
  const awaiting = (c.imaging.rows ?? []).filter((i) => !i.impression && !i.report_text);
  const gaps = c.careGaps?.length ? screeningRows(c.careGaps).rows : [];
  const given = (m: MedOrderRow) => {
    const times = givenTimes(m, c.doses.rows);
    if (times.length === 0) return "Not given";
    const last = formatDateTime(times[times.length - 1]);
    return times.length === 1 ? last : `${times.length} doses, last ${last}`;
  };
  const why = (m: MedOrderRow) => {
    const a = /held|rejected/.test(medState(m.status)) ? alertFor(m, c.alerts.rows ?? []) : null;
    return a ? `${orderStatusText(m)}: ${alertReason(a)}` : orderStatusText(m);
  };

  return (
    <div className="mx-auto max-w-4xl" data-testid="print-summary">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[13px] font-semibold"
        >
          <ArrowLeft className="h-4 w-4" /> Back to chart
        </button>
        <button
          type="button"
          disabled={!c.ready}
          onClick={() => window.print()}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-[13px] font-semibold text-primary-foreground disabled:opacity-50"
        >
          <Printer className="h-4 w-4" /> Print
        </button>
      </div>
      <article className="rounded-md border border-slate-300 bg-white p-4 sm:p-6 text-slate-900 print:border-0 print:p-0">
        <h1 className="text-[16px] font-bold">Chart summary</h1>
        <p className="text-[12px] print:text-[11px]">
          {[p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown patient"} · MRN {p.mrn}{" "}
          · DOB {formatDate(p.dob)} · {sentence(p.gender) || "Sex not recorded"} · Printed{" "}
          {formatDateTime(Date.now())}
        </p>
        <p className="mt-1 text-[12px] print:text-[11px]">
          Admitted {formatDateTime(p.admission_time)}
          {c.dischargedAt !== null && ` · Discharged ${formatDateTime(c.dischargedAt)}`} ·{" "}
          {[p.facility_name, p.assigned_department, p.room].filter(Boolean).join(", ")} · Attending{" "}
          {attendingFor(p.facility_name, p.mrn, p.assigned_department).name}
          <br />
          Chief complaint: {presentingComplaint(p.chief_complaint) || "not recorded"} · Code status:{" "}
          <b>{codeStatus(p.code_status).text}</b>
        </p>
        <p className="mt-1 text-[12px]">
          <b>Allergies:</b> {allergies.state === "none" ? "No known allergies" : allergies.text}
        </p>

        <Block title="Problems">
          <Table
            head={["Problem", "ICD-10", "Type"]}
            rows={c.problems.map((x) => [x.name, x.icd10 ?? "—", x.kind])}
          />
        </Block>

        <Block title="Inpatient medications">
          <State
            of={{ ...c.meds, rows: c.meds.rows && inpatient }}
            what="Medications"
            none="None ordered."
          />
          {c.doses.error && (
            <p className="text-[12px] print:text-[11px] font-bold">
              Repeat doses could not be read; doses may be missing.
            </p>
          )}
          {inpatient.length > 0 && (
            <Table
              head={["Medication", "Dose, route, frequency", "Status", "Given", "Verified by"]}
              rows={inpatient.map((m) => [
                <b key="n">{medName(m)}</b>,
                [m.dose, m.route, m.frequency].filter(Boolean).join(" · "),
                why(m),
                given(m),
                m.verified_by ?? "Not recorded",
              ])}
            />
          )}
        </Block>
        <Block title="Home medications">
          <p className="text-[12px] print:text-[11px]">
            {home.length
              ? home
                  .map((m) => [medName(m), m.dose, m.route, m.frequency].filter(Boolean).join(" "))
                  .join("; ")
              : p.current_medications?.trim() || "None documented."}
          </p>
        </Block>

        <Block title={`Vital signs${latest ? `, ${formatDateTime(latest.at)}` : ""}`}>
          {latest ? (
            <Table
              head={["Vital sign", "Value", "Flag", "Reference"]}
              rows={FLOWSHEET_VITALS.map((k) => {
                const flag = vitalFlag(latest, k);
                return [
                  VITAL_INFO[k].label,
                  `${vitalValue(latest, k)} ${VITAL_INFO[k].unit}`,
                  <b key="f">{flag ? FLAG_TEXT[flag] : ""}</b>,
                  `${VITAL_INFO[k].range} ${VITAL_INFO[k].unit}`,
                ];
              })}
            />
          ) : (
            <p className="text-[12px] print:text-[11px]">No reading.</p>
          )}
        </Block>

        <Block title="Laboratory results, latest of each test">
          <State
            of={{ ...c.labs, rows: c.results }}
            what="Laboratory results"
            none="None released."
          />
          {groups.length > 0 && (
            <Table
              head={["Test", "Result", "Flag", "Reference", "Previous", "Released"]}
              rows={groups.flatMap((g) =>
                g.analytes.map((a) => [
                  a.name,
                  `${a.latest.text} ${a.latest.unit}`,
                  <b key="f">{a.latest.flag ? RESULT_FLAG_TEXT[a.latest.flag] : ""}</b>,
                  a.latest.ref ? `${a.latest.ref} ${a.latest.unit}` : "Not given",
                  a.previous?.text ?? "—",
                  formatDateTime(a.latest.at),
                ]),
              )}
            />
          )}
        </Block>

        <Block title="Imaging">
          <State of={c.imaging} what="Imaging" none="None ordered." />
          {reported.map((i) => (
            <p key={i.id} className="break-inside-avoid text-[12px] print:text-[11px]">
              <b>{i.exam_type}</b> ({formatDateTime(i.resulted_at)}):{" "}
              {i.impression ?? i.report_text}
            </p>
          ))}
          {awaiting.length > 0 && (
            <p className="text-[12px] print:text-[11px]">
              Not yet reported: {awaiting.map((i) => i.exam_type).join(", ")}
            </p>
          )}
        </Block>

        <Block title="Safety alerts and care gaps">
          <State of={c.alerts} what="Safety alerts" none="No safety alert." />
          {(c.alerts.rows ?? []).map((a) => (
            <p key={a.id} className="break-inside-avoid text-[12px] print:text-[11px]">
              <b>{a.status === "Pending Review" ? "Awaiting review" : a.status}</b>, {a.kind}:{" "}
              {alertReason(a)}
            </p>
          ))}
          {gaps.map((g) => (
            <p key={g.label} className="text-[12px] print:text-[11px]">
              Care gap, {g.status.toLowerCase()}: {g.label}
            </p>
          ))}
        </Block>

        {(filed || draft) && (
          <Block title={filed ? "Discharge summary" : "Discharge summary: unsigned draft"}>
            <p className="whitespace-pre-wrap text-[12px] print:text-[11px]">{filed || draft}</p>
          </Block>
        )}

        <Block title="Notes">
          <State of={c.notes} what="Notes" none="No note." />
          {(c.notes.rows ?? []).slice(0, 5).map((n) => (
            <div key={n.id} className="mb-2 text-[12px] print:text-[11px]">
              <b>{n.note_type ?? "Note"}</b>, {n.author_name ?? "author not recorded"},{" "}
              {signatureOf(n).signed ? formatDateTime(n.signed_at) : "not signed"}
              <p className="whitespace-pre-wrap">{n.content}</p>
            </div>
          ))}
          {(c.notes.rows?.length ?? 0) > 5 && (
            <p className="text-[12px] print:text-[11px]">
              {c.notes.rows!.length - 5} earlier notes are in the chart.
            </p>
          )}
        </Block>
      </article>
    </div>
  );
}
