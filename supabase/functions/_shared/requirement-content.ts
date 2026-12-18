/**
 * Requirement CONTENT: the Auto Terminologist authors what goes INTO a value set spehr requires.
 * --------------------------------------------------------------
 * A requirement brief (requirement-packets.ts) used to carry no codes: the vs agent decided the content in VSAC. That is
 * not how a hospital works: the terminologist defines the set, the person at the keyboard only enters it. This module
 * is the pure half of that definition (no network, no database), so every rule here is unit-tested with plain data:
 *
 *   1. VOCABULARY   from how the consumer looks the set up (allergen -> SNOMED CT substances, drug -> RxNorm,
 *                   risk adjustment -> ICD-10-CM, imaging/procedure charges -> CPT, lab -> LOINC, else SNOMED CT).
 *   2. SEARCH PLAN  the terms to look up (a small registry for sets whose members spehr already knows, else words
 *                   taken from the set name and purpose) and the SHAPE: one root that covers the need, or a list of
 *                   member concepts.
 *   3. ROOTS        UMLS search hits ranked deterministically (exact name first, then word coverage; drug products,
 *                   "history of", "allergy to" etc. are never a substance or condition root).
 *   4. DEFINITION   one SNOMED CT root whose expansion is within the rule bounds -> intensional "descendants and self
 *                   of ONE root"; anything else -> an explicit extensional list (deduplicated, inactive and excluded
 *                   codes recorded with a reason, at most CONTENT_MAX_CODES codes).
 *   5. DRUGS        RxNorm ingredients and the clinical drug / pack term types the app's orders use (DRUG_TTYS).
 *   6. TEXT         plain-language purpose, inclusion and exclusion text, and one line "what it will do".
 *   7. LIVE MATCHES how many records in spehr's own tables carry a member code today. A set that matches nothing is
 *                   inert (it matches no live record today) and is shown with a warning, not held: its consumer is waiting for it.
 *
 * Deterministic rules only; no LLM. The I/O half (UMLS proxy, RxNav, live tables) is requirement-content-io.ts.
 */

import { vsacSafeText } from "./vsac-safe-text.ts";
import { USE_CATALOGUE } from "./use-catalogue.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

/** Version of the authoring rules. Content written by an older version is authored again (while editable). */
export const CONTENT_VERSION = 1;
/** Same value as MAX_CODES in vsac-packet-verification.ts (a test pins them together). */
export const CONTENT_MAX_CODES = 400;
/** Same bounds as INTENSIONAL_EXPANSION_MIN/MAX in vsac-packet-verification.ts (a test pins them together). */
export const RULE_MIN = 1;
export const RULE_MAX = 5000;
/** A root needs at least this score (see `scoreHit`). */
export const MIN_ROOT_SCORE = 0.75;
/** SNOMED CT "Substance (substance)": every allergen root must sit under it. */
export const SNOMED_SUBSTANCE_ROOT = "105590001";
/** RxNorm term types a drug set lists: ingredients, then the clinical drugs and packs orders are written with. */
export const DRUG_TTYS = ["IN", "PIN", "MIN", "SCD", "SBD", "GPCK", "BPCK"] as const;
/** Kept first when a drug list must be trimmed (orders in spehr carry these most). */
const DRUG_TTY_PRIORITY: Record<string, number> = {
  IN: 0,
  PIN: 1,
  MIN: 2,
  SCD: 3,
  GPCK: 4,
  SBD: 5,
  BPCK: 6,
};
/** Most excluded codes recorded one by one (the rest are summarised in the rationale). */
export const MAX_EXCLUDED_LISTED = 200;

export type ContentVocabulary = "SNOMED CT" | "RxNorm" | "ICD-10-CM" | "CPT" | "LOINC";
export type ConceptKind = "substance" | "condition" | "drug" | "procedure" | "observation";

/** UMLS source abbreviation for a vocabulary. */
export const UMLS_SAB: Record<ContentVocabulary, string> = {
  "SNOMED CT": "SNOMEDCT_US",
  RxNorm: "RXNORM",
  "ICD-10-CM": "ICD10CM",
  CPT: "CPT",
  LOINC: "LNC",
};

/** What the authoring needs to know about the consumer's need. */
export type ContentRequirement = {
  name: string;
  consumer: string;
  purpose: string | null;
  lookup_mode: string | null;
  vocabulary_hint: string | null;
  required: boolean;
};

export type ContentCode = { code: string; display: string; tty?: string };
export type ExcludedCode = { code: string; display: string; reason: string };
export type RootConcept = { code: string; display: string; term: string };
export type ContentRule = {
  type: "descendant-or-self";
  code: string;
  display: string;
  expansion_total: number | null;
};

