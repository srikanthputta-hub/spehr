import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { sortTiles, usesFor, type ValueSetUseOf } from "@/lib/value-set-uses";
import { patientSnomedCodes, type CodesClient } from "@/lib/patient-codes";
import { everyWhileVisible, shareReads } from "@/lib/share-reads";

/**
 * Cohort tiles — each counts CURRENTLY ADMITTED patients whose active
 * conditions, or admission codes on patients.snomed_codes (where AMI/ACS and
 * pneumonia live), include at least one SNOMED code from one published value set.
 * Which tiles exist is data: `value_set_uses` rows of use_type "cohort_tile"
 * for consumer COHORT_TILE_CONSUMER (the set is read by its library name).
 * The built-in tile, used when that table cannot answer, is High-Acuity:
 * the published `High Acuity ED Presentations` value set.
 *
 * Sibling cohorts (Diabetic / Respiratory / Cardiac / Sepsis) were removed
 * because their value sets are either not published or their codes are
 * never emitted by the current auto-coding pipeline, making them
 * structurally guaranteed to be zero rather than informative.
 *
 * Value-set codes refresh at most every 5 min; the admitted-patient count
 * refreshes every 60s while the tab is in view, from one patient list that all
 * the tiles share.
 */

// The published set's own name: no hyphen. (A hyphenated name here matched nothing, so the tile always read 0.)
export const HIGH_ACUITY_VS_NAME = "High Acuity ED Presentations";

export const COHORT_TILE_CONSUMER = "Cohort Counts Strip";

export const DEFAULT_COHORT_TILE_USES: ValueSetUseOf<"cohort_tile">[] = [
  {
    consumer: COHORT_TILE_CONSUMER,
    value_set_name: HIGH_ACUITY_VS_NAME,
    use_type: "cohort_tile",
    enabled: true,
    config: {
      tile_key: "high-acuity",
      label: "High-Acuity",
      subtitle: "High-Acuity ED Presentations value set",
      description:
        "chest pain, ischemic stroke, cardiac arrest, acute MI, anaphylaxis, acute respiratory failure, GI hemorrhage, altered mental status, cerebrovascular accident",
      order: 10,
    },
  },
];

export type CohortTile = {
  key: string;
  label: string;
  subtitle: string;
  description: string;
  /** The published set's library name (custom_value_sets.name). */
  valueSetName: string;
};

/**
 * Red is for a clinical state someone must act on: the high-acuity tile with patients in it. A cohort that only counts
 * a condition (heart failure, cancer), an empty tile and a loading one stay neutral.
 */
export function cohortIsUrgent(tileKey: string, count: number | null): boolean {
  return tileKey === "high-acuity" && (count ?? 0) > 0;
}

export function cohortTilesFromUses(uses: ValueSetUseOf<"cohort_tile">[]): CohortTile[] {
  return sortTiles(uses).map((u) => ({
    key: u.config.tile_key,
    label: u.config.label,
    subtitle: u.config.subtitle,
    description: u.config.description,
    valueSetName: u.value_set_name,
  }));
}

export const DEFAULT_COHORT_TILES: CohortTile[] = cohortTilesFromUses(DEFAULT_COHORT_TILE_USES);

/**
 * The names of the published library sets, or null when the read fails. Never throws. Exported for tests (client
 * injectable).
 */
export async function loadPublishedSetNames(
  client: CodesClient = supabase,
): Promise<Set<string> | null> {
  try {
    const { data, error } = await client
      .from("custom_value_sets")
      .select("name")
      .eq("status", "published");
    if (error || !Array.isArray(data)) return null;
    return new Set((data as Array<{ name?: unknown }>).map((r) => String(r?.name ?? "")));
  } catch {
    return null;
  }
}

/**
 * The tiles whose set is published: a tile seeded for a set still being authored (SPEHR Heart Failure, SPEHR
 * Malignant Neoplastic Disease) stays hidden until it is, instead of reading 0. When the names cannot be read
 * (`published` null) every tile is shown, as before. Pure.
 */
export function visibleCohortTiles(
  tiles: CohortTile[],
  published: Set<string> | null,
): CohortTile[] {
  if (!published) return tiles;
  return tiles.filter((t) => published.has(t.valueSetName));
}

