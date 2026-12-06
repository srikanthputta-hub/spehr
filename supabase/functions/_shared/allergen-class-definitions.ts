/**
 * Governed registry of drug-allergy CLASSES the Auto Terminologist may define on its own.
 * --------------------------------------------------------------
 * The Safety Alerts Engine files `Drug-Allergy coverage for "<allergy>"` requests and merges every drug
 * ordered for an allergic patient into `seed_codes`. Those are candidates, not class members (Sulfa ->
 * apixaban, acetaminophen, metoprolol), so a class value set cannot be built from them. A clinical
 * terminologist defines the CLASS (which drugs would trigger a conflict) from authoritative terminology and
 * has the clinical decisions signed off. This file is that definition, as data:
 *
 *   - which allergy names resolve to which class (`aliases`),
 *   - which RxNorm ingredients are members (`members`, by NAME: the pass resolves and verifies the codes),
 *   - the clinical questions a person must decide, with a recommended default FIRST, and what each answer
 *     does (`conditionalMembers`, `decisionText`, `heldOptions`).
 *
 * Adding a class is a clinical decision: it needs a named clinician's sign-off, then an entry here. Nothing
 * outside this registry is ever defined automatically (Penicillin is authored by the owner and is NOT here;
 * Eggs and Latex are not drug classes and are left to a person).
 *
 * Pure data plus pure helpers; no I/O and no imports, so it loads under Deno, Vite and Node.
 */

export type ClassQuestionDef = {
  id: string;
  question: string;
  /** The recommended answer is ALWAYS first. */
  options: string[];
};

/** Members added at ready-to-author time when a question is answered with exactly this option. */
export type ConditionalMember = {
  questionId: string;
  option: string;
  members: Array<{ name: string; rxcui: string }>;
};

/** Text added to the purpose fields when a question is answered with exactly this option. */
export type DecisionText = {
  questionId: string;
  option: string;
  inclusion?: string;
  exclusion?: string;
};

/**
 * An answer the engine will NOT act on: the broad definitions (all opioids, all first generation
 * cephalosporins, non-antibiotic sulfonamides) are built by a person. The packet stays at
 * needs_clinical_decision with `note`.
 */
export type HeldOption = { questionId: string; option: string; note: string };

export type AllergenClassDefinition = {
  key: string;
  /** The VSAC value set name: letters, digits and spaces only (VSAC rejects hyphens and punctuation). */
  title: string;
  /** Normalised allergy names (see normalizeAllergenSubject) that resolve to this class. */
  aliases: string[];
  /** RxNorm ingredient (IN) NAMES. Resolved to RxCUIs and verified active at build time. */
  members: string[];
  /** Also include multiple-ingredient (MIN) concepts that contain a member (see the MIN rule). */
  includeCombinations: boolean;
  /**
   * An ingredient that, when it appears in a combination next to a member, keeps the combination OUT
   * (it belongs to a class this one deliberately does not cover). Names, compared normalised.
   */
  excludedIngredients: string[];
  /** value_set_dependencies.value_set_name to link (matched with normalizeDependencyName). */
  dependencyNames: string[];
  /** One plain sentence: why these members. */
  rationale: string;
  /** Always-true exclusions, written as purpose text. */
  staticExclusions: string[];
  questions: ClassQuestionDef[];
  conditionalMembers: ConditionalMember[];
  decisionText: DecisionText[];
  heldOptions: HeldOption[];
};

const SULFA_Q_SULFASALAZINE =
  "Include sulfasalazine (recommended for safety: alerts rather than misses)";
const SULFA_Q_NON_ANTIBIOTIC =
  "No, antibacterial sulfonamides only (recommended: cross-reactivity with non-antibiotic sulfonamides is low)";
const OPIOID_Q_SYNTHETIC =
  "Yes, exclude (recommended: structurally unrelated, cross-reactivity uncommon)";
const CEFAZOLIN_Q_ONLY =
  "Cefazolin only (recommended: cefazolin has a unique side chain, cross-reactivity is low)";

