/**
 * Everything the chart's tabs show, read once per open chart and kept live. One place, so the summary, the tabs, the
 * timeline and the printed summary cannot disagree, and a read that fails is reported instead of looking like "none".
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { CdsSuggestionRow } from "@/components/patient/CdsProtocolModal";
import { setResolverFor } from "@/hooks/useCdsSuggestionsWatcher";
import { currentVitals, useVitalsClock } from "@/hooks/useVitals";
import { supabase } from "@/integrations/supabase/client";
import { CARE_GAPS_CONSUMER, loadCareGapsForMrn, type CareGapResult } from "@/lib/care-gaps";
import { useProblemList, type Problem } from "@/lib/problem-list";
import type { VitalsReading } from "@/lib/vitals";
import { loadValueSetUses } from "@/lib/value-set-uses";
import type {
  AlertRow,
  GivenDoseRow,
  LabRow,
  MedOrderRow,
  NoteRow,
  PatientRecord,
  RadRow,
} from "@/components/chart/types";

/** Rows of one table: null until read. After a failed refresh the last rows stay, with the error beside them. */
export interface Loaded<T> {
  rows: T[] | null;
  error: string | null;
  reload: () => void;
}

type Reply = { data: unknown; error: { message: string } | null };

function useLive<T>(
  topic: string,
  read: () => PromiseLike<Reply>,
  watch: { table: string; filter?: string } | null,
): Loaded<T> {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  const latest = useRef(0);
  const reload = useCallback(() => {
    const mine = ++latest.current;
    const settle = (r: Reply) => {
      if (mine !== latest.current) return;
      if (r.error) return setError(r.error.message);
      setError(null);
      setRows((r.data ?? []) as T[]);
    };
    readRef
      .current()
      .then(settle, (e) =>
        settle({ data: null, error: { message: e instanceof Error ? e.message : "Read failed" } }),
      );
  }, []);
  const table = watch?.table;
  const filter = watch?.filter;
  useEffect(() => {
    setRows(null);
    reload();
    const stop = () => {
      latest.current++;
    };
    if (!table) return stop;
    const channel = supabase
      .channel(topic)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table, ...(filter ? { filter } : {}) },
        reload,
      )
      .subscribe();
    return () => {
      stop();
      void supabase.removeChannel(channel);
    };
  }, [topic, table, filter, reload]);
  return { rows, error, reload };
}

const RELEASED = /^(reported|resulted|completed)$/i;

export interface ChartActions {
  openOrders: () => void;
  openDischarge: () => void;
  openProtocol: () => void;
  /** Opens a tab or a section by its anchor. */
  goTo: (anchor: string) => void;
}

export interface ChartValue extends ChartActions {
  patient: PatientRecord;
  /** Every laboratory order; `created_at` is the release time of a released one. */
  labs: Loaded<LabRow>;
  /** Only released results with a value. Everything that shows a value uses this. */
  results: LabRow[] | null;
  meds: Loaded<MedOrderRow>;
  /** Repeat doses; the first dose of an order is on the order. */
  doses: Loaded<GivenDoseRow>;
  imaging: Loaded<RadRow>;
  notes: Loaded<NoteRow>;
  alerts: Loaded<AlertRow>;
  cds: Loaded<CdsSuggestionRow>;
  careGaps: CareGapResult[] | null;
  problems: Problem[];
  /** Discharge time in ms, or null while the patient is in hospital. */
  dischargedAt: number | null;
  ready: boolean;
}

const Ctx = createContext<ChartValue | null>(null);

export function useChart(): ChartValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useChart must be used inside ChartProvider");
  return v;
}

