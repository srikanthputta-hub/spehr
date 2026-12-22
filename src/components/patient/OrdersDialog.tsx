import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { OrderSafetyPanel } from "@/components/patient/OrderSafetyPanel";
import { useOrderSafety } from "@/hooks/useOrderSafety";
import { drugDefaults, ORDER_FREQUENCIES, ORDER_ROUTES, splitDrugForm } from "@/lib/drug-defaults";
import { useActiveStaff } from "@/lib/facility-context";
import {
  placeImagingOrder,
  placeLabOrder,
  placeMedicationOrder,
  RADIOLOGY_CATALOG,
  type OrderPatient,
} from "@/lib/order-placement";

const inputCls =
  "w-full border border-slate-300 rounded px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-blue-500";
const labelCls = "text-[11px] text-slate-600 uppercase tracking-wider";

type Hit = { code: string; display: string; strengths: string[] };

/* ---------- Terminology search (LOINC / RxNorm autocomplete) ---------- */
export function TerminologySearch({
  kind,
  value,
  onChange,
  onPick,
  placeholder,
}: {
  kind: "lab" | "med";
  value: string;
  onChange: (v: string) => void;
  onPick?: (hit: Hit) => void;
  placeholder?: string;
}) {
  const [results, setResults] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // Only typing searches. Without this, picking a result changed the text, searched again and reopened the list
  // over the Submit button.
  const [query, setQuery] = useState("");

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setOpen(false);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const url =
          kind === "lab"
            ? `https://clinicaltables.nlm.nih.gov/api/loinc_items/v3/search?terms=${encodeURIComponent(q)}&df=LOINC_NUM,LONG_COMMON_NAME&maxList=10`
            : `https://clinicaltables.nlm.nih.gov/api/rxterms/v3/search?terms=${encodeURIComponent(q)}&ef=STRENGTHS_AND_FORMS&maxList=10`;
        const j = await (await fetch(url)).json();
        if (cancelled) return;
        const rows: string[][] = Array.isArray(j?.[3]) ? j[3] : [];
        const codes: string[] = Array.isArray(j?.[1]) ? j[1] : [];
        const strengths: unknown[] = j?.[2]?.STRENGTHS_AND_FORMS ?? [];
        const out: Hit[] =
          kind === "lab"
            ? rows.map((r) => ({ code: r[0] ?? "", display: r[1] ?? r[0] ?? "", strengths: [] }))
            : codes.map((c, i) => ({
                code: "",
                display: rows[i]?.[0] ?? c,
                strengths: Array.isArray(strengths[i]) ? (strengths[i] as string[]) : [],
              }));
        setResults(out.filter((x) => x.display));
        setOpen(true);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, kind]);

  const pick = (hit: Hit) => {
    setQuery("");
    setResults([]);
    setOpen(false);
    if (onPick) onPick(hit);
    else onChange(hit.display);
  };

  return (
    <div className="relative mt-1">
      <input
        type="text"
        value={value}
        aria-label={kind === "lab" ? "Lab test" : "Drug"}
        onChange={(e) => {
          setQuery(e.target.value);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        onFocus={() => results.length && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        className={inputCls}
      />
      {open && (results.length > 0 || loading) && (
        <div className="absolute z-10 mt-1 w-full max-h-48 overflow-auto bg-white border border-slate-200 rounded shadow-lg">
          {loading && (
            <div className="px-2 py-1.5 text-[11px] text-slate-500">
              Searching {kind === "lab" ? "LOINC" : "RxNorm"}…
            </div>
          )}
          {results.map((r, i) => {
            const { name, form } =
              kind === "med" ? splitDrugForm(r.display) : { name: r.display, form: "" };
            const detail = kind === "lab" ? r.code && `LOINC ${r.code}` : form;
            return (
              <button
                key={`${r.display}-${i}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(r);
                }}
                className="w-full text-left px-2 py-1.5 text-xs hover:bg-blue-50 border-b border-slate-100 last:border-0"
              >
                <div className="font-medium text-slate-900">{name}</div>
                {detail && <div className="text-[10px] text-slate-500">{detail}</div>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Kind = "lab" | "med" | "imaging";
const TABS: Array<[Kind, string]> = [
  ["lab", "Lab"],
  ["med", "Medication"],
  ["imaging", "Imaging"],
];

export function OrdersDialog({
  patient,
  automationEnabled,
  onClose,
}: {
  patient: OrderPatient;
  automationEnabled: boolean;
  onClose: () => void;
}) {
  const md = useActiveStaff("MD");
  const [kind, setKind] = useState<Kind>("lab");
  const [testType, setTestType] = useState("");
  const [drug, setDrug] = useState("");
  const [strengths, setStrengths] = useState<string[]>([]);
  const [dose, setDose] = useState("");
  const [route, setRoute] = useState("PO");
  const [frequency, setFrequency] = useState("Daily");
  const [reason, setReason] = useState("");
  const [examIdx, setExamIdx] = useState(0);
  const [indication, setIndication] = useState(patient.indication ?? "");
  const [withContrast, setWithContrast] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Synchronous re-entrancy lock (H2 QA fix) — a ref, not the `submitting`
  // state, so a near-simultaneous second click can't slip through before
  // React re-renders the disabled button.
  const submitLockRef = useRef(false);
  const safety = useOrderSafety(patient.mrn, kind === "med" ? drug : "");
  const exam = RADIOLOGY_CATALOG[examIdx];

  const chooseDrug = (hit: Hit) => {
    const { name, form } = splitDrugForm(hit.display);
    const d = drugDefaults(name, form, hit.strengths);
    setDrug(name);
    setStrengths(hit.strengths);
    setDose(d.dose);
    setRoute(d.route);
    setFrequency(d.frequency);
    setReason("");
  };

  const ready =
    kind === "lab"
      ? !!testType.trim()
      : kind === "imaging"
        ? !!indication.trim()
        : drug.trim().length >= 3 &&
          !!dose.trim() &&
          safety.state !== "checking" &&
          (safety.alerts.length === 0 || !!reason.trim());

  const submit = async () => {
    if (submitLockRef.current || !ready) return;
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      if (kind === "lab") {
        if (!(await placeLabOrder(patient, { name: testType.trim() }, md.name))) return;
        toast.success(`Lab ordered: ${testType} (sent to live lab queue)`);
      } else if (kind === "imaging") {
        const id = await placeImagingOrder(patient, exam, {
          indication,
          withContrast: withContrast && exam.modality === "CT",
          clinician: md.name,
        });
        if (!id) return;
        toast.success(`${exam.exam} ordered (sent to imaging queue)`);
      } else {
        const placed = await placeMedicationOrder(
          patient,
          { name: drug.trim(), dose: dose.trim(), route, frequency },
          {
            clinician: md.name,
            status: "Ordered",
            orderedBy: "Human",
            alerts: safety.alerts,
            overrideReason: reason,
          },
        );
        if (!placed) return;
        toast.success(`Medication ordered: ${drug} ${dose} (sent to live pharmacy queue)`);
      }
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to submit order");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 grid place-items-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="New order"
        className="bg-white rounded-lg shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="text-sm font-semibold text-slate-900">New Order — {patient.name}</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4 space-y-3">
          <div className="flex gap-2">
            {TABS.map(([k, text]) => (
              <button
                key={k}
                onClick={() => setKind(k)}
                aria-pressed={kind === k}
                className={`flex-1 py-1.5 text-xs rounded border ${kind === k ? "bg-blue-600 text-white border-blue-600" : "bg-white border-slate-300 text-slate-700"}`}
              >
                {text}
              </button>
            ))}
          </div>
          {kind === "lab" && (
            <div>
              <span className={labelCls}>Test Type · LOINC</span>
              <TerminologySearch
                key="lab"
                kind="lab"
                value={testType}
                onChange={setTestType}
                placeholder="Search LOINC (e.g. CBC, troponin, glucose)…"
              />
            </div>
          )}
          {kind === "med" && (
            <>
              <div>
                <span className={labelCls}>Medication · RxNorm</span>
                <TerminologySearch
                  key="med"
                  kind="med"
                  value={drug}
                  onChange={(v) => {
                    setDrug(v);
                    setStrengths([]);
                    setReason("");
                  }}
                  onPick={chooseDrug}
                  placeholder="Search RxNorm (e.g. acetaminophen, lisinopril)…"
                />
              </div>
              <OrderSafetyPanel safety={safety} reason={reason} onReason={setReason} />
              <div className="grid grid-cols-3 gap-2">
                <label className={labelCls}>
                  Dose
                  <input
                    value={dose}
                    onChange={(e) => setDose(e.target.value)}
                    list="order-strengths"
                    placeholder="500 mg"
                    className={inputCls}
                  />
                  <datalist id="order-strengths">
                    {strengths.map((s) => (
                      <option key={s} value={s.trim()} />
                    ))}
                  </datalist>
                </label>
                <label className={labelCls}>
                  Route
                  <select
                    value={route}
                    onChange={(e) => setRoute(e.target.value)}
                    className={inputCls}
                  >
                    {ORDER_ROUTES.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <label className={labelCls}>
                  Frequency
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                    className={inputCls}
                  >
                    {ORDER_FREQUENCIES.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}
          {kind === "imaging" && (
            <>
              <label className={`block ${labelCls}`}>
                Exam
                <select
                  value={examIdx}
                  onChange={(e) => setExamIdx(Number(e.target.value))}
                  className={inputCls}
                >
                  {RADIOLOGY_CATALOG.map((r, i) => (
                    <option key={r.snomed} value={i}>
                      {r.exam} · {r.modality}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`block ${labelCls}`}>
                Clinical indication
                <input
                  value={indication}
                  onChange={(e) => setIndication(e.target.value)}
                  className={inputCls}
                />
              </label>
              {exam.modality === "CT" && (
                <label className="flex items-center gap-1.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={withContrast}
                    onChange={(e) => setWithContrast(e.target.checked)}
                  />
                  With IV contrast
                </label>
              )}
            </>
          )}
          {kind !== "imaging" && (
            <div
              className={`text-[11px] rounded px-2 py-1.5 border ${automationEnabled ? "bg-success-soft border-success/30 text-success" : "bg-warning-soft border-warning/30 text-warning"}`}
            >
              {automationEnabled
                ? "Automation ON — the order moves on by itself only if the safety check is clear; a conflict holds it for review."
                : "Manual mode — order will go to verification queue."}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t bg-slate-50">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded border border-slate-300 bg-white hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            disabled={submitting || !ready}
            onClick={submit}
            className="px-3 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1"
          >
            {submitting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Plus className="h-3 w-3" />
            )}
            {kind === "med" && safety.alerts.length > 0 ? "Override & Order" : "Submit Order"}
          </button>
        </div>
      </div>
    </div>
  );
}
