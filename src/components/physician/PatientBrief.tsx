/** The selected patient in short, so that rounds need no trip to the chart: vital signs, results, imaging, medicines. */
import { useMemo } from "react";
import { InlineError } from "@/components/common/InlineError";
import { DetailSection } from "@/components/common/WorkQueue";
import { ResultValue } from "@/components/chart/badges";
import { buildAnalytes, isCriticalFlag, newAndCritical } from "@/components/chart/logic/results";
import { useBasket } from "@/components/orders/basket-store";
import { orderStatus } from "@/components/orders/ActiveOrders";
import { VitalSign } from "@/components/patient/VitalSign";
import { useLiveRead } from "@/hooks/useWorklists";
import { supabase } from "@/integrations/supabase/client";
import { differentialNote } from "@/lib/clinical-scenarios";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { isActive } from "@/lib/order-chart";
import { labOrderState, radOrderState } from "@/lib/order-status";
import { stillPending } from "@/lib/worklist-data";
import { VITAL_INFO, type VitalKey, type VitalsReading } from "@/lib/vitals";
import { cn } from "@/lib/utils";
import type { CensusPatient } from "./census";

const VITALS: VitalKey[] = ["bp", "hr", "rr", "spo2", "temp"];
const RESULTS_SHOWN = 6;
const LABS_READ = 60;