export const ALLERGEN_CLASSES: AllergenClassDefinition[] = [
  {
    key: "sulfonamide-antibacterials",
    title: "Sulfonamide Antibacterial Drugs",
    aliases: [
      "sulfa",
      "sulfa drugs",
      "sulfonamide",
      "sulfonamides",
      "sulfamethoxazole",
      "bactrim",
      "co-trimoxazole",
      "cotrimoxazole",
      "septra",
    ],
    members: [
      "sulfamethoxazole",
      "sulfadiazine",
      "sulfisoxazole",
      "sulfacetamide",
      "sulfamethizole",
    ],
    includeCombinations: true,
    excludedIngredients: [],
    dependencyNames: ["Sulfonamide Drugs", "Sulfa Allergens"],
    rationale:
      "A sulfa allergy is a reaction to the antibacterial sulfonamides; the class is those ingredients, their salt forms and the combinations that contain them (for example sulfamethoxazole with trimethoprim). Trimethoprim on its own is not a sulfonamide and is not a member.",
    staticExclusions: ["Excludes trimethoprim when it is the only ingredient."],
    questions: [
      {
        id: "sulfasalazine",
        question:
          "Include sulfasalazine (an anti-inflammatory that contains a sulfonamide) in the sulfa allergy set?",
        options: [SULFA_Q_SULFASALAZINE, "Exclude sulfasalazine"],
      },
      {
        id: "non-antibiotic-sulfonamides",
        question:
          "Include non-antibiotic sulfonamides (furosemide, hydrochlorothiazide, celecoxib)?",
        options: [SULFA_Q_NON_ANTIBIOTIC, "Yes, include non-antibiotic sulfonamides"],
      },
    ],
    conditionalMembers: [
      {
        questionId: "sulfasalazine",
        option: SULFA_Q_SULFASALAZINE,
        members: [{ name: "sulfasalazine", rxcui: "9524" }],
      },
    ],
    decisionText: [
      {
        questionId: "sulfasalazine",
        option: SULFA_Q_SULFASALAZINE,
        inclusion:
          "Also includes sulfasalazine, which contains a sulfonamide, so that an allergy alert is raised rather than missed.",
      },
      {
        questionId: "sulfasalazine",
        option: "Exclude sulfasalazine",
        exclusion: "Excludes sulfasalazine.",
      },
      {
        questionId: "non-antibiotic-sulfonamides",
        option: SULFA_Q_NON_ANTIBIOTIC,
        exclusion:
          "Excludes non-antibiotic sulfonamides such as furosemide, hydrochlorothiazide and celecoxib.",
      },
    ],
    heldOptions: [
      {
        questionId: "non-antibiotic-sulfonamides",
        option: "Yes, include non-antibiotic sulfonamides",
        note: "A broad sulfonamide set (non-antibiotic sulfonamides included) is built by a person; the engine does not define it.",
      },
    ],
  },
  {
    key: "phenanthrene-opioids",
    title: "Phenanthrene Opioid Drugs",
    aliases: [
      "codeine",
      "morphine",
      "hydrocodone",
      "oxycodone",
      "hydromorphone",
      "opiate",
      "opiates",
      "narcotic",
      "narcotics",
    ],
    members: [
      "morphine",
      "codeine",
      "hydrocodone",
      "oxycodone",
      "hydromorphone",
      "oxymorphone",
      "dihydrocodeine",
    ],
    includeCombinations: true,
    excludedIngredients: ["fentanyl", "methadone", "meperidine", "tramadol"],
    dependencyNames: [],
    rationale:
      "An allergy to one phenanthrene opioid (codeine, morphine and relatives) is treated as an allergy to the structural class, so an order for any of them raises an alert. The class is those ingredients, their salt forms and the combinations that contain them.",
    staticExclusions: [],
    questions: [
      {
        id: "synthetic-opioids",
        question:
          "Exclude synthetic opioids (fentanyl, methadone, meperidine, tramadol) from the opioid allergy set?",
        options: [OPIOID_Q_SYNTHETIC, "No, include all opioids"],
      },
    ],
    conditionalMembers: [],
    decisionText: [
      {
        questionId: "synthetic-opioids",
        option: OPIOID_Q_SYNTHETIC,
        exclusion:
          "Excludes synthetic opioids such as fentanyl, methadone, meperidine and tramadol.",
      },
    ],
    heldOptions: [
      {
        questionId: "synthetic-opioids",
        option: "No, include all opioids",
        note: "A set of all opioids is built by a person; the engine defines only the phenanthrene class.",
      },
    ],
  },
  {
    key: "cefazolin",
    title: "Cefazolin Drugs",
    aliases: ["cefazolin", "ancef", "kefzol"],
    members: ["cefazolin"],
    includeCombinations: true,
    excludedIngredients: [],
    dependencyNames: ["Cephalosporin Drugs"],
    rationale:
      "A cefazolin allergy is defined by cefazolin itself (its salt forms and any combination that contains it); cefazolin has a side chain no other cephalosporin shares, so it is not treated as a cephalosporin class allergy.",
    staticExclusions: [],
    questions: [
      {
        id: "first-generation-cephalosporins",
        question:
          "Limit to cefazolin, or include other first-generation cephalosporins (cephalexin, cefadroxil)?",
        options: [CEFAZOLIN_Q_ONLY, "Include first-generation cephalosporins"],
      },
    ],
    conditionalMembers: [],
    decisionText: [
      {
        questionId: "first-generation-cephalosporins",
        option: CEFAZOLIN_Q_ONLY,
        exclusion: "Excludes other cephalosporins, including cephalexin and cefadroxil.",
      },
    ],
    heldOptions: [
      {
        questionId: "first-generation-cephalosporins",
        option: "Include first-generation cephalosporins",
        note: "A first-generation cephalosporin set is built by a person; the engine defines only cefazolin.",
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/*  Name resolution                                                     */
/* ------------------------------------------------------------------ */

/**
 * `"Sulfa"` -> `sulfa`; `Co-Trimoxazole` -> `co trimoxazole`. Lowercase, quotes removed, every run of
 * non-alphanumerics collapsed to one space. A full request name is also accepted: the quoted allergy name
 * is extracted first.
 */
export function normalizeAllergenSubject(raw: unknown): string {
  let text = String(raw ?? "").trim();
  const quoted = ALLERGEN_REQUEST_NAME.exec(text);
  if (quoted) text = quoted[1];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The request names the engines file for an allergy: `Drug-Allergy coverage for "Sulfa"`. */
const ALLERGEN_REQUEST_NAME =
  /^(?:allergy-class|allergen-class|drug-allergy)\s+coverage\s+for\s+["“](.+?)["”]$/i;

/** The registry class an allergy name belongs to, or null (Penicillin, Eggs, Latex: not here). */
export function resolveAllergenClass(subject: string): AllergenClassDefinition | null {
  const s = normalizeAllergenSubject(subject);
  if (!s) return null;
  return (
    ALLERGEN_CLASSES.find((c) => c.aliases.some((a) => normalizeAllergenSubject(a) === s)) ?? null
  );
}

/**
 * The class a REQUEST asks for. Only the allergy request names count (`Drug-Allergy coverage for "Sulfa"`,
 * `Allergen-class coverage for "Sulfa"`): a bare request called "Morphine" from another consumer is not an
 * allergy class request.
 */
export function allergenClassForRequest(requestedName: unknown): AllergenClassDefinition | null {
  const m = ALLERGEN_REQUEST_NAME.exec(String(requestedName ?? "").trim());
  return m ? resolveAllergenClass(m[1]) : null;
}

export function getAllergenClass(key: unknown): AllergenClassDefinition | null {
  return ALLERGEN_CLASSES.find((c) => c.key === key) ?? null;
}

/** `consumer_ref.class.aliases` of a packet row (the words its class covers), else []. */
export function classAliasTokenSource(consumerRef: unknown): string[] {
  const ref =
    consumerRef && typeof consumerRef === "object" && !Array.isArray(consumerRef)
      ? (consumerRef as Record<string, unknown>)
      : null;
  const cls = ref?.class;
  const aliases =
    cls && typeof cls === "object" && !Array.isArray(cls)
      ? (cls as Record<string, unknown>).aliases
      : null;
  return Array.isArray(aliases) ? aliases.filter((a): a is string => typeof a === "string") : [];
}

/* ------------------------------------------------------------------ */
/*  Decisions                                                           */
/* ------------------------------------------------------------------ */

const norm = (v: unknown): string =>
  String(v ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

export type DecisionOutcome =
  | {
      kind: "ready";
      /** Stable text of the answers, to tell whether they have been applied. */
      signature: string;
      extraMembers: Array<{ name: string; rxcui: string }>;
      inclusions: string[];
      exclusions: string[];
    }
  | { kind: "hold"; note: string };

/**
 * What the recorded answers mean for a class. Pure. Every question must be answered with exactly one of
 * its listed options (case and spacing aside); an answer in other words, or a broad option, holds the
 * packet for a person.
 */
export function interpretDecisions(
  def: AllergenClassDefinition,
  questions: Array<{ id?: unknown; decision?: unknown }>,
): DecisionOutcome {
  const byId = new Map(questions.map((q) => [String(q?.id ?? ""), q]));
  const picked: Array<[string, string]> = [];
  const held: string[] = [];
  const inclusions: string[] = [];
  const exclusions: string[] = [];
  const extra = new Map<string, { name: string; rxcui: string }>();
  for (const q of def.questions) {
    const got = byId.get(q.id);
    const decision = norm(got?.decision);
    const option = q.options.find((o) => norm(o) === decision);
    if (!decision || !option) {
      held.push(
        `The answer recorded for "${q.question}" is not one of the listed options, so a person must complete this packet.`,
      );
      continue;
    }
    picked.push([q.id, option]);
    const hold = def.heldOptions.find((h) => h.questionId === q.id && h.option === option);
    if (hold) held.push(hold.note);
    for (const c of def.conditionalMembers)
      if (c.questionId === q.id && c.option === option)
        for (const m of c.members) extra.set(m.rxcui, m);
    for (const t of def.decisionText)
      if (t.questionId === q.id && t.option === option) {
        if (t.inclusion) inclusions.push(t.inclusion);
        if (t.exclusion) exclusions.push(t.exclusion);
      }
  }
  if (held.length > 0) return { kind: "hold", note: held.join(" ") };
  return {
    kind: "ready",
    signature: picked.map(([id, o]) => `${id}=${o}`).join("|"),
    extraMembers: [...extra.values()],
    inclusions,
    exclusions,
  };
}
