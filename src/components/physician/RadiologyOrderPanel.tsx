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
    <div className="rounded-lg border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 hover:bg-slate-50"
      >
        <div className="flex items-center gap-2">
          <Scan className="h-4 w-4 text-cyan-600" />
          <div className="text-left">
            <div className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1">
              Radiology / Imaging Orders
              <InfoHint text="Adds an imaging study (X-ray / CT / MRI / US) to the order basket. When it is signed, SPEHR sends a FHIR ServiceRequest to the imaging center, which returns a report once the study is read." />
            </div>
            <div className="text-[11px] text-slate-500">
              {RADIOLOGY_CATALOG.length} exam types · SNOMED-coded
            </div>
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <ul className="divide-y divide-slate-100 px-4 py-2">
          {RADIOLOGY_CATALOG.map((exam) => {
            const item = imagingItem(exam);
            return (
              <li key={exam.snomed} className="flex items-center justify-between gap-3 py-1.5">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-slate-900">
                    {exam.exam} <span className="text-slate-600">· {exam.bodyPart}</span>
                  </div>
                  <div className="text-[11px] text-slate-600">{imagingCodes(item)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void addToBasket(patient, [{ item }]).then((a) => tellAdded(a))}
                  aria-label={`Add ${exam.exam} to the basket`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[#0c2340] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0c2340]/90"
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