/** Records per source table whose code is a member, e.g. {"allergies.substance_snomed": 12}. */
export type LiveMatches = {
  by_table: Record<string, number>;
  total: number;
  /** True when the member list used for counting was cut short (a rule bigger than one expansion page). */
  lower_bound: boolean;
  tables: string[];
};

/** `consumer_ref.authored_content`: the definition the vs agent enters, plus why. */
export type AuthoredContent = {
  v: number;
  status: "authored" | "held";
  /** Why a person must look at it (status "held"). */
  hold_reason: string | null;
  vocabulary: ContentVocabulary;
  kind: ConceptKind;
  definition: "intensional" | "extensional";
  rule: ContentRule | null;
  /** The codes to enter (extensional), or the members the rule expands to as far as they were listed. */
  codes: ContentCode[];
  excluded: ExcludedCode[];
  roots: RootConcept[];
  live: LiveMatches;
  what_it_will_do: string;
  rationale: string[];
  purpose: {
    clinical_focus: string;
    data_element_scope: string;
    inclusion_criteria: string;
    exclusion_criteria: string;
  };
  code_system_version: string | null;
  authored_at: string;
};

/* ------------------------------------------------------------------ */
/*  Small helpers                                                      */
/* ------------------------------------------------------------------ */

export const normText = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const tokens = (s: unknown) => normText(s).split(" ").filter(Boolean);

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/* ------------------------------------------------------------------ */
/*  1. Vocabulary and kind                                             */
/* ------------------------------------------------------------------ */

/** The vocabulary the set is authored in. Pure. */
export function chooseVocabulary(req: ContentRequirement): ContentVocabulary {
  const mode = String(req.lookup_mode ?? "");
  const text = ` ${normText(`${req.name} ${req.purpose ?? ""}`)} `;
  if (mode === "drug") return "RxNorm";
  // a lab set (a catalogue lab order panel) is written in LOINC
  if (mode === "lab") return "LOINC";
  if (mode === "allergen") return "SNOMED CT";
  // a catalogue ICD-10-CM or CPT order says so in its lookup mode (catalogue-orders.ts lookupModeOf)
  if (mode === "icd10") return "ICD-10-CM";
  if (mode === "cpt") return "CPT";
  const hint = String(req.vocabulary_hint ?? "").toLowerCase();
  if (hint.includes("icd") || / risk adjust| icd /.test(text)) return "ICD-10-CM";
  if (hint.includes("rxnorm")) return "RxNorm";
  // "SNOMED CT" names a code system, not a CT scan: it must not read as CPT
  const cptText = text.replace(/ snomed ct /g, " snomed ");
  if (
    hint.includes("cpt") ||
    / (cpt|imaging|ct|mri|x ray|ultrasound|charge|charges|procedures?) /.test(cptText)
  )
    return "CPT";
  if (hint.includes("loinc") || / (loinc|lab|labs|laboratory|panel) /.test(text)) return "LOINC";
  return "SNOMED CT";
}

/** What kind of concept the set holds. Pure. */
export function conceptKind(req: ContentRequirement, vocab: ContentVocabulary): ConceptKind {
  if (req.lookup_mode === "allergen") return "substance";
  if (vocab === "RxNorm") return "drug";
  if (vocab === "CPT") return "procedure";
  if (vocab === "LOINC") return "observation";
  return "condition";
}

/** Where spehr stores codes of this vocabulary and kind: the tables a member can match. Pure. */
export function liveMatchColumns(vocab: ContentVocabulary, kind: ConceptKind): string[] {
  if (vocab === "RxNorm") return ["medication_orders.rxnorm_code", "allergies.substance_rxcui"];
  if (vocab === "ICD-10-CM") return ["conditions.icd10_code"];
  if (vocab === "CPT") return ["procedures.cpt_code"];
  // lab_results carries the same LOINC code as its order; both count (an imported panel matches orders and results).
  if (vocab === "LOINC") return ["lab_orders.loinc_code", "lab_results.loinc_code"];
  if (kind === "substance") return ["allergies.substance_snomed"];
  if (kind === "procedure") return ["procedures.snomed_code", "radiology_orders.snomed_code"];
  // patients.snomed_codes (text[]): the admission's coded diagnoses. Acute-pathway codes (ACS, febrile neutropenia,
  // PE, severe sepsis, GI bleed) are often held only there, and the alert and order-set consumers read it too.
  return ["conditions.snomed_code", "patients.snomed_codes"];
}

/**
 * A LOINC code written as a search term ("2951-2"): the author looks it up as that exact code (one member per term)
 * instead of a word search, which returns every specimen and method variant. Pure.
 */
