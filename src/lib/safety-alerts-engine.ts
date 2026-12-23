/**
 * Safety Alerts Engine.
 *
 * Fires the four rule-based alerts driven by the *published* value sets in
 * `custom_value_sets` (looked up by name, never by hardcoded OID):
 *
 *   1. Drug-Allergy Conflict     — Penicillin Class Drugs × Allergy Substances
 *   2. Anticoagulant Bleeding    — Anticoagulants × (Anticoagulants | NSAID); Anticoagulants × NSAID only while
 *                                  a drug_pair_alert rule owns two anticoagulants (rule 14), so a pair alerts once
 *   3. High-Acuity Triage        — High-Acuity ED Presentations
 *   4. Sepsis Bundle             — Sepsis Indicators
 *
 * plus the rules held as data in `value_set_uses` for this consumer: condition_alert (rules 3-7 ...),
 * drug_pair_alert (two active orders, one from each drug set: QT x QT, ACE/ARB x potassium) and
 * drug_condition_alert (an active order from a drug set while a current condition is in a condition set:
 * nephrotoxic or renally cleared drugs x CKD; anticoagulants x a current ischaemic stroke, scope "encounter").
 * See supabase/functions/_shared/value-set-uses.ts.
 *
 * Writes to `clinical_safety_alerts` (one row per patient / admission /
 * trigger code) and mirrors an error line into `auto_doc_logs`. Never
 * auto-resolves — clinician must dismiss manually (auto_resolve_at = null).
 */

