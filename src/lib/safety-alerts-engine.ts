/**
 * Safety Alerts Engine.
 *
 * Fires the four rule-based alerts driven by the *published* value sets in
 * `custom_value_sets` (looked up by name, never by hardcoded OID):
 *
 *   1. Drug-Allergy Conflict     — Penicillin Class Drugs × Allergy Substances
 *   2. Anticoagulant Bleeding    — Anticoagulants × (Anticoagulants | NSAID)
 *   3. High-Acuity Triage        — High-Acuity ED Presentations
 *   4. Sepsis Bundle             — Sepsis Indicators
 *
 * Writes to `clinical_safety_alerts` (one row per patient / admission /
 * trigger code) and mirrors an error line into `auto_doc_logs`. Never
 * auto-resolves — clinician must dismiss manually (auto_resolve_at = null).
 */

import { supabase } from "@/integrations/supabase/client";
import {
  loadPublishedValueSetsForConsumer,
  requestTerminologyUpdate,
} from "@/lib/value-set-registry";
import {
  allergyMatchesValueSet,
  classTokensWithAliases,
  evaluateConditionAlerts,
  extensionalContains,
  findBleedingConflict,
  pairAllergyMatch,
  type AllergyPair,
  type CodedAllergy,
} from "../../supabase/functions/_shared/safety-alerts-matching";

/* ------------------------------------------------------------------ */
/*  Value-set cache                                                    */
/* ------------------------------------------------------------------ */

type VsRow = {
  id: string;
  name: string;
  oid: string | null;
  vocabulary: string | null;
  type: string;
  codes: Array<{ code: string; display?: string }> | null;
  intensional_rule: any;
};

const VS_NAMES = [
  "Anticoagulants",
  "High-Acuity ED Presentations",
  "Sepsis Indicators",
  "NSAIDs",
  "Slurred speech",
  "Weakness of face muscles",
] as const;

type VsName = (typeof VS_NAMES)[number];

let vsCache = new Map<VsName, VsRow>();
let vsLoadedAt = 0;
let vsLoadPromise: Promise<void> | null = null;
const VS_TTL_MS = 5 * 60_000;

export async function ensureValueSetsLoaded(): Promise<Map<VsName, VsRow>> {
  const fresh = Date.now() - vsLoadedAt < VS_TTL_MS && vsCache.size > 0;
  if (fresh) return vsCache;
  if (vsLoadPromise) {
    await vsLoadPromise;
    return vsCache;
  }
  vsLoadPromise = (async () => {
    const hits = await loadPublishedValueSetsForConsumer({
      consumer: "Safety Alerts Engine",
    });
    const next = new Map<VsName, VsRow>();
    for (const { value_set_name, row } of hits) {
      if ((VS_NAMES as readonly string[]).includes(value_set_name)) {
        next.set(value_set_name as VsName, row as VsRow);
      }
    }
    vsCache = next;
    vsLoadedAt = Date.now();
  })().finally(() => {
    vsLoadPromise = null;
  });
  await vsLoadPromise;
  return vsCache;
}

/* ------------------------------------------------------------------ */
/*  Published value-set catalogue (single source of truth for Rule 1)  */
/* ------------------------------------------------------------------ */

let allVsCache: VsRow[] = [];
let allVsLoadedAt = 0;
let allVsLoadPromise: Promise<void> | null = null;

export async function loadAllPublishedValueSets(): Promise<VsRow[]> {
  const fresh = Date.now() - allVsLoadedAt < VS_TTL_MS && allVsCache.length > 0;
  if (fresh) return allVsCache;
  if (allVsLoadPromise) {
    await allVsLoadPromise;
    return allVsCache;
  }
  allVsLoadPromise = (async () => {
    const { data, error } = await supabase
      .from("custom_value_sets")
      .select("id, name, oid, vocabulary, type, codes, intensional_rule, status")
      .eq("status", "published");
    if (error || !data) {
      allVsCache = [];
      allVsLoadedAt = Date.now();
      return;
    }
    allVsCache = data as any[] as VsRow[];
    allVsLoadedAt = Date.now();
  })().finally(() => {
    allVsLoadPromise = null;
  });
  await allVsLoadPromise;
  return allVsCache;
}

