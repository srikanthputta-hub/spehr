import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { DetailSection } from "@/components/common/WorkQueue";
import type { QueuePatient } from "@/hooks/useQueuePatients";
import { priorityOf } from "@/lib/order-basket";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import type { QueueRow } from "./queue";

/** STAT and Urgent as words beside the wait; routine says nothing. */
export function PriorityWord({ priority }: { priority: string | null | undefined }) {
  const p = priorityOf(priority);
  if (p === "Routine") return null;
  return <strong className={p === "STAT" ? "text-critical" : "text-warning"}>{p}</strong>;
}

export function PatientSection({
  order,
  patient,
  diagnosis,
}: {
  order: QueueRow;
  patient: QueuePatient | undefined;
  /** Left out where the pane has the indication in a block of its own. */
  diagnosis?: string | null;
}) {
  return (
    <DetailSection title="Patient">
      <Link
        to="/patient/$mrn"
        params={{ mrn: order.patient_mrn }}
        className="font-semibold text-teal hover:underline"
      >
        {patient ? listName(patient) : order.patient_name || "Name not recorded"}
      </Link>
      <span className="text-ink-2">
        {" "}
        {patient && `${bannerAgeSex(patient.age, patient.gender)} · `}
        {order.patient_mrn}
        {patient?.room && ` · Bed ${patient.room}`}
      </span>
      {diagnosis !== undefined && (
        <span className="block">{diagnosis || "Diagnosis not recorded"}</span>
      )}
    </DetailSection>
  );
}

/** A line of a `<dl>` in two columns. */
export const Item = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-ink-2">{name}</dt>
    <dd className="min-w-0">{children}</dd>
  </>
);
