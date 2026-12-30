/**
 * What a patient list says about each chart without opening it: whether there are results, imaging reports and notes,
 * whether any are new or critical, and which tests are still out.
 */
import { supabase } from "@/integrations/supabase/client";
import { labOrderState, radOrderState } from "@/lib/order-status";
import { stillPending } from "@/lib/worklist-data";

/** Newer than this is marked as new: long enough to cover a night. */
export const NEW_HOURS = 12;
/** Most rows read of each kind; the database gives no more at once. */
export const MARKER_LIMIT = 1000;

export interface MarkerRow {
  patient_mrn: string;
  /** "Potassium", "Chest X-ray", "Progress Note". */
  name: string;
  /** When it was reported or signed; null while it is still waited for. */
  at: string | null;
}
export interface Marker {
  total: number;
  /** Names of what came in during the last NEW_HOURS hours, newest first. */
  fresh: string[];
  /** Names of what was ordered and has no result yet. */
  pending: string[];
}
export const MARKER_KINDS = ["results", "imaging", "notes"] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];
export type ChartMarkers = Record<MarkerKind, Marker>;
export type MarkerRows = Record<MarkerKind, MarkerRow[]> & {
  /** Not every row could be read at once, so the oldest are not marked. */
  capped: boolean;
};

const markerOf = (rows: MarkerRow[], mrn: string, now: number): Marker => {
  const mine = rows.filter((r) => r.patient_mrn === mrn);
  const done = mine
    .filter((r) => r.at !== null)
    .sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!));
  return {
    total: done.length,
    fresh: done.filter((r) => now - Date.parse(r.at!) < NEW_HOURS * 3_600_000).map((r) => r.name),
    pending: mine.filter((r) => r.at === null).map((r) => r.name),
  };
};

/** Pure: the marks of one patient. */
export const chartMarkers = (rows: MarkerRows, mrn: string, now: number): ChartMarkers => ({
  results: markerOf(rows.results, mrn, now),
  imaging: markerOf(rows.imaging, mrn, now),
  notes: markerOf(rows.notes, mrn, now),
});

/** Names and times only, never the reports themselves. Throws when one of the three could not be read. */
export async function loadMarkerRows(mrns: string[]): Promise<MarkerRows> {
  if (mrns.length === 0) return { results: [], imaging: [], notes: [], capped: false };
  const [labs, imaging, notes] = await Promise.all([
    supabase
      .from("lab_orders")
      .select("patient_mrn, test_type, status, created_at, resulted_at")
      .in("patient_mrn", mrns)
      .order("created_at", { ascending: false })
      .limit(MARKER_LIMIT),
    supabase
      .from("radiology_orders")
      .select("patient_mrn, exam_type, status, created_at, resulted_at")
      .in("patient_mrn", mrns)
      .order("created_at", { ascending: false })
      .limit(MARKER_LIMIT),
    supabase
      .from("provider_notes")
      .select("patient_mrn, note_type, created_at, signed_at")
      .in("patient_mrn", mrns)
      .order("created_at", { ascending: false })
      .limit(MARKER_LIMIT),
  ]);
  const failed = labs.error ?? imaging.error ?? notes.error;
  if (failed) throw new Error(failed.message);
  const lab = labs.data ?? [];
  const img = imaging.data ?? [];
  const note = notes.data ?? [];
  return {
    // A cancelled or rejected order is neither a result nor something to wait for.
    results: lab.flatMap((r) => {
      const done = labOrderState(r.status) === "resulted";
      return done || stillPending(r)
        ? [
            {
              patient_mrn: r.patient_mrn,
              name: r.test_type,
              at: done ? (r.resulted_at ?? r.created_at) : null,
            },
          ]
        : [];
    }),
    imaging: img.flatMap((r) => {
      const done = radOrderState(r.status) === "resulted";
      return done || stillPending(r)
        ? [
            {
              patient_mrn: r.patient_mrn,
              name: r.exam_type || "Imaging",
              at: done ? (r.resulted_at ?? r.created_at) : null,
            },
          ]
        : [];
    }),
    notes: note.map((r) => ({
      patient_mrn: r.patient_mrn,
      name: r.note_type,
      at: r.signed_at ?? r.created_at,
    })),
    capped: [lab, img, note].some((l) => l.length >= MARKER_LIMIT),
  };
}
