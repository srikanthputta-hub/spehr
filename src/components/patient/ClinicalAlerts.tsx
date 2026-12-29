import { StatusBadge } from "@/components/common/StatusBadge";
import type { ClinicalAlert } from "@/lib/clinical-alert";

/** Every alert of one patient, worst first. Without one nothing is shown; only a screen reader is told so. */
export function ClinicalAlerts({
  alerts,
  safetyAlert,
  complete,
}: {
  alerts: ClinicalAlert[];
  /** A medication safety alert of this patient waits for review. */
  safetyAlert: boolean;
  /** False while something an alert depends on has not been read: then it cannot be said that there are none. */
  complete: boolean;
}) {
  if (alerts.length === 0 && !safetyAlert)
    return (
      <span className="sr-only">{complete ? "No active alerts" : "Alerts not confirmed"}</span>
    );
  return (
    <>
      {safetyAlert && (
        <StatusBadge
          status="critical"
          label="Safety Alert"
          title="Active clinical safety alert, pending review in Medical Dictionary → Safety Alerts"
        />
      )}
      {alerts.map((a) => (
        <StatusBadge key={a.label} status={a.severity} label={a.label} />
      ))}
    </>
  );
}