async function loadBrief(mrn: string) {
  const [labs, imaging, notes] = await Promise.all([
    supabase
      .from("lab_orders")
      .select(
        "id, test_type, loinc_code, status, result_value, ordered_by, created_at, resulted_at",
      )
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(LABS_READ),
    supabase
      .from("radiology_orders")
      .select("id, exam_type, status, impression, created_at, resulted_at")
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(10),
    supabase
      .from("provider_notes")
      .select("id, note_type, author_name, content, created_at, signed_at")
      .eq("patient_mrn", mrn)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  const failed = labs.error ?? imaging.error ?? notes.error;
  if (failed) throw new Error(failed.message);
  return { labs: labs.data ?? [], imaging: imaging.data ?? [], note: notes.data?.[0] ?? null };
}

export function PatientBrief({
  patient,
  reading,
  now,
}: {
  patient: CensusPatient;
  reading: VitalsReading | null;
  now: number;
}) {
  const { mrn } = patient;
  const { data, error, refresh } = useLiveRead(`brief:${mrn}`, () => loadBrief(mrn), [
    "lab_orders",
    "radiology_orders",
    "provider_notes",
  ]);
  const { chart, chartError } = useBasket(mrn);
  const results = useMemo(
    () =>
      newAndCritical(
        buildAnalytes(
          (data?.labs ?? [])
            .filter((l) => labOrderState(l.status) === "resulted" && l.result_value)
            .map((l) => ({ ...l, created_at: l.resulted_at ?? l.created_at })),
          patient.gender,
        ),
      ),
    [data, patient.gender],
  );
  // A critical or abnormal value is never folded away.
  const listed = results.filter((a, i) => i < RESULTS_SHOWN || a.latest.flag);
  const pending = [
    ...(data?.labs ?? []).filter(stillPending).map((l) => l.test_type),
    ...(data?.imaging ?? []).filter(stillPending).map((i) => i.exam_type),
  ];
  const reports = (data?.imaging ?? []).filter((i) => radOrderState(i.status) === "resulted");
  const meds = chart?.orders.filter((o) => o.kind === "med" && isActive(o));

  return (
    <>
      <DetailSection
        title={reading ? `Vital signs at ${formatCellTime(reading.at, now)}` : "Vital signs"}
      >
        {reading ? (
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5">
            {VITALS.map((k) => (
              <div key={k} className="flex items-baseline gap-1">
                <dt className="text-xs text-ink-3">{VITAL_INFO[k].label}</dt>
                <dd>
                  <VitalSign reading={reading} vital={k} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          "No reading yet"
        )}
      </DetailSection>

      {error && (
        <div className="border-b border-line p-3">
          <InlineError
            message={
              data
                ? "Results, imaging and notes could not be read again and may be out of date."
                : "Results, imaging and notes could not be read."
            }
            onRetry={() => void refresh()}
          />
        </div>
      )}
      {!data && !error && (
        <DetailSection title="Results">
          <span className="text-ink-3">Reading…</span>
        </DetailSection>
      )}
      {data && (
        <>
          <DetailSection title="Results">
            {results.length === 0 ? (
              <span className="text-ink-2">No laboratory result on the chart.</span>
            ) : (
              <table className="w-full tabular-nums">
                <thead className="sr-only">
                  <tr>
                    <th>Test</th>
                    <th>Result</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {listed.map((a) => (
                    <tr key={a.key}>
                      <td
                        className={cn(
                          "py-px pr-2 align-baseline",
                          isCriticalFlag(a.latest.flag) && "font-semibold",
                        )}
                      >
                        {a.name}
                      </td>
                      <td className="py-px pr-2 align-baseline">
                        <ResultValue result={a.latest} />
                      </td>
                      <td className="whitespace-nowrap py-px text-right align-baseline text-xs text-ink-3">
                        {formatCellTime(a.latest.at, now)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {results.length > listed.length && (
              <p className="text-xs text-ink-3">
                {results.length - listed.length} more within range, in the chart.
              </p>
            )}
            {data.labs.length === LABS_READ && (
              <p className="text-xs text-ink-3">From the latest {LABS_READ} laboratory orders.</p>
            )}
          </DetailSection>
          {reports.length > 0 && (
            <DetailSection title="Imaging">
              <ul className="space-y-1">
                {reports.map((r) => (
                  <li key={r.id}>
                    <span className="font-semibold">{r.exam_type}</span>{" "}
                    <span className="text-xs text-ink-3">
                      {formatCellTime(r.resulted_at ?? r.created_at, now)}
                    </span>
                    <span className="block text-ink-2">
                      {r.impression?.trim() || "No impression recorded"}
                    </span>
                  </li>
                ))}
              </ul>
            </DetailSection>
          )}
          <DetailSection title={`Pending${pending.length ? ` (${pending.length})` : ""}`}>
            {pending.length ? (
              pending.join(", ")
            ) : (
              <span className="text-ink-2">No test or exam is waited for.</span>
            )}
          </DetailSection>
        </>
      )}

      <DetailSection title={`Active medications${meds?.length ? ` (${meds.length})` : ""}`}>
        {!meds ? (
          <span className={chartError ? "text-warning" : "text-ink-3"}>
            {chartError ?? "Reading…"}
          </span>
        ) : meds.length === 0 ? (
          <span className="text-ink-2">None ordered.</span>
        ) : (
          <ul>
            {meds.map((m) => {
              const status = orderStatus(m);
              return (
                <li key={m.id} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    <span className="font-semibold">{m.name}</span>{" "}
                    {[m.dose, m.route, m.frequency].filter(Boolean).join(" ")}
                  </span>
                  <span className={cn("shrink-0 text-xs", status.className)}>{status.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </DetailSection>

      {data && (
        <DetailSection title="Last note">
          {data.note ? (
            <>
              <p className="text-xs text-ink-3">
                {data.note.note_type}, {data.note.author_name ?? "author not recorded"},{" "}
                {data.note.signed_at
                  ? `signed ${formatDateTime(data.note.signed_at)}`
                  : `unsigned, written ${formatDateTime(data.note.created_at)}`}
              </p>
              <p className="whitespace-pre-wrap">{data.note.content}</p>
            </>
          ) : (
            <span className="text-ink-2">No provider note on the chart.</span>
          )}
        </DetailSection>
      )}

      <details className="border-b border-line px-3 py-2 text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-ink-2">
          Diagnoses to consider
        </summary>
        <p className="mt-1 whitespace-pre-wrap">{differentialNote(patient)}</p>
        <p className="mt-1 text-xs text-ink-3">
          Suggested by fixed rules from the complaint and diagnosis. Not a signed note.
        </p>
      </details>
    </>
  );
}
