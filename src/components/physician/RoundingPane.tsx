import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { refreshChart, useBasket } from "@/components/orders/basket-store";
import { OrderBasket } from "@/components/orders/OrderBasket";
import { Button } from "@/components/ui/button";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import type { AllergyStatus } from "@/lib/allergies";
import { codeStatus } from "@/lib/code-status";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime, formatElapsed } from "@/lib/format";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import type { VitalsReading } from "@/lib/vitals";
import { cn } from "@/lib/utils";
import { orderPatient, type CensusPatient } from "./census";
import { OrderPanelPicker } from "./OrderPanelPicker";
import { PatientBrief } from "./PatientBrief";
import { PatientSafetyAlertQueue } from "./PatientSafetyAlertQueue";
import { RadiologyOrderPanel } from "./RadiologyOrderPanel";

function Fact({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt className="inline text-xs text-ink-3">{label} </dt>
      <dd className={cn("inline", className)}>{children}</dd>
    </div>
  );
}

/** The selected patient beside the rounding list: who it is, what waits for a decision, the summary and the orders. */
export function RoundingPane({
  patient,
  allergies,
  reading,
  now,
  facility,
  physician,
  onNote,
  onTransfer,
  onDischarge,
}: {
  patient: CensusPatient;
  allergies: AllergyStatus;
  reading: VitalsReading | null;
  now: number;
  facility: string;
  physician: string;
  onNote: () => void;
  onTransfer: () => void;
  onDischarge: () => void;
}) {
  const { mrn } = patient;
  const { can, gate } = useRolePermissions();
  const [view, setView] = useState<"summary" | "orders">("summary");
  const unsigned = useBasket(mrn).lines.length;
  useEffect(() => {
    void refreshChart(mrn);
  }, [mrn]);
  const code = codeStatus(patient.code_status);
  const complaint = presentingComplaint(patient.chief_complaint);
  const forOrders = orderPatient(patient, facility);
  // The order box takes every kind of order, so it needs one of the two rights.
  const mayOrder = can("btn_create_med_order") || can("btn_order_labs");

  return (
    <>
      <header className="border-b border-line px-3 py-2 text-sm">
        <h2 className="text-lg font-semibold text-ink">{listName(patient, mrn)}</h2>
        <p className="text-ink-2">
          {bannerAgeSex(patient.age, patient.gender)} · {mrn} · Bed {patient.room ?? "not assigned"}
        </p>
        <dl className="mt-1 space-y-px">
          <Fact
            label="Allergies"
            className={
              allergies.state === "recorded"
                ? "font-semibold text-critical"
                : allergies.state === "unknown"
                  ? "text-warning"
                  : undefined
            }
          >
            {allergies.text}
          </Fact>
          <Fact label="Code status" className={cn(code.alert && "font-semibold text-critical")}>
            {code.text}
          </Fact>
          <Fact label="Diagnosis">{patient.diagnosis || "Not recorded"}</Fact>
          {complaint && complaint !== patient.diagnosis && (
            <Fact label="Complaint">{complaint}</Fact>
          )}
          <Fact label="Admitted">
            {patient.admission_time
              ? `${formatDateTime(patient.admission_time)} (${formatElapsed(patient.admission_time, now)})`
              : "Not recorded"}
          </Fact>
        </dl>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" asChild>
            <Link to="/patient/$mrn" params={{ mrn }}>
              Open chart
            </Link>
          </Button>
          <Button size="sm" variant="outline" {...gate("btn_esign_note", onNote)}>
            Write note…
          </Button>
          <Button size="sm" variant="outline" {...gate("btn_refer_patient", onTransfer)}>
            Request transfer…
          </Button>
          <Button size="sm" variant="outline" {...gate("btn_discharge_patient", onDischarge)}>
            Discharge…
          </Button>
        </div>
      </header>

      <PatientSafetyAlertQueue mrn={mrn} physicianName={physician} />

      <div role="group" aria-label="Show" className="flex border-b border-line px-1">
        {(["summary", "orders"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={cn(
              "h-8 cursor-pointer border-b-2 px-2.5 text-sm",
              view === v
                ? "border-teal font-semibold text-ink"
                : "border-transparent text-ink-2 hover:bg-surface-3 hover:text-ink",
            )}
          >
            {v === "summary" ? "Summary" : unsigned ? `Orders (${unsigned} unsigned)` : "Orders"}
          </button>
        ))}
      </div>
      {view === "summary" ? (
        <PatientBrief patient={patient} reading={reading} now={now} />
      ) : mayOrder ? (
        <>
          <div className="px-3 py-2">
            <OrderBasket patient={forOrders} medStatus="PENDING_VERIFICATION" />
          </div>
          <div className="border-t border-line">
            <OrderPanelPicker patient={forOrders} />
            <RadiologyOrderPanel patient={forOrders} />
          </div>
        </>
      ) : (
        <p className="p-3 text-sm text-ink-2">
          Orders are switched off for your role. Ask an administrator.
        </p>
      )}
    </>
  );
}
