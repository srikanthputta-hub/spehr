import { AlertOctagon, AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { ORDER_FREQUENCIES, ORDER_ROUTES } from "@/lib/drug-defaults";
import {
  imagingCodes,
  itemDetail,
  itemName,
  PRIORITIES,
  SPECIMENS,
  takesContrast,
  unanswered,
  type BasketLine,
  type OrderItem,
  type OrderWarning,
  type Priority,
} from "@/lib/order-basket";
import { cn } from "@/lib/utils";
import { btnCls, Choice, ContrastChoice, Field, inputCls } from "./fields";
import { StarButton } from "./OrderSearch";
import type { Favorites } from "./useFavorites";

const DURATIONS = [
  "1 dose",
  "24 hours",
  "48 hours",
  "3 days",
  "5 days",
  "7 days",
  "10 days",
  "14 days",
];
export const OVERRIDE_REASONS = [
  "Benefit outweighs the risk",
  "Tolerated before",
  "Will monitor closely",
  "No suitable alternative",
  "Allergy record is wrong",
];

/** One line: the reason box is shown only while an interruptive warning needs it. */
export function Warnings({
  line,
  warnings,
  onReason,
  disabled,
}: {
  line: BasketLine;
  warnings: OrderWarning[];
  onReason: (v: string) => void;
  disabled?: boolean;
}) {
  const stops = warnings.filter((w) => w.tier === "interruptive");
  const notes = warnings.filter((w) => w.tier === "passive");
  const askReason = stops.some((w) => !w.blocks);
  const missing = unanswered(line, warnings).length > 0;
  return (
    <>
      {line.check === "checking" && (
        <p className="flex items-center gap-1.5 text-[12px] text-slate-600">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking allergies and interactions
        </p>
      )}
      {line.check === "failed" && (
        <p
          role="alert"
          className="rounded border border-amber-400 bg-amber-50 px-2 py-1 text-[12px] text-amber-950"
        >
          The allergy and interaction check could not run. Check the chart yourself. A conflicting
          order will still be held for review.
        </p>
      )}
      {stops.length > 0 && (
        <div role="alert" className="space-y-1.5 rounded border-2 border-red-500 bg-red-50 p-2">
          {stops.map((w) => (
            <p key={w.id} className="flex items-start gap-1.5 text-[12px] text-red-950">
              <AlertOctagon className="mt-0.5 h-3.5 w-3.5 flex-none text-red-700" aria-hidden />
              <span>
                <b>Stop: {w.title}.</b> {w.message}
              </span>
            </p>
          ))}
          {askReason && (
            <div className="flex gap-1.5">
              <input
                value={line.override?.reason ?? ""}
                onChange={(e) => onReason(e.target.value)}
                disabled={disabled}
                list="order-override-reasons"
                aria-label={`Override reason for ${itemName(line.item)}`}
                aria-invalid={missing}
                placeholder="Reason to order anyway (required)"
                className={cn(inputCls, "border-red-400")}
              />
              {missing && line.override?.reason.trim() && (
                <button
                  type="button"
                  className={cn(btnCls, "shrink-0")}
                  onClick={() => onReason(line.override!.reason)}
                >
                  Keep reason for the new warning
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {notes.map((w) => (
        <p
          key={w.id}
          className="flex items-start gap-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[12px] text-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none text-amber-700" aria-hidden />
          <span>
            <b>{w.title}.</b> {w.message}
          </span>
        </p>
      ))}
      {line.error && (
        <p
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-2 py-1 text-[12px] text-red-950"
        >
          <b>Not signed.</b> {line.error}
        </p>
      )}
    </>
  );
}

function ItemFields({
  item,
  onChange,
  disabled,
}: {
  item: OrderItem;
  onChange: (patch: Partial<OrderItem>) => void;
  disabled: boolean;
}) {
  const priority = item.kind === "imaging" && (
    <Field label="Priority">
      <Choice
        value={item.priority}
        options={PRIORITIES}
        disabled={disabled}
        onChange={(v) => onChange({ priority: v as Priority })}
      />
    </Field>
  );
  if (item.kind === "med")
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <Field label="Dose">
          <input
            value={item.dose}
            disabled={disabled}
            onChange={(e) => onChange({ dose: e.target.value })}
            className={inputCls}
            placeholder="500 mg"
          />
        </Field>
        <Field label="Route">
          <Choice
            value={item.route}
            options={ORDER_ROUTES}
            disabled={disabled}
            onChange={(route) => onChange({ route })}
          />
        </Field>
        <Field label="Frequency">
          <Choice
            value={item.frequency}
            options={ORDER_FREQUENCIES}
            disabled={disabled}
            onChange={(frequency) => onChange({ frequency })}
          />
        </Field>
        <Field label="Duration">
          <input
            value={item.duration}
            disabled={disabled}
            onChange={(e) => onChange({ duration: e.target.value })}
            list="order-durations"
            className={inputCls}
            placeholder="Until stopped"
          />
        </Field>
        <Field label="Indication" className="col-span-2">
          <input
            value={item.indication}
            disabled={disabled}
            onChange={(e) => onChange({ indication: e.target.value })}
            className={inputCls}
            placeholder="Optional"
          />
        </Field>
      </div>
    );
  if (item.kind === "lab") return null;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
      {priority}
      {takesContrast(item.exam) && (
        <Field label="Contrast" className="sm:col-span-2">
          <ContrastChoice
            value={item.contrast}
            disabled={disabled}
            onChange={(contrast) => onChange({ contrast })}
          />
        </Field>
      )}
      <Field
        label="Clinical indication (required)"
        className={cn("col-span-2", takesContrast(item.exam) ? "sm:col-span-3" : "sm:col-span-5")}
      >
        <input
          value={item.indication}
          disabled={disabled}
          onChange={(e) => onChange({ indication: e.target.value })}
          className={inputCls}
        />
      </Field>
    </div>
  );
}

export function BasketLineCard({
  line,
  warnings,
  favorites,
  disabled,
  onChange,
  onReason,
  onRemove,
}: {
  line: BasketLine;
  warnings: OrderWarning[];
  favorites: Favorites;
  disabled: boolean;
  onChange: (patch: Partial<OrderItem>) => void;
  onReason: (v: string) => void;
  onRemove: () => void;
}) {
  const { item } = line;
  const name = itemName(item);
  return (
    <li className="space-y-2 px-3 py-2.5" data-testid="basket-line">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-slate-900">{name}</div>
          {item.kind === "imaging" && (
            <div className="text-[11px] text-slate-600">{imagingCodes(item)}</div>
          )}
          {item.kind === "lab" && item.loinc && (
            <div className="text-[11px] text-slate-600">LOINC {item.loinc}</div>
          )}
          {line.note && (
            <div className="text-[12px] text-slate-700">Order set says: {line.note}</div>
          )}
        </div>
        {item.kind === "lab" && (
          <div className="flex w-[45%] max-w-[300px] flex-col gap-1.5 sm:flex-row">
            <Choice
              label={`Priority of ${name}`}
              value={item.priority}
              options={PRIORITIES}
              disabled={disabled}
              onChange={(v) => onChange({ priority: v as Priority })}
            />
            <Choice
              label={`Specimen of ${name}`}
              value={item.specimen}
              options={SPECIMENS}
              disabled={disabled}
              onChange={(specimen) => onChange({ specimen })}
            />
          </div>
        )}
        <StarButton item={item} favorites={favorites} />
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          aria-label={`Remove ${name}`}
          title="Remove"
          className={cn(btnCls, "h-8 w-8 border-transparent px-0 text-slate-500")}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
      <Warnings line={line} warnings={warnings} onReason={onReason} disabled={disabled} />
      <ItemFields item={item} onChange={onChange} disabled={disabled} />
    </li>
  );
}

/** A line as it will be signed. */
export function ReviewLine({
  line,
  warnings,
  onReason,
  disabled,
}: {
  line: BasketLine;
  warnings: OrderWarning[];
  onReason: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <li className="space-y-1.5 px-3 py-2" data-testid="review-line">
      <div className="text-[13px] text-slate-900">
        <b>{itemName(line.item)}</b>
        <span className="text-slate-700"> {itemDetail(line.item)}</span>
      </div>
      {line.note && <div className="text-[12px] text-slate-700">Order set says: {line.note}</div>}
      <Warnings line={line} warnings={warnings} onReason={onReason} disabled={disabled} />
    </li>
  );
}

/** The suggestion lists the fields above refer to; rendered once per basket. */
export function OrderDataLists() {
  return (
    <>
      <datalist id="order-durations">
        {DURATIONS.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
      <datalist id="order-override-reasons">
        {OVERRIDE_REASONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
    </>
  );
}
