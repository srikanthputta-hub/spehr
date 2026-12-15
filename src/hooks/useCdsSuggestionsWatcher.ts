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
 */

import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { ensureValueSetsLoaded } from "@/lib/safety-alerts-engine";
import {
  matchTriggers,
  ORDER_SETS,
  firstTriggerCode,
  CODE_DISPLAY,
  DEFAULT_ORDER_SET_TRIGGER_USES,
  setAcsCodes,
  setInfectionCodes,
  setSepticShockCodes,
} from "@/lib/cds-order-sets";
import { loadConsumerSets, triggerCodesOf, usesOfType } from "@/lib/value-set-uses";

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

/** Evaluate the order-set triggers for a patient from their approved NLP codes and current conditions. */
export async function processCdsForMrn(mrn: string) {
  return processMrn(mrn);
}

async function processMrn(mrn: string) {
  // 1. Value sets (cached for 5 minutes), wired to order sets by value_set_uses.
  const [, bundle] = await Promise.all([
    hydrateTriggerCodes(),
    triggerCodesByOrderSet((id) => id === "sepsis-bundle"),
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
  if (fired.length === 0) return;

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
  if (changed) writeStored(mrn, base);
}

export function useCdsSuggestionsWatcher() {
  useEffect(() => {
    void ensureValueSetsLoaded().catch(() => {});
    void hydrateTriggerCodes().catch(() => {});
    const onApproved = (e: Event) => {
      const mrn = (e as CustomEvent).detail?.mrn;
      if (!mrn) return;
      void processMrn(String(mrn)).catch((err) => console.warn("[cds] processMrn failed", err));
    };
    window.addEventListener("nlp:approved", onApproved as EventListener);
    return () => window.removeEventListener("nlp:approved", onApproved as EventListener);
  }, []);
}
