import { useRef, useState } from "react";
import { Loader2, Send, ChevronDown, Scan } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { InfoHint } from "@/components/ui/info-hint";
import { resolveConcept, type ResolvedConcept } from "@/lib/terminology-resolver";
import { imagingCptLabel } from "@/lib/imaging-codes";
import { confirmDuplicateOrder, findRecentDuplicateOrder } from "@/lib/duplicate-order-guard";

interface Props {
  mrn: string;
  patientName: string | null;
  facility: string | null;
  diagnosis: string | null;
  physicianName?: string;
}

// SNOMED CT procedure codes for common imaging studies. Internal consistency
// matters more than perfect real-world accuracy — the partner Imaging center
// keys result DiagnosticReports back to us via `basedOn` on the ServiceRequest,
// not by matching these codes.
const RADIOLOGY_CATALOG: Array<{
  exam: string;
  modality: "XR" | "CT" | "MRI" | "US";
  bodyPart: string;
  snomed: string;
  snomedDisplay: string;
}> = [
  {
    exam: "Chest X-ray",
    modality: "XR",
    bodyPart: "Chest",
    snomed: "399208008",
    snomedDisplay: "Plain chest X-ray",
  },
  {
    exam: "Knee X-ray",
    modality: "XR",
    bodyPart: "Knee",
    snomed: "168731009",
    snomedDisplay: "Plain X-ray of knee",
  },
  {
    exam: "CT Head",
    modality: "CT",
    bodyPart: "Head",
    snomed: "169069000",
    snomedDisplay: "Computed tomography of head",
  },
  {
    exam: "CT Chest",
    modality: "CT",
    bodyPart: "Chest",
    snomed: "169070004",
    snomedDisplay: "Computed tomography of chest",
  },
  {
    exam: "CT Abdomen/Pelvis",
    modality: "CT",
    bodyPart: "Abdomen/Pelvis",
    snomed: "169071000",
    snomedDisplay: "Computed tomography of abdomen and pelvis",
  },
  {
    exam: "MRI Brain",
    modality: "MRI",
    bodyPart: "Brain",
    snomed: "241601008",
    snomedDisplay: "MRI of brain",
  },
  {
    exam: "MRI Spine",
    modality: "MRI",
    bodyPart: "Spine",
    snomed: "241645009",
    snomedDisplay: "MRI of spine",
  },
  {
    exam: "Abdominal Ultrasound",
    modality: "US",
    bodyPart: "Abdomen",
    snomed: "45036003",
    snomedDisplay: "Ultrasonography of abdomen",
  },
];

type ContrastChoice = "unstated" | "with" | "without";

const CONTRAST_FLAG: Record<ContrastChoice, boolean | null> = {
  unstated: null,
  with: true,
  without: false,
};

const takesContrast = (modality: string) => modality === "CT" || modality === "MRI";

