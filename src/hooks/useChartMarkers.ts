import { useCallback } from "react";
import { useLiveRead } from "@/hooks/useWorklists";
import { MARKER_LIMIT, chartMarkers, loadMarkerRows, type ChartMarkers } from "@/lib/chart-markers";

/** The results, imaging and notes marks of the patients on a list, for both clinical boards. */
export function useChartMarkers(mrns: string[], now: number) {
  const key = [...new Set(mrns)].sort().join(",");
  const { data, error } = useLiveRead(
    `markers:${key}`,
    () => loadMarkerRows(key ? key.split(",") : []),
    ["lab_orders", "radiology_orders", "provider_notes"],
    120_000,
  );
  /** Null until they have been read. */
  const markersOf = useCallback(
    (mrn: string): ChartMarkers | null => (data ? chartMarkers(data, mrn, now) : null),
    [data, now],
  );
  return {
    markersOf,
    problem: error
      ? "Could not read: results, imaging and notes. Their marks may be missing or out of date."
      : data?.capped
        ? `Only the latest ${MARKER_LIMIT.toLocaleString("en-US")} results, reports or notes are marked.`
        : null,
  };
}
