/**
 * What a printed page carries and the screen does not: the facility letterhead at the top and, at the foot of every
 * page, a discreet note that the data is synthetic. Hidden on screen, shown by the browser when printing or saving as PDF.
 */
import { useFacility } from "@/lib/facility-context";

const ADDRESSES: Record<string, string> = {
  "Memorial Hospital": "1200 Memorial Drive · Emergency & General Medicine",
  "City General Infirmary": "88 Civic Plaza · Cardiology & Cardiac Care",
  "St. Jude Medical Center": "450 St. Jude Boulevard · Oncology & Cancer Care",
  "County Health Pavilion": "310 County Road · Pulmonary & Critical Care",
  "Srik Health Clinic": "27 Clinic Way · Orthopedics & Surgery",
};

export const SYNTHETIC_FOOTER = "SIMULATION · SYNTHETIC DATA — not a medical record or a bill";

export const facilityAddress = (facility: string) => ADDRESSES[facility] ?? "Patient Care Services";

export function PrintFrame() {
  const { facility } = useFacility();
  return (
    <>
      <div
        className="hidden print:block border-b border-slate-400 pb-2 mb-4"
        data-testid="print-letterhead"
      >
        <div className="text-lg font-bold text-slate-900">{facility}</div>
        <div className="text-[11px] text-slate-600">{facilityAddress(facility)}</div>
      </div>
      <div
        className="hidden print:block fixed bottom-1 left-0 right-0 text-center text-[9px] text-slate-500"
        data-testid="print-footer"
      >
        {SYNTHETIC_FOOTER}
      </div>
      {/* Keeps the foot of every page free for the line above: a table footer, which browsers repeat on each page. */}
      <div className="hidden print:table-footer-group break-inside-avoid" aria-hidden>
        <div className="h-6" data-testid="print-footer-space" />
      </div>
    </>
  );
}
