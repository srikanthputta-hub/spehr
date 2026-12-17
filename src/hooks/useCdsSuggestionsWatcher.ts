/**
 * CDS suggestions watcher. Mount once from `src/routes/__root.tsx`.
 *
 * Listens for the `nlp:approved` window event (already fired by the NLP
 * approval trail), reads the latest approved SNOMED codes for the MRN,
 * matches them against CDS triggers, and persists per-MRN suggestions to
 * `localStorage["spehr.cds.suggestions.${mrn}"]`. Fires a `spehr:cds`
 * window event so open chart views update immediately.
 *
 * One suggestion per trigger per admission. A new admission for the same
 * MRN clears prior entries (detected via `patients.admission_time`).
 *
 * Two data-driven kinds join the four built-in order sets (value_set_uses):
 *   - order_set_suggestion: an order set defined as data (label, severity, coded items), triggered by its own set's
 *     codes and by any order_set_trigger row naming its id.
 *   - care_gap: an admitted patient with a current diagnosis in one set and no order from another (src/lib/care-gaps.ts).
 * Both are stored in the same per-admission payload (deduped the same way) and, being new, are also written once per
 * admission to `cds_suggestions`, which the chart's CDS button and protocol modal read (dismiss there sets
 * `dismissed`; a dismissed or already-shown suggestion is never written again for that admission). The built-in
 * order sets are stored exactly as before and are not written there.
 */

import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { ensureValueSetsLoaded, loadAllPublishedValueSets } from "@/lib/safety-alerts-engine";
import {
  matchTriggers,
  ORDER_SETS,
  firstTriggerCode,
  CODE_DISPLAY,
  DEFAULT_ORDER_SET_TRIGGER_USES,
  setAcsCodes,
  setInfectionCodes,
  setSepticShockCodes,
  dataOrderSetsFrom,
  matchDataOrderSets,
  type DataOrderSet,
} from "@/lib/cds-order-sets";
import {
  loadConsumerSets,
  loadValueSetUses,
  triggerCodesOf,
  usesOfType,
} from "@/lib/value-set-uses";
import {
  CARE_GAPS_CONSUMER,
  careGapSuggestion,
  careGapSuggestionId,
  loadCareGapsForMrn,
  type CareGapSet,
} from "@/lib/care-gaps";

/**
 * Order-set trigger codes come from published value sets, and which set triggers which order set is data:
 * `value_set_uses` rows of use_type "order_set_trigger" ({ order_set_id, findings_only }); the set's codes are read as
 * bound to the row's consumer. The built-in rows (`DEFAULT_ORDER_SET_TRIGGER_USES`) are the fallback:
 *   - ACS: the "Chest pain" set (findings only: it also holds disorders such as breast pain) and, if one is ever
 *     published, "Acute Coronary Syndrome Presentations".
 *   - Infection workup: the "Fever" set (findings only).
 *   - Sepsis bundle: "Sepsis Indicators" (as bound to the Safety Alerts Engine).
 * With findings_only, only SNOMED "(finding)" concepts trigger a suggestion; a named disorder in the same set does not.
 */
let triggersHydratedAt = 0;
let triggersHydratePromise: Promise<void> | null = null;
const TRIGGER_TTL_MS = 5 * 60_000;

