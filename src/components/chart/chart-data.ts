import { useEffect, useState } from "react";
import type { CdsSuggestionRow } from "@/components/patient/CdsProtocolModal";
import { supabase } from "@/integrations/supabase/client";
import type { LabRow, MedRow, NoteRow, RadRow } from "@/components/chart/types";

/* ------------------------------------------------------------------ */
/* CDS active suggestion hook — reads cds_suggestions table + realtime */
/* ------------------------------------------------------------------ */
export function useCdsActiveSuggestion(mrn: string): {
  suggestion: CdsSuggestionRow | null;
  refresh: () => void;
} {
  const [row, setRow] = useState<CdsSuggestionRow | null>(null);
  const load = async () => {
    const { data } = await supabase
      .from("cds_suggestions")
      .select("*")
      .eq("mrn", mrn)
      .eq("dismissed", false)
      .order("fired_at", { ascending: false })
      .limit(1);
    const first = (data ?? [])[0] as any;
    if (!first) {
      setRow(null);
      return;
    }
    setRow({
      ...first,
      items: Array.isArray(first.items) ? first.items : [],
    });
  };
  useEffect(() => {
    load();
    const channel = supabase
      .channel(`cds-${mrn}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "cds_suggestions", filter: `mrn=eq.${mrn}` },
        () => load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mrn]);
  return { suggestion: row, refresh: load };
}

export function useLabs(mrn: string, complaint?: string | null) {
  const [rows, setRows] = useState<LabRow[] | null>(null);
  useEffect(() => {
    let c = false;
    const load = () =>
      supabase
        .from("lab_orders")
        .select(
          "id, test_type, loinc_code, loinc_display, status, result_value, ordered_by, created_at, resulted_at",
        )
        .eq("patient_mrn", mrn)
        .order("created_at", { ascending: false })
        .then(({ data }) => {
          if (c) return;
          const real = ((data as any[]) ?? []).map((r) => ({
            ...r,
            // Surface the lab's official resulted timestamp wherever the chart
            // currently displays created_at — keeps every downstream row aware
            // of the precise moment the cascade flipped status to "Reported".
            created_at: r.resulted_at ?? r.created_at,
          })) as LabRow[];
          // Gate: only labs whose status is "Reported" (current cascade final
          // state) — or the legacy "Resulted" / "Completed" — and that carry a
          // result value are visible in the chart.
          const finalized = real.filter((r) => {
            const s = (r.status ?? "").toLowerCase();
            const released = s === "reported" || s === "resulted" || s === "completed";
            return released && !!r.result_value;
          });
          if (finalized.length > 0) {
            setRows(finalized);
          } else {
            // No released labs yet — show empty. Never surface protocol
            // example values as if they were real results; the chart must
            // mirror the lab board exactly (only "Reported" rows visible).
            setRows([]);
          }
        });
    load();
    const channel = supabase
      .channel(`labs-${mrn}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "lab_orders", filter: `patient_mrn=eq.${mrn}` },
        () => load(),
      )
      .subscribe();
    return () => {
      c = true;
      supabase.removeChannel(channel);
    };
  }, [mrn, complaint]);
  return rows;
}

export function useMeds(
  patientId: string | null | undefined,
  mrn: string,
  complaint?: string | null,
) {
  const [rows, setRows] = useState<MedRow[] | null>(null);
  useEffect(() => {
    if (!patientId) {
      setRows([]);
      return;
    }
    let c = false;
    const load = () =>
      supabase
        .from("medication_orders")
        .select(
          "id, medication_name, drug_name, medication, dose, route, status, administered_at, dispensed_at, created_at",
        )
        .or(`patient_id.eq.${patientId},patient_mrn.eq.${mrn},mrn.eq.${mrn}`)
        .order("created_at", { ascending: false })
        .then(({ data }) => {
          if (c) return;
          const all = ((data as any[]) ?? []).map((r) => ({
            ...r,
            // Prefer the official administered_at timestamp; fall back to
            // dispensed_at for legacy rows that never reached "Administered".
            administered_at: r.administered_at ?? r.dispensed_at,
          })) as MedRow[];
          // Gate: only meds whose status reads "Administered" (cascade final
          // state) are visible in the chart. Anything still Ordered / Pending
          // Verification / Dispensed stays hidden until final administration.
          const released = all.filter((r) => {
            const s = (r.status ?? "").toLowerCase();
            return s === "administered";
          });
          if (released.length > 0) setRows(released);
          else setRows([]);
          // No administered meds yet — show empty. Never surface fallback
          // "Administered" rows; the chart mirrors the pharmacy queue
          // exactly (only rows with status === "Administered" are visible).
        });
    load();
    const channel = supabase
      .channel(`meds-${patientId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "medication_orders" }, () =>
        load(),
      )
      .subscribe();
    return () => {
      c = true;
      supabase.removeChannel(channel);
    };
  }, [patientId, mrn, complaint]);
  return rows;
}

export function useNotes(mrn: string, refreshKey: number) {
  const [rows, setRows] = useState<NoteRow[] | null>(null);
  useEffect(() => {
    let c = false;
    supabase
      .from("provider_notes")
      .select("id, author_name, author_role, note_type, content, signed_at")
      .eq("patient_mrn", mrn)
      .order("signed_at", { ascending: false })
      .then(({ data }) => {
        if (!c) setRows((data as NoteRow[]) ?? []);
      });
    return () => {
      c = true;
    };
  }, [mrn, refreshKey]);
  return [rows, setRows] as const;
}

export function useRadiology(mrn: string) {
  const [rows, setRows] = useState<RadRow[] | null>(null);
  useEffect(() => {
    let c = false;
    const load = () =>
      // radiology_orders is not yet in the generated Supabase types
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase.from("radiology_orders") as any)
        .select(
          "id, exam_type, modality, body_part, snomed_code, contrast, status, report_text, impression, ordered_at, resulted_at, requested_by, created_at, image_url",
        )
        .eq("patient_mrn", mrn)
        .order("ordered_at", { ascending: false })
        .then(({ data }: { data: RadRow[] | null }) => {
          if (c) return;
          setRows((data ?? []) as RadRow[]);
        });
    load();
    const channel = supabase
      .channel(`rad-${mrn}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "radiology_orders",
          filter: `patient_mrn=eq.${mrn}`,
        },
        () => load(),
      )
      .subscribe();
    return () => {
      c = true;
      supabase.removeChannel(channel);
    };
  }, [mrn]);
  return rows;
}

/** Cultures, urinalysis and similar tests actually ordered for the patient, in any status. */
export function useMicrobiology(mrn: string) {
  const [rows, setRows] = useState<Array<{
    id: string;
    test_type: string;
    status: string | null;
  }> | null>(null);
  useEffect(() => {
    let cancelled = false;
    setRows(null);
    void supabase
      .from("lab_orders")
      .select("id, test_type, status")
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .then(({ data }) => {
        if (cancelled) return;
        setRows(
          (data ?? []).filter((r) =>
            /culture|urinalysis|urine wbc|gram stain|\bpcr\b|influenza|covid|difficile/i.test(
              r.test_type,
            ),
          ),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [mrn]);
  return rows;
}
