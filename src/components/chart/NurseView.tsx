import { careProfileFor, isNilByMouth } from "@/lib/clinical-scenarios";
import { hashString } from "@/lib/medical-staff";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { tdClass, thClass, widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

/** Allied health services follow the diagnosis when it names any, otherwise the department. */
export function alliedConsultsFor(
  department: string | null | undefined,
  scenarioConsults?: string[],
): Array<[string, string]> {
  const d = department ?? "";
  const list: Array<[string, string]> = [["Care Management", "Active"]];
  if (scenarioConsults?.length)
    return [...scenarioConsults.map((c): [string, string] => [c, "Referral suggested"]), ...list];
  if (/Orthop|Neurosurg|Trauma/i.test(d)) list.unshift(["Physical Therapy", "Evaluation ordered"]);
  if (/Oncol/i.test(d)) list.unshift(["Oncology Nutrition", "Active"], ["Social Work", "Referred"]);
  else if (/Endocr|Gastro|Internal|Family/i.test(d)) list.unshift(["Nutrition Services", "Active"]);
  if (/Pulmon|Intensive|Cardio/i.test(d)) list.unshift(["Respiratory Therapy", "Active"]);
  return list;
}

/** Nursing assessment values, stable per patient: drawn from the MRN so they never change between visits to the chart. */
export function nursingAssessmentFor(mrn: string) {
  const h = (k: string, n: number) => hashString(`${mrn}|nursing|${k}`) % n;
  const morse = [15, 25, 30, 45, 55, 60][h("morse", 6)];
  const ivRate = [75, 100, 125, 150][h("ivrate", 4)];
  const po = 120 + 60 * h("po", 6);
  const urine = 400 + 50 * h("urine", 10);
  return {
    loc: ["Alert & Oriented x3", "Alert & Oriented x3", "Alert & Oriented x4", "Drowsy, arousable"][
      h("loc", 4)
    ],
    pain: h("pain", 8),
    morse,
    fall: morse >= 45 ? "High" : morse >= 25 ? "Moderate" : "Low",
    skin: ["Intact", "Intact", "Intact", "Dry, intact"][h("skin", 4)],
    mobility: ["Independent", "Assist x1", "Independent", "Assist x1 with walker"][h("mob", 4)],
    iv: ["20g left forearm", "18g right antecubital", "20g right hand", "22g left forearm"][
      h("iv", 4)
    ],
    ivRate,
    po,
    ivVolume: ivRate * 8,
    urine,
  };
}

export function NurseView({ patient }: { patient: PatientRecord }) {
  const care = careProfileFor(patient);
  const base = nursingAssessmentFor(patient.mrn);
  const nilByMouth = isNilByMouth(care);
  const na = {
    ...base,
    loc: care.loc ?? base.loc,
    mobility: care.mobility ?? base.mobility,
    po: nilByMouth ? 0 : base.po,
    ivVolume: care.ivLock ? 0 : base.ivVolume,
  };
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <section className={widgetBox}>
        <WidgetHeader title="Nursing Assessment" />
        <dl className="grid grid-cols-[160px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-muted-foreground">LOC</dt>
          <dd>{na.loc}</dd>
          <dt className="text-muted-foreground">Pain Score</dt>
          <dd className="font-mono">{na.pain}/10</dd>
          <dt className="text-muted-foreground">Fall Risk</dt>
          <dd>
            {na.fall} (Morse {na.morse})
          </dd>
          <dt className="text-muted-foreground">Skin Integrity</dt>
          <dd>{na.skin}</dd>
          <dt className="text-muted-foreground">Mobility</dt>
          <dd>{na.mobility}</dd>
          <dt className="text-muted-foreground">IV Access</dt>
          <dd>{na.iv} — patent</dd>
        </dl>
      </section>
      <section className={widgetBox}>
        <WidgetHeader title="Intake &amp; Output (8 hr)" />
        <table className="w-full text-[13px]">
          <thead>
            <tr>
              <th className={thClass}>Type</th>
              <th className={thClass + " text-right"}>Volume (mL)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className={tdClass}>{nilByMouth ? "PO (nil by mouth)" : "PO"}</td>
              <td className={tdClass + " font-mono text-right"}>{na.po}</td>
            </tr>
            <tr>
              <td className={tdClass}>
                {care.ivLock ? "IV (saline-locked)" : `IV NS @ ${na.ivRate}/hr`}
              </td>
              <td className={tdClass + " font-mono text-right"}>{na.ivVolume}</td>
            </tr>
            <tr>
              <td className={tdClass}>Urine</td>
              <td className={tdClass + " font-mono text-right"}>{na.urine}</td>
            </tr>
            <tr>
              <td className={tdClass + " font-bold"}>Net</td>
              <td className={tdClass + " font-mono font-bold text-right"}>
                {na.po + na.ivVolume - na.urine > 0 ? "+" : ""}
                {na.po + na.ivVolume - na.urine}
              </td>
            </tr>
          </tbody>
        </table>
      </section>
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Nursing Priorities" />
        <ul className="divide-y divide-border text-[13px]" data-testid="nursing-priorities">
          {care.nursing.map((n) => (
            <li key={n} className="px-3 py-2">
              {n}
            </li>
          ))}
        </ul>
      </section>
      <section className={widgetBox + " md:col-span-2"}>
        <WidgetHeader title="Allied Health Consults" />
        <ul className="divide-y divide-border text-[13px]">
          {alliedConsultsFor(patient.assigned_department, care.consults).map(([name, state]) => (
            <li key={name} className="px-3 py-2 flex justify-between">
              <span>{name}</span>
              <span
                className={
                  state === "Active" ? "text-success font-semibold" : "text-muted-foreground"
                }
              >
                {state}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