export function isLoincCodeTerm(term: unknown): boolean {
  return /^[0-9]{1,7}-[0-9]$/.test(String(term ?? "").trim());
}

/**
 * A CPT code written as a search term ("87040"; Category II/III codes end in F/T): the author looks it up as that exact
 * code (one member per term) instead of a word search, which returns every neighbouring procedure. Pure.
 */
export function isCptCodeTerm(term: unknown): boolean {
  return /^[0-9]{4}[0-9FT]$/.test(String(term ?? "").trim());
}

/** Live-match columns that hold an ARRAY of codes (a record matches when any element does). */
export const ARRAY_CODE_COLUMNS: ReadonlySet<string> = new Set(["patients.snomed_codes"]);

/* ------------------------------------------------------------------ */
/*  2. Search plan                                                     */
/* ------------------------------------------------------------------ */

export type SearchPlan = {
  vocabulary: ContentVocabulary;
  kind: ConceptKind;
  /** Vocabulary the roots are searched in (drugs and ICD-10-CM start from SNOMED CT concepts). */
  searchVocabulary: ContentVocabulary;
  /** What the roots are: a substance list for allergens and drugs, conditions for ICD-10-CM. */
  rootKind: ConceptKind;
  terms: string[];
  /** one_root: the best hit of the first term that has one is THE root. members: every term is one member. */
  shape: "one_root" | "members";
  source: "registry" | "derived";
};

/**
 * Sets whose members spehr already knows (src/data/value-set-attributes.json carries per-code attributes for these
 * two; a test keeps the lists in step) and sets whose name alone is not a search term. Keyed by `normText(name)`.
 */
export const SEARCH_PLAN_REGISTRY: Record<
  string,
  { terms: string[]; shape: "one_root" | "members" }
> = {
  "isolation precaution diagnoses": {
    shape: "members",
    terms: [
      "Methicillin resistant Staphylococcus aureus infection",
      "Clostridioides difficile infection",
      "Tuberculosis",
      "Measles",
      "Varicella",
      "Influenza",
      "COVID-19",
    ],
  },
  "specialist consult triggers": {
    shape: "members",
    terms: [
      "Ischemic stroke",
      "Acute coronary syndrome",
      "Heart failure",
      "Atrial fibrillation",
      "Supraventricular tachycardia",
      "Appendicitis",
      "Acute cholecystitis",
      "Closed fracture of neck of femur",
      "Sepsis",
      "Pulmonary embolism",
      "Acute respiratory failure",
      "Febrile neutropenia",
      "Metastatic malignant neoplasm to bone",
      "Malignant neoplasm of lung",
      "Lower gastrointestinal hemorrhage",
      "Overdose",
    ],
  },
  "nsaid hypersensitivity allergens": {
    shape: "one_root",
    terms: ["Non-steroidal anti-inflammatory agent", "Nonsteroidal anti-inflammatory agent"],
  },
  "iodine contrast allergens": {
    shape: "members",
    terms: ["Iodinated contrast media", "Iodine"],
  },
  "iodinated contrast agents": {
    shape: "one_root",
    terms: ["Iodinated contrast media", "Iodine contrast media"],
  },
};

// The use catalogue's orders carry their own search plans (use-catalogue.ts); an entry above wins on a name clash.
for (const o of USE_CATALOGUE) {
  const key = normText(o.name);
  if (!SEARCH_PLAN_REGISTRY[key])
    SEARCH_PLAN_REGISTRY[key] = { shape: o.search.shape, terms: [...o.search.terms] };
}

/** Words that name the KIND of list, not what is in it. */
const NOISE_WORDS = new Set([
  "allergen",
  "allergens",
  "allergy",
  "allergies",
  "agent",
  "agents",
  "drug",
  "drugs",
  "medication",
  "medications",
  "diagnosis",
  "diagnoses",
  "trigger",
  "triggers",
  "codes",
  "code",
  "set",
  "value",
  "list",
  "rxnorm",
  "snomed",
  "snomedct",
  "icd",
  "cpt",
  "loinc",
  "optum",
  "hypersensitivity",
  "class",
  "starter",
]);

/** Search terms from the set name and a slug-like purpose ("iodine-contrast"). Pure. */
export function derivedSearchTerms(req: ContentRequirement): string[] {
  const out: string[] = [];
  const push = (t: string) => {
    const clean = t.replace(/\s+/g, " ").trim();
    if (clean && !out.some((o) => normText(o) === normText(clean))) out.push(clean);
  };
  push(
    tokens(req.name)
      .filter((t) => !NOISE_WORDS.has(t))
      .join(" "),
  );
  const purpose = String(req.purpose ?? "").trim();
  // a short slug ("cephalosporin", "nsaid-hypersensitivity") is a search term; a sentence is not
  if (purpose && /^[a-z0-9-]+$/i.test(purpose) && purpose.length <= 40)
    push(
      tokens(purpose.replace(/-/g, " "))
        .filter((t) => !NOISE_WORDS.has(t))
        .join(" "),
    );
  return out;
}

