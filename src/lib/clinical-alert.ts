import type { StatusBadgeProps } from "@/components/common/StatusBadge";
import { mentionsHyperglycemicCrisis } from "@/lib/pathway-keywords";
import { bpCategory, vitalFlag, type VitalsReading } from "@/lib/vitals";

export type AlertSeverity = "critical" | "warning" | "none";

export interface ClinicalAlertInfo {
  label: string;
  status: StatusBadgeProps["status"];
  severity: AlertSeverity;
}

type AlertKind = "sepsis" | "stemi" | "dka" | "stroke" | "pending";
function classifyAlert(dx: string | null | undefined): AlertKind {
  const d = (dx ?? "").toLowerCase();
  if (d.includes("sepsis")) return "sepsis";
  if (d.includes("stemi")) return "stemi";
  if (mentionsHyperglycemicCrisis(d)) return "dka";
  if (d.includes("stroke")) return "stroke";
  return "pending";
}

/**
 * The one alert shown for a patient on the nursing board: critical vitals, then abnormal vitals, then the diagnosis
 * (coded first, keywords second), then blood pressure in the ACC/AHA stage 1 or 2 range. Without a reading there is
 * no vitals alert at all: missing values are unknown, never low.
 */
export function computeClinicalAlert({
  dx,
  vitals,
  coded,
}: {
  dx: string | null | undefined;
  vitals: VitalsReading | null;
  /** The pill a board_alert use gives this patient's diagnosis codes (operations-uses.ts), or null. */
  coded?: { label: string; severity: "critical" | "warning" } | null;
}): ClinicalAlertInfo {
  const critical = (label: string): ClinicalAlertInfo => ({
    label,
    status: "critical",
    severity: "critical",
  });
  const warning = (label: string): ClinicalAlertInfo => ({
    label,
    status: "warning",
    severity: "warning",
  });
  const bp = vitals ? bpCategory(vitals.sys, vitals.dia) : null;

  if (vitals) {
    if (bp === "crisis") return critical("🆘 Hypertensive Crisis");
    if (vitals.spo2 < 90) return critical("🫁 Hypoxia Alert");
    if (vitals.tempF < 95) return critical("🥶 Hypothermia");
    if (bp === "low") return critical("📉 Hypotension");
    if (vitalFlag(vitals, "rr")?.startsWith("critical"))
      return critical(vitals.rr < 12 ? "💨 Severe Bradypnea" : "💨 Severe Tachypnea");
    if (vitals.tempF > 100.4) return warning("🌡️ Fever");
    if (vitals.hr < 60) return warning("🐢 Bradycardia");
    if (vitals.hr > 100) return warning("⚡ Tachycardia");
    if (vitals.rr < 12) return warning("💨 Bradypnea");
    if (vitals.rr > 20) return warning("💨 Tachypnea");
    if (vitals.spo2 < 95) return warning("🫁 Low SpO₂");
  }

  if (coded) return { label: coded.label, status: coded.severity, severity: coded.severity };
  switch (classifyAlert(dx)) {
    case "sepsis":
      return critical("🚨 Sepsis Watch");
    case "stemi":
      return critical("❤️ Cath Lab Alert");
    case "dka":
      return warning("🩸 ABG / Insulin Protocol");
    case "stroke":
      return critical("🧠 Stroke Alert");
  }

  if (!vitals) return { label: "Vitals pending", status: "neutral", severity: "none" };
  // A single reading, not a diagnosis. The ACC/AHA "elevated" band (120–129 with diastolic below 80) gets no chip.
  if (bp === "stage2") return { label: "🩺 BP: Stage 2 range", status: "info", severity: "none" };
  if (bp === "stage1") return { label: "🩺 BP: Stage 1 range", status: "info", severity: "none" };
  return { label: "🟢 Stable", status: "success", severity: "none" };
}
