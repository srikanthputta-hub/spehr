import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ORDER_FREQUENCIES, ORDER_ROUTES } from "@/lib/drug-defaults";
import { contrastText, PRIORITIES, SPECIMENS, takesContrast } from "@/lib/order-basket";
import {
  canDiscontinue,
  canModify,
  discontinueOrder,
  EDITABLE,
  modifyOrder,
  type OrderEdit,
} from "@/lib/order-changes";
import { isActive, isOngoing, type ChartOrder } from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import { labOrderState, medOrderState, radOrderState } from "@/lib/order-status";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { refreshChart, useBasket } from "./basket-store";
import { Choice, ContrastChoice, Field, inputCls } from "./fields";

const REASONS = {
  discontinue: ["No longer needed", "Ordered in error", "Adverse reaction", "Changed treatment"],
  modify: ["Dose adjusted to response", "Kidney function", "Ordered in error", "Clinical change"],
};
const LABEL: Record<keyof OrderEdit, string> = {
  dose: "Dose",
  route: "Route",
  frequency: "Frequency",
  duration: "Duration",
  indication: "Indication",
  priority: "Priority",
  specimen: "Specimen",
  contrast: "Contrast",
};
const OPTIONS: Partial<Record<keyof OrderEdit, readonly string[]>> = {
  route: ORDER_ROUTES,
  frequency: ORDER_FREQUENCIES,
  priority: PRIORITIES,
  specimen: SPECIMENS,
};

const URGENT = "font-semibold text-critical";
/** Where an order stands, in words. Only one that needs somebody has colour. */
export function orderStatus(o: ChartOrder): { label: string; className?: string } {
  if (o.kind === "med") {
    if (isOngoing(o)) return { label: "Being given" };
    if (/^rejected_safety_alert$/i.test(o.status.trim()))
      return { label: "Rejected by safety check", className: URGENT };
    const state = medOrderState(o.status);
    if (state === "held") return { label: "Held for safety review", className: URGENT };
    if (state === "rejected") return { label: "Rejected", className: URGENT };
    if (state === "waiting") return { label: "Pending verification" };
    if (state === "approved") return { label: "Verified" };
  } else {
    const waits = o.kind === "lab" ? labOrderState(o.status) : radOrderState(o.status);
    if (waits === "waiting")
      return { label: o.kind === "lab" ? "Specimen not collected" : "Not performed yet" };
    if (waits === "active") return { label: "In the laboratory" };
  }
  const s = o.status.replace(/_/g, " ").toLowerCase();
  return { label: s ? s.charAt(0).toUpperCase() + s.slice(1) : "Status not recorded" };
}

const detail = (o: ChartOrder) =>
  (o.kind === "med"
    ? [o.dose, o.route, o.frequency, o.duration && `for ${o.duration}`, o.indication]
    : o.kind === "lab"
      ? [o.priority, o.specimen]
      : [o.priority, takesContrast(o) && contrastText(o.contrast), o.indication]
  )
    .filter(Boolean)
    .join(" · ");

const GROUPS = [
  ["med", "Medications"],
  ["lab", "Laboratory"],
  ["imaging", "Imaging"],
] as const;

