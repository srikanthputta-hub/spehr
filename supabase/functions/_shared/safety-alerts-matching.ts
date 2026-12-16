/**
 * Shared value-set membership / allergy-class matching helpers.
 *
 * These back Safety Alerts Engine's Rule 1 (Drug-Allergy Conflict,
 * `src/lib/safety-alerts-engine.ts`) — event-driven, fires on each new
 * medication order — and Auto Terminologist's proactive sweep
 * (`auto-terminologist-cycle.ts`), which runs the exact same matching
 * logic over admitted patients' STANDING conditions / medication_orders /
 * allergies instead of waiting for a new-order event. Both call sites
 * import from here rather than keeping their own copy, so a change to the
 * matching rule (e.g. a new stopword) can't silently diverge between the
 * reactive and proactive paths.
 *
 * Pure, dependency-free (no Supabase client, no framework import) so it's
 * safe to import from both the Vite frontend and a Deno edge function.
 */

import { ALLERGEN_CLASSES } from "./allergen-class-definitions.ts";
import {
  conditionAlertRules,
  type DrugConditionAlertRule,
  type DrugPairAlertRule,
  type ValueSetUseOf,
} from "./value-set-uses.ts";

/** The subset of a published `custom_value_sets` row these helpers need. */
export type MatchableValueSet = {
  name: string;
  codes: Array<{ code: string; display?: string }> | null;
};

/**
 * Extract meaningful allergy-class tokens from a value set name. Stopwords
 * describe the container (allergy, allergen, drugs, class, vocabulary
 * suffixes) rather than the clinical class itself.
 */
const VS_NAME_STOPWORDS = new Set([
  "allergy",
  "allergies",
  "allergen",
  "allergens",
  "hypersensitivity",
  "class",
  "drug",
  "drugs",
  "medication",
  "medications",
  "agents",
  "agent",
  "rxnorm",
  "snomed",
  "loinc",
  "optum",
  "spehr",
  "auto",
  "and",
  "or",
  "the",
  "of",
  "for",
  "with",
  "to",
]);

