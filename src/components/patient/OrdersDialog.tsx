import { ModalDialog } from "@/components/common/ModalDialog";
import { OrderBasket } from "@/components/orders/OrderBasket";
import type { SignOptions, SignResult } from "@/lib/order-basket";
import type { OrderPatient } from "@/lib/order-placement";

/** The order basket in a window. Closing it keeps unsigned orders. */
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
      title={`Orders: ${patient.name}`}
      description={
        automationEnabled === null
          ? "Unsigned orders are kept when you close this window."
          : automationEnabled
            ? "Automation is on: signed orders move on by themselves unless the safety check holds them. Unsigned orders are kept when you close this window."
            : "Automation is off: signed orders wait in their department's queue. Unsigned orders are kept when you close this window."
      }
      size="4xl"
      onClose={onClose}
    >
      <OrderBasket patient={patient} medStatus={medStatus} onSigned={onSigned} inDialog />
    </ModalDialog>
  );
}