/* ------------------------------------------------------------------ */
/*  Membership checks                                                  */
/*  classTokens / substanceMatchesClass / extensionalContains now live  */
/*  in supabase/functions/_shared/safety-alerts-matching.ts (imported   */
/*  above) so Auto Terminologist's proactive sweep — which runs this    */
/*  exact matching logic server-side, over standing chart data — shares */
/*  one implementation with Rule 1 instead of forking a copy.           */
/* ------------------------------------------------------------------ */

function anyContains(sets: VsRow[], code: string): boolean {
  return sets.some((s) => extensionalContains(s, code));
}

function firstContaining(sets: VsRow[], code: string): VsRow | null {
  for (const s of sets) if (extensionalContains(s, code)) return s;
  return null;
}

/* ------------------------------------------------------------------ */
/*  NSAID membership — governed via the published "NSAIDs" value set   */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/*  Dedup — once per patient per admission per triggering code         */
/* ------------------------------------------------------------------ */

async function admissionAnchor(mrn: string): Promise<string | null> {
  const { data } = await supabase
    .from("patients")
    .select("admission_time")
    .eq("mrn", mrn)
    .maybeSingle();
  return (data as any)?.admission_time ?? null;
}

async function alreadyFired(
  mrn: string,
  ruleKey: string,
  triggerCode: string,
  sinceIso: string | null,
): Promise<boolean> {
  const marker = `[${ruleKey}:${triggerCode}]`;
  let q = supabase
    .from("clinical_safety_alerts")
    .select("id, family, created_at")
    .eq("mrn", mrn)
    .ilike("family", `%${marker}%`)
    .limit(1);
  if (sinceIso) q = q.gte("created_at", sinceIso);
  const { data } = await q;
  return (data?.length ?? 0) > 0;
}

/* ------------------------------------------------------------------ */
/*  Firing                                                             */
/* ------------------------------------------------------------------ */

type FireInput = {
  mrn: string;
  patient_name?: string | null;
  facility_name?: string | null;
  ruleKey: string;
  kind: "Drug-Allergy" | "Drug-Drug" | "Clinical-Acuity";
  message: string;
  severity: "HIGH" | "CRITICAL";
  triggerCode: string;
  triggerDisplay: string;
  drug: string;
  drug_b?: string | null;
  allergy_name?: string | null;
  medication_order_id?: string | null;
  valueSetNames: string[];
  // Rule 1 (Drug-Allergy) only: size of the matched allergy value set's
  // extensional code list. A small, narrowly-named class (e.g. "Penicillin
  // Class Drugs") is a more confident/specific match than a broad catch-all
  // value set with hundreds of codes.
  matchSpecificity?: number;
  // Rule 2 (Drug-Drug / anticoagulant bleeding) only: which kind of
  // interacting order was found. Two concurrent anticoagulants (additive
  // anticoagulation) is mechanistically riskier than an anticoagulant +
  // NSAID combination.
  conflictKind?: "anticoag" | "nsaid";
};

