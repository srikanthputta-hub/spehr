/**
 * Suggestions from the published value sets that match this patient's coded diagnoses and procedures: isolation
 * precautions, a specialist consult, inpatient status. Each can be put away; none changes routing or admission.
 *
 * Diagnoses are the union of conditions.snomed_code and the admission codes on patients.snomed_codes
 * (src/lib/patient-codes.ts): most scenario codes live only on the patient row.
 */
import { consultHitsFor, isolationHitsFor, loadDiagnosisCodesForMrn } from "@/lib/patient-codes";
import { useEffect, useMemo, useRef, useState } from "react";
import { NoticeStrip } from "@/components/patient/NoticeStrip";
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

  return (
    <>
      {isolationHits.length > 0 && !iso.dismissed && (
        <NoticeStrip
          tone="warning"
          dismissLabel="Dismiss isolation precautions"
          onDismiss={iso.dismiss}
        >
          {isolationHits.map((c) => (
            <p key={c.code}>
              <strong>{c.precaution_type ?? "Contact"} precautions</strong> suggested for{" "}
              {c.display}
            </p>
          ))}
        </NoticeStrip>
      )}
      {consultHits.length > 0 && !consult.dismissed && (
        <NoticeStrip
          tone="info"
          dismissLabel="Dismiss consult suggestion"
          onDismiss={consult.dismissWithUndo}
        >
          {consultHits.map((c) => (
            <p key={c.code}>
              Consider a <strong>{c.recommended_specialty ?? "specialist"}</strong> consult for{" "}
              {c.display}
            </p>
          ))}
        </NoticeStrip>
      )}
      {inpatientHits.length > 0 && !inp.dismissed && (
        <NoticeStrip
          tone="info"
          dismissLabel="Dismiss inpatient status suggestion"
          onDismiss={inp.dismissWithUndo}
        >
          {inpatientHits.map((c) => (
            <p key={c.code}>
              Consider <strong>inpatient status</strong>, not observation: {c.display} is on the
              inpatient-only list
            </p>
          ))}
        </NoticeStrip>
      )}
    </>
  );
}