/** The search plan for a requirement. Pure. */
export function planSearch(req: ContentRequirement): SearchPlan {
  const vocabulary = chooseVocabulary(req);
  const kind = conceptKind(req, vocabulary);
  const searchVocabulary: ContentVocabulary =
    vocabulary === "RxNorm" || vocabulary === "ICD-10-CM" ? "SNOMED CT" : vocabulary;
  const rootKind: ConceptKind =
    vocabulary === "RxNorm" ? "substance" : vocabulary === "ICD-10-CM" ? "condition" : kind;
  const reg = SEARCH_PLAN_REGISTRY[normText(req.name)];
  if (reg)
    return {
      vocabulary,
      kind,
      searchVocabulary,
      rootKind,
      terms: [...reg.terms],
      shape: reg.shape,
      source: "registry",
    };
  return {
    vocabulary,
    kind,
    searchVocabulary,
    rootKind,
    terms: derivedSearchTerms(req),
    // CPT and LOINC have no hierarchy rule: every matching hit is a member
    shape: vocabulary === "CPT" || vocabulary === "LOINC" ? "members" : "one_root",
    source: "derived",
  };
}

/* ------------------------------------------------------------------ */
/*  3. Ranking UMLS search hits                                        */
/* ------------------------------------------------------------------ */

export type SearchHit = { code: string; name: string };

/** Names that are never a root of this kind (unless the search term itself says so). */
const NOT_A_ROOT: Partial<Record<ConceptKind, RegExp>> = {
  substance:
    /\b(product|products|containing|tablet|capsule|injection|oral|solution|allergy|allergic|hypersensitivity|adverse|poisoning|overdose|measurement|level|intolerance|reaction|exposure)\b/,
  condition:
    /\b(history|family|suspected|screening|risk|negative|absent|excluded|resolved|vaccination|vaccine|immunization|contact with|carrier|test|measurement)\b/,
  drug: /\b(allergy|hypersensitivity|adverse|poisoning|measurement)\b/,
};

/**
 * How well a hit's name matches a search term: 1 for the same words, else the share of the term's words found, less
 * 0.05 per extra word. 0 for a name that is never a root of this kind. Pure.
 */
export function scoreHit(term: string, hit: SearchHit, kind: ConceptKind): number {
  const want = tokens(term);
  const have = tokens(hit.name);
  if (want.length === 0 || have.length === 0) return 0;
  const bad = NOT_A_ROOT[kind];
  if (bad && bad.test(normText(hit.name)) && !bad.test(normText(term))) return 0;
  const haveSet = new Set(have);
  const found = want.filter((t) => haveSet.has(t)).length;
  if (found === want.length && have.length === want.length) return 1;
  const wantSet = new Set(want);
  const extra = have.filter((t) => !wantSet.has(t)).length;
  return Math.max(0, found / want.length - 0.05 * extra);
}

/** Hits ranked best first (score, fewer words, code), only those at or above MIN_ROOT_SCORE. Pure. */
export function rankRootHits(
  term: string,
  hits: SearchHit[],
  kind: ConceptKind,
): Array<SearchHit & { score: number }> {
  const seen = new Set<string>();
  const out: Array<SearchHit & { score: number }> = [];
  for (const h of hits) {
    const code = String(h?.code ?? "").trim();
    if (!code || code === "NONE" || seen.has(code)) continue;
    seen.add(code);
    const score = scoreHit(term, { code, name: String(h.name ?? "") }, kind);
    if (score >= MIN_ROOT_SCORE) out.push({ code, name: String(h.name ?? ""), score });
  }
  return out.sort(
    (a, b) =>
      b.score - a.score ||
      tokens(a.name).length - tokens(b.name).length ||
      a.code.localeCompare(b.code),
  );
}

/* ------------------------------------------------------------------ */
/*  4. Definition: rule or list                                        */
/* ------------------------------------------------------------------ */

export type ExpansionRow = {
  code: string;
  name: string;
  obsolete?: boolean;
  suppressible?: boolean;
};
export type RootExpansion = {
  root: RootConcept;
  /** The root and its descendants (the root first). */
  members: ExpansionRow[];
  /** True when the source stopped listing before the end. */
  truncated: boolean;
};

