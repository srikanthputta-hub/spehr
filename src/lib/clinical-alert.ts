import { mentionsHyperglycemicCrisis } from "@/lib/pathway-keywords";
import { vitalFlag, type VitalsReading } from "@/lib/vitals";

export type AlertSeverity = "critical" | "warning" | "none";

export interface ClinicalAlert {
  label: string;
  severity: "critical" | "warning";
}

/** "STEMI" inside "NSTEMI" counts as well: both need a cardiologist at once. */
const DIAGNOSES: Array<ClinicalAlert & { test: (text: string) => boolean }> = [
  { label: "Sepsis Watch", severity: "critical", test: (t) => /sepsis|septic shock/.test(t) },
  { label: "Stroke Alert", severity: "critical", test: (t) => /stroke|\bcva\b/.test(t) },
  { label: "Cath Lab Alert", severity: "critical", test: (t) => /stemi|cath lab/.test(t) },
  {
    label: "ABG / Insulin Protocol",
    severity: "warning",
    test: (t) => mentionsHyperglycemicCrisis(t) || /insulin protocol/.test(t),
  },
];

/** Labels are written by people, some of them with an emoji in front. */
const plain = (label: string) => label.replace(/^[^\p{L}\p{N}]+/u, "").trim();

/**
 * The vital signs that need someone, by the bands every view flags values with (vitalFlag), so a value shown as
 * critical always has a critical alert. Blood pressure uses inpatient limits: the outpatient stages 1 and 2 are not
 * alerts here. Without a reading there is no vitals alert: missing values are unknown, never low.
 */
function vitalAlerts(v: VitalsReading | null): ClinicalAlert[] {
  if (!v) return [];
  const out: ClinicalAlert[] = [];
  const add = (severity: ClinicalAlert["severity"], label: string) => out.push({ severity, label });
  const spo2 = vitalFlag(v, "spo2");
  if (spo2 === "critical-low") add("critical", "Hypoxia Alert");
  else if (spo2 === "low") add("warning", "Low SpO₂");
  const bp = vitalFlag(v, "bp");
  if (bp === "critical-low") add("critical", "Hypotension");
  else if (bp === "critical-high") add("critical", "Hypertensive Crisis");
  else if (v.sys > 160) add("warning", "High Blood Pressure");
  const rr = vitalFlag(v, "rr");
  if (rr === "critical-low") add("critical", "Severe Bradypnea");
  else if (rr === "critical-high") add("critical", "Severe Tachypnea");
  else if (rr === "low") add("warning", "Bradypnea");
  else if (rr === "high") add("warning", "Tachypnea");
  const hr = vitalFlag(v, "hr");
  if (hr === "critical-low") add("critical", "Severe Bradycardia");
  else if (hr === "critical-high") add("critical", "Severe Tachycardia");
  else if (hr === "low") add("warning", "Bradycardia");
  else if (hr === "high") add("warning", "Tachycardia");
  const temp = vitalFlag(v, "temp");
  if (temp === "critical-low") add("critical", "Hypothermia");
  else if (temp === "critical-high") add("critical", "Hyperthermia");
  else if (temp === "high") add("warning", "Fever");
  return out;
}

/**
 * Everything known to be wrong with a patient, worst first, the same on every board: critical vital signs, then sepsis,
 * stroke, STEMI and critical results nobody has acknowledged, then the warnings. Empty means nothing is KNOWN to be
 * wrong; it never means the patient is stable.
 */
export function clinicalAlerts({
  complaint,
  diagnosis,
  vitals,
  coded,
  openCriticals = 0,
}: {
  complaint: string | null | undefined;
  diagnosis: string | null | undefined;
  vitals: VitalsReading | null;
  /** The pills the board_alert uses give this patient's diagnosis codes (operations-uses.ts). */
  coded?: ClinicalAlert[] | null;
  /** Critical results not acknowledged yet. */
  openCriticals?: number;
}): ClinicalAlert[] {
  const codedAlerts = (coded ?? []).map((c) => ({ ...c, label: plain(c.label) }));
  const texts = [complaint, diagnosis].map((t) => (t ?? "").toLowerCase());
  const conditions: ClinicalAlert[] = [];
  for (const d of DIAGNOSES) {
    const byCode = codedAlerts.filter((c) => d.test(c.label.toLowerCase()));
    // A rule may call it something else, or a mere warning; the diagnosis stays as serious as it is.
    if (byCode.length)
      conditions.push(
        ...byCode.map((c) => (d.severity === "critical" ? { ...c, severity: d.severity } : c)),
      );
    else if (texts.some(d.test)) conditions.push({ label: d.label, severity: d.severity });
  }
  conditions.push(
    ...codedAlerts.filter((c) => !DIAGNOSES.some((d) => d.test(c.label.toLowerCase()))),
  );
  if (openCriticals > 0)
    conditions.push({
      severity: "critical",
      label: `${openCriticals > 1 ? `${openCriticals} critical results` : "Critical result"} not acknowledged`,
    });
  const signs = vitalAlerts(vitals);
  const of = (list: ClinicalAlert[], s: ClinicalAlert["severity"]) =>
    list.filter((a) => a.severity === s);
  return [
    ...of(signs, "critical"),
    ...of(conditions, "critical"),
    // A condition that needs treatment comes before a value outside its range.
    ...of(conditions, "warning"),
    ...of(signs, "warning"),
  ];
}

export const worstSeverity = (alerts: ClinicalAlert[]): AlertSeverity =>
  alerts[0]?.severity ?? "none";