/** Codes per order-set id, from the enabled trigger uses whose order_set_id passes `filter`. */
async function triggerCodesByOrderSet(
  filter: (id: string) => boolean,
  dataIds?: ReadonlySet<string>,
): Promise<Map<string, string[]>> {
  const uses = (await usesOfType("order_set_trigger", DEFAULT_ORDER_SET_TRIGGER_USES)).filter((u) =>
    filter(u.config.order_set_id),
  );
  const consumers = [...new Set(uses.map((u) => u.consumer))];
  const loaded = await Promise.all(consumers.map((c) => loadConsumerSets(c)));
  const setsBy = new Map(consumers.map((c, i) => [c, loaded[i]]));
  const out = new Map<string, string[]>();
  for (const u of uses) {
    const row = setsBy.get(u.consumer)?.get(u.value_set_name);
    if (!row) continue;
    const id = u.config.order_set_id;
    if (!ORDER_SETS[id]) {
      // a data-defined order set picks this row up itself (dataOrderSetTriggers)
      if (!dataIds?.has(id))
        console.warn(`[cds] value_set_uses names an unknown order set "${id}"; ignored`);
      continue;
    }
    out.set(id, [...(out.get(id) ?? []), ...triggerCodesOf(row, u.config.findings_only)]);
  }
  return out;
}

async function hydrateTriggerCodes(): Promise<void> {
  if (triggersHydratedAt && Date.now() - triggersHydratedAt < TRIGGER_TTL_MS) return;
  if (triggersHydratePromise) return triggersHydratePromise;
  triggersHydratePromise = (async () => {
    // Sepsis-bundle codes are read fresh for each patient (processMrn), as before.
    const by = await triggerCodesByOrderSet((id) => id !== "sepsis-bundle");
    const acs = by.get("acs") ?? [];
    const infection = by.get("infection-workup") ?? [];
    const shock = by.get("septic-shock") ?? [];
    if (acs.length > 0) setAcsCodes(acs);
    if (infection.length > 0) setInfectionCodes(infection);
    if (shock.length > 0) setSepticShockCodes(shock);
    triggersHydratedAt =
      acs.length > 0 || infection.length > 0 || shock.length > 0 ? Date.now() : 0;
  })().finally(() => {
    triggersHydratePromise = null;
  });
  return triggersHydratePromise;
}

/** A published set by name: as bound to `consumer`, else the published library set of that name. */
export async function setResolverFor(
  consumer: string,
): Promise<(name: string) => CareGapSet | undefined> {
  const [bound, lib] = await Promise.all([loadConsumerSets(consumer), loadAllPublishedValueSets()]);
  return (name) =>
    (bound.get(name) as CareGapSet | undefined) ??
    (lib.find((v) => v.name === name) as CareGapSet | undefined);
}

/**
 * The data-defined order sets and their trigger codes: each order_set_suggestion row's own set (findings_only as
 * configured), plus every order_set_trigger row that names a data-defined id. Sets are read as bound to the row's
 * consumer, else from the published library. Never throws.
 */
async function dataOrderSetTriggers(): Promise<{
  defs: Map<string, DataOrderSet>;
  triggers: Map<string, Set<string>>;
}> {
  const triggers = new Map<string, Set<string>>();
  try {
    const suggestionUses = await usesOfType("order_set_suggestion", []);
    const defs = dataOrderSetsFrom(suggestionUses);
    if (defs.size === 0) return { defs, triggers };
    const triggerUses = (
      await usesOfType("order_set_trigger", DEFAULT_ORDER_SET_TRIGGER_USES)
    ).filter((u) => defs.has(u.config.order_set_id));
    const rows = [
      ...suggestionUses.map((u) => ({
        consumer: u.consumer,
        name: u.value_set_name,
        id: u.config.order_set_id,
        findingsOnly: u.config.findings_only,
      })),
      ...triggerUses.map((u) => ({
        consumer: u.consumer,
        name: u.value_set_name,
        id: u.config.order_set_id,
        findingsOnly: u.config.findings_only,
      })),
    ].filter((r) => defs.has(r.id));
    const consumers = [...new Set(rows.map((r) => r.consumer))];
    const resolvers = new Map(
      await Promise.all(consumers.map(async (c) => [c, await setResolverFor(c)] as const)),
    );
    for (const r of rows) {
      const set = resolvers.get(r.consumer)?.(r.name);
      if (!set) continue;
      const codes = triggerCodesOf(set, r.findingsOnly);
      if (codes.length === 0) continue;
      const into = triggers.get(r.id) ?? new Set<string>();
      for (const c of codes) into.add(c);
      triggers.set(r.id, into);
    }
    return { defs, triggers };
  } catch (e) {
    console.warn("[cds] data order sets unavailable", e);
    return { defs: new Map(), triggers };
  }
}

