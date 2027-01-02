import { useState } from "react";
import { ChevronDown, Plus, Scan } from "lucide-react";
import { InfoHint } from "@/components/ui/info-hint";
import { addToBasket, tellAdded } from "@/components/orders/OrderBasket";
import { imagingCodes, imagingItem } from "@/lib/order-basket";
import { RADIOLOGY_CATALOG, type OrderPatient } from "@/lib/order-placement";

/** Every imaging study this hospital offers, with its codes. Contrast, priority and reason are set in the basket. */
export function RadiologyOrderPanel({ patient }: { patient: OrderPatient }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      {/* The button's click area is the whole heading; the hint beside it stays a control of its own. */}
      <div
        className={`relative flex min-h-12 items-center justify-between gap-2 px-4 py-2 transition-colors hover:bg-slate-50 ${open ? "rounded-t-xl border-b border-slate-200" : "rounded-xl"}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Scan className="h-4 w-4 shrink-0 text-cyan-600" />
          <div className="min-w-0 text-left">
            <div className="flex items-center gap-1 text-sm font-semibold text-slate-900">
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className="static min-h-0 font-semibold before:absolute before:inset-0 before:rounded-xl focus-visible:outline-none! focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring"
              >
                Radiology / Imaging Orders
              </button>
              <InfoHint
                className="relative"
                text="Adds an imaging study (X-ray / CT / MRI / US) to the order basket. When it is signed, SPEHR sends a FHIR ServiceRequest to the imaging center, which returns a report once the study is read."
              />
            </div>
            <div className="text-[11px] text-slate-500">
              {RADIOLOGY_CATALOG.length} exam types · SNOMED-coded
            </div>
          </div>
        </div>
        <ChevronDown
          aria-hidden
          className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </div>
      {open && (
        <ul className="divide-y divide-slate-200 px-4 py-1">
          {RADIOLOGY_CATALOG.map((exam) => {
            const item = imagingItem(exam);
            return (
              <li key={exam.snomed} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="text-[max(0.8125rem,11px)] font-medium text-slate-900">
                    {exam.exam} <span className="text-slate-600">· {exam.bodyPart}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">{imagingCodes(item)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void addToBasket(patient, [{ item }]).then((a) => tellAdded(a))}
                  aria-label={`Add ${exam.exam} to the basket`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-navy h-8 whitespace-nowrap px-3 text-xs font-semibold text-white hover:bg-navy/90"
                >
                  <Plus className="h-3.5 w-3.5" /> Add to basket
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