/** Members that are not part of what the set means, by name. */
const MEMBER_EXCLUSIONS: Partial<Record<ConceptKind, Array<[RegExp, string]>>> = {
  condition: [
    [
      /\b(history of|in remission|resolved|healed|old|sequela|sequelae)\b/,
      "a past or resolved state",
    ],
    [/\b(latent|inactive)\b/, "latent or inactive: not an active condition"],
    [/\b(suspected|risk of|at risk|screening|carrier)\b/, "not a confirmed condition"],
  ],
  substance: [
    [/\b(product|containing|tablet|capsule|injection)\b/, "a drug product, not a substance"],
  ],
};

/**
 * Drops inactive rows, rows excluded by meaning, and duplicates. Returns what stays and what was excluded with the
 * reason. Pure.
 */
export function filterMembers(
  rows: ExpansionRow[],
  kind: ConceptKind,
  vocabLabel: string,
): { kept: ContentCode[]; excluded: ExcludedCode[] } {
  const kept: ContentCode[] = [];
  const excluded: ExcludedCode[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const code = String(r.code ?? "").trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const display = String(r.name ?? "").trim() || code;
    if (r.obsolete === true || r.suppressible === true) {
      excluded.push({
        code,
        display,
        reason: `${r.obsolete ? "obsolete" : "suppressible"} in ${vocabLabel}`,
      });
      continue;
    }
    const rule = (MEMBER_EXCLUSIONS[kind] ?? []).find(([re]) => re.test(normText(display)));
    if (rule) {
      excluded.push({ code, display, reason: rule[1] });
      continue;
    }
    kept.push({ code, display });
  }
  return { kept, excluded };
}

export type DefinitionPlan =
  | {
      kind: "rule";
      rule: ContentRule;
      /** The rule's members as far as they were listed (for live matching). */
      members: ContentCode[];
      excluded: ExcludedCode[];
      lowerBound: boolean;
    }
  | { kind: "list"; codes: ContentCode[]; excluded: ExcludedCode[]; trimmed: number }
  | { kind: "hold"; reason: string };

/**
 * Intensional "descendants and self of ONE root" when the plan wants one root, the vocabulary is SNOMED CT, the
 * expansion has no member excluded by meaning (a rule cannot leave one out) and its size is within the rule bounds;
 * else an explicit list (the union, deduplicated), trimmed to CONTENT_MAX_CODES keeping codes in live use first. Pure.
 */
export function planDefinition(
  plan: Pick<SearchPlan, "shape" | "kind">,
  vocab: ContentVocabulary,
  expansions: RootExpansion[],
  opts: { liveCodes?: Set<string>; maxCodes?: number } = {},
): DefinitionPlan {
  const max = opts.maxCodes ?? CONTENT_MAX_CODES;
  if (expansions.length === 0) return { kind: "hold", reason: "No root concept was found." };
  const filtered = expansions.map((e) => filterMembers(e.members, plan.kind, vocab));
  if (plan.shape === "one_root" && vocab === "SNOMED CT" && expansions.length === 1) {
    const e = expansions[0];
    const f = filtered[0];
    const meaningExcluded = f.excluded.some((x) => !/^(obsolete|suppressible) in /.test(x.reason));
    const size = f.kept.length;
    if (!meaningExcluded && size >= RULE_MIN && size <= RULE_MAX)
      return {
        kind: "rule",
        rule: {
          type: "descendant-or-self",
          code: e.root.code,
          display: e.root.display,
          expansion_total: e.truncated ? null : size,
        },
        members: f.kept,
        excluded: f.excluded,
        lowerBound: e.truncated,
      };
  }
  const byCode = new Map<string, ContentCode>();
  const excluded = new Map<string, ExcludedCode>();
  for (const f of filtered) {
    for (const x of f.excluded) excluded.set(x.code, x);
    for (const c of f.kept) if (!byCode.has(c.code)) byCode.set(c.code, c);
  }
  for (const c of byCode.keys()) excluded.delete(c); // kept through another root
  const roots = new Set(expansions.map((e) => e.root.code));
  const all = [...byCode.values()];
  if (all.length === 0) return { kind: "hold", reason: "Every candidate code was excluded." };
  const { codes, trimmed } = trimCodes(all, max, (c) =>
    roots.has(c.code) ? 0 : opts.liveCodes?.has(c.code) ? 1 : 2,
  );
  return { kind: "list", codes, excluded: [...excluded.values()], trimmed };
}

/** Keeps at most `max` codes, lowest rank first (stable). Pure. */
export function trimCodes<T extends { code: string }>(
  codes: T[],
  max: number,
  rank: (c: T) => number,
): { codes: T[]; trimmed: number } {
  if (codes.length <= max) return { codes, trimmed: 0 };
  const sorted = codes.map((c, i) => ({ c, i, r: rank(c) })).sort((a, b) => a.r - b.r || a.i - b.i);
  return { codes: sorted.slice(0, max).map((x) => x.c), trimmed: codes.length - max };
}