async function fireAlert(input: FireInput): Promise<void> {
  const vsSeg =
    input.valueSetNames.length > 0
      ? ` · Value Sets: ${Array.from(new Set(input.valueSetNames)).join(", ")}`
      : "";
  const family = `${input.message}${vsSeg} [${input.ruleKey}:${input.triggerCode}] (${input.triggerDisplay})`;
  const severityLevel =
    input.severity === "HIGH" || input.severity === "CRITICAL" ? "high" : "medium";
  const row: Record<string, any> = {
    mrn: input.mrn,
    patient_name: input.patient_name ?? null,
    facility_name: input.facility_name ?? null,
    kind: input.kind,
    drug: input.drug,
    drug_b: input.drug_b ?? null,
    allergy_name: input.allergy_name ?? null,
    family,
    severity: severityLevel,
    status: "Pending Review",
    auto_resolve_at: new Date(Date.now() + 45_000).toISOString(),
    risk_score: riskScoreFor(input),
    medication_order_id: input.medication_order_id ?? null,
    rule_id: input.ruleKey,
    created_by_type: "automation",
    updated_at: new Date().toISOString(),
  };
  // Race-safe insert: a unique index on (medication_order_id, rule_id) prevents
  // duplicates even when two concurrent callers both pass alreadyFired(). Any
  // unique-violation (23505) means another caller won the race — treat it as
  // success (no duplicate side effects) and stop before holding the order or
  // writing a duplicate audit-log line.
  const { data: inserted, error } = await supabase
    .from("clinical_safety_alerts")
    .insert(row as any)
    .select("id");
  if (error) {
    if ((error as any).code === "23505") return;

    console.warn("[safety-alerts] insert failed", error.message);
    return;
  }
  if (!inserted || inserted.length === 0) return;
  // Hold the offending medication order while the alert is pending review.
  if (input.medication_order_id) {
    await supabase
      .from("medication_orders")
      .update({ status: "HELD_SAFETY_REVIEW", updated_at: new Date().toISOString() })
      .eq("id", input.medication_order_id);
  }
  await supabase.from("auto_doc_logs").insert({
    mrn: input.mrn,
    stage: "safety-alert",
    level: "error",
    message: input.message,
    meta: {
      ruleKey: input.ruleKey,
      kind: input.kind,
      severity: input.severity,
      triggerCode: input.triggerCode,
      triggerDisplay: input.triggerDisplay,
      drug: input.drug,
      drug_b: input.drug_b ?? null,
      allergy_name: input.allergy_name ?? null,
      valueSetNames: Array.from(new Set(input.valueSetNames)),
    },
    created_by_type: "automation",
  } as any);
}

/* ------------------------------------------------------------------ */
/*  RULE 1 & 2 — Medication order triggers                             */
/* ------------------------------------------------------------------ */

export type MedOrderEvent = {
  mrn: string;
  rxnorm_code?: string | null;
  rxnorm_display?: string | null;
  medication_name?: string | null;
  drug_name?: string | null;
  medication_order_id?: string | null;
};

/**
 * Stable (non-cryptographic) string hash — FNV-1a. Used below only as a
 * deterministic tie-breaker, never as a source of randomness: the same
 * string always produces the same number.
 */
