import { appointmentStatusLabel } from "@/lib/appointment-booking";
import { cn } from "@/lib/utils";
import { CLOSED_STATUSES, isRequest } from "./appointments";

/** Only a request that waits for the desk is coloured; the word says the same. */
export function AppointmentStatus({ status }: { status: string }) {
  return (
    <span
      className={cn(
        isRequest(status) && "font-semibold text-warning",
        CLOSED_STATUSES.includes(status) && "text-ink-3",
      )}
    >
      {appointmentStatusLabel(status)}
    </span>
  );
}