/* ------------------------------------------------------------------ */
/*  5. Drugs (RxNorm)                                                  */
/* ------------------------------------------------------------------ */

export type RxRow = { code: string; name: string; tty: string; suppress?: string | null };

/** The concepts of RxNav's related.json, flattened. Pure; tolerant of a missing group. */
export function parseRxNavRelated(body: unknown): RxRow[] {
  const groups = (body as AnyRow | null)?.relatedGroup?.conceptGroup;
  if (!Array.isArray(groups)) return [];
  const out: RxRow[] = [];
  for (const g of groups) {
    const props = Array.isArray(g?.conceptProperties) ? g.conceptProperties : [];
    for (const p of props) {
      const code = String(p?.rxcui ?? "").trim();
      if (!code) continue;
      out.push({
        code,
        name: String(p?.name ?? ""),
        tty: String(p?.tty ?? g?.tty ?? ""),
        suppress: p?.suppress == null ? null : String(p.suppress),
      });
    }
  }
  return out;
}

/**
 * The drug codes: only DRUG_TTYS, no suppressed concept (RxNorm suppress flag other than "N" is recorded as
 * excluded), deduplicated, trimmed to `max` keeping codes in live use, then ingredients, then clinical drugs. Pure.
 */
export function selectDrugCodes(
  rows: RxRow[],
  opts: { liveCodes?: Set<string>; maxCodes?: number } = {},
): { codes: ContentCode[]; excluded: ExcludedCode[]; trimmed: number } {
  const allowed = new Set<string>(DRUG_TTYS);
  const byCode = new Map<string, ContentCode>();
  const excluded = new Map<string, ExcludedCode>();
  for (const r of rows) {
    const code = String(r.code ?? "").trim();
    if (!code || byCode.has(code)) continue;
    const tty = String(r.tty ?? "").toUpperCase();
    if (!allowed.has(tty)) continue;
    if (r.suppress && r.suppress !== "N") {
      excluded.set(code, {
        code,
        display: r.name || code,
        reason: `suppressed in RxNorm (suppress flag ${r.suppress})`,
      });
      continue;
    }
    byCode.set(code, { code, display: r.name || code, tty });
  }
  for (const c of byCode.keys()) excluded.delete(c);
  const { codes, trimmed } = trimCodes(
    [...byCode.values()],
    opts.maxCodes ?? CONTENT_MAX_CODES,
    (c) => (opts.liveCodes?.has(c.code) ? -1 : (DRUG_TTY_PRIORITY[c.tty ?? ""] ?? 9)),
  );
  return { codes, excluded: [...excluded.values()], trimmed };
}

/* ------------------------------------------------------------------ */
/*  6. Live matches                                                    */
/* ------------------------------------------------------------------ */

/** Per-table, per-code record counts -> the summary kept on the packet. Pure. */
export function shapeLiveMatches(
  perTable: Record<string, Record<string, number>>,
  members: string[],
  lowerBound = false,
): LiveMatches {
  const want = new Set(members);
  const by_table: Record<string, number> = {};
  let total = 0;
  for (const [table, counts] of Object.entries(perTable)) {
    let n = 0;
    for (const [code, c] of Object.entries(counts)) if (want.has(code)) n += Number(c) || 0;
    by_table[table] = n;
    total += n;
  }
  return { by_table, total, lower_bound: lowerBound, tables: Object.keys(perTable) };
}

/** Codes with at least one live record, from per-table counts. Pure. */
export function liveCodeSet(perTable: Record<string, Record<string, number>>): Set<string> {
  const out = new Set<string>();
  for (const counts of Object.values(perTable))
    for (const [code, c] of Object.entries(counts)) if (Number(c) > 0) out.add(code);
  return out;
}