export function classTokens(name: string): string[] {
  const cleaned = name
    .replace(/\([^)]*\)/g, " ") // drop parenthetical vocabulary tags
    .replace(/[^A-Za-z]+/g, " ")
    .toLowerCase();
  const out: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    if (raw.length < 4) continue;
    if (VS_NAME_STOPWORDS.has(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** Sorted token set as one string: equal for the same words in any order. */
const tokenKey = (tokens: string[]): string => [...new Set(tokens)].sort().join(" ");

/** The single words and short phrases a free-text substance can be searched for: lowercase, with and without hyphens. */
function aliasSearchTerms(aliases: string[]): string[] {
  const out = new Set<string>();
  for (const a of aliases) {
    const lower = a.toLowerCase().trim();
    const spaced = lower.replace(/[^a-z0-9]+/g, " ").trim();
    for (const t of [lower, spaced]) if (t.length >= 4) out.add(t);
  }
  return [...out];
}

let registryTitleKeys: Array<{ key: string; terms: string[] }> | null = null;

/**
 * `classTokens` for ALLERGY-to-value-set matching (Rule 1, the sweep, the discharge narrative). Identical to
 * `classTokens(name)` for every name that is not a governed allergen class. When the name IS a registry
 * class title (VSAC name as authored, with or without the generic words and vocabulary tags: "Phenanthrene
 * Opioid Drugs", "Phenanthrene Opioid Drugs RXNORM"), the class's aliases are ADDED, so a charted "Codeine",
 * "Morphine", "Sulfa" or "Bactrim" finds its class value set although the title names neither. The VSAC name
 * itself is never changed. Use it wherever an allergy substance is matched to a value set by name;
 * `classTokens` stays for name-only comparisons (coverage, dependencies).
 */
export function classTokensWithAliases(name: string): string[] {
  const base = classTokens(name);
  if (base.length === 0) return base;
  registryTitleKeys ??= ALLERGEN_CLASSES.map((c) => ({
    key: tokenKey(classTokens(c.title)),
    terms: aliasSearchTerms(c.aliases),
  }));
  const key = tokenKey(base);
  const hit = registryTitleKeys.find((c) => c.key === key);
  const extra = EXTRA_CLASS_ALIASES[key];
  if (hit) return [...new Set([...base, ...hit.terms])];
  return extra ? [...new Set([...base, ...aliasSearchTerms(extra)])] : base;
}

/**
 * Class value sets whose name is a class word, not a drug a patient would be charted allergic to ("NSAIDs"):
 * a charted "Ibuprofen" or "Aspirin" allergy has to find that class. Keyed by the sorted token set of the name.
 */
const EXTRA_CLASS_ALIASES: Record<string, string[]> = {
  nsaids: [
    "nsaid",
    "ibuprofen",
    "naproxen",
    "ketorolac",
    "diclofenac",
    "meloxicam",
    "celecoxib",
    "indomethacin",
    "aspirin",
  ],
};

export function substanceMatchesClass(substance: string, tokens: string[]): boolean {
  const s = substance.toLowerCase();
  if (!s) return false;
  for (const t of tokens) {
    if (s.includes(t)) return true;
  }
  return false;
}

export function extensionalContains(vs: MatchableValueSet | undefined, code: string): boolean {
  if (!vs || !Array.isArray(vs.codes)) return false;
  const c = String(code).trim();
  if (!c) return false;
  return vs.codes.some((r) => String(r?.code ?? "").trim() === c);
}

/**
 * A documented chart allergy, carrying both its free-text substance string
 * AND whatever structured codes it was actually coded with (RxNorm and/or
 * SNOMED CT — see `allergies.substance_rxcui` / `allergies.substance_snomed`).
 * Either, both, or neither code may be present; `substance` is required
 * since the free-text path always needs it.
 */
export type CodedAllergy = {
  substance: string;
  rxcui?: string | null;
  snomed?: string | null;
};

/**
 * Union match for "does this documented allergy conflict with this value
 * set?" — ADDITIVE to (never a replacement for) the existing free-text
 * `substanceMatchesClass` check:
 *
 *   1. Free-text class-token match (the existing, deliberately forgiving
 *      safety net): the allergy's substance string contains one of the
 *      value set name's class tokens. This is what catches spehr's own
 *      most common real allergy — penicillin, coded as SNOMED 764146007 —
 *      against VSAC's own "Penicillin Allergy" value sets, neither of which
 *      extensionally enumerates that exact code (the RxNorm one lacks the
 *      penicillin G ingredient itself; the SNOMED one is built from allergy
 *      FINDING codes, not the substance code). Losing this path would
 *      silently break the single most common case in this app's data.
 *   2. NEW — true membership match: the allergy's own coded substance
 *      (`rxcui` and/or `snomed`) is a real extensional member of the value
 *      set (`extensionalContains`, already used for the drug side of this
 *      same check). This catches the opposite failure mode: an allergy
 *      documented with an unusual/non-obvious substance string that the
 *      free-text path would miss, but whose code is genuinely in the set
 *      (e.g. a VSAC-sourced ingredient or substance value set).
 *
 * Either signal alone is sufficient — this is a logical OR / union of the
 * two checks, never a replacement of one by the other.
 */
export function allergyMatchesValueSet(
  allergy: CodedAllergy,
  vs: MatchableValueSet,
  tokens: string[],
): boolean {
  if (substanceMatchesClass(allergy.substance, tokens)) return true;
  if (allergy.rxcui && extensionalContains(vs, allergy.rxcui)) return true;
  if (allergy.snomed && extensionalContains(vs, allergy.snomed)) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/*  Allergen-set + drug-set pairs                                      */
/* ------------------------------------------------------------------ */

/**
 * An allergen value set (what a patient is allergic TO: substances, SNOMED) paired with a drug value set (the
 * drugs that conflict, RxNorm) for one purpose, e.g. "penicillin". The pairing comes from
 * value_set_dependencies ("Safety Alerts Engine · Drug-Allergy": same purpose, lookup mode allergen or drug).
 */
export type AllergyPair = {
  purpose: string;
  allergenSets: MatchableValueSet[];
  drugSets: MatchableValueSet[];
};

export type AllergyPairMatch = {
  purpose: string;
  drugSet: MatchableValueSet;
  allergenSet: MatchableValueSet;
  allergy: CodedAllergy;
};

/** Is this charted allergy in the allergen set: by its own code, or its name appears in a code's display? */
export function allergyInAllergenSet(allergy: CodedAllergy, set: MatchableValueSet): boolean {
  if (allergy.snomed && extensionalContains(set, allergy.snomed)) return true;
  if (allergy.rxcui && extensionalContains(set, allergy.rxcui)) return true;
  const sub = allergy.substance.toLowerCase().trim();
  if (sub.length < 4 || !Array.isArray(set.codes)) return false;
  return set.codes.some((c) =>
    String(c?.display ?? "")
      .toLowerCase()
      .includes(sub),
  );
}

/**
 * The first pair where the ordered drug is in the drug set and a charted allergy is in the allergen set.
 * This is the path that lets an allergy documented only by its SNOMED substance code (how every penicillin
 * allergy in this app is coded) conflict with an RxNorm drug order, with no word-matching on set names.
 */
export function pairAllergyMatch(
  pairs: AllergyPair[],
  allergies: CodedAllergy[],
  drugCode: string,
): AllergyPairMatch | null {
  for (const p of pairs) {
    const drugSet = p.drugSets.find((d) => extensionalContains(d, drugCode));
    if (!drugSet) continue;
    for (const allergenSet of p.allergenSets) {
      const allergy = allergies.find((a) => allergyInAllergenSet(a, allergenSet));
      if (allergy) return { purpose: p.purpose, drugSet, allergenSet, allergy };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Rule 2: bleeding risk (anticoagulant + NSAID / anticoagulant)       */
/* ------------------------------------------------------------------ */

export type ActiveMedication = { code: string; name: string; status?: string | null };

/** Orders that were rejected, cancelled or stopped do not count as the patient's current therapy. */
export function isInactiveOrderStatus(status: string | null | undefined): boolean {
  return /^(rejected|cancel|discontinu|denied|void|entered in error|stopped)/i.test(
    String(status ?? "").trim(),
  );
}

export type BleedingConflict = {
  /** The other (existing) order. */
  name: string;
  code: string;
  /** What the other order is. */
  kind: "anticoag" | "nsaid";
};

/**
 * Bleeding risk, symmetric: a new anticoagulant conflicts with another anticoagulant or an NSAID, and a new
 * NSAID conflicts with an anticoagulant. Rejected / cancelled orders are ignored, and a second order of the
 * SAME drug (same code, or the same name under a different code) is not a conflict.
 *
 * With `nsaidOnly`, a new anticoagulant conflicts with an NSAID only: two anticoagulants are left to the
 * duplicate-anticoagulation drug-pair rule (rule 14, see `ownsDuplicateAnticoagulation`), so one pair of orders
 * raises one alert. A new NSAID still conflicts with an anticoagulant.
 */
export function findBleedingConflict(args: {
  code: string;
  name: string;
  anticoags: MatchableValueSet | undefined;
  nsaids: MatchableValueSet | undefined;
  meds: ActiveMedication[];
  nsaidOnly?: boolean;
}): BleedingConflict | null {
  const { code, name, anticoags, nsaids, meds, nsaidOnly = false } = args;
  const newIsAnticoag = extensionalContains(anticoags, code);
  const newIsNsaid = extensionalContains(nsaids, code);
  if (!newIsAnticoag && !newIsNsaid) return null;
  const newName = name.trim().toLowerCase();
  for (const m of meds) {
    if (isInactiveOrderStatus(m.status)) continue;
    const mCode = String(m.code ?? "").trim();
    const mName = String(m.name ?? "").trim();
    if (!mCode) continue;
    if (mCode === code) continue;
    if (newName && mName.toLowerCase() === newName) continue;
    if (extensionalContains(anticoags, mCode)) {
      if (nsaidOnly && newIsAnticoag && !newIsNsaid) continue;
      return { name: mName || mCode, code: mCode, kind: "anticoag" };
    }
    if (newIsAnticoag && extensionalContains(nsaids, mCode)) {
      return { name: mName || mCode, code: mCode, kind: "nsaid" };
    }
  }
  return null;
}

/** The published anticoagulant set Rule 2 reads (and the duplicate-anticoagulation rule pairs with itself). */
export const ANTICOAGULANTS_SET = "Anticoagulants";

/**
 * Whether a drug-pair rule from value_set_uses owns "two different anticoagulants" (a_set = b_set = Anticoagulants,
 * rule 14). While one does and the set is available, Rule 2 checks anticoagulant + NSAID only (`nsaidOnly`). Pure.
 */
export function ownsDuplicateAnticoagulation(rules: DrugPairAlertRule[]): boolean {
  return rules.some(
    (r) => r.aSet.trim() === ANTICOAGULANTS_SET && r.bSet.trim() === ANTICOAGULANTS_SET,
  );
}

/* ------------------------------------------------------------------ */
/*  Condition rules 3, 4 and 5: high acuity, sepsis, stroke warning     */
/* ------------------------------------------------------------------ */

export type CodedFinding = { code: string; display: string };

export type ConditionAlertDraft = {
  ruleKey: "rule3-high-acuity" | "rule4-sepsis" | "rule5-stroke-signs";
  message: string;
  triggerCode: string;
  triggerDisplay: string;
  valueSetNames: string[];
};

/**
 * Which acuity alerts a patient's CURRENT coded conditions earn: one draft per (rule, code), in rule order.
 *   rule 3  a code in High Acuity ED Presentations
 *   rule 4  a code in Sepsis Indicators
 *   rule 5  a code in Slurred speech or Weakness of face muscles (a stroke warning sign: any one sign is enough,
 *           as in the FAST screen)
 * Callers pass only current conditions (this encounter's diagnoses), never past medical history: a history of
 * stroke is not a stroke in progress.
 */
export function evaluateConditionAlerts(args: {
  conditions: CodedFinding[];
  highAcuity?: MatchableValueSet;
  sepsis?: MatchableValueSet;
  slurredSpeech?: MatchableValueSet;
  faceWeakness?: MatchableValueSet;
}): ConditionAlertDraft[] {
  const out: ConditionAlertDraft[] = [];
  const seen = new Set<string>();
  const push = (d: ConditionAlertDraft) => {
    const k = `${d.ruleKey}|${d.triggerCode}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(d);
  };
  for (const { code, display } of args.conditions) {
    if (!code) continue;
    if (extensionalContains(args.highAcuity, code)) {
      push({
        ruleKey: "rule3-high-acuity",
        message: "🔴 High-Acuity Presentation — immediate physician review required",
        triggerCode: code,
        triggerDisplay: display,
        valueSetNames: ["High-Acuity ED Presentations"],
      });
    }
    if (extensionalContains(args.sepsis, code)) {
      push({
        ruleKey: "rule4-sepsis",
        message: "🔴 Sepsis Indicator — initiate 3-hour bundle protocol",
        triggerCode: code,
        triggerDisplay: display,
        valueSetNames: ["Sepsis Indicators"],
      });
    }
    const slurred = extensionalContains(args.slurredSpeech, code);
    const face = extensionalContains(args.faceWeakness, code);
    if (slurred || face) {
      push({
        ruleKey: "rule5-stroke-signs",
        message:
          "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway",
        triggerCode: code,
        triggerDisplay: display,
        valueSetNames: [slurred ? "Slurred speech" : "Weakness of face muscles"],
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  The same rules, read from value_set_uses (use_type condition_alert) */
/* ------------------------------------------------------------------ */

/** Built-in condition_alert uses: exactly the rules `evaluateConditionAlerts` hard-codes (the fallback). */
export const CONDITION_ALERT_CONSUMER = "Safety Alerts Engine";
export const DEFAULT_CONDITION_ALERT_USES: ValueSetUseOf<"condition_alert">[] = [
  {
    value_set_name: "High-Acuity ED Presentations",
    rule_key: "rule3-high-acuity",
    message: "🔴 High-Acuity Presentation — immediate physician review required",
    rule_order: 3,
    set_order: 1,
  },
  {
    value_set_name: "Sepsis Indicators",
    rule_key: "rule4-sepsis",
    message: "🔴 Sepsis Indicator — initiate 3-hour bundle protocol",
    rule_order: 4,
    set_order: 1,
  },
  {
    value_set_name: "Slurred speech",
    rule_key: "rule5-stroke-signs",
    message:
      "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway",
    rule_order: 5,
    set_order: 1,
  },
  {
    value_set_name: "Weakness of face muscles",
    rule_key: "rule5-stroke-signs",
    message:
      "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway",
    rule_order: 5,
    set_order: 2,
  },
].map(({ value_set_name, ...c }) => ({
  consumer: CONDITION_ALERT_CONSUMER,
  value_set_name,
  use_type: "condition_alert" as const,
  enabled: true,
  config: { ...c, severity: "CRITICAL" as const, kind: "Clinical-Acuity" as const },
}));

export type UseConditionAlertDraft = Omit<ConditionAlertDraft, "ruleKey"> & {
  ruleKey: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Clinical-Acuity";
};

/**
 * `evaluateConditionAlerts`, generalised: the rules come from condition_alert uses. Per condition, rules in order;
 * a rule fires once per code, named by the first of its sets (in set_order) that holds the code.
 */
export function evaluateConditionAlertsFromUses(args: {
  conditions: CodedFinding[];
  sets: (valueSetName: string) => MatchableValueSet | undefined;
  uses: ValueSetUseOf<"condition_alert">[];
}): UseConditionAlertDraft[] {
  const rules = conditionAlertRules(args.uses);
  const out: UseConditionAlertDraft[] = [];
  const seen = new Set<string>();
  for (const { code, display } of args.conditions) {
    if (!code) continue;
    for (const rule of rules) {
      const hit = rule.sets.find((name) => extensionalContains(args.sets(name), code));
      if (!hit) continue;
      const k = `${rule.ruleKey}|${code}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        ruleKey: rule.ruleKey,
        message: rule.message,
        triggerCode: code,
        triggerDisplay: display,
        valueSetNames: [hit],
        severity: rule.severity,
        kind: rule.kind,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Current codes: conditions rows plus patients.snomed_codes          */
/* ------------------------------------------------------------------ */

/**
 * A patient's current coded findings: the condition rows first (as given, display kept), then every code held only on
 * `patients.snomed_codes` (text[], the admission's coded diagnoses: where acute-pathway codes such as ACS, febrile
 * neutropenia and PE live), with an empty display for the caller to fill. Deduped by code; order kept, so a patient
 * whose codes were all in `conditions` gets exactly the list they got before.
 */
export function mergeCurrentFindings(
  conditions: CodedFinding[],
  patientCodes: unknown,
): CodedFinding[] {
  const out = [...conditions];
  const seen = new Set(conditions.map((c) => c.code));
  for (const raw of Array.isArray(patientCodes) ? patientCodes : []) {
    const code = String(raw ?? "").trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, display: "" });
  }
  return out;
}

/** The display a set gives a code, or null. */
export function setDisplayFor(vs: MatchableValueSet | undefined, code: string): string | null {
  if (!vs || !Array.isArray(vs.codes)) return null;
  const hit = vs.codes.find((r) => String(r?.code ?? "").trim() === code);
  const d = String(hit?.display ?? "").trim();
  return d || null;
}

/* ------------------------------------------------------------------ */
/*  Two-set drug rules from value_set_uses                             */
/*  (drug_pair_alert, drug_condition_alert)                            */
/* ------------------------------------------------------------------ */

export type DrugRef = { code: string; name: string };

/** The ingredient word of a drug name ("Ondansetron hydrochloride" -> "ondansetron"), or "". */
export function ingredientKey(name: string | null | undefined): string {
  const m = String(name ?? "")
    .toLowerCase()
    .match(/[a-z]{4,}/);
  return m ? m[0] : "";
}

/**
 * Two orders of the same drug: the same code, the same name, or the same ingredient word (ondansetron 26225 and
 * ondansetron HCl 203148). As in Rule 2, a second order of one drug is never a pair.
 */
export function sameDrug(a: DrugRef, b: DrugRef): boolean {
  const ac = String(a.code ?? "").trim();
  const bc = String(b.code ?? "").trim();
  if (ac && ac === bc) return true;
  const an = String(a.name ?? "")
    .trim()
    .toLowerCase();
  const bn = String(b.name ?? "")
    .trim()
    .toLowerCase();
  if (an && an === bn) return true;
  const ak = ingredientKey(an);
  return !!ak && ak === ingredientKey(bn);
}

/** Stable identity of a drug for alert dedupe: its ingredient word, else its code. */
export const drugIdentity = (d: DrugRef): string => ingredientKey(d.name) || String(d.code).trim();

const activeOrders = (meds: ActiveMedication[]): DrugRef[] =>
  meds
    .filter((m) => !isInactiveOrderStatus(m.status))
    .map((m) => ({ code: String(m.code ?? "").trim(), name: String(m.name ?? "").trim() }))
    .filter((m) => m.code);

const label = (d: DrugRef) => d.name || d.code;

export type DrugPairAlertDraft = {
  ruleKey: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Drug-Drug";
  /** The pair, order-free ("azithromycin+ondansetron"): one alert per rule per pair. */
  triggerCode: string;
  triggerDisplay: string;
  drug: DrugRef;
  partner: DrugRef;
  valueSetNames: string[];
};

/**
 * Drug-pair rules over a patient's ACTIVE orders (rejected / cancelled / stopped ignored, as in Rule 2). With
 * `newOrder`, only pairs that include it (symmetric: it may be in either set); without, every pair of current
 * orders. A rule whose sets are not both available is silent. Two orders of the same drug are never a pair, so a
 * rule with a_set = b_set fires only for two different drugs of that set. One draft per rule per drug pair.
 */
export function evaluateDrugPairAlerts(args: {
  rules: DrugPairAlertRule[];
  sets: (name: string) => MatchableValueSet | undefined;
  meds: ActiveMedication[];
  newOrder?: DrugRef | null;
}): DrugPairAlertDraft[] {
  const active = activeOrders(args.meds);
  const newOrder =
    args.newOrder && String(args.newOrder.code ?? "").trim()
      ? { code: String(args.newOrder.code).trim(), name: String(args.newOrder.name ?? "").trim() }
      : null;
  // a new order without a code matches nothing; no new order means "every current order"
  const firsts = args.newOrder ? (newOrder ? [newOrder] : []) : active;
  const out: DrugPairAlertDraft[] = [];
  for (const rule of args.rules) {
    const A = args.sets(rule.aSet);
    const B = args.sets(rule.bSet);
    if (!A || !B) continue;
    const seen = new Set<string>();
    for (const x of firsts) {
      const xa = extensionalContains(A, x.code);
      const xb = extensionalContains(B, x.code);
      if (!xa && !xb) continue;
      for (const y of active) {
        if (sameDrug(x, y)) continue;
        const hit =
          (xa && extensionalContains(B, y.code)) || (xb && extensionalContains(A, y.code));
        if (!hit) continue;
        const key = [drugIdentity(x), drugIdentity(y)].sort().join("+");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          ruleKey: rule.ruleKey,
          message: rule.message,
          severity: rule.severity,
          kind: rule.kind,
          triggerCode: key,
          triggerDisplay: `${label(x)} + ${label(y)}`,
          drug: x,
          partner: y,
          valueSetNames: rule.aSet === rule.bSet ? [rule.aSet] : [rule.aSet, rule.bSet],
        });
      }
    }
  }
  return out;
}

export type DrugConditionAlertDraft = {
  ruleKey: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Clinical-Acuity";
  /** The drug ("vancomycin"): one alert per rule per drug. */
  triggerCode: string;
  triggerDisplay: string;
  drug: DrugRef;
  condition: CodedFinding;
  valueSetNames: string[];
};

/**
 * Drug-condition rules: an active order for a drug in the drug set while a current condition is in the condition
 * set. `orders` is the new order alone or every current order; both sets must be available.
 *
 * Which conditions are current depends on the rule's scope: "active" (the default) reads `conditions` (every active
 * condition row, any category, plus patients.snomed_codes: right for a chronic disease such as CKD); "encounter"
 * reads `encounterConditions` (active encounter diagnoses plus patients.snomed_codes: an acute condition such as
 * ischaemic stroke, not one in the medical history). Without `encounterConditions` an encounter rule is silent.
 */
export function evaluateDrugConditionAlerts(args: {
  rules: DrugConditionAlertRule[];
  sets: (name: string) => MatchableValueSet | undefined;
  orders: ActiveMedication[];
  conditions: CodedFinding[];
  encounterConditions?: CodedFinding[];
}): DrugConditionAlertDraft[] {
  const orders = activeOrders(args.orders);
  const out: DrugConditionAlertDraft[] = [];
  for (const rule of args.rules) {
    const D = args.sets(rule.drugSet);
    const C = args.sets(rule.conditionSet);
    if (!D || !C) continue;
    const pool =
      rule.conditionScope === "encounter" ? (args.encounterConditions ?? []) : args.conditions;
    const cond = pool.find((c) => c.code && extensionalContains(C, c.code));
    if (!cond) continue;
    const condition = {
      code: cond.code,
      display: cond.display || setDisplayFor(C, cond.code) || cond.code,
    };
    const seen = new Set<string>();
    for (const o of orders) {
      if (!extensionalContains(D, o.code)) continue;
      const key = drugIdentity(o);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ruleKey: rule.ruleKey,
        message: rule.message,
        severity: rule.severity,
        kind: rule.kind,
        triggerCode: key,
        triggerDisplay: `${label(o)} with ${condition.display}`,
        drug: o,
        condition,
        valueSetNames: [rule.drugSet, rule.conditionSet],
      });
    }
  }
  return out;
}