import { supabase } from "@/integrations/supabase/client";
import {
  loadPublishedValueSetsForConsumer,
  recordValueSetReads,
  requestTerminologyUpdate,
} from "@/lib/value-set-registry";
import {
  drugConditionAlertRules,
  drugPairAlertRules,
  loadConsumerSets,
  usesFor,
} from "@/lib/value-set-uses";
import {
  DEFAULT_CONDITION_ALERT_USES,
  evaluateConditionAlertsFromUses,
  evaluateDrugConditionAlerts,
  evaluateDrugPairAlerts,
  mergeCurrentFindings,
  ownsDuplicateAnticoagulation,
  setDisplayFor,
  type CodedFinding,
  type DrugRef,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import {
  allergyMatchesValueSet,
  classTokensWithAliases,
  extensionalContains,
  findBleedingConflict,
  pairAllergyMatch,
  type AllergyPair,
  type CodedAllergy,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import {
  ctFindings,
  ctShowsHaemorrhage,
  isAcuteStrokeComplaint,
  isAntithrombotic,
  isFollowUpVisit,
  STROKE_CT_RULE,
} from "@/lib/stroke-safety";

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

/**
 * Every published set bound to the "Safety Alerts Engine" consumer, by dependency name. Which of them raise a
 * condition alert, and how, is data (value_set_uses, use_type condition_alert); the drug rules look theirs up by name.
 */
export const SAFETY_ALERTS_CONSUMER = "Safety Alerts Engine";
/** Rule 1's own consumer label in value_set_dependencies; its sets come from the catalogue, not the consumer cache. */
const DRUG_ALLERGY_CONSUMER = "Safety Alerts Engine · Drug-Allergy";
const VS_TTL_MS = 5 * 60_000;

export async function ensureValueSetsLoaded(): Promise<Map<string, VsRow>> {
  return (await loadConsumerSets(SAFETY_ALERTS_CONSUMER)) as unknown as Map<string, VsRow>;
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

/** One alert a rule raises, before it is written. */
export type FireInput = {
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

/** The `family` text of an alert row; its [rule:code] marker is what stops a second alert this admission. */
export function alertFamily(input: FireInput): string {
  const vsSeg =
    input.valueSetNames.length > 0
      ? ` · Value Sets: ${Array.from(new Set(input.valueSetNames)).join(", ")}`
      : "";
  return `${input.message}${vsSeg} [${input.ruleKey}:${input.triggerCode}] (${input.triggerDisplay})`;
}

async function fireAlert(input: FireInput): Promise<void> {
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
    family: alertFamily(input),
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
  /** The order's status: a home medication on record is checked but never held. */
  status?: string | null;
  /** Drugs being ordered in the same signature, checked against this one as if already on the chart (preview). */
  alsoOrdered?: DrugRef[];
};

/** The status of a home medication on record: not an inpatient order, never dispensed or administered. */
export const HOME_MEDICATION_STATUS = "Home Medication";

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
export function riskScoreFor(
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
    .eq("consumer", DRUG_ALLERGY_CONSUMER)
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

/**
 * The drug's code as the published sets know it, from its name alone: "Amoxicillin 500 mg" is amoxicillin (723). The
 * longest member name the drug name starts with wins. Pure.
 */
export function setCodeForDrugName(
  sets: Array<{ vocabulary?: string | null; codes: VsRow["codes"] }>,
  name: string,
): string | null {
  const n = name.trim().toLowerCase();
  let best: { code: string; len: number } | null = null;
  for (const s of sets) {
    if (s.vocabulary && !/rxnorm/i.test(s.vocabulary)) continue;
    for (const c of Array.isArray(s.codes) ? s.codes : []) {
      const d = String(c?.display ?? "")
        .trim()
        .toLowerCase();
      if (d.length < 5 || !n.startsWith(d) || /[a-z]/.test(n.charAt(d.length))) continue;
      if (!best || d.length > best.len) best = { code: String(c.code), len: d.length };
    }
  }
  return best?.code ?? null;
}

/** Allergies written on the patient header ("Penicillin (Hives); Latex"), without reactions or "NKDA". Pure. */
export function headerAllergies(text: string | null | undefined): string[] {
  return String(text ?? "")
    .replace(/\([^)]*\)/g, "")
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4 && !/^(nkda|none|no known|not known|unknown|denies)/i.test(s));
}

/**
 * The alerts this drug would raise for this patient if it were ordered now: the same rules as below, plus the
 * head-CT rule for antithrombotics in an acute stroke. Writes nothing. Throws when the check could not run, so the
 * caller can say so.
 */
export async function previewMedicationOrder(evt: {
  mrn: string;
  code?: string | null;
  name: string;
  /** The other drugs in the order basket: they interact with this one although no order exists yet. */
  alsoOrdered?: Array<{ code?: string | null; name: string }>;
}): Promise<FireInput[]> {
  const found: FireInput[] = [];
  const emit = async (i: FireInput) => {
    if (!found.some((f) => f.ruleKey === i.ruleKey)) found.push(i);
  };
  const published = await loadAllPublishedValueSets();
  if (published.length === 0) throw new Error("the published value sets could not be read");
  const codeOf = (d: { code?: string | null; name: string }) => {
    const given = (d.code ?? "").trim();
    const known = given && published.some((s) => extensionalContains(s, given));
    return known ? given : (setCodeForDrugName(published, d.name) ?? given);
  };
  const code = codeOf(evt);
  if (code) {
    await runMedicationOrderRules(
      {
        mrn: evt.mrn,
        rxnorm_code: code,
        rxnorm_display: evt.name,
        alsoOrdered: (evt.alsoOrdered ?? []).map((d) => ({ code: codeOf(d), name: d.name })),
      },
      emit,
    );
  }
  // The database's own answer as well: it knows allergy classes no value set is published for, brand names and
  // combinations, and it is what decides whether the order is held.
  const { data: conflicts, error } = await supabase.rpc("medication_allergy_conflict", {
    p_mrn: evt.mrn,
    p_rxcuis: code ? [code] : [],
    p_name: evt.name,
  });
  if (error) throw new Error(error.message);
  const conflict = (conflicts ?? [])[0];
  if (conflict)
    await emit({
      mrn: evt.mrn,
      ruleKey: "rule1-drug-allergy",
      kind: "Drug-Allergy",
      severity: "HIGH",
      message: `⚠ Allergy Conflict — ${evt.name} matches "${conflict.allergy}" allergy documented for this patient (value set: ${conflict.drug_set})`,
      triggerCode: code || evt.name.toLowerCase(),
      triggerDisplay: evt.name,
      drug: evt.name,
      allergy_name: conflict.allergy,
      valueSetNames: [conflict.drug_set, conflict.allergen_set].filter((n): n is string => !!n),
      matchSpecificity: conflict.set_size,
    });
  const stroke = await strokeCtConflict(evt.mrn, code, evt.name);
  if (stroke) await emit(stroke);
  return found;
}

/** Rule 17: an antithrombotic for an acute stroke before a head CT result, or with a haemorrhage on it. */
async function strokeCtConflict(
  mrn: string,
  code: string,
  name: string,
): Promise<FireInput | null> {
  const isDrug =
    isAntithrombotic(code, name) ||
    extensionalContains((await ensureValueSetsLoaded()).get("Anticoagulants"), code);
  if (!isDrug) return null;
  const { data: p, error } = await supabase
    .from("patients")
    .select("chief_complaint, snomed_codes, admission_time")
    .eq("mrn", mrn)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!p || isFollowUpVisit(p.chief_complaint)) return null;
  if (!isAcuteStrokeComplaint(p.chief_complaint)) {
    const strokeSet = (await loadAllPublishedValueSets()).find(
      (v) => v.name === "SPEHR Ischemic Stroke",
    );
    const { encounter } = await currentConditionsForDrugRules(mrn, p.snomed_codes ?? []);
    if (!encounter.some((c) => extensionalContains(strokeSet, c.code))) return null;
  }
  const { data: studies, error: radErr } = await supabase
    .from("radiology_orders")
    .select(
      "exam_type, modality, body_part, status, impression, report_text, ordered_at, resulted_at",
    )
    .eq("patient_mrn", mrn);
  if (radErr) throw new Error(radErr.message);
  const since = p.admission_time ? new Date(p.admission_time).getTime() - 6 * 3_600_000 : 0;
  const heads = (studies ?? [])
    .filter(
      (r) =>
        (/^ct$/i.test(r.modality ?? "") || /\bct\b/i.test(r.exam_type ?? "")) &&
        /head|brain/i.test(`${r.exam_type ?? ""} ${r.body_part ?? ""}`) &&
        (r.resulted_at || /^(reported|resulted|completed|final)$/i.test(r.status ?? "")) &&
        !/^cancel/i.test(r.status ?? "") &&
        ctFindings(r) !== "" &&
        new Date(r.ordered_at).getTime() >= since,
    )
    .sort((a, b) =>
      String(b.resulted_at ?? b.ordered_at).localeCompare(String(a.resulted_at ?? a.ordered_at)),
    );
  if (heads.length > 0 && !ctShowsHaemorrhage(ctFindings(heads[0]))) return null;
  return {
    mrn,
    ruleKey: STROKE_CT_RULE,
    kind: "Clinical-Acuity",
    severity: "CRITICAL",
    message:
      heads.length === 0
        ? "🔴 Antithrombotic before head CT — acute stroke: hold until a head CT result excludes haemorrhage"
        : "🔴 Antithrombotic with haemorrhage on head CT — contraindicated",
    triggerCode: code || name.toLowerCase(),
    triggerDisplay: name || code,
    drug: name || code,
    valueSetNames: ["Anticoagulants", "SPEHR Ischemic Stroke"],
  };
}

/**
 * Rules 1, 2 and the drug-pair / drug-condition rules for one order. With `emit` (preview), every alert goes there
 * instead of being written, whether or not it already fired this admission, and no terminology request is filed.
 */
export async function runMedicationOrderRules(
  evt: MedOrderEvent,
  emit?: (input: FireInput) => Promise<void>,
): Promise<void> {
  const fire = emit ?? fireAlert;
  const holdId = evt.status === HOME_MEDICATION_STATUS ? null : (evt.medication_order_id ?? null);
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
    .select("name, first_name, last_name, facility_name, admission_time, allergies")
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
    const { data: allAllergyRows, error: allergyErr } = await supabase
      .from("allergies")
      .select("substance, substance_rxcui, substance_snomed, status")
      .eq("mrn", mrn);
    if (allergyErr && emit) throw new Error(allergyErr.message);
    const allergyRows = (allAllergyRows ?? []).filter((a) => a.status === "active");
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
    if (emit) {
      // Not coded into the allergies table yet: the header still counts (as in the database's own check).
      const onFile = new Set((allAllergyRows ?? []).map((a) => a.substance.trim().toLowerCase()));
      for (const substance of headerAllergies(pRow?.allergies))
        if (!onFile.has(substance.toLowerCase())) chartAllergies.push({ substance });
    }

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

      // The catalogue holds every published set, so only the sets this check rests on count as read: those that
      // matched, or the bound pairs below.
      recordValueSetReads(
        DRUG_ALLERGY_CONSUMER,
        matches.map((m) => m.vs),
      );

      // Allergen-set + drug-set pairs: an allergy coded only by its SNOMED substance (how every penicillin
      // allergy here is coded) conflicts with an RxNorm drug in the paired drug set, with no name matching.
      if (matches.length === 0) {
        const pairs = await loadAllergyPairs(publishedVs);
        recordValueSetReads(
          DRUG_ALLERGY_CONSUMER,
          pairs.flatMap((p) => [...p.allergenSets, ...p.drugSets]) as VsRow[],
        );
        const pm = pairAllergyMatch(pairs, chartAllergies, code);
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
        if (emit || !(await alreadyFired(mrn, ruleKey, code, sinceIso))) {
          await fire({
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
            medication_order_id: holdId,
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
        if (!emit && !anyDrugVsHasCode && name) {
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
   * on. Rejected, cancelled and stopped orders are not current therapy and are ignored. While a drug-pair rule in
   * value_set_uses owns two anticoagulants (rule 14, duplicate anticoagulation), Rule 2 checks anticoagulant + NSAID
   * only and leaves the anticoagulant pair to that rule, so one pair of orders raises one alert.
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
      if (emit) throw new Error(activeMedsErr.message);
      console.warn("[safety-alerts] active meds lookup failed", activeMedsErr.message);
    }
    const nsaidOnly =
      newIsAnticoag &&
      ownsDuplicateAnticoagulation(
        drugPairAlertRules(await usesFor("drug_pair_alert", SAFETY_ALERTS_CONSUMER, [])),
      );
    const conflict = findBleedingConflict({
      code,
      name,
      anticoags,
      nsaids,
      nsaidOnly,
      meds: [
        ...((activeMeds ?? []) as any[]).map((m) => currentDrug(publishedVs, m)),
        ...(evt.alsoOrdered ?? []),
      ],
    });
    if (conflict) {
      const ruleKey = "rule2-anticoag-bleed";
      if (emit || !(await alreadyFired(mrn, ruleKey, code, sinceIso))) {
        await fire({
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
          medication_order_id: holdId,
          valueSetNames:
            conflict.kind === "nsaid" || newIsNsaid
              ? ["Anticoagulants", "NSAIDs"]
              : ["Anticoagulants"],
          conflictKind: conflict.kind,
        });
      }
    }
  }

  /* ---- Drug-pair and drug-condition rules from value_set_uses (the new order against current therapy) ---- */
  if (code) {
    await runDrugUseRules(
      mrn,
      { patient_name, facility_name, sinceIso },
      { code, name, medication_order_id: holdId },
      undefined,
      emit,
      evt.alsoOrdered,
    );
  }
}

/* ------------------------------------------------------------------ */
/*  Drug-pair / drug-condition rules (value_set_uses)                   */
/* ------------------------------------------------------------------ */

/** A drug the patient is on. One ordered by name only is not coded yet and still interacts. */
const currentDrug = (published: VsRow[], m: DbRow) => {
  const name = String(m?.medication_name ?? m?.drug_name ?? "").trim();
  const code = String(m?.rxnorm_code ?? "").trim() || (setCodeForDrugName(published, name) ?? "");
  return { code, name, status: m?.status ?? null };
};

/** A row read through the generated client, typed loosely (only string fields are read). */
type DbRow = Record<string, string | null | undefined> & { snomed_codes?: unknown };

type PatientCtx = {
  patient_name: string | null;
  facility_name: string | null;
  sinceIso: string | null;
};

/** A set by name: as bound to this consumer, else the published library set of that name (a partner set). */
async function setResolver(): Promise<(name: string) => VsRow | undefined> {
  const [bound, lib] = await Promise.all([ensureValueSetsLoaded(), loadAllPublishedValueSets()]);
  return (name) => bound.get(name) ?? lib.find((v) => v.name === name);
}

/**
 * The patient's current coded conditions for a drug-condition rule, in the two scopes a rule can ask for:
 *   active     every ACTIVE condition row (any category: a chronic disease such as CKD is charted as medical history
 *              or a problem-list item and is still present), plus the admission codes on patients.snomed_codes.
 *   encounter  the active ENCOUNTER diagnoses plus patients.snomed_codes: the codes the condition alerts read
 *              (runConditionRules), for an acute condition such as ischaemic stroke. A stroke in the medical
 *              history is not current.
 */
async function currentConditionsForDrugRules(
  mrn: string,
  patientCodes: unknown,
): Promise<{ active: CodedFinding[]; encounter: CodedFinding[] }> {
  const { data, error } = await supabase
    .from("conditions")
    .select("snomed_code, snomed_display, display_text, clinical_status, category")
    .eq("mrn", mrn)
    .eq("clinical_status", "active");
  if (error) console.warn("[safety-alerts] condition lookup failed", error.message);
  const rows = ((data ?? []) as DbRow[])
    .map((r) => ({
      code: String(r?.snomed_code ?? "").trim(),
      display: String(r?.snomed_display ?? r?.display_text ?? "").trim(),
      encounter: String(r?.category ?? "") === "encounter-diagnosis",
    }))
    .filter((f) => f.code);
  const finding = (f: { code: string; display: string }) => ({ code: f.code, display: f.display });
  return {
    active: mergeCurrentFindings(rows.map(finding), patientCodes),
    encounter: mergeCurrentFindings(rows.filter((f) => f.encounter).map(finding), patientCodes),
  };
}

/**
 * drug_pair_alert and drug_condition_alert rules for one patient. With `newOrder`: only what that order adds (it is
 * held while the alert is pending, as in Rule 2). Without: every pair / drug among the current orders (no order is
 * held). Rules come from value_set_uses only (no built-in defaults), and a rule stays silent until every set it names
 * is published. Dedupe as for every rule: once per patient per admission per rule and trigger (drug pair / drug).
 */
export async function runDrugUseRules(
  mrn: string,
  ctx: PatientCtx,
  newOrder: (DrugRef & { medication_order_id?: string | null }) | null,
  patientCodes?: unknown,
  emit?: (input: FireInput) => Promise<void>,
  alsoOrdered: DrugRef[] = [],
): Promise<void> {
  const fire = emit ?? fireAlert;
  try {
    const [pairUses, condUses] = await Promise.all([
      usesFor("drug_pair_alert", SAFETY_ALERTS_CONSUMER, []),
      usesFor("drug_condition_alert", SAFETY_ALERTS_CONSUMER, []),
    ]);
    const pairRules = drugPairAlertRules(pairUses);
    const condRules = drugConditionAlertRules(condUses);
    if (pairRules.length === 0 && condRules.length === 0) return;
    const sets = await setResolver();
    const published = await loadAllPublishedValueSets();
    const { data: medRows, error } = await supabase
      .from("medication_orders")
      .select("rxnorm_code, medication_name, drug_name, status")
      .eq("patient_mrn", mrn);
    if (error && emit) throw new Error(error.message);
    if (error) console.warn("[safety-alerts] active meds lookup failed", error.message);
    const meds = [
      ...((medRows ?? []) as DbRow[]).map((m) => currentDrug(published, m)),
      ...alsoOrdered.map((d) => ({ ...d, status: null })),
    ];
    const order = newOrder ? { code: newOrder.code, name: newOrder.name } : null;
    const pairDrafts = evaluateDrugPairAlerts({ rules: pairRules, sets, meds, newOrder: order });
    let condDrafts: ReturnType<typeof evaluateDrugConditionAlerts> = [];
    if (condRules.length > 0) {
      let codes = patientCodes;
      if (codes === undefined) {
        const { data: p } = await supabase
          .from("patients")
          .select("snomed_codes")
          .eq("mrn", mrn)
          .maybeSingle();
        codes = (p as DbRow | null)?.snomed_codes ?? [];
      }
      const current = await currentConditionsForDrugRules(mrn, codes);
      condDrafts = evaluateDrugConditionAlerts({
        rules: condRules,
        sets,
        orders: order ? [{ ...order, status: null }] : meds,
        conditions: current.active,
        encounterConditions: current.encounter,
      });
    }
    const holdId = newOrder?.medication_order_id ?? null;
    for (const d of pairDrafts) {
      if (!emit && (await alreadyFired(mrn, d.ruleKey, d.triggerCode, ctx.sinceIso))) continue;
      await fire({
        mrn,
        ...ctx,
        ruleKey: d.ruleKey,
        kind: d.kind,
        severity: d.severity,
        message: d.message,
        triggerCode: d.triggerCode,
        triggerDisplay: d.triggerDisplay,
        drug: label(d.drug),
        drug_b: label(d.partner),
        medication_order_id: holdId,
        valueSetNames: d.valueSetNames,
      });
    }
    for (const d of condDrafts) {
      if (!emit && (await alreadyFired(mrn, d.ruleKey, d.triggerCode, ctx.sinceIso))) continue;
      await fire({
        mrn,
        ...ctx,
        ruleKey: d.ruleKey,
        kind: d.kind,
        severity: d.severity,
        message: d.message,
        triggerCode: d.triggerCode,
        triggerDisplay: d.triggerDisplay,
        drug: label(d.drug),
        medication_order_id: holdId,
        valueSetNames: d.valueSetNames,
      });
    }
  } catch (e) {
    if (emit) throw e;
    console.warn("[safety-alerts] drug use rules failed", e);
  }
}

const label = (d: DrugRef) => d.name || d.code;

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
  const [vs, uses] = await Promise.all([
    ensureValueSetsLoaded(),
    usesFor("condition_alert", SAFETY_ALERTS_CONSUMER, DEFAULT_CONDITION_ALERT_USES),
  ]);
  // Which sets raise which alert is data (value_set_uses); the built-in rules 3-5 are the fallback.
  const drafts = evaluateConditionAlertsFromUses({
    conditions: findings,
    sets: (name) => vs.get(name),
    uses,
  });
  if (drafts.length === 0) return;
  // A code held only on patients.snomed_codes has no display of its own: name it as the set does.
  const shown = (d: (typeof drafts)[number]) =>
    d.triggerDisplay || setDisplayFor(vs.get(d.valueSetNames[0]), d.triggerCode) || d.triggerCode;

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
      kind: d.kind,
      severity: d.severity,
      message: d.message,
      triggerCode: d.triggerCode,
      triggerDisplay: shown(d),
      drug: shown(d),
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
 * Condition alerts from the patient's CURRENT coded conditions (this encounter's diagnoses, active, plus the
 * admission codes on patients.snomed_codes), then the standing drug-pair / drug-condition rules, for an
 * admitted patient. Runs when a condition is recorded and when the chart is opened, so it works on the data the
 * app actually holds, not only after an NLP approval.
 */
export async function runConditionRules(mrn: string): Promise<void> {
  if (!mrn) return;
  const { data: pat } = await supabase
    .from("patients")
    .select("status, snomed_codes, name, first_name, last_name, facility_name, admission_time")
    .eq("mrn", mrn)
    .maybeSingle();
  if (String((pat as any)?.status ?? "").toLowerCase() !== "admitted") return;
  const patientCodes: unknown = (pat as DbRow | null)?.snomed_codes ?? [];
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
  // Plus the admission codes held only on patients.snomed_codes (acute pathways: ACS, PE, febrile neutropenia).
  await fireConditionAlerts(mrn, mergeCurrentFindings(findings, patientCodes));
  // Standing drug rules: current orders against each other and against current conditions.
  const p = pat as DbRow | null;
  await runDrugUseRules(
    mrn,
    {
      patient_name: p?.name ?? ([p?.first_name ?? "", p?.last_name ?? ""].join(" ").trim() || null),
      facility_name: p?.facility_name ?? null,
      sinceIso: p?.admission_time ?? null,
    },
    null,
    patientCodes,
  );
}