/** "12 allergy records" style text for a live-match summary. Pure. */
export function liveMatchText(live: LiveMatches): string {
  const parts = Object.entries(live.by_table)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${n} in ${t.split(".")[0].replace(/_/g, " ")}`);
  const total = `${live.lower_bound ? "at least " : ""}${plural(live.total, "live record")}`;
  return parts.length > 0 ? `${total} (${parts.join(", ")})` : total;
}

/**
 * A packet note line by which a person says a set may go ahead although nothing in spehr carries its codes yet
 * ("keep without live match: <why>"). Pure.
 */
export function inertJustification(notes: unknown): string | null {
  const m = /(^|\n)\s*keep without live match:\s*(\S[^\n]*)/i.exec(String(notes ?? ""));
  return m ? m[2].trim() : null;
}

/* ------------------------------------------------------------------ */
/*  7. Text                                                            */
/* ------------------------------------------------------------------ */

const KIND_NOUN: Record<ConceptKind, [string, string]> = {
  substance: ["substance", "substances"],
  condition: ["condition", "conditions"],
  drug: ["drug", "drugs"],
  procedure: ["procedure", "procedures"],
  observation: ["test", "tests"],
};

const RECORD_NOUN: Record<ConceptKind, string> = {
  substance: "allergy",
  condition: "problem-list condition",
  drug: "medication order",
  procedure: "procedure",
  observation: "lab order",
};

const SCOPE_TEXT: Record<ContentVocabulary, Record<string, string>> = {
  "SNOMED CT": {
    substance: "Allergy or intolerance substance, coded as SNOMED CT substance concepts.",
    condition: "Diagnosis or problem, coded as SNOMED CT clinical findings and disorders.",
    procedure: "Procedure, coded as SNOMED CT procedures.",
  },
  RxNorm: {
    drug: "Medication order, coded as RxNorm ingredients, clinical drugs and packs.",
  },
  "ICD-10-CM": { condition: "Diagnosis, coded in ICD-10-CM." },
  CPT: { procedure: "Procedure or imaging charge, coded in CPT." },
  LOINC: { observation: "Laboratory test, coded in LOINC." },
};

/** The consumer's purpose as plain words ("iodine-contrast" -> "iodine contrast"). Pure. */
export function purposeWords(req: Pick<ContentRequirement, "purpose" | "name">): string {
  const p = String(req.purpose ?? "").trim();
  if (!p) return normText(req.name);
  return /^[a-z0-9-]+$/i.test(p) ? p.replace(/-/g, " ") : p;
}

/** One plain line: what the set will do for its consumer. Pure. */
export function whatItWillDo(
  req: ContentRequirement,
  c: Pick<AuthoredContent, "kind" | "definition" | "rule" | "codes" | "live" | "vocabulary">,
): string {
  const consumer = req.consumer || "spehr";
  const size =
    c.definition === "intensional" && c.rule
      ? `coded under ${c.rule.display || c.rule.code} (${c.vocabulary} ${c.rule.code} or a descendant)`
      : `coded with one of these ${plural(c.codes.length, `${c.vocabulary} code`)}`;
  const record = RECORD_NOUN[c.kind];
  const use = purposeWords(req);
  const act =
    req.lookup_mode === "allergen"
      ? `warns of a ${use} allergy when a patient's allergy is ${size}`
      : req.lookup_mode === "drug"
        ? `recognises a ${use} drug when an order or allergy is ${size}`
        : `uses it for ${use} when a patient's ${record} is ${size}`;
  return vsacSafeText(`${consumer} ${act}. Today ${liveMatchText(c.live)} match.`);
}

/** The four purpose fields, written from the content. Pure; VSAC-safe. */
export function composeContentPurpose(
  req: ContentRequirement,
  c: Pick<
    AuthoredContent,
    "kind" | "vocabulary" | "definition" | "rule" | "codes" | "excluded" | "roots"
  >,
): AuthoredContent["purpose"] {
  const [one, many] = KIND_NOUN[c.kind];
  const consumer = req.consumer || "spehr";
  const use = purposeWords(req);
  const rootNames = c.roots.map((r) => r.display || r.term).filter(Boolean);
  const clinical_focus = `${many[0].toUpperCase()}${many.slice(1)} that ${consumer} in spehr treats as "${req.name}" (${use}).`;
  const data_element_scope =
    SCOPE_TEXT[c.vocabulary]?.[c.kind] ?? `Concepts coded in ${c.vocabulary}.`;
  const inclusion_criteria =
    c.definition === "intensional" && c.rule
      ? `Every ${c.vocabulary} ${one} that is ${c.rule.display || c.rule.code} (${c.rule.code}) or a descendant of it${c.rule.expansion_total ? `, ${c.rule.expansion_total} concepts in the current release` : ""}.`
      : `${plural(c.codes.length, `${c.vocabulary} code`)}${rootNames.length ? ` for ${rootNames.slice(0, 8).join(", ")}${rootNames.length > 8 ? ` and ${rootNames.length - 8} more` : ""}` : ""}${c.vocabulary === "RxNorm" ? `, as ingredients and the clinical drugs and packs that contain them (RxNorm term types ${DRUG_TTYS.join(", ")})` : ""}.`;
  const reasons = [...new Set(c.excluded.map((x) => x.reason))];
  const exclusionBase =
    c.kind === "substance"
      ? "Drug products and medications (this is a list of substances). Inactive and obsolete concepts."
      : c.vocabulary === "RxNorm"
        ? "Brand names alone, dose forms and drug components (other RxNorm term types). Suppressed and obsolete concepts."
        : "Inactive and obsolete concepts.";
  const exclusion_criteria = `${exclusionBase}${c.excluded.length ? ` ${plural(c.excluded.length, "code")} left out on purpose: ${reasons.slice(0, 4).join("; ")}.` : ""}`;
  return {
    clinical_focus: vsacSafeText(clinical_focus),
    data_element_scope: vsacSafeText(data_element_scope),
    inclusion_criteria: vsacSafeText(inclusion_criteria),
    exclusion_criteria: vsacSafeText(exclusion_criteria),
  };
}