function slugifyExam(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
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
  // CT and MRI only. "unstated" is saved as NULL; the contrast state is then
  // taken from the report when it comes back. It decides CT abdomen/pelvis
  // billing (CPT 74177 with, 74176 without).
  const [contrast, setContrast] = useState<ContrastChoice>("unstated");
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
      // Duplicate-order guard: same patient + same exam type within a
      // short window almost certainly means a double-click/double-submit,
      // not two genuinely separate orders.
      const dup = await findRecentDuplicateOrder({
        mrn,
        table: "radiology_orders",
        matchColumns: { exam_type: chosen.exam },
      });
      if (dup.isDuplicate && !confirmDuplicateOrder(dup.ageSeconds ?? 0)) {
        return;
      }
      const { data, error } = await supabase
        .from("radiology_orders")
        .insert({
          patient_mrn: mrn,
          patient_name: patientName,
          facility_name: facility,
          requested_by: physicianName ?? "Physician",
          exam_type: chosen.exam,
          modality: chosen.modality,
          body_part: chosen.bodyPart,
          clinical_indication: trimmed,
          status: "ordered",
          snomed_code: chosen.snomed,
          snomed_display: chosen.snomedDisplay,
          contrast: takesContrast(chosen.modality) ? CONTRAST_FLAG[contrast] : null,
          source: "spehr",
          created_by_type: "human",
        })
        .select("id")
        .single();
      if (error) throw error;

      // Best-effort: resolve the free-text clinical indication to ICD-10
      // via UMLS. Runs after the insert so we can stamp the row; won't
      // block the toast/UX if it misses or errors.
      let coded: ResolvedConcept | null = null;
      try {
        coded = await resolveConcept(trimmed, "ICD10CM", {
          resourceType: "radiology_order",
          resourceId: data?.id,
          mrn,
          resolver: "radiology-order-panel",
        });
        if (coded && data?.id) {
          await supabase
            .from("radiology_orders")
            .update({
              indication_icd10_code: coded.code,
              indication_icd10_display: coded.display,
              indication_icd10_confidence: coded.confidence,
            })
            .eq("id", data.id);
        }
      } catch (codeErr) {
        console.warn(
          "[radiology] ICD-10 resolution failed",
          codeErr instanceof Error ? codeErr.message : codeErr,
        );
      }

      // Push a FHIR ServiceRequest to the shared server so the sibling
      // Health Hub Suite imaging pipeline receives the order. Stable id
      // per (mrn, exam) so re-submits idempotently PUT the same resource.
      const svcId = `radsvc-${mrn}-${slugifyExam(chosen.exam)}`;
      const svcReq = {
        resourceType: "ServiceRequest",
        id: svcId,
        meta: { tag: [{ system: "urn:spehr:source", code: "spehr" }] },
        status: "active",
        intent: "order",
        category: [
          {
            coding: [{ system: "http://snomed.info/sct", code: "363679005", display: "Imaging" }],
          },
        ],
        code: {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: chosen.snomed,
              display: chosen.snomedDisplay,
            },
          ],
          text: chosen.exam,
        },
        subject: { reference: `Patient/${mrn}` },
        reasonCode: [
          {
            text: trimmed,
            coding: coded
              ? [
                  {
                    system: "http://hl7.org/fhir/sid/icd-10-cm",
                    code: coded.code,
                    display: coded.display,
                  },
                ]
              : undefined,
          },
        ],
        authoredOn: new Date().toISOString(),
        requester: { display: physicianName ?? "Physician" },
      };
      try {
        await supabase.functions.invoke("fhir-proxy", {
          body: {
            method: "PUT",
            path: `/ServiceRequest/${svcId}`,
            body: svcReq,
          },
        });
        // Best-effort: also stamp the FHIR id back onto the row.
        if (data?.id) {
          await supabase
            .from("radiology_orders")
            .update({ svcreq_fhir_id: svcId })
            .eq("id", data.id);
        }
      } catch (pushErr) {
        console.warn(
          "[radiology] FHIR push failed",
          pushErr instanceof Error ? pushErr.message : pushErr,
        );
      }

      toast.success(`${chosen.exam} ordered`, {
        description: `Routed to imaging queue · order ${data?.id?.slice(0, 8)}`,
      });
      setIndication(diagnosis ?? "");
      setContrast("unstated");
    } catch (e) {
      toast.error("Failed to submit radiology order", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const exam = RADIOLOGY_CATALOG[examIdx];
  const cpt = imagingCptLabel({
    snomed_code: exam.snomed,
    exam_type: exam.exam,
    contrast: takesContrast(exam.modality) ? CONTRAST_FLAG[contrast] : null,
  });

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
              {RADIOLOGY_CATALOG.length} exam types · SNOMED and CPT coded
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
                onChange={(e) => {
                  setExamIdx(Number(e.target.value));
                  setContrast("unstated");
                }}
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
              <div>
                Order code: SNOMED <span className="font-mono">{exam.snomed}</span>
              </div>
              <div data-testid="order-cpt">Billing code: {cpt ?? "no CPT mapped (not billed)"}</div>
              <div>
                Body site: <span className="font-medium text-slate-700">{exam.bodyPart}</span>
              </div>
            </div>
          </div>
          {takesContrast(exam.modality) && (
            <label className="block md:w-1/2 md:pr-1.5">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Contrast
              </span>
              <select
                value={contrast}
                onChange={(e) => setContrast(e.target.value as ContrastChoice)}
                className="w-full h-9 rounded-md border border-slate-300 bg-white px-2 text-sm"
              >
                <option value="unstated">Not stated (taken from the report)</option>
                <option value="with">With IV contrast</option>
                <option value="without">Without contrast</option>
              </select>
            </label>
          )}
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