/** Orders not finished yet, by kind, each with what can be done to it at the end of its line. */
export function ActiveOrders({ patient, clinician }: { patient: OrderPatient; clinician: string }) {
  const { chart, chartError } = useBasket(patient.mrn);
  const [open, setOpen] = useState<{ id: string; action: "modify" | "discontinue" } | null>(null);
  const [loading, setLoading] = useState(false);
  const refresh = async () => {
    setLoading(true);
    await refreshChart(patient.mrn);
    setLoading(false);
  };
  const orders = (chart?.orders ?? []).filter(isActive);
  return (
    <section aria-label="Active orders" className="border border-line text-sm">
      <header className="flex items-center gap-2 border-b border-line bg-surface-3 px-2">
        <h3 className="font-semibold">Active orders{chart && ` (${orders.length})`}</h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => void refresh()}
          disabled={loading}
        >
          {loading ? "Reading…" : "Refresh"}
        </Button>
      </header>
      {!chart && (
        <p className={cn("px-2 py-1.5", chartError ? "text-warning" : "text-ink-3")}>
          {chartError ? "Not read. There may be active orders." : "Reading…"}
        </p>
      )}
      {chart && orders.length === 0 && (
        <p className="px-2 py-1.5 text-ink-2">No active orders for this patient.</p>
      )}
      {GROUPS.map(([kind, title]) => {
        const group = orders.filter((o) => o.kind === kind);
        if (group.length === 0) return null;
        return (
          <div key={kind} role="group" aria-label={title}>
            <h4 className="border-b border-line bg-surface-2 px-2 py-0.5 text-xs font-semibold text-ink-2">
              {title} ({group.length})
            </h4>
            <ul>
              {group.map((o) => {
                const status = orderStatus(o);
                const action = open?.id === o.id ? open.action : null;
                const toggle = (a: "modify" | "discontinue") =>
                  setOpen(action === a ? null : { id: o.id, action: a });
                return (
                  <li
                    key={o.id}
                    className="border-b border-line last:border-0"
                    data-testid="active-order"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 px-2 py-0.5">
                      <div className="min-w-0 flex-1 basis-52">
                        <span className="font-semibold">{o.name}</span> {detail(o)}
                        <span className="block text-xs text-ink-2">
                          <span className={status.className}>{status.label}</span> · ordered{" "}
                          {formatDateTime(o.at)}
                          {o.by && ` by ${o.by}`}
                        </span>
                      </div>
                      <div className="flex">
                        {canModify(o) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="link"
                            aria-label={`Modify ${o.name}`}
                            aria-expanded={action === "modify"}
                            onClick={() => toggle("modify")}
                          >
                            Modify
                          </Button>
                        )}
                        {canDiscontinue(o) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="link"
                            aria-label={`Discontinue ${o.name}`}
                            aria-expanded={action === "discontinue"}
                            onClick={() => toggle("discontinue")}
                          >
                            Discontinue
                          </Button>
                        )}
                      </div>
                    </div>
                    {action && (
                      <ChangeForm
                        key={action}
                        order={o}
                        action={action}
                        patient={patient}
                        clinician={clinician}
                        contrastAllergy={chart?.contrastAllergy ?? null}
                        onDone={(changed) => {
                          if (changed) setOpen(null);
                          void refresh();
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

function ChangeForm({
  order,
  action,
  patient,
  clinician,
  contrastAllergy,
  onDone,
}: {
  order: ChartOrder;
  action: "modify" | "discontinue";
  patient: OrderPatient;
  clinician: string;
  contrastAllergy: string | null;
  onDone: (changed: boolean) => void;
}) {
  const [edit, setEdit] = useState<OrderEdit>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const listId = `order-${action}-reasons`;
  const submit = async () => {
    if (busy || !reason.trim()) return;
    setBusy(true);
    try {
      const warning =
        action === "modify"
          ? await modifyOrder(order, patient, clinician, edit, reason)
          : await discontinueOrder(order, patient, clinician, reason);
      if (warning) toast.warning(warning);
      else
        toast.success(
          action === "modify" ? `${order.name} modified` : `${order.name} discontinued`,
        );
      onDone(true);
    } catch (e) {
      toast.error((e as { message?: string })?.message ?? "The order could not be changed");
      setBusy(false);
      onDone(false);
    }
  };
  const fields = EDITABLE[order.kind].filter(
    (k) => k !== "contrast" || ["CT", "MRI"].includes(order.modality),
  );
  return (
    <form
      className="space-y-1.5 border-t border-line bg-surface-2 px-2 py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {action === "modify" && (
        <div className="grid grid-cols-2 gap-x-2 gap-y-1 @sm:grid-cols-3">
          {fields.map((k) => {
            const value = k in edit ? edit[k] : order[k];
            const change = (v: string | boolean | null) => setEdit((x) => ({ ...x, [k]: v }));
            return (
              <Field key={k} label={LABEL[k]}>
                {k === "contrast" ? (
                  <ContrastChoice
                    value={value as boolean | null}
                    onChange={change}
                    disabled={busy}
                  />
                ) : OPTIONS[k] ? (
                  <Choice
                    value={value as string}
                    options={OPTIONS[k]}
                    onChange={change}
                    disabled={busy}
                  />
                ) : (
                  <input
                    value={value as string}
                    onChange={(e) => change(e.target.value)}
                    disabled={busy}
                    className={inputCls}
                  />
                )}
              </Field>
            );
          })}
        </div>
      )}
      {contrastAllergy && "contrast" in edit && edit.contrast !== false && (
        <p role="alert" className="font-semibold text-critical">
          Contrast allergy on the chart: {contrastAllergy}. Say in the reason why contrast is
          needed.
        </p>
      )}
      {action === "discontinue" && isOngoing(order) && (
        <p className="text-xs text-ink-2">Doses already given stay on record.</p>
      )}
      <div className="flex items-end gap-2">
        <Field
          label={
            action === "modify" ? "Reason for the change (required)" : "Reason to stop (required)"
          }
          className="flex-1"
        >
          <input
            autoFocus={action === "discontinue"}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy}
            list={listId}
            className={inputCls}
          />
          <datalist id={listId}>
            {REASONS[action].map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </Field>
        <Button type="submit" size="sm" disabled={busy || !reason.trim()}>
          {busy ? "Saving…" : action === "modify" ? "Save change" : "Discontinue order"}
        </Button>
      </div>
    </form>
  );
}