/** A row for `cds_suggestions` (what the chart's CDS button reads). */
type ChartSuggestion = {
  suggestion_id: string;
  label: string;
  severity: string;
  items: string[];
  trigger_code: string | null;
  trigger_display: string | null;
};

/**
 * Write each suggestion to `cds_suggestions` unless that patient already has one with the same id for this admission
 * (shown, or dismissed: either way it is not shown again). Never throws.
 */
export async function mirrorToChart(
  mrn: string,
  admissionKey: string | null,
  rows: ChartSuggestion[],
): Promise<void> {
  const key = admissionKey ?? "none";
  for (const r of rows) {
    try {
      const { data: prior } = await supabase
        .from("cds_suggestions")
        .select("id")
        .eq("mrn", mrn)
        .eq("suggestion_id", r.suggestion_id)
        .eq("admission_key", key)
        .limit(1);
      if (Array.isArray(prior) && prior.length > 0) continue;
      const { error } = await supabase.from("cds_suggestions").insert({
        mrn,
        admission_key: key,
        dismissed: false,
        ...r,
      });
      if (error) console.warn("[cds] could not save the suggestion", error.message);
    } catch (e) {
      console.warn("[cds] could not save the suggestion", e);
    }
  }
}

type StoredSuggestion = {
  id: string;
  firedAt: string;
  dismissed?: boolean;
  triggerCode?: string;
  triggerDisplay?: string;
};

type StoredPayload = {
  version: 1;
  admissionKey: string | null;
  suggestions: StoredSuggestion[];
};

function storageKey(mrn: string) {
  return `spehr.cds.suggestions.${mrn}`;
}

function readStored(mrn: string): StoredPayload | null {
  try {
    const raw = window.localStorage.getItem(storageKey(mrn));
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (j?.version !== 1) return null;
    return j as StoredPayload;
  } catch {
    return null;
  }
}

function writeStored(mrn: string, payload: StoredPayload) {
  try {
    window.localStorage.setItem(storageKey(mrn), JSON.stringify(payload));
    window.dispatchEvent(new CustomEvent("spehr:cds", { detail: { mrn } }));
  } catch {
    /* noop */
  }
}

/** The codes on a patients row's `snomed_codes` (text[]), trimmed, empties dropped. Pure. */
export function patientSnomedCodes(row: unknown): string[] {
  const arr =
    row && typeof row === "object" ? (row as { snomed_codes?: unknown }).snomed_codes : null;
  return (Array.isArray(arr) ? arr : []).map((c) => String(c ?? "").trim()).filter(Boolean);
}

/**
 * Evaluate the order-set triggers for a patient from their approved NLP codes and current conditions, then their care
 * gaps. Each step's failure is logged and does not stop the other.
 */
export async function processCdsForMrn(mrn: string) {
  await processMrn(mrn).catch((err) => console.warn("[cds] processMrn failed", err));
  await processCareGaps(mrn).catch((err) => console.warn("[cds] care gaps failed", err));
}

/**
 * Care gaps for an ADMITTED patient: each open gap becomes one suggestion per admission (stored with the order-set
 * suggestions, id `care-gap:<gap_key>`) and is written to cds_suggestions for the chart.
 */
