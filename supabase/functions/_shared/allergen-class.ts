/**
 * Allergen-class gap detection for the Auto Terminologist's proactive sweep.
 *
 * The sweep used to file one `Drug-Allergy coverage for "<first allergy>"`
 * request per uncovered MEDICATION, seeded with whatever drugs happened to be
 * on the chart (lisinopril and apixaban under "Penicillin"), plus a separate
 * `Allergy-class coverage` request with empty seeds. This module replaces
 * both with one request per allergen CLASS that no published value set
 * covers, seeded only with:
 *   - the allergen's own coded substance (SNOMED CT / RxNorm from the
 *     `allergies` row), and
 *   - the patient's coded medications that belong to that same class.
 * Nothing unrelated can be seeded, and a class with no coded seed at all is
 * not filed (a request a steward cannot act on is noise).
 *
 * Pure and dependency-light (only the sibling matching helpers) so it loads
 * under Deno (the edge function), Vite (the browser hook) and Node (vitest).
 */

import {
  allergyMatchesValueSet,
  classTokensWithAliases,
  type MatchableValueSet,
} from "./safety-alerts-matching.ts";

export type AllergenClass = {
  key: string;
  /** Human label used in the request name, e.g. "Penicillin". */
  label: string;
  /** Substance / drug-name roots that belong to this class. */
  roots: string[];
  /** Name prefixes that belong to this class (e.g. every "cef*" drug). */
  prefixes?: string[];
};

// Deliberately small and conservative: only families where a drug-class value
// set is a real thing and the member names are unambiguous. Cephalosporins
// are their own class (allergen-map.ts folds them into penicillin, which the
// audit flags as a coding defect; the sweep must not propagate that).
export const ALLERGEN_CLASSES: AllergenClass[] = [
  {
    key: "penicillin",
    label: "Penicillin",
    roots: [
      "penicillin",
      "amoxicillin",
      "ampicillin",
      "piperacillin",
      "oxacillin",
      "dicloxacillin",
      "nafcillin",
      "cloxacillin",
      "methicillin",
      "ticarcillin",
    ],
  },
  {
    key: "cephalosporin",
    label: "Cephalosporin",
    roots: ["cephalosporin", "cephalosporins"],
    prefixes: ["cef", "ceph"],
  },
  {
    key: "sulfonamide",
    label: "Sulfonamide",
    roots: [
      "sulfonamide",
      "sulfonamides",
      "sulfa",
      "sulfamethoxazole",
      "sulfadiazine",
      "sulfasalazine",
      "bactrim",
    ],
  },
  {
    key: "nsaid",
    label: "NSAID",
    roots: [
      "nsaid",
      "nsaids",
      "ibuprofen",
      "naproxen",
      "ketorolac",
      "diclofenac",
      "celecoxib",
      "meloxicam",
      "indomethacin",
    ],
  },
  {
    key: "opioid",
    label: "Opioid",
    roots: [
      "opioid",
      "opioids",
      "morphine",
      "codeine",
      "oxycodone",
      "hydrocodone",
      "hydromorphone",
      "fentanyl",
      "methadone",
      "tramadol",
    ],
  },
  { key: "aspirin", label: "Aspirin", roots: ["aspirin"] },
];

// Class-level SNOMED substance codes the repo's own allergen map assigns, used
// ONLY to refuse a seed whose code belongs to a different class than the
// allergen it was charted on (e.g. Cefazolin charted with 764146007, which is
// "Penicillin"). Anything not listed is accepted as charted.
const SUBSTANCE_CODE_CLASS: Record<string, string> = {
  "764146007": "penicillin",
  // Sulfonamide class and the sulfonamide antibacterial concept.
  "387406002": "sulfonamide",
  "372788003": "sulfonamide",
  "363528007": "sulfonamide", // sulfamethoxazole
  // NSAID class and ingredients (validated active, SNOMED CT Intl 20260701).
  "372665008": "nsaid",
  "387207008": "nsaid", // ibuprofen
  "372588000": "nsaid", // naproxen
  "372501008": "nsaid", // ketorolac
  "7034005": "nsaid", // diclofenac
  "116081000": "nsaid", // celecoxib
  // Opioid class and ingredients.
  "404642006": "opioid",
  "373529000": "opioid", // morphine
  "387494007": "opioid", // codeine
  "55452001": "opioid", // oxycodone
  "372671002": "opioid", // hydrocodone
  "373492002": "opioid", // fentanyl
  "387458008": "aspirin",
};