/* ------------------------------------------------------------------ */
/*  Assembly and reading                                               */
/* ------------------------------------------------------------------ */

/** The authored content from its parts; holds it when it would be inert. Pure. */
export function assembleContent(
  req: ContentRequirement,
  parts: {
    vocabulary: ContentVocabulary;
    kind: ConceptKind;
    definition: "intensional" | "extensional";
    rule: ContentRule | null;
    codes: ContentCode[];
    excluded: ExcludedCode[];
    roots: RootConcept[];
    live: LiveMatches;
    rationale: string[];
    code_system_version: string | null;
    hold_reason?: string | null;
    notes?: unknown;
  },
  nowIso: string,
): AuthoredContent {
  const excluded = parts.excluded.slice(0, MAX_EXCLUDED_LISTED);
  const rationale = [...parts.rationale];
  if (parts.excluded.length > MAX_EXCLUDED_LISTED)
    rationale.push(
      `${parts.excluded.length - MAX_EXCLUDED_LISTED} more excluded codes are not listed one by one.`,
    );
  let hold = parts.hold_reason ?? null;
  if (!hold && parts.live.total === 0) {
    // A requirement always has a consumer waiting for it, so a set that matches no record TODAY is still usable:
    // a safety allergen set exists to catch an allergy before a patient has one. Say so; do not hold it.
    const why = inertJustification(parts.notes);
    rationale.push(
      why
        ? `No live record carries these codes yet; kept because: ${why}`
        : `No live record carries these codes yet. ${req.consumer ?? "The consumer"} will use the set as soon as a matching record exists.`,
    );
  }
  const base = {
    kind: parts.kind,
    vocabulary: parts.vocabulary,
    definition: parts.definition,
    rule: parts.rule,
    codes: parts.codes,
    excluded,
    roots: parts.roots,
    live: parts.live,
  };
  return {
    v: CONTENT_VERSION,
    status: hold ? "held" : "authored",
    hold_reason: hold,
    ...base,
    what_it_will_do: whatItWillDo(req, base),
    rationale,
    purpose: composeContentPurpose(req, base),
    code_system_version: parts.code_system_version,
    authored_at: nowIso,
  };
}

/** Content that could not be authored at all (no root, too large ...): held for a person with the reason. Pure. */
export function heldContent(
  req: ContentRequirement,
  plan: Pick<SearchPlan, "vocabulary" | "kind">,
  reason: string,
  nowIso: string,
): AuthoredContent {
  const live: LiveMatches = { by_table: {}, total: 0, lower_bound: false, tables: [] };
  const base = {
    kind: plan.kind,
    vocabulary: plan.vocabulary,
    definition: "extensional" as const,
    rule: null,
    codes: [],
    excluded: [],
    roots: [],
    live,
  };
  return {
    v: CONTENT_VERSION,
    status: "held",
    hold_reason: reason,
    ...base,
    what_it_will_do: "",
    rationale: [],
    purpose: composeContentPurpose(req, base),
    code_system_version: null,
    authored_at: nowIso,
  };
}

/** `consumer_ref.authored_content`, or null when absent or unreadable. Pure. */
export function readAuthoredContent(consumerRef: unknown): AuthoredContent | null {
  const c = (consumerRef as AnyRow | null)?.authored_content;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  if (typeof c.v !== "number" || (c.status !== "authored" && c.status !== "held")) return null;
  return c as AuthoredContent;
}

/** A short summary for notes: "23 SNOMED CT codes · 12 live records" / "rule: descendants of ...". Pure. */
export function contentSummary(c: AuthoredContent): string {
  if (c.status === "held") return `Held for a person: ${c.hold_reason ?? "no reason recorded"}`;
  const what =
    c.definition === "intensional" && c.rule
      ? `${c.vocabulary} rule: descendants and self of ${c.rule.code} ${c.rule.display}${c.rule.expansion_total ? ` (${c.rule.expansion_total} concepts)` : ""}`
      : `${plural(c.codes.length, `${c.vocabulary} code`)}`;
  return `${what}; ${liveMatchText(c.live)} match; ${plural(c.excluded.length, "code")} excluded.`;
}