async function processCareGaps(mrn: string) {
  const { data: pat } = await supabase
    .from("patients")
    .select("status, admission_time, snomed_codes")
    .eq("mrn", mrn)
    .order("admission_time", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (String((pat as { status?: unknown } | null)?.status ?? "").toLowerCase() !== "admitted")
    return;
  const gaps = (
    await loadCareGapsForMrn(
      mrn,
      {
        client: supabase,
        loadUses: () => loadValueSetUses(),
        resolveSets: () => setResolverFor(CARE_GAPS_CONSUMER),
      },
      pat as { snomed_codes?: unknown },
    )
  ).filter((g) => g.status === "open");
  if (gaps.length === 0) return;
  const admissionKey = (pat?.admission_time as string | null | undefined) ?? null;
  const prior = readStored(mrn);
  const base: StoredPayload =
    prior && prior.admissionKey === admissionKey
      ? prior
      : { version: 1, admissionKey, suggestions: [] };
  const existing = new Set(base.suggestions.map((s) => s.id));
  const now = new Date().toISOString();
  const fresh: ChartSuggestion[] = [];
  for (const g of gaps) {
    const id = careGapSuggestionId(g.gapKey);
    if (existing.has(id)) continue;
    existing.add(id);
    base.suggestions.push({
      id,
      firedAt: now,
      triggerCode: g.condition.code,
      triggerDisplay: g.condition.display,
    });
    fresh.push(careGapSuggestion(g));
  }
  if (fresh.length === 0) return;
  writeStored(mrn, base);
  await mirrorToChart(mrn, admissionKey, fresh);
}

async function processMrn(mrn: string) {
  // 1. Value sets (cached for 5 minutes), wired to order sets by value_set_uses; then the data-defined order sets.
  const data = await dataOrderSetTriggers();
  const dataIds = new Set(data.defs.keys());
  const [, bundle] = await Promise.all([
    hydrateTriggerCodes(),
    triggerCodesByOrderSet((id) => id === "sepsis-bundle", dataIds),
  ]);
  const sepsis = new Set<string>(bundle.get("sepsis-bundle") ?? []);
  // The matcher takes a high-acuity set but no order set uses it.
  const highAcuity = new Set<string>();

  // 2. Approved SNOMED codes for this MRN.
  const { data: audit } = await supabase
    .from("nlp_audit_logs")
    .select("standardized_output")
    .eq("patient_mrn", mrn)
    .eq("status", "approved")
    .order("updated_at", { ascending: false })
    .limit(5);
  const codes = new Set<string>();
  for (const row of audit ?? []) {
    const so = row.standardized_output;
    const soObj = so && typeof so === "object" && !Array.isArray(so) ? so : {};
    const arr = Array.isArray(soObj["SNOMED CT"])
      ? soObj["SNOMED CT"]
      : Array.isArray(soObj.snomed)
        ? soObj.snomed
        : [];
    for (const c of arr) if (typeof c === "string") codes.add(c.trim());
  }

  // 2b. The patient's current coded conditions (this encounter's diagnoses), which is where the app's real
  // coding lives. The audit rows above use an older key shape and are usually still pending.
  const { data: condRows } = await supabase
    .from("conditions")
    .select("snomed_code")
    .eq("mrn", mrn)
    .eq("category", "encounter-diagnosis")
    .eq("clinical_status", "active");
  for (const r of condRows ?? []) {
    const c = String((r as { snomed_code?: string | null }).snomed_code ?? "").trim();
    if (c) codes.add(c);
  }

  // 2c + 3. The patient row: its admission codes (patients.snomed_codes, text[]: where acute-pathway codes such as
  // ACS and febrile neutropenia live, often with no conditions row) are added AFTER the codes above, so a patient
  // whose codes were all there gets the same suggestions and trigger codes as before. And the admission anchor,
  // which clears stale suggestions when the MRN is re-admitted.
  const { data: pat } = await supabase
    .from("patients")
    .select("admission_time, snomed_codes")
    .eq("mrn", mrn)
    .order("admission_time", { ascending: false })
    .limit(1)
    .maybeSingle();
  for (const c of patientSnomedCodes(pat)) codes.add(c);
  if (codes.size === 0) return;
  const admissionKey = (pat?.admission_time as string | null | undefined) ?? null;

  // 4. Merge with stored payload (dedupe per trigger per admission).
  const fired = matchTriggers(Array.from(codes), sepsis, highAcuity);
  const dataFired = matchDataOrderSets(Array.from(codes), data.triggers, data.defs);
  if (fired.length === 0 && dataFired.length === 0) return;

  const prior = readStored(mrn);
  const base: StoredPayload =
    prior && prior.admissionKey === admissionKey
      ? prior
      : { version: 1, admissionKey, suggestions: [] };
  const existing = new Set(base.suggestions.map((s) => s.id));
  let changed = base !== prior;
  const now = new Date().toISOString();
  const codeList = Array.from(codes);
  for (const id of fired) {
    if (!ORDER_SETS[id]) continue;
    if (existing.has(id)) continue;
    const trigCode = firstTriggerCode(codeList, id, sepsis, highAcuity);
    const trigDisplay = trigCode ? CODE_DISPLAY[trigCode] : undefined;
    base.suggestions.push({
      id,
      firedAt: now,
      ...(trigCode ? { triggerCode: trigCode } : {}),
      ...(trigDisplay ? { triggerDisplay: trigDisplay } : {}),
    });
    existing.add(id);
    changed = true;
  }
  // Septic Shock supersedes Sepsis Bundle even if the base was stored earlier.
  if (existing.has("septic-shock") && existing.has("sepsis-bundle")) {
    base.suggestions = base.suggestions.filter((s) => s.id !== "sepsis-bundle");
    changed = true;
  }
  // Data-defined order sets, after the built-ins: same dedupe, and written to the chart's suggestions.
  const fresh: ChartSuggestion[] = [];
  for (const { id, triggerCode } of dataFired) {
    const def = data.defs.get(id);
    if (!def || existing.has(id)) continue;
    const trigDisplay = CODE_DISPLAY[triggerCode];
    base.suggestions.push({
      id,
      firedAt: now,
      triggerCode,
      ...(trigDisplay ? { triggerDisplay: trigDisplay } : {}),
    });
    existing.add(id);
    changed = true;
    fresh.push({
      suggestion_id: id,
      label: def.label,
      severity: def.severity,
      items: def.items,
      trigger_code: triggerCode,
      trigger_display: trigDisplay ?? null,
    });
  }
  // The built-in order sets that fired are written to the chart's suggestions too (the chart's CDS button reads
  // cds_suggestions, not the browser storage above). mirrorToChart never writes one the patient already has for this
  // admission, shown or dismissed, so firing again on every chart open is safe.
  const builtIn: ChartSuggestion[] = [];
  for (const id of fired) {
    const set = ORDER_SETS[id];
    if (!set) continue;
    if (id === "sepsis-bundle" && fired.includes("septic-shock")) continue;
    const trigCode = firstTriggerCode(codeList, id, sepsis, highAcuity);
    builtIn.push({
      suggestion_id: id,
      label: set.label,
      severity: set.severity,
      items: set.items,
      trigger_code: trigCode ?? null,
      trigger_display: (trigCode ? CODE_DISPLAY[trigCode] : undefined) ?? null,
    });
  }
  if (changed) writeStored(mrn, base);
  const toChart = [...builtIn, ...fresh];
  if (toChart.length > 0) await mirrorToChart(mrn, admissionKey, toChart);
}

export function useCdsSuggestionsWatcher() {
  useEffect(() => {
    void ensureValueSetsLoaded().catch(() => {});
    void hydrateTriggerCodes().catch(() => {});
    const onApproved = (e: Event) => {
      const mrn = (e as CustomEvent).detail?.mrn;
      if (!mrn) return;
      void processCdsForMrn(String(mrn));
    };
    window.addEventListener("nlp:approved", onApproved as EventListener);
    return () => window.removeEventListener("nlp:approved", onApproved as EventListener);
  }, []);
}
