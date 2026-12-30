import type { ReactNode } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { screeningRows } from "@/lib/care-gaps";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { codeStatus } from "@/lib/code-status";
import { formatDateTime } from "@/lib/format";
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
import { readDraft } from "@/components/chart/discharge-draft";
import { FLOWSHEET_VITALS } from "@/components/chart/logic/trend";
import { testStatus } from "@/components/chart/logic/orders";
import { PrintDocument, PrintTable } from "@/components/print/PrintDocument";
import { Button } from "@/components/ui/button";
import type { MedOrderRow } from "@/components/chart/types";

const NOTES_SHOWN = 5;

const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mb-4 text-xs">
    <h2 className="mb-0.5 text-sm font-bold">{title}</h2>
    {children}
  </section>
);

const loadProblem = (of: Loaded<unknown>, what: string) =>
  of.error
    ? `${what} could not be read or may be out of date.`
    : of.rows === null
      ? "Loading…"
      : null;

/** On paper a failed read must say so: a missing section would look like "none". */
function State({ of, what }: { of: Loaded<unknown>; what: string }) {
  const problem = loadProblem(of, what);
  return problem && <p className="mb-1 text-xs font-bold">{problem}</p>;
}
/** What a table says when it has no rows; nothing where State already says that they were not read. */
const none = (of: Loaded<unknown>, text: string) => (of.rows === null ? "" : text);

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

  const results = { ...c.labs, rows: c.results };
  const attending = attendingFor(p.facility_name, p.mrn, p.assigned_department).name;

  return (
    <div className="mx-auto max-w-[210mm]" data-testid="print-summary">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Button variant="outline" onClick={onClose}>
          <ArrowLeft aria-hidden /> Back to chart
        </Button>
        <Button disabled={!c.ready} onClick={() => window.print()}>
          <Printer aria-hidden /> Print
        </Button>
      </div>
      <div className="border border-line bg-surface p-5 sm:p-8 print:border-0 print:p-0">
        <PrintDocument
          title="Chart summary"
          patient={{
            ...p,
            name: [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown patient",
            facility_name: p.facility_name ?? "Hospital not recorded",
            charted_allergies: null,
            allergy_text: allergies.state === "none" ? "No known allergies" : allergies.text,
          }}
        >
          <Block title="This stay">
            <p>
              Chief complaint: {presentingComplaint(p.chief_complaint) || "not recorded"}. Code
              status: <b>{codeStatus(p.code_status).text}</b>.{" "}
              {[p.assigned_department, p.room].filter(Boolean).join(", ") ||
                "No department recorded"}
              . Attending: {attending}.
            </p>
          </Block>
          <PrintTable
            caption="Problems"
            head={["Problem", "ICD-10", "Type"]}
            empty="None recorded."
            rows={c.problems.map((x) => ({
              key: x.name,
              cells: [<b key="n">{x.name}</b>, x.icd10 ?? "Not coded", x.kind],
            }))}
          />
          <State of={c.meds} what="Medications" />
          {c.doses.error && (
            <p className="mb-1 text-xs font-bold">
              Repeat doses could not be read; doses may be missing.
            </p>
          )}
          <PrintTable
            caption="Inpatient medications"
            head={["Medication", "Dose, route, frequency", "Status", "Given", "Verified by"]}
            empty={none(c.meds, "None ordered.")}
            rows={inpatient.map((m) => ({
              key: m.id,
              cells: [
                <b key="n">{medName(m)}</b>,
                [m.dose, m.route, m.frequency].filter(Boolean).join(" "),
                why(m),
                given(m),
                m.verified_by ?? "Not recorded",
              ],
            }))}
          />
          <Block title="Home medications">
            <p>
              {home.length
                ? home
                    .map((m) =>
                      [medName(m), m.dose, m.route, m.frequency].filter(Boolean).join(" "),
                    )
                    .join("; ")
                : p.current_medications?.trim() || "None documented."}
            </p>
          </Block>
          <PrintTable
            caption={`Vital signs${latest ? `, ${formatDateTime(latest.at)}` : ""}`}
            head={["Vital sign", "Value", "Flag", "Reference"]}
            empty="No reading."
            rows={
              latest
                ? FLOWSHEET_VITALS.map((k) => {
                    const flag = vitalFlag(latest, k);
                    return {
                      key: k,
                      cells: [
                        VITAL_INFO[k].label,
                        `${vitalValue(latest, k)} ${VITAL_INFO[k].unit}`,
                        <b key="f">{flag ? FLAG_TEXT[flag] : ""}</b>,
                        `${VITAL_INFO[k].range} ${VITAL_INFO[k].unit}`,
                      ],
                    };
                  })
                : []
            }
          />
          <State of={results} what="Laboratory results" />
          <PrintTable
            caption="Laboratory results, latest of each test"
            head={["Test", "Result", "Flag", "Reference", "Previous", "Released"]}
            empty={none(results, "None released.")}
            rows={groups.flatMap((g) =>
              g.analytes.map((a) => ({
                key: a.key,
                cells: [
                  a.name,
                  `${a.latest.text} ${a.latest.unit}`,
                  <b key="f">{a.latest.flag ? RESULT_FLAG_TEXT[a.latest.flag] : ""}</b>,
                  a.latest.ref ? `${a.latest.ref} ${a.latest.unit}` : "Not given",
                  a.previous?.text ?? "First result",
                  formatDateTime(a.latest.at, { empty: "Time not recorded" }),
                ],
              })),
            )}
          />
          <State of={c.imaging} what="Imaging" />
          <PrintTable
            caption="Imaging"
            head={["Study", "Reported", "Report"]}
            empty={none(c.imaging, "None ordered.")}
            rows={(c.imaging.rows ?? []).map((i) => ({
              key: i.id,
              cells: [
                <b key="n">{i.exam_type ?? "Exam not recorded"}</b>,
                formatDateTime(i.resulted_at, { empty: "Not yet reported" }),
                i.impression ?? i.report_text ?? testStatus(i.status),
              ],
            }))}
          />
          <State of={c.alerts} what="Safety alerts" />
          <PrintTable
            caption="Safety alerts"
            head={["Alert", "Reason", "Decision"]}
            empty={none(c.alerts, "No safety alert.")}
            rows={(c.alerts.rows ?? []).map((a) => ({
              key: a.id,
              cells: [
                a.kind,
                alertReason(a),
                <b key="d">
                  {a.status === "Pending Review" ? "Awaiting review" : a.status}
                  {a.decided_by && ` by ${a.decided_by}`}
                </b>,
              ],
            }))}
          />
          {gaps.length > 0 && (
            <PrintTable
              caption="Care gaps"
              head={["Care", "Status"]}
              empty=""
              rows={gaps.map((g) => ({ key: g.label, cells: [g.label, g.status] }))}
            />
          )}
          {(filed || draft) && (
            <Block title={filed ? "Discharge summary" : "Discharge summary: unsigned draft"}>
              <p className="whitespace-pre-wrap">{filed || draft}</p>
            </Block>
          )}
          <Block title="Notes">
            <State of={c.notes} what="Notes" />
            {c.notes.rows?.length === 0 && <p>No note.</p>}
            {(c.notes.rows ?? []).slice(0, NOTES_SHOWN).map((n) => {
              const { signed, author } = signatureOf(n);
              return (
                <div key={n.id} className="mb-2">
                  <b>{n.note_type ?? "Note"}</b>, {author},{" "}
                  {signed ? `signed ${formatDateTime(n.signed_at)}` : "not signed"}
                  <p className="whitespace-pre-wrap">{n.content}</p>
                </div>
              );
            })}
            {(c.notes.rows?.length ?? 0) > NOTES_SHOWN && (
              <p>{c.notes.rows!.length - NOTES_SHOWN} more notes are in the chart.</p>
            )}
          </Block>
          <p className="text-xs text-ink-3">Printed {formatDateTime(Date.now())}.</p>
        </PrintDocument>
      </div>
    </div>
  );
}
