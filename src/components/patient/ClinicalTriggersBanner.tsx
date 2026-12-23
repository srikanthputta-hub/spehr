/**
 * Phase 4 — Auto Doc / Auto Admin additive suggestion banners.
 *
 * Loads three published value sets via the value-set-dependency registry
 * and renders small, dismissible, informational banners whenever the
 * patient's coded diagnoses or procedures match:
 *
 *  - "Specialist Consult Triggers" → suggest a specialist consult
 *  - "Isolation Precaution Diagnoses" → suggest Contact / Droplet / Airborne
 *  - "Inpatient-Only Procedures (Starter Set)" → suggest inpatient status
 *
 * Diagnoses are the union of conditions.snomed_code and the admission codes on patients.snomed_codes
 * (src/lib/patient-codes.ts): most scenario codes live only on the patient row.
 *
 * Purely additive — never replaces existing routing / admission logic.
 */
import { consultHitsFor, isolationHitsFor, loadDiagnosisCodesForMrn } from "@/lib/patient-codes";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ShieldAlert, Stethoscope, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toastWithUndo } from "@/components/worklists/undo-toast";
import {
  loadPublishedValueSetsForConsumer,
  type PublishedValueSetHit,
} from "@/lib/value-set-registry";

type CodeEntry = {
  code: string;
  display?: string;
  vocabulary?: string;
  recommended_specialty?: string;
  precaution_type?: string;
};

type ValueSet = {
  name: string;
  codes: CodeEntry[];
};

const DISMISS_KEY = (mrn: string, kind: string) => `spehr.p4.dismiss.${kind}.${mrn}`;

function useDismissable(mrn: string, kind: string) {
  const [dismissed, setDismissed] = useState<boolean>(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    setDismissed(!!window.sessionStorage.getItem(DISMISS_KEY(mrn, kind)));
  }, [mrn, kind]);
  const dismiss = () => {
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(DISMISS_KEY(mrn, kind), "1");
    }
    setDismissed(true);
  };
  // The undo may be pressed after the chart has moved on to another patient.
  const shown = useRef(mrn);
  shown.current = mrn;
  const dismissWithUndo = () => {
    dismiss();
    toastWithUndo("Suggestion dismissed", () => {
      window.sessionStorage.removeItem(DISMISS_KEY(mrn, kind));
      if (shown.current === mrn) setDismissed(false);
    });
  };
  return { dismissed, dismiss, dismissWithUndo };
}

function useValueSets(): {
  specialist: ValueSet | null;
  isolation: ValueSet | null;
  inpatient: ValueSet | null;
} {
  const [vs, setVs] = useState<{
    specialist: ValueSet | null;
    isolation: ValueSet | null;
    inpatient: ValueSet | null;
  }>({ specialist: null, isolation: null, inpatient: null });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [consult, admin] = await Promise.all([
        loadPublishedValueSetsForConsumer({ consumer: "Auto Doc — Specialist Consult" }),
        loadPublishedValueSetsForConsumer({ consumer: "Auto Admin — Isolation/Status Flags" }),
      ]);
      if (cancelled) return;
      const pick = (hits: PublishedValueSetHit[], name: string): ValueSet | null => {
        const h = hits.find((x) => x.value_set_name === name);
        if (!h?.row?.codes) return null;
        return { name, codes: h.row.codes as CodeEntry[] };
      };
      setVs({
        specialist: pick(consult, "Specialist Consult Triggers"),
        isolation: pick(admin, "Isolation Precaution Diagnoses"),
        inpatient: pick(admin, "Inpatient-Only Procedures (Starter Set)"),
      });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return vs;
}

export default function ClinicalTriggersBanner({ mrn }: { mrn: string }) {
  const { specialist, isolation, inpatient } = useValueSets();
  const [dxCodes, setDxCodes] = useState<Set<string>>(new Set());
  const [procCodes, setProcCodes] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [dx, { data: procs }] = await Promise.all([
        loadDiagnosisCodesForMrn(supabase, mrn),
        supabase.from("procedures").select("snomed_code, cpt_code").eq("mrn", mrn),
      ]);
      if (cancelled) return;
      setDxCodes(dx);
      setProcCodes(
        new Set(
          (procs ?? [])
            .flatMap((p) => [p.snomed_code, p.cpt_code])
            .filter(Boolean)
            .map(String),
        ),
      );
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mrn]);

  const consultHits = useMemo<CodeEntry[]>(
    () => consultHitsFor(specialist?.codes, dxCodes),
    [specialist, dxCodes],
  );
  const isolationHits = useMemo<CodeEntry[]>(
    () => isolationHitsFor(isolation?.codes, dxCodes),
    [isolation, dxCodes],
  );
  const inpatientHits = useMemo<CodeEntry[]>(
    () => (inpatient?.codes ?? []).filter((c) => procCodes.has(c.code)),
    [inpatient, procCodes],
  );

  const consult = useDismissable(mrn, "consult");
  const iso = useDismissable(mrn, "isolation");
  const inp = useDismissable(mrn, "inpatient");

  if (!consultHits.length && !isolationHits.length && !inpatientHits.length) return null;

  return (
    <div className="space-y-1.5 px-3 pt-2">
      {consultHits.length > 0 && !consult.dismissed && (
        <div className="flex items-start gap-2 rounded-md border border-info/50 bg-info-soft px-3 py-2 text-[12px] text-foreground">
          <Stethoscope className="h-4 w-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {consultHits.map((c) => (
              <div key={c.code}>
                Consider <strong>{c.recommended_specialty ?? "specialist"}</strong> consult —{" "}
                {c.display} is a specialist-consult trigger diagnosis.
              </div>
            ))}
          </div>
          <button
            onClick={consult.dismissWithUndo}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {isolationHits.length > 0 && !iso.dismissed && (
        <div className="flex items-start gap-2 rounded-md border border-warning/60 bg-warning-soft px-3 py-2 text-[12px] text-foreground">
          <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {isolationHits.map((c) => (
              <div key={c.code} className="flex items-center gap-2">
                <span className="inline-flex items-center rounded-full border border-warning/60 bg-card px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider">
                  {c.precaution_type ?? "Contact"} precautions
                </span>
                <span>{c.display}</span>
              </div>
            ))}
          </div>
          <button
            onClick={iso.dismiss}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {inpatientHits.length > 0 && !inp.dismissed && (
        <div className="flex items-start gap-2 rounded-md border border-info/50 bg-info-soft px-3 py-2 text-[12px] text-foreground">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {inpatientHits.map((c) => (
              <div key={c.code}>
                Recommend <strong>inpatient status</strong> (not observation) — {c.display} is on
                the Inpatient-Only Procedures starter list.
              </div>
            ))}
          </div>
          <button
            onClick={inp.dismissWithUndo}
            className="text-muted-foreground hover:text-foreground"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