/** The tiles to show (built-in until value_set_uses answers, and if it cannot); only tiles whose set is published. */
export function useCohortTiles(): CohortTile[] {
  const [tiles, setTiles] = useState<CohortTile[]>(DEFAULT_COHORT_TILES);
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      usesFor("cohort_tile", COHORT_TILE_CONSUMER, DEFAULT_COHORT_TILE_USES),
      loadPublishedSetNames(),
    ])
      .then(([uses, published]) => {
        if (!cancelled) setTiles(visibleCohortTiles(cohortTilesFromUses(uses), published));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return tiles;
}

const VS_TTL_MS = 5 * 60_000;
const codesCache = new Map<string, { at: number; codes: string[] }>();
const codesPromises = new Map<string, Promise<string[] | null>>();

/** The codes of a published set, or null when the read fails. A failure is not kept: the next refresh reads again. */
async function loadCohortCodes(valueSetName: string): Promise<string[] | null> {
  const hit = codesCache.get(valueSetName);
  if (hit && Date.now() - hit.at < VS_TTL_MS) return hit.codes;
  const pending = codesPromises.get(valueSetName);
  if (pending) return pending;
  const codesPromise = (async () => {
    const { data, error } = await supabase
      .from("custom_value_sets")
      .select("codes")
      .eq("name", valueSetName)
      .eq("status", "published")
      .maybeSingle();
    if (error) return null;
    const raw = (data?.codes ?? []) as Array<{ code?: string }>;
    const codes = new Set<string>();
    for (const entry of raw) {
      if (entry?.code) codes.add(String(entry.code).trim());
    }
    const out = Array.from(codes).filter(Boolean);
    codesCache.set(valueSetName, { at: Date.now(), codes: out });
    return out;
  })().finally(() => {
    codesPromises.delete(valueSetName);
  });
  codesPromises.set(valueSetName, codesPromise);
  return codesPromise;
}

export interface HighAcuityPatient {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  name: string | null;
  room: string | null;
}

export type CohortPatient = HighAcuityPatient;

type AdmittedRow = HighAcuityPatient & { snomed_codes?: unknown };

const shareAdmitted = shareReads<AdmittedRow[] | null>(30_000, (rows) => rows !== null);

/** Admitted patients with their admission codes; null when the read fails. */
async function readAdmitted(client: CodesClient, facility?: string): Promise<AdmittedRow[] | null> {
  let q = client
    .from("patients")
    .select("mrn, first_name, last_name, name, room, snomed_codes")
    .eq("status", "Admitted");
  if (facility) q = q.eq("facility_name", facility);
  const { data, error } = await q;
  return error ? null : ((data ?? []) as AdmittedRow[]);
}

/**
 * The admitted patients in a cohort: an active condition row with a set code, or a set code on the patient row's
 * snomed_codes. Sorted by last name. Null when a read fails. Exported for tests (client and code loader injectable).
 */
export async function loadAdmittedCohort(
  valueSetName: string,
  facilityName?: string,
  client: CodesClient = supabase,
  loadCodes: (name: string) => Promise<string[] | null> = loadCohortCodes,
): Promise<HighAcuityPatient[] | null> {
  const codes = await loadCodes(valueSetName);
  if (codes === null) return null;
  if (codes.length === 0) return [];
  const codeSet = new Set(codes);

  // 1) Currently-admitted patients (optionally facility-scoped), with their admission codes.
  const read = () => readAdmitted(client, facilityName);
  const admitted = await (client === supabase ? shareAdmitted(facilityName ?? "", read) : read());
  if (!admitted) return null;
  const byMrn = new Map<string, HighAcuityPatient>();
  const seen = new Set<string>();
  for (const r of admitted) {
    if (!r.mrn) continue;
    byMrn.set(r.mrn, {
      mrn: r.mrn,
      first_name: r.first_name,
      last_name: r.last_name,
      name: r.name,
      room: r.room,
    });
    if (patientSnomedCodes(r).some((c) => codeSet.has(c))) seen.add(r.mrn);
  }
  if (byMrn.size === 0) return [];

  // 2) Distinct admitted MRNs with an active condition in the set.
  const { data: conds, error: cerr } = await client
    .from("conditions")
    .select("mrn")
    .in("snomed_code", codes)
    .eq("clinical_status", "active")
    .in("mrn", Array.from(byMrn.keys()));
  if (cerr) return null;
  for (const r of (conds ?? []) as Array<{ mrn: string | null }>) {
    if (r.mrn && byMrn.has(r.mrn)) seen.add(r.mrn);
  }
  const matched = [...seen].map((m) => byMrn.get(m)!);
  matched.sort((a, b) => {
    const an = (a.last_name || a.name || "").toLowerCase();
    const bn = (b.last_name || b.name || "").toLowerCase();
    return an.localeCompare(bn);
  });
  return matched;
}

/** Admitted patients in one cohort tile's set, refreshed every `refreshMs`. Null patients after loading: not read. */
export function useCohort(valueSetName: string, facilityName?: string, refreshMs = 60_000) {
  const [patients, setPatients] = useState<HighAcuityPatient[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  useEffect(() => {
    let live = true;
    // The patients of another facility or set are not an answer for this one.
    setPatients(null);
    setLoading(true);
    const tick = async () => {
      try {
        const v = await loadAdmittedCohort(valueSetName, facilityName);
        if (!live) return;
        setPatients(v);
        setLastRefreshed(new Date());
      } catch {
        if (live) setPatients(null);
      } finally {
        if (live) setLoading(false);
      }
    };
    void tick();
    const stop = everyWhileVisible(() => void tick(), refreshMs);
    return () => {
      live = false;
      stop();
    };
  }, [valueSetName, facilityName, refreshMs]);

  const count = patients === null ? null : patients.length;
  return { count, patients, loading, lastRefreshed };
}

export function useHighAcuityCohort(facilityName?: string, refreshMs = 60_000) {
  return useCohort(HIGH_ACUITY_VS_NAME, facilityName, refreshMs);
}

/** @deprecated use useHighAcuityCohort */
export function useHighAcuityCount(refreshMs = 60_000) {
  const { count, loading, lastRefreshed } = useHighAcuityCohort(undefined, refreshMs);
  return { count, loading, lastRefreshed };
}