function nameTokens(name: string): string[] {
  return String(name ?? "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function tokenInClass(token: string, cls: AllergenClass): boolean {
  for (const r of cls.roots) {
    if (token === r) return true;
    // Salt / combination spellings ("amoxicillin trihydrate"): allow a prefix
    // match only for longer roots so "sulfa" never matches "sulfate".
    if (r.length >= 7 && token.startsWith(r)) return true;
  }
  for (const p of cls.prefixes ?? []) {
    if (token.length >= p.length + 3 && token.startsWith(p)) return true;
  }
  return false;
}

/** The class a charted allergen substance belongs to, or null. */
export function classifyAllergen(substance: string): AllergenClass | null {
  const tokens = nameTokens(substance);
  for (const cls of ALLERGEN_CLASSES) {
    if (tokens.some((t) => tokenInClass(t, cls))) return cls;
  }
  return null;
}

/** Does this drug (by name) belong to the allergen class? */
export function drugInAllergenClass(drugName: string, cls: AllergenClass): boolean {
  return nameTokens(drugName).some((t) => tokenInClass(t, cls));
}

export type ChartAllergy = {
  substance: string;
  substance_snomed?: string | null;
  substance_rxcui?: string | null;
};

export type ChartMedication = {
  rxnorm_code: string | null;
  rxnorm_display?: string | null;
  drug_name?: string | null;
  medication_name?: string | null;
};

export type AllergenSeed = { code: string; display: string; vocabulary: "SNOMED CT" | "RxNorm" };

export type AllergenClassGap = {
  /** Stable key: the class key, or the lower-cased substance for an
   * allergen outside every known class (latex, peanut, ...). */
  key: string;
  label: string;
  substances: string[];
  seeds: AllergenSeed[];
};

function titleCase(s: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : t;
}

/**
 * Allergen classes on this chart that no published value set covers, each
 * with coded seeds drawn only from that class. Coverage mirrors Safety
 * Alerts Rule 1 (`allergyMatchesValueSet`): a value set covers an allergy if
 * its name tokens appear in the substance OR the allergy's coded substance is
 * a member.
 */
export function findAllergenClassGaps(
  allergies: ChartAllergy[],
  meds: ChartMedication[],
  publishedVs: MatchableValueSet[],
): AllergenClassGap[] {
  const vsTokens = publishedVs.map((v) => ({ vs: v, tokens: classTokensWithAliases(v.name) }));
  const groups = new Map<
    string,
    { cls: AllergenClass | null; label: string; allergies: ChartAllergy[] }
  >();
  for (const a of allergies) {
    const substance = String(a?.substance ?? "").trim();
    if (!substance) continue;
    const cls = classifyAllergen(substance);
    const key = cls ? cls.key : substance.toLowerCase();
    const g = groups.get(key) ?? {
      cls,
      label: cls ? cls.label : titleCase(substance),
      allergies: [],
    };
    g.allergies.push({ ...a, substance });
    groups.set(key, g);
  }

  const gaps: AllergenClassGap[] = [];
  for (const [key, g] of groups) {
    const covered = g.allergies.some((a) =>
      vsTokens.some(({ vs, tokens }) =>
        allergyMatchesValueSet(
          { substance: a.substance, rxcui: a.substance_rxcui, snomed: a.substance_snomed },
          vs,
          tokens,
        ),
      ),
    );
    if (covered) continue;

    const seeds: AllergenSeed[] = [];
    const seen = new Set<string>();
    const add = (s: AllergenSeed) => {
      if (!s.code || seen.has(s.code)) return;
      seen.add(s.code);
      seeds.push(s);
    };
    for (const a of g.allergies) {
      const snomed = String(a.substance_snomed ?? "").trim();
      if (snomed && /^\d{6,18}$/.test(snomed)) {
        const codeClass = SUBSTANCE_CODE_CLASS[snomed];
        // Refuse a substance code that belongs to a different class.
        if (!codeClass || !g.cls || codeClass === g.cls.key) {
          add({ code: snomed, display: a.substance, vocabulary: "SNOMED CT" });
        }
      }
      const rxcui = String(a.substance_rxcui ?? "").trim();
      if (rxcui && /^\d+$/.test(rxcui)) {
        add({ code: rxcui, display: a.substance, vocabulary: "RxNorm" });
      }
    }
    if (g.cls) {
      for (const m of meds) {
        const code = String(m?.rxnorm_code ?? "").trim();
        const name = String(m?.rxnorm_display ?? m?.medication_name ?? m?.drug_name ?? "").trim();
        if (!code || !name || !/^\d+$/.test(code)) continue;
        if (drugInAllergenClass(name, g.cls)) add({ code, display: name, vocabulary: "RxNorm" });
      }
    }
    // Coded seeds are mandatory: no coded substance and no class member means
    // there is nothing a steward could act on.
    if (seeds.length === 0) continue;
    gaps.push({
      key,
      label: g.label,
      substances: [...new Set(g.allergies.map((a) => a.substance))],
      seeds,
    });
  }
  return gaps;
}

/** The request name for an allergen-class gap. Shape is covered by
 * QUOTED_REQUEST_NAME in vsac-discovery.ts. */
export function allergenClassRequestName(label: string): string {
  return `Allergen-class coverage for "${label}"`;
}
