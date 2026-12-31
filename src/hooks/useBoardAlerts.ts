import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useLiveRead, useOpenCriticals } from "@/hooks/useWorklists";
import {
  clinicalAlerts,
  worstSeverity,
  type AlertSeverity,
  type ClinicalAlert,
} from "@/lib/clinical-alert";
import { lastVitals, type VitalsPatient } from "@/lib/vitals";
import {
  loadBoardExtras,
  type BoardExtras,
} from "../../supabase/functions/_shared/operations-uses";

const RETRY_MS = 30_000;

export interface BoardPatient {
  mrn: string;
  chief_complaint: string | null;
  diagnosis: string | null;
  /** What the shared vitals model reads from; null until the patient record has loaded. */
  vitals: VitalsPatient | null;
}

/**
 * The alerts of a clinical board. Both boards use this, so the same patient shows the same alerts on each. Everything
 * an alert depends on that could not be read is named in `problem`: without it a missing alert looks like good news.
 */
export function useBoardAlerts(
  facility: string,
  /** The patients on the board with their diagnosis codes. */
  coded: Array<{ mrn: string; snomed_codes: string[] | null }>,
  now: number,
) {
  const [rules, setRules] = useState<{
    key: string;
    byMrn: Map<string, BoardExtras>;
    failed: string[];
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Read again only when the patients or their codes change, not on every update of a patient, or after a failure.
  const codeKey = coded
    .map((p) => `${p.mrn}:${(p.snomed_codes ?? []).join(",")}`)
    .sort()
    .join("|");
  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const failed: string[] = [];
    void loadBoardExtras(supabase, coded, undefined, (m) => failed.push(m)).then((byMrn) => {
      if (cancelled) return;
      setRules({ key: codeKey, byMrn, failed });
      if (failed.length) retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
    });
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeKey, attempt]);

  const criticals = useOpenCriticals(facility);
  const safety = useLiveRead(
    `safety-alerts:${facility}`,
    async () => {
      const { data, error } = await supabase
        .from("clinical_safety_alerts")
        .select("mrn")
        .eq("facility_name", facility)
        .eq("status", "Pending Review");
      if (error) throw new Error(error.message);
      return new Set((data ?? []).map((r) => r.mrn));
    },
    ["clinical_safety_alerts"],
  );

  const alertsFor = useCallback(
    (p: BoardPatient): ClinicalAlert[] =>
      clinicalAlerts({
        complaint: p.chief_complaint,
        diagnosis: p.diagnosis,
        vitals: lastVitals(p.vitals, now),
        coded: rules?.byMrn.get(p.mrn)?.alerts,
        openCriticals: criticals.data?.filter((c) => c.mrn === p.mrn).length,
      }),
    [now, rules, criticals.data],
  );
  const safetyMrns = useMemo(() => safety.data ?? new Set<string>(), [safety.data]);
  /** The severity that colours a row: a medication safety alert waiting for review is always critical. */
  const severityOf = useCallback(
    (p: BoardPatient): AlertSeverity =>
      safetyMrns.has(p.mrn) ? "critical" : worstSeverity(alertsFor(p)),
    [safetyMrns, alertsFor],
  );

  const missing = [
    rules?.failed.length && "coded diagnosis alerts",
    criticals.error && "critical results",
    safety.error && "medication safety alerts",
  ].filter((m): m is string => !!m);
  return {
    alertsFor,
    severityOf,
    safetyMrns,
    tasksOf: (mrn: string) => rules?.byMrn.get(mrn)?.tasks ?? [],
    /** What the board says when some alerts could not be read, or null. */
    problem: missing.length
      ? `Could not read: ${missing.join(", ")}. The alerts below may be incomplete.`
      : null,
    /** Reads again what `problem` names, and nothing else. */
    retry: () => {
      if (rules?.failed.length) setAttempt((n) => n + 1);
      if (criticals.error) void criticals.refresh();
      if (safety.error) void safety.refresh();
    },
    /** True once everything an alert depends on has been read, so that no alert can be stated. */
    complete: rules?.key === codeKey && !missing.length && !!criticals.data && !!safety.data,
  };
}