export function ChartProvider({
  patient,
  actions,
  children,
}: {
  patient: PatientRecord;
  actions: ChartActions;
  children: ReactNode;
}) {
  const { id, mrn } = patient;
  const byMrn = `patient_mrn=eq.${mrn}`;

  const labs = useLive<LabRow>(
    `labs-${mrn}`,
    () =>
      supabase
        .from("lab_orders")
        .select(
          "id, test_type, loinc_code, loinc_display, status, result_value, ordered_by, created_at, resulted_at",
        )
        .eq("patient_mrn", mrn)
        .order("created_at", { ascending: false })
        .then(({ data, error }) => ({
          error,
          data: data?.map((r) => ({
            ...r,
            // The lab's official release time wherever the chart shows when a result came.
            created_at: r.resulted_at ?? r.created_at,
            ordered_at: r.created_at,
          })),
        })),
    { table: "lab_orders", filter: byMrn },
  );
  const meds = useLive<MedOrderRow>(
    `meds-${id}`,
    () =>
      supabase
        .from("medication_orders")
        .select(
          "id, medication_name, drug_name, medication, dose, route, frequency, status, administered_at, approved_at, dispensed_at, administered_by, verified_by, ordering_physician, created_at",
        )
        .or(`patient_id.eq.${id},patient_mrn.eq.${mrn},mrn.eq.${mrn}`)
        .order("created_at", { ascending: false })
        .then(({ data, error }) => ({
          error,
          // Older rows that reached "Administered" without a time carry only the dispensing time.
          data: data?.map((r) => ({ ...r, administered_at: r.administered_at ?? r.dispensed_at })),
        })),
    { table: "medication_orders" },
  );
  const doses = useLive<GivenDoseRow>(
    `doses-${mrn}`,
    () =>
      supabase
        .from("mar_logs")
        .select("id, medication_order_id, given_at, given_by")
        .eq("patient_mrn", mrn)
        .not("medication_order_id", "is", null),
    null,
  );
  // mar_logs has no live updates, so a dose given from the worklist is read within a minute.
  const { reload: reloadDoses } = doses;
  useEffect(() => {
    const id = setInterval(reloadDoses, 60_000);
    return () => clearInterval(id);
  }, [reloadDoses]);
  const imaging = useLive<RadRow>(
    `rad-${mrn}`,
    () =>
      // radiology_orders is not completely described by the generated types
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase.from("radiology_orders") as any)
        .select(
          "id, exam_type, modality, body_part, snomed_code, contrast, status, report_text, impression, ordered_at, resulted_at, requested_by, created_at, image_url",
        )
        .eq("patient_mrn", mrn)
        .order("ordered_at", { ascending: false }),
    { table: "radiology_orders", filter: byMrn },
  );
  const notes = useLive<NoteRow>(
    `notes-${mrn}`,
    () =>
      supabase
        .from("provider_notes")
        .select("id, author_name, author_role, note_type, content, signed_at")
        .eq("patient_mrn", mrn)
        .order("signed_at", { ascending: false }),
    null,
  );
  const alerts = useLive<AlertRow>(
    `chart-alerts-${mrn}`,
    () =>
      supabase
        .from("clinical_safety_alerts")
        .select(
          "id, kind, drug, drug_b, allergy_name, family, severity, status, created_at, decided_at, decided_by, medication_order_id",
        )
        .eq("mrn", mrn)
        .order("created_at", { ascending: false }),
    { table: "clinical_safety_alerts", filter: `mrn=eq.${mrn}` },
  );
  const cds = useLive<CdsSuggestionRow>(
    `cds-${mrn}`,
    () =>
      supabase
        .from("cds_suggestions")
        .select("*")
        .eq("mrn", mrn)
        .eq("dismissed", false)
        .order("fired_at", { ascending: false })
        .limit(1)
        .then(({ data, error }) => ({
          error,
          data: data?.map((r) => ({ ...r, items: Array.isArray(r.items) ? r.items : [] })),
        })),
    { table: "cds_suggestions", filter: `mrn=eq.${mrn}` },
  );

  const [careGaps, setCareGaps] = useState<CareGapResult[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setCareGaps(null);
    void loadCareGapsForMrn(mrn, {
      client: supabase,
      loadUses: () => loadValueSetUses(),
      resolveSets: () => setResolverFor(CARE_GAPS_CONSUMER),
    }).then((g) => !cancelled && setCareGaps(g));
    return () => {
      cancelled = true;
    };
  }, [mrn]);

  const problems = useProblemList(patient);
  const results = useMemo(
    () => labs.rows?.filter((r) => RELEASED.test(r.status ?? "") && !!r.result_value) ?? null,
    [labs.rows],
  );
  const left = patient.discharge_time ? Date.parse(patient.discharge_time) : NaN;
  const value: ChartValue = {
    ...actions,
    patient,
    labs,
    results,
    meds,
    doses,
    imaging,
    notes,
    alerts,
    cds,
    careGaps,
    problems,
    dischargedAt: /^discharged$/i.test(patient.status ?? "") && !Number.isNaN(left) ? left : null,
    ready: [labs, meds, doses, imaging, notes, alerts].every(
      (l) => l.rows !== null || l.error !== null,
    ),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The time vital signs are read at, and the reading then. For a discharged patient both stop at discharge. */
export function useChartVitals(): { now: number; latest: VitalsReading | null } {
  const { patient, dischargedAt } = useChart();
  const clock = useVitalsClock();
  const now = dischargedAt === null ? clock : Math.min(clock, dischargedAt);
  return useMemo(() => ({ now, latest: currentVitals(patient, now) }), [patient, now]);
}

/** The time now, once a minute: enough for dose times, and it does not redraw the grid every four seconds. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
