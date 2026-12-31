import { useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge, type StatusBadgeProps } from "@/components/common/StatusBadge";
import { ORDER_FREQUENCIES, ORDER_ROUTES } from "@/lib/drug-defaults";
import { imagingCodesLine } from "@/lib/imaging-codes";
import { PRIORITIES, SPECIMENS } from "@/lib/order-basket";
import {
  canDiscontinue,
  canModify,
  discontinueOrder,
  EDITABLE,
  modifyOrder,
  type OrderEdit,
} from "@/lib/order-changes";
import { isActive, type ChartOrder } from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { refreshChart, useBasket } from "./basket-store";
import { btnCls, Choice, ContrastChoice, Field, inputCls, primaryCls } from "./fields";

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

export function orderStatus(status: string): { label: string; tone: StatusBadgeProps["status"] } {
  if (/^held/i.test(status)) return { label: "Held for safety review", tone: "warning" };
  if (/^reject/i.test(status)) return { label: "Rejected by safety check", tone: "critical" };
  const s = status.replace(/_/g, " ").toLowerCase();
  return { label: s.charAt(0).toUpperCase() + s.slice(1), tone: "info" };
}

const detail = (o: ChartOrder) =>
  (o.kind === "med"
    ? [o.dose, o.route, o.frequency, o.duration && `for ${o.duration}`, o.indication]
    : o.kind === "lab"
      ? [o.priority, o.specimen, o.code && `LOINC ${o.code}`]
      : [
          o.priority,
          imagingCodesLine({
            snomed_code: o.code,
            exam_type: o.name,
            modality: o.modality,
            contrast: o.contrast,
          }),
          o.indication,
        ]
  )
    .filter(Boolean)
    .join(" · ");

/** Orders not finished yet, each of which can be modified or discontinued with a reason. */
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
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12px] text-slate-600">
          Orders not yet given, resulted or reported, and medications still being given. Stopping
          one of those keeps the doses given on record.
        </p>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className={cn(btnCls, "shrink-0")}
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh
        </button>
      </div>
      {chartError && (
        <p role="alert" className="text-[12px] text-red-800">
          {chartError}
        </p>
      )}
      {chart && orders.length === 0 && (
        <p className="rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-[13px] text-slate-600">
          No active orders for this patient.
        </p>
      )}
      {orders.length > 0 && (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200">
          {orders.map((o) => {
            const s = orderStatus(o.status);
            const action = open?.id === o.id ? open.action : null;
            return (
              <li key={o.id} className="px-3 py-2.5" data-testid="active-order">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="text-[13px] font-semibold text-slate-900">{o.name}</div>
                    <div className="text-[12px] text-slate-700">{detail(o)}</div>
                    <div className="text-[11px] text-slate-600">
                      {formatDateTime(o.at)}
                      {o.by && ` by ${o.by}`}
                    </div>
                  </div>
                  <StatusBadge status={s.tone} label={s.label} className="my-1.5" />
                  <div className="flex gap-1.5">
                    {canModify(o) && (
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Modify ${o.name}`}
                        aria-expanded={action === "modify"}
                        onClick={() =>
                          setOpen(action === "modify" ? null : { id: o.id, action: "modify" })
                        }
                      >
                        Modify
                      </button>
                    )}
                    {canDiscontinue(o) && (
                      <button
                        type="button"
                        className={btnCls}
                        aria-label={`Discontinue ${o.name}`}
                        aria-expanded={action === "discontinue"}
                        onClick={() =>
                          setOpen(
                            action === "discontinue" ? null : { id: o.id, action: "discontinue" },
                          )
                        }
                      >
                        Discontinue
                      </button>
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
      )}
    </div>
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
      className="mt-2 space-y-2 rounded-md bg-slate-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {action === "modify" && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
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
        <p role="alert" className="text-[12px] font-semibold text-red-800">
          Contrast allergy on the chart: {contrastAllergy}. Say in the reason why contrast is
          needed.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Field
          label={
            action === "modify" ? "Reason for the change (required)" : "Reason to stop (required)"
          }
          className="flex-1 basis-48"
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
        <button type="submit" disabled={busy || !reason.trim()} className={primaryCls}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {action === "modify" ? "Save change" : "Discontinue order"}
        </button>
      </div>
    </form>
  );
}