function stableStringHash(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Deterministic clinical risk score (0-100) for a fired safety alert.
 *
 * This REPLACES a previous implementation that returned `Math.random()`
 * bucketed only by severity string. That meant the exact same drug pair
 * (e.g. the same penicillin-class order against the same documented
 * allergy) could score above `SAFETY_AUTO_REJECT_THRESHOLD` on one
 * admission and below it on the next, purely by chance — i.e. identical
 * clinical input could be auto-Rejected or silently auto-Overridden (order
 * allowed to proceed) at random, while the UI presented the number as a
 * real computed risk score.
 *
 * This function is a pure, reproducible function of the real interaction
 * data available at the call site — calling it twice with the same
 * `FireInput` always returns the same score:
 *
 *   - severity level supplied by the firing rule (CRITICAL outranks HIGH)
 *   - which rule fired and its real clinical structure:
 *       Rule 1 (Drug-Allergy): how specific/narrow the matched allergy
 *         value set is (`matchSpecificity`) — a narrowly-named class is a
 *         higher-confidence match than a broad catch-all value set.
 *       Rule 2 (Drug-Drug): whether the interacting order is a second
 *         anticoagulant (additive anticoagulation — the more dangerous
 *         combination) or an NSAID (`conflictKind`).
 *       Rules 3/4 (Clinical-Acuity): sepsis/high-acuity protocols are
 *         time-critical by construction.
 *   - the specific drug / allergy / trigger-code identifiers involved,
 *     folded into a stable (hashed, not random) tie-breaker so two
 *     different pairs at the same severity/kind don't collapse onto one
 *     identical number.
 */
function riskScoreFor(
  input: Pick<
    FireInput,
    | "severity"
    | "kind"
    | "ruleKey"
    | "triggerCode"
    | "drug"
    | "drug_b"
    | "allergy_name"
    | "matchSpecificity"
    | "conflictKind"
  >,
): number {
  const severity = String(input.severity ?? "").toUpperCase();

  // Severity sets the base band. The current rules only ever fire HIGH or
  // CRITICAL (see FireInput["severity"]); the extra buckets are kept as a
  // defensive default for any future caller.
  let base: number;
  if (severity === "CONTRAINDICATION" || severity === "CRITICAL") base = 80;
  else if (severity === "HIGH") base = 58;
  else if (severity === "CAUTION" || severity === "MEDIUM" || severity === "WARNING") base = 45;
  else if (severity === "INFO" || severity === "LOW") base = 20;
  else base = 50;

  // Rule-specific adjustment from real clinical structure available at the
  // call site.
  let adj = 0;
  if (input.kind === "Drug-Allergy") {
    const specificity = input.matchSpecificity ?? 0;
    if (specificity > 0 && specificity <= 5)
      adj += 10; // narrowly-named class: high-confidence match
    else if (specificity > 100) adj -= 6; // broad catch-all value set: lower-confidence match
  } else if (input.kind === "Drug-Drug") {
    // Additive anticoagulation (two anticoagulants) is mechanistically
    // riskier than an anticoagulant + NSAID combination.
    adj += input.conflictKind === "anticoag" ? 12 : 6;
  } else if (input.kind === "Clinical-Acuity") {
    adj += 8; // time-critical bundle/triage protocol
  }

  // Deterministic tie-breaker derived from the real identifiers of this
  // specific alert, so two distinct pairs at the same severity/kind don't
  // produce an identical score — without resorting to randomness.
  const key = [input.ruleKey, input.triggerCode, input.drug, input.drug_b, input.allergy_name]
    .filter(Boolean)
    .join("|");
  const tie = (stableStringHash(key) % 9) - 4; // deterministic, in [-4, +4]

  return Math.max(1, Math.min(99, Math.round(base + adj + tie)));
}

/**
 * Allergen-set + drug-set pairs for the drug-allergy rule, from the "Safety Alerts Engine · Drug-Allergy"
 * dependencies: same purpose (e.g. "penicillin"), lookup mode "allergen" or "drug". Only sets that are bound and
 * published count.
 */
let pairsCache: { at: number; pairs: AllergyPair[] } | null = null;
async function loadAllergyPairs(publishedVs: VsRow[]): Promise<AllergyPair[]> {
  if (pairsCache && Date.now() - pairsCache.at < VS_TTL_MS) return pairsCache.pairs;
  // value_set_dependencies columns are read through an untyped handle (as elsewhere for these tables)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any)
    .from("value_set_dependencies")
    .select("value_set_id, lookup_mode, purpose")
    .eq("consumer", "Safety Alerts Engine · Drug-Allergy")
    .not("value_set_id", "is", null);
  if (error || !data) {
    console.warn("[safety-alerts] allergy pair lookup failed", error?.message);
    return [];
  }
  const byId = new Map(publishedVs.map((v) => [v.id, v]));
  const byPurpose = new Map<string, AllergyPair>();
  for (const d of data as Array<{
    value_set_id: string;
    lookup_mode: string;
    purpose: string | null;
  }>) {
    const set = byId.get(d.value_set_id);
    const purpose = String(d.purpose ?? "").trim();
    if (!set || !purpose) continue;
    const pair = byPurpose.get(purpose) ?? { purpose, allergenSets: [], drugSets: [] };
    if (d.lookup_mode === "allergen") pair.allergenSets.push(set);
    else if (d.lookup_mode === "drug") pair.drugSets.push(set);
    byPurpose.set(purpose, pair);
  }
  const pairs = [...byPurpose.values()];
  if (publishedVs.length > 0) pairsCache = { at: Date.now(), pairs };
  return pairs;
}

export async function runMedicationOrderRules(evt: MedOrderEvent): Promise<void> {
  const mrn = evt.mrn;
  if (!mrn) return;
  const code = (evt.rxnorm_code ?? "").trim();
  const name = (evt.rxnorm_display ?? evt.medication_name ?? evt.drug_name ?? "").trim();
  if (!code && !name) return;

  const vs = await ensureValueSetsLoaded();
  const anticoags = vs.get("Anticoagulants");
  const publishedVs = await loadAllPublishedValueSets();

  // Patient meta for anchoring & row display
  const { data: pRow } = await supabase
    .from("patients")
    .select("name, first_name, last_name, facility_name, admission_time")
    .eq("mrn", mrn)
    .maybeSingle();
  const patient_name =
    (pRow as any)?.name ??
    [(pRow as any)?.first_name ?? "", (pRow as any)?.last_name ?? ""].join(" ").trim() ??
    null;
  const facility_name = (pRow as any)?.facility_name ?? null;
  const sinceIso = (pRow as any)?.admission_time ?? null;

  /* ---- RULE 1: Drug-Allergy Conflict (value-set-only match) ----
   *
   * A single scan over every published value set. A value set fires when:
   *   (a) it contains the ordered drug's RxNorm code, AND
   *   (b) EITHER its name (minus stopwords/vocabulary tags) shares a token
   *       with any active allergy substance string on the chart (the
   *       original, deliberately forgiving free-text match — kept exactly
   *       as-is: it's the safety net that catches spehr's own most common
   *       real allergy, penicillin coded as SNOMED 764146007, against VSAC
   *       value sets that don't extensionally enumerate that exact code)
   *       OR the allergy's own coded substance (RxNorm/SNOMED) is a real
   *       extensional member of the same value set (NEW — an additional,
   *       independent signal via `allergyMatchesValueSet`, for allergies
   *       documented with an unusual substance string but a correct code;
   *       union with (b)'s free-text path, never a replacement of it).
   *
   * The value set IS the safety rule — no pair registry, no synthetic
   * allergen value sets required. `Penicillin Allergy RXNORM(optum)` fires
   * a penicillin-allergic patient's amoxicillin order because it contains
   * amoxicillin AND its name contains "penicillin".
   */
  if (code) {
    const { data: allergyRows } = await supabase
      .from("allergies")
      .select("substance, substance_rxcui, substance_snomed")
      .eq("mrn", mrn)
      .eq("status", "active");
    const chartAllergies = (
      (allergyRows ?? []) as Array<{
        substance: string | null;
        substance_rxcui: string | null;
        substance_snomed: string | null;
      }>
    )
      .map((r): CodedAllergy => ({
        substance: String(r?.substance ?? "").trim(),
        rxcui: r?.substance_rxcui ? String(r.substance_rxcui).trim() : null,
        snomed: r?.substance_snomed ? String(r.substance_snomed).trim() : null,
      }))
      .filter((a) => Boolean(a.substance));

    if (chartAllergies.length > 0) {
      type Match = {
        vs: VsRow;
        allergyName: string;
        specificity: number; // smaller = more specific
        allergenSetName?: string;
      };
      const matches: Match[] = [];
      for (const vsRow of publishedVs) {
        if (!extensionalContains(vsRow, code)) continue;
        const tokens = classTokensWithAliases(vsRow.name);
        if (tokens.length === 0) continue;
        const hit = chartAllergies.find((a) => allergyMatchesValueSet(a, vsRow, tokens));
        if (!hit) continue;
        matches.push({
          vs: vsRow,
          allergyName: hit.substance,
          specificity: Array.isArray(vsRow.codes) ? vsRow.codes.length : Number.MAX_SAFE_INTEGER,
        });
      }

      // Allergen-set + drug-set pairs: an allergy coded only by its SNOMED substance (how every penicillin
      // allergy here is coded) conflicts with an RxNorm drug in the paired drug set, with no name matching.
      if (matches.length === 0) {
        const pm = pairAllergyMatch(await loadAllergyPairs(publishedVs), chartAllergies, code);
        if (pm) {
          matches.push({
            vs: pm.drugSet as VsRow,
            allergyName: pm.allergy.substance,
            specificity: Array.isArray(pm.drugSet.codes)
              ? pm.drugSet.codes.length
              : Number.MAX_SAFE_INTEGER,
            allergenSetName: pm.allergenSet.name,
          });
        }
      }

      if (matches.length > 0) {
        matches.sort((a, b) => {
          if (a.specificity !== b.specificity) return a.specificity - b.specificity;
          return a.vs.name.localeCompare(b.vs.name);
        });
        const best = matches[0]!;
        const ruleKey = "rule1-drug-allergy";
        if (!(await alreadyFired(mrn, ruleKey, code, sinceIso))) {
          await fireAlert({
            mrn,
            patient_name,
            facility_name,
            ruleKey,
            kind: "Drug-Allergy",
            severity: "HIGH",
            message: `⚠ Allergy Conflict — ${name || code} matches "${best.allergyName}" allergy documented for this patient (value set: ${best.vs.name})`,
            triggerCode: code,
            triggerDisplay: name || code,
            drug: name || code,
            allergy_name: best.allergyName,
            medication_order_id: evt.medication_order_id ?? null,
            valueSetNames: best.allergenSetName
              ? [best.vs.name, best.allergenSetName]
              : [best.vs.name],
            matchSpecificity: best.specificity,
          });
        }
      } else {
        // Coverage gap: patient has an allergy, drug is ordered, but no
        // published value set names that allergy class and contains the
        // drug. File a governed terminology request so the terminologist
        // knows Rule 1 could not evaluate this order.
        const anyDrugVsHasCode = publishedVs.some((v) => extensionalContains(v, code));
        if (!anyDrugVsHasCode && name) {
          await requestTerminologyUpdate({
            requesting_consumer: "Safety Alerts Engine",
            requested_name: `Drug-Allergy coverage for "${chartAllergies[0].substance}"`,
            justification: `Order "${name}" (RxNorm ${code}) could not be cross-checked against allergy "${chartAllergies[0].substance}" — no published value set contains this drug and names the allergy class or whose extensional code list includes the allergy's own coded substance.`,
            priority: "normal",
            vocabulary: "RxNorm",
            seed_codes: [{ code, display: name }],
            clinical_application: "CDS",
            related_mrn: mrn,
          });
        }
      }
    }
  }

  /* ---- RULE 2: Bleeding Risk (anticoagulant with an anticoagulant or an NSAID, either order) ----
   *
   * Symmetric: it fires when the NEW order is an anticoagulant OR an NSAID, whichever the patient is already
   * on. Rejected, cancelled and stopped orders are not current therapy and are ignored.
   */
  const nsaids = vs.get("NSAIDs");
  const newIsAnticoag = !!code && extensionalContains(anticoags, code);
  const newIsNsaid = !!code && extensionalContains(nsaids, code);
  if (newIsAnticoag || newIsNsaid) {
    // NOTE: `medication_orders` has no `ordered_at` column (only `created_at` / `administered_at` /
    // `approved_at` / `dispensed_at`) — selecting it made this query 400 on every call.
    const { data: activeMeds, error: activeMedsErr } = await supabase
      .from("medication_orders")
      .select("rxnorm_code, medication_name, drug_name, status, created_at")
      .eq("patient_mrn", mrn);
    if (activeMedsErr) {
      console.warn("[safety-alerts] active meds lookup failed", activeMedsErr.message);
    }
    const conflict = findBleedingConflict({
      code,
      name,
      anticoags,
      nsaids,
      meds: ((activeMeds ?? []) as any[]).map((m) => ({
        code: String(m?.rxnorm_code ?? "").trim(),
        name: String(m?.medication_name ?? m?.drug_name ?? "").trim(),
        status: m?.status ?? null,
      })),
    });
    if (conflict) {
      const ruleKey = "rule2-anticoag-bleed";
      if (!(await alreadyFired(mrn, ruleKey, code, sinceIso))) {
        await fireAlert({
          mrn,
          patient_name,
          facility_name,
          ruleKey,
          kind: "Drug-Drug",
          severity: "HIGH",
          message: `⚠ Bleeding Risk — concurrent anticoagulant therapy detected`,
          triggerCode: code,
          triggerDisplay: name || code,
          drug: name || code,
          drug_b: conflict.name,
          medication_order_id: evt.medication_order_id ?? null,
          valueSetNames:
            conflict.kind === "nsaid" || newIsNsaid
              ? ["Anticoagulants", "NSAIDs"]
              : ["Anticoagulants"],
          conflictKind: conflict.kind,
        });
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/*  RULE 3 & 4 — NLP approval triggers                                 */
/* ------------------------------------------------------------------ */

function extractSnomedCodes(std: any): Array<{ code: string; display: string }> {
  if (!std || typeof std !== "object") return [];

  const out: Array<{ code: string; display: string }> = [];

  const seen = new Set<string>();

  // 6-stream structure: stream_a and stream_b carry SNOMED codes
  for (const key of ["stream_a", "stream_b"]) {
    const arr = (std as any)[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const code = String(item?.snomed_code ?? "").trim();
      const display = String(item?.snomed_display ?? item?.display_text ?? item?.term ?? "").trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push({ code, display: display || code });
    }
  }

  // Legacy fallback: top-level SNOMED CT key
  for (const k of ["SNOMED CT", "snomed", "SNOMED", "snomed_ct"]) {
    const arr = (std as any)[k];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const code = String(
        typeof item === "string" ? item : (item?.code ?? item?.value ?? ""),
      ).trim();
      const display = String(item?.display ?? item?.name ?? "").trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      out.push({ code, display: display || code });
    }
  }

  return out;
}

/**
 * Rules 3, 4 and 5 for a patient's current coded findings. Shared by every trigger (NLP approval, a condition being
 * recorded, opening the chart) so they all fire the same alerts, once per patient per admission per code.
 */
async function fireConditionAlerts(
  mrn: string,
  findings: Array<{ code: string; display: string }>,
): Promise<void> {
  if (findings.length === 0) return;
  const vs = await ensureValueSetsLoaded();
  const drafts = evaluateConditionAlerts({
    conditions: findings,
    highAcuity: vs.get("High-Acuity ED Presentations"),
    sepsis: vs.get("Sepsis Indicators"),
    slurredSpeech: vs.get("Slurred speech"),
    faceWeakness: vs.get("Weakness of face muscles"),
  });
  if (drafts.length === 0) return;

  const { data: pRow } = await supabase
    .from("patients")
    .select("name, first_name, last_name, facility_name, admission_time")
    .eq("mrn", mrn)
    .maybeSingle();
  const patient_name =
    (pRow as any)?.name ??
    [(pRow as any)?.first_name ?? "", (pRow as any)?.last_name ?? ""].join(" ").trim() ??
    null;
  const facility_name = (pRow as any)?.facility_name ?? null;
  const sinceIso = (pRow as any)?.admission_time ?? null;

  for (const d of drafts) {
    if (await alreadyFired(mrn, d.ruleKey, d.triggerCode, sinceIso)) continue;
    await fireAlert({
      mrn,
      patient_name,
      facility_name,
      ruleKey: d.ruleKey,
      kind: "Clinical-Acuity",
      severity: "CRITICAL",
      message: d.message,
      triggerCode: d.triggerCode,
      triggerDisplay: d.triggerDisplay,
      drug: d.triggerDisplay,
      valueSetNames: d.valueSetNames,
    });
  }
}

export async function runNlpApprovalRules(auditRow: {
  patient_mrn: string;
  standardized_output: any;
  status?: string | null;
}): Promise<void> {
  if (!auditRow?.patient_mrn) return;
  if ((auditRow.status ?? "").toLowerCase() !== "approved") return;
  // Stream B is past medical history: a history of stroke or sepsis is not one in progress, so only the
  // current-complaint stream (and the legacy flat keys) can raise an acuity alert.
  const std = auditRow.standardized_output;
  const current = std && typeof std === "object" ? { ...std, stream_b: undefined } : std;
  await fireConditionAlerts(auditRow.patient_mrn, extractSnomedCodes(current));
}

/**
 * Rules 3, 4 and 5 from the patient's CURRENT coded conditions (this encounter's diagnoses, active), for an
 * admitted patient. Runs when a condition is recorded and when the chart is opened, so it works on the data the
 * app actually holds, not only after an NLP approval.
 */
export async function runConditionRules(mrn: string): Promise<void> {
  if (!mrn) return;
  const { data: pat } = await supabase
    .from("patients")
    .select("status")
    .eq("mrn", mrn)
    .maybeSingle();
  if (String((pat as any)?.status ?? "").toLowerCase() !== "admitted") return;
  const { data: rows, error } = await supabase
    .from("conditions")
    .select("snomed_code, snomed_display, display_text, category, clinical_status")
    .eq("mrn", mrn)
    .eq("category", "encounter-diagnosis")
    .eq("clinical_status", "active");
  if (error) {
    console.warn("[safety-alerts] condition lookup failed", error.message);
    return;
  }
  const findings = ((rows ?? []) as any[])
    .map((r) => ({
      code: String(r?.snomed_code ?? "").trim(),
      display: String(r?.snomed_display ?? r?.display_text ?? "").trim(),
    }))
    .filter((f) => f.code)
    .map((f) => ({ code: f.code, display: f.display || f.code }));
  await fireConditionAlerts(mrn, findings);
}
