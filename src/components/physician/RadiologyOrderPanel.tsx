import { useRef, useState } from "react";
import { Loader2, Send, ChevronDown, Scan } from "lucide-react";
import { toast } from "sonner";
import { InfoHint } from "@/components/ui/info-hint";
import { placeImagingOrder, RADIOLOGY_CATALOG } from "@/lib/order-placement";

interface Props {
  mrn: string;
  patientName: string | null;
  facility: string | null;
  diagnosis: string | null;
  physicianName?: string;
}

export function RadiologyOrderPanel({
  mrn,
  patientName,
  facility,
  diagnosis,
  physicianName,
}: Props) {
  const [open, setOpen] = useState(false);
  const [examIdx, setExamIdx] = useState(0);
  const [indication, setIndication] = useState(diagnosis ?? "");
  // CT only: "with contrast" checkbox. Unchecked = unspecified (NULL); the
  // contrast state is then taken from the report when it comes back.
  const [withContrast, setWithContrast] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Synchronous re-entrancy lock — a `useRef` rather than the `submitting`
  // state above. React batches/defers state updates, so a second click
  // fired before the re-render that disables the button would still read
  // the stale `submitting === false` closure value; a ref is set
  // immediately, in the same tick as the first click, so a near-simultaneous
  // second click is rejected even before the button visually disables.
  const submitLockRef = useRef(false);

  const submit = async () => {
    if (submitLockRef.current) return;
    const trimmed = indication.trim();
    if (!trimmed) {
      toast.error("Clinical indication required", {
        description: "Radiology orders must include a clinical reason.",
      });
      return;
    }
    const chosen = RADIOLOGY_CATALOG[examIdx];
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const id = await placeImagingOrder(
        { mrn, name: patientName ?? mrn, facility, indication: diagnosis },
        chosen,
        { indication: trimmed, withContrast, clinician: physicianName ?? "Physician" },
      );
      if (!id) return;

      toast.success(`${chosen.exam} ordered`, {
        description: `Routed to imaging queue · order ${id.slice(0, 8)}`,
      });
      setIndication(diagnosis ?? "");
      setWithContrast(false);
    } catch (e) {
      toast.error("Failed to submit radiology order", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 hover:bg-slate-50"
      >
        <div className="flex items-center gap-2">
          <Scan className="h-4 w-4 text-cyan-600" />
          <div className="text-left">
            <div className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1">
              Radiology / Imaging Orders
              <InfoHint text="Order an imaging study (X-ray / CT / MRI / US). SPEHR pushes a FHIR ServiceRequest to the shared server; the partner imaging center returns a DiagnosticReport once the study is read." />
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
        <div className="p-4 space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Exam
              </span>
              <select
                value={examIdx}
                onChange={(e) => setExamIdx(Number(e.target.value))}
                className="w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-sm"
              >
                {RADIOLOGY_CATALOG.map((r, i) => (
                  <option key={r.snomed} value={i}>
                    {r.exam} · {r.modality}
                  </option>
                ))}
              </select>
            </label>
            <div className="text-[11px] text-slate-500 self-end pb-2">
              SNOMED {RADIOLOGY_CATALOG[examIdx].snomed} · Body site:{" "}
              <span className="font-medium text-slate-700">
                {RADIOLOGY_CATALOG[examIdx].bodyPart}
              </span>
              {RADIOLOGY_CATALOG[examIdx].modality === "CT" && (
                <label className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={withContrast}
                    onChange={(e) => setWithContrast(e.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  With IV contrast
                  <span className="text-slate-400">(optional)</span>
                </label>
              )}
            </div>
          </div>
          <label className="block">
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Clinical Indication <span className="text-red-500">*</span>
            </span>
            <textarea
              value={indication}
              onChange={(e) => setIndication(e.target.value)}
              rows={2}
              placeholder="e.g. Acute chest pain, r/o pneumonia"
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
            />
          </label>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={submit}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-md bg-cyan-700 hover:bg-cyan-700/90 disabled:opacity-60 text-white px-4 h-9 text-xs font-semibold"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {submitting ? "Submitting…" : "Submit Radiology Order"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
