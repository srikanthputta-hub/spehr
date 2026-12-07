/**
 * Auto Terminologist evaluation suite.
 *
 * Offline and deterministic: every case is a labelled input with the answer a clinical terminologist
 * would give, scored against the engine's own pure functions and a frozen snapshot of the published
 * sets (src/eval/fixtures). It does NOT call RxNav, UMLS, tx.fhir.org or VSAC.
 *
 * `npm run eval` prints the scorecard. The same file runs in `npm test`, so a change that breaks a
 * labelled case, or a past incident, fails CI. A case marked knownGap documents a limitation that is
 * handled elsewhere (named in its note); it is reported but does not fail the run.
 *
 * Adding a case: append it to the list below with the expected answer and, for an incident, set
 * regression: true and say what happened. Adding a golden reference set: see `goldenSets` at the end.
 */
import { afterAll, describe, expect, it } from "vitest";
import published from "./fixtures/published-sets.json";
import { formatScorecard, scoreCodes, type CaseResult } from "./metrics";
import { lookupAllergenSnomed } from "@/lib/allergen-map";
import {
  coverageTokens,
  triageNeed,
  type CoverageEntry,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { resolveAllergenClass } from "../../supabase/functions/_shared/allergen-class-definitions";
import {
  findVsacUnsafeChar,
  vsacSafeName,
  vsacSafeText,
  VSAC_NAME_REJECTED_CHARS,
} from "../../supabase/functions/_shared/vsac-safe-text";

const results: CaseResult[] = [];
const record = (r: CaseResult) => {
  results.push(r);
  return r;
};

/* ============================ 1. coverage and triage ============================ */

type SetFixture = {
  oid: string;
  title: string;
  system: string;
  type: string;
  rule_root: string | null;
  codes: string[];
};
const coverage: CoverageEntry[] = (published.sets as SetFixture[]).map((s) => ({
  name: s.title,
  tokens: coverageTokens(s.title),
  codes: s.codes.map((code) => ({ code })),
  oid: s.oid,
  source: "library" as const,
  vocabulary: s.system,
  upgradable: true,
  ruleRoot: s.rule_root,
}));

type TriageCase = {
  id: string;
  name: string;
  seeds: string[];
  vocab: string;
  expect: "reuse" | "upgrade" | "new";
  /** For upgrade: the codes it must propose adding. */
  add?: string[];
  regression?: string;
  knownGap?: string;
};
const SNOMED = "SNOMED CT";
const triageCases: TriageCase[] = [
  // A published set already answers the need.
  { id: "hypertension", name: "Hypertension", seeds: ["38341003"], vocab: SNOMED, expect: "reuse" },
  { id: "chest-pain", name: "Chest pain", seeds: ["29857009"], vocab: SNOMED, expect: "reuse" },
  { id: "afib", name: "Atrial fibrillation", seeds: ["49436004"], vocab: SNOMED, expect: "reuse" },
  {
    id: "t2dm",
    name: "Type 2 diabetes mellitus",
    seeds: ["44054006"],
    vocab: SNOMED,
    expect: "reuse",
  },
  { id: "copd", name: "COPD", seeds: ["13645005"], vocab: SNOMED, expect: "reuse" },
  { id: "fever", name: "Fever", seeds: ["386661006"], vocab: SNOMED, expect: "reuse" },
  { id: "dyspnea", name: "Dyspnea", seeds: ["267036007"], vocab: SNOMED, expect: "reuse" },
  {
    id: "anticoag-members",
    name: "Anticoagulants",
    seeds: ["1364430", "1114195"],
    vocab: "RxNorm",
    expect: "reuse",
  },
  { id: "nsaid-members", name: "NSAIDs", seeds: ["5640"], vocab: "RxNorm", expect: "reuse" },
  {
    id: "penicillin-allergy",
    name: "Penicillin allergy",
    seeds: ["723"],
    vocab: "RxNorm",
    expect: "reuse",
  },
  // The rule already reaches descendants: never drafted as an upgrade.
  {
    id: "essential-hypertension-descendant",
    name: "Essential hypertension",
    seeds: ["59621000"],
    vocab: SNOMED,
    expect: "reuse",
    regression:
      "2026-12-06: drafted a new-version packet adding Essential hypertension to the Hypertension rule set",
  },
  {
    id: "rule-set-own-root",
    name: "Chest pain",
    seeds: ["29857009", "139091007"],
    vocab: SNOMED,
    expect: "reuse",
    regression:
      "2026-12-06: drafted new-version packets adding the root of Chest pain and Atrial fibrillation to themselves",
  },
  {
    id: "other-vocabulary-never-upgrades",
    name: "Hypertension",
    seeds: ["I10"],
    vocab: "ICD-10-CM",
    expect: "reuse",
  },
  // An extensional set lacks codes the chart uses.
  {
    id: "anticoag-missing",
    name: "Anticoagulants",
    seeds: ["1364430", "99999991"],
    vocab: "RxNorm",
    expect: "upgrade",
    add: ["99999991"],
  },
  {
    id: "sepsis-missing",
    name: "Sepsis",
    seeds: ["91302008", "99999992"],
    vocab: SNOMED,
    expect: "upgrade",
    add: ["99999992"],
  },
  // Nothing covers it: order a new one.
  {
    id: "gerd",
    name: "Gastroesophageal reflux disease",
    seeds: ["235595009"],
    vocab: SNOMED,
    expect: "new",
  },
  { id: "heart-failure", name: "Heart failure", seeds: ["84114007"], vocab: SNOMED, expect: "new" },
  { id: "pneumonia", name: "Pneumonia", seeds: ["233604007"], vocab: SNOMED, expect: "new" },
  { id: "hemoglobin", name: "Hemoglobin", seeds: ["718-7"], vocab: "LOINC", expect: "new" },
  {
    id: "ischemic-stroke-not-covered-by-cohort",
    name: "Ischemic stroke",
    seeds: ["422504002"],
    vocab: SNOMED,
    expect: "new",
    regression:
      "2026-12-04: reported as 'reuse' because the High-Acuity ED cohort contains the stroke code",
  },
  // Documented limitation of name matching; the concept-level check catches it at the draft gate.
  {
    id: "synonym-by-name",
    name: "Shortness of breath",
    seeds: ["267036007"],
    vocab: SNOMED,
    expect: "reuse",
    knownGap:
      "triage matches by name words; a synonym is caught later by the concept-level $subsumes check at the draft gate (needs the terminology server, so not in this offline suite)",
  },
];

describe("coverage and triage", () => {
  it.each(triageCases)("$id", (c) => {
    const t = triageNeed(
      c.name,
      c.seeds.map((code) => ({ code, vocabulary: c.vocab })),
      c.vocab,
      coverage,
    );
    const addOk =
      c.expect !== "upgrade" ||
      JSON.stringify(t.addCodes.map((a) => a.code).sort()) ===
        JSON.stringify([...(c.add ?? [])].sort());
    const ok = t.disposition === c.expect && addOk;
    record({
      suite: "Coverage and triage",
      id: c.id,
      ok,
      regression: !!c.regression,
      knownGap: !!c.knownGap,
      expected: c.expect + (c.add ? ` +${c.add.join(",")}` : ""),
      actual:
        t.disposition + (t.addCodes.length ? ` +${t.addCodes.map((a) => a.code).join(",")}` : ""),
    });
    if (!c.knownGap)
      expect({ disposition: t.disposition, addOk }).toEqual({ disposition: c.expect, addOk: true });
  });
});

/* ============================ 2. allergen map and classes ============================ */

const codeCases: Array<{
  id: string;
  name: string;
  snomed: string | null;
  not?: string;
  regression?: string;
}> = [
  {
    id: "iodine",
    name: "iodine",
    snomed: "44588005",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  {
    id: "contrast",
    name: "contrast dye",
    snomed: "426722004",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  {
    id: "tree-nuts",
    name: "tree nuts",
    snomed: "442571000124108",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  {
    id: "dairy",
    name: "dairy",
    snomed: "3718001",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  {
    id: "bee-sting",
    name: "bee sting",
    snomed: "288328004",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  {
    id: "opioid",
    name: "opioid",
    snomed: "404642006",
    regression: "wrong or inactive allergen codes repaired 2026-12-04",
  },
  { id: "nsaid", name: "NSAID", snomed: "372665008" },
  { id: "sulfa", name: "sulfa", snomed: "372788003" },
  { id: "penicillin", name: "penicillin", snomed: "764146007" },
  {
    id: "cefazolin-not-penicillin",
    name: "cefazolin",
    snomed: "387470007",
    not: "764146007",
    regression: "cephalosporin allergies were once coded as Penicillin",
  },
  { id: "cephalexin-not-penicillin", name: "cephalexin", snomed: "387304003", not: "764146007" },
  { id: "amoxicillin-salt-form", name: "amoxicillin trihydrate", snomed: "764146007" },
  {
    id: "sulfate-is-not-sulfa",
    name: "ferrous sulfate",
    snomed: null,
    not: "372788003",
    regression: "'sulfa' once matched inside 'sulfate'",
  },
];
describe("allergen code map", () => {
  it.each(codeCases)("$id", (c) => {
    const hit = lookupAllergenSnomed(c.name);
    const got = hit?.snomed ?? null;
    const ok = got === c.snomed && (c.not === undefined || got !== c.not);
    record({
      suite: "Allergen code map",
      id: c.id,
      ok,
      regression: !!c.regression,
      expected: String(c.snomed),
      actual: String(got),
    });
    expect(got).toBe(c.snomed);
    if (c.not) expect(got).not.toBe(c.not);
  });
});

const classCases: Array<{ id: string; subject: string; cls: string | null; regression?: string }> =
  [
    { id: "sulfa", subject: "Sulfa", cls: "sulfonamide-antibacterials" },
    { id: "bactrim", subject: "Bactrim", cls: "sulfonamide-antibacterials" },
    { id: "septra", subject: "Septra", cls: "sulfonamide-antibacterials" },
    { id: "co-trimoxazole", subject: "Co-Trimoxazole", cls: "sulfonamide-antibacterials" },
    { id: "codeine", subject: "Codeine", cls: "phenanthrene-opioids" },
    { id: "morphine", subject: "Morphine", cls: "phenanthrene-opioids" },
    { id: "oxycodone", subject: "Oxycodone", cls: "phenanthrene-opioids" },
    { id: "narcotics", subject: "Narcotics", cls: "phenanthrene-opioids" },
    { id: "cefazolin", subject: "Cefazolin", cls: "cefazolin" },
    { id: "ancef", subject: "Ancef", cls: "cefazolin" },
    // Not classes the registry defines: they must never be forced into one.
    { id: "penicillin-has-its-own-set", subject: "Penicillin", cls: null },
    { id: "eggs", subject: "Eggs", cls: null },
    { id: "latex", subject: "Latex", cls: null },
    {
      id: "fentanyl-is-synthetic",
      subject: "Fentanyl",
      cls: null,
      regression:
        "synthetic opioids are a separate clinical question, never silently folded into the phenanthrene class",
    },
  ];
describe("allergen class resolution", () => {
  it.each(classCases)("$id", (c) => {
    const got = resolveAllergenClass(c.subject)?.key ?? null;
    record({
      suite: "Allergen classes",
      id: c.id,
      ok: got === c.cls,
      regression: !!c.regression,
      expected: String(c.cls),
      actual: String(got),
    });
    expect(got).toBe(c.cls);
  });
});

/* ============================ 3. text VSAC accepts ============================ */

const textCases: Array<{ id: string; input: string; regression?: string }> = [
  {
    id: "middle-dot",
    input: "Chest pain · radiating",
    regression: "2026-12-05: VSAC rejected a middle dot in Clinical Focus on all 9 To-author items",
  },
  {
    id: "name-hyphen",
    input: "High-Acuity ED Presentations",
    regression: "VSAC rejects '-' in a value set name",
  },
  { id: "name-colon", input: "Allergy: sulfa drugs" },
  { id: "name-many", input: "A+B*C?D|E!F;G%H" },
  { id: "accents", input: "Café au lait spots" },
  { id: "smart-quotes", input: "Patient’s “blood pressure”" },
  { id: "em-dash", input: "Inclusion — all descendants" },
  { id: "nested-quotes", input: 'He said ""hello""' },
  { id: "tabs-and-spaces", input: "a\t\tb   c" },
];
describe("text VSAC accepts", () => {
  it.each(textCases)("$id", (c) => {
    const text = vsacSafeText(c.input);
    const name = vsacSafeName(c.input);
    const textOk = findVsacUnsafeChar(text) === null && vsacSafeText(text) === text;
    const nameOk =
      findVsacUnsafeChar(name) === null &&
      ![...name].some((ch) => VSAC_NAME_REJECTED_CHARS.includes(ch)) &&
      vsacSafeName(name) === name;
    record({
      suite: "VSAC-safe text",
      id: c.id,
      ok: textOk && nameOk,
      regression: !!c.regression,
      expected: "printable ASCII, no rejected name characters, idempotent",
      actual: JSON.stringify({ text, name }),
    });
    expect(textOk).toBe(true);
    expect(nameOk).toBe(true);
  });
});

/* ============================ 4. golden-set scoring ============================ */

describe("golden-set scoring", () => {
  it("scoreCodes measures precision and recall against a reference list", () => {
    const s = scoreCodes(["a", "b", "c"], ["b", "c", "d", "e"]);
    expect(s.precision).toBeCloseTo(2 / 3);
    expect(s.recall).toBeCloseTo(2 / 4);
    expect(s.missing).toEqual(["d", "e"]);
    expect(s.extra).toEqual(["a"]);
    // an empty build against a non-empty reference has recall 0; two empty lists agree
    expect(scoreCodes([], ["a"]).recall).toBe(0);
    expect(scoreCodes([], [])).toMatchObject({ precision: 1, recall: 1 });
  });

  /**
   * Reference ("golden") sets. A published SPEHR set compared with itself would prove nothing, so this
   * list holds sets whose reference comes from OUTSIDE the engine. Add an entry when a steward signs one
   * off: the three allergen classes are waiting on the owner's answers to their clinical questions
   * (sulfasalazine, non-antibiotic sulfonamides, synthetic opioids, first-generation cephalosporins).
   *
   * GERD is first: the reference is the trial expansion VSAC produced for the same rule (US edition,
   * 2026-12-07), and the engine's International-edition expansion (12) differs from it by exactly one
   * US-extension concept. Recorded so the difference is explained, not rediscovered.
   */
  const goldenSets = [
    {
      id: "gerd-us-edition",
      reference: [
        "235595009",
        "230314007",
        "245754007",
        "266435005",
        "371101003",
        "371132002",
        "717846004",
        "717847008",
        "10999201000119106",
        "15643101000119103",
        "15749591000119107",
        "15926411000119101",
        "15926471000119109",
      ],
      // the engine's International 20260701 expansion of descendants-and-self of 235595009
      built: [
        "235595009",
        "230314007",
        "245754007",
        "266435005",
        "371101003",
        "371132002",
        "717846004",
        "717847008",
        "10999201000119106",
        "15643101000119103",
        "15749591000119107",
        "15926411000119101",
      ],
      expectMissing: ["15926471000119109"],
      expectExtra: [] as string[],
    },
  ];
  it.each(goldenSets)("$id", (g) => {
    const s = scoreCodes(g.built, g.reference);
    const ok =
      JSON.stringify(s.missing.sort()) === JSON.stringify([...g.expectMissing].sort()) &&
      JSON.stringify(s.extra.sort()) === JSON.stringify([...g.expectExtra].sort());
    record({
      suite: "Golden sets",
      id: g.id,
      ok,
      expected: `missing ${g.expectMissing.join(",") || "none"}; extra ${g.expectExtra.join(",") || "none"}`,
      actual: `missing ${s.missing.join(",") || "none"}; extra ${s.extra.join(",") || "none"} (precision ${s.precision.toFixed(2)}, recall ${s.recall.toFixed(2)})`,
    });
    expect(ok).toBe(true);
  });
});

afterAll(() => {
  console.log(formatScorecard(results));
});
