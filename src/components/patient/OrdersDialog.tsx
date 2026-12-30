import { ModalDialog } from "@/components/common/ModalDialog";
import { useBasket } from "@/components/orders/basket-store";
import { OrderBasket } from "@/components/orders/OrderBasket";
import { formatDate } from "@/lib/format";
import { listNameOf } from "@/lib/patient-name";
import type { SignOptions, SignResult } from "@/lib/order-basket";
import type { OrderPatient } from "@/lib/order-placement";

/** Who the orders are for: two identifiers and the allergies, before anything is signed. */
function OrderedFor({ patient }: { patient: OrderPatient }) {
  const { chart, chartError } = useBasket(patient.mrn);
  const dob = !chart ? (chartError ? "not read" : "reading…") : formatDate(chart.dob);
  return (
    <p className="mb-2 text-sm text-ink" data-testid="ordered-for">
      <strong className="font-semibold">{listNameOf(patient.name)}</strong> · {patient.mrn} · Born{" "}
      {dob} ·{" "}
      <span className={chart?.hasAllergies ? "font-semibold text-critical" : undefined}>
        Allergies:{" "}
        {chart?.allergies ?? (chartError ? "could not be read, check the chart" : "reading…")}
      </span>
    </p>
  );
}

/** Order entry in a window. Closing it keeps unsigned orders. */
export function OrdersDialog({
  patient,
  automationEnabled,
  medStatus,
  onClose,
  onSigned,
}: {
  patient: OrderPatient;
  /** null while the setting is not known yet */
  automationEnabled: boolean | null;
  medStatus?: SignOptions["medStatus"];
  onClose: () => void;
  onSigned?: (results: SignResult[]) => void;
}) {
  return (
    <ModalDialog
      title={`Orders: ${listNameOf(patient.name)}`}
      description={
        automationEnabled === null
          ? "Unsigned orders are kept when you close this window."
          : automationEnabled
            ? "Automation is on: signed orders move on by themselves unless the safety check holds them. Unsigned orders are kept when you close this window."
            : "Automation is off: signed orders wait in their department's queue. Unsigned orders are kept when you close this window."
      }
      size="6xl"
      onClose={onClose}
    >
      <OrderedFor patient={patient} />
      <OrderBasket patient={patient} medStatus={medStatus} onSigned={onSigned} inDialog />
    </ModalDialog>
  );
}
