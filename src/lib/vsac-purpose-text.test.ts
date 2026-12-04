/**
 * The four VSAC Purpose fields are typed into VSAC verbatim and never edited by a person, so the
 * text the engine generates must be publishable as written: templates, the generator that files a
 * request, the draft packet, and the promotion pass. No network.
 */
import { describe, expect, it, vi } from "vitest";
import {
  composePurpose,
  describeUnpublishablePurpose,
  findForbiddenPurposePhrase,
  purposeKindForRequest,
  purposeKindOf,
  requestTopic,
} from "../../supabase/functions/_shared/vsac-purpose-text";
import { isVsacSafe } from "../../supabase/functions/_shared/vsac-safe-text";
import { recommendDefinitionType } from "../../supabase/functions/_shared/value-set-registry";
import { buildDraftPacketFromRequest } from "../../supabase/functions/_shared/auto-terminologist-cycle";

const FIELDS = [
  "clinical_focus",
  "data_element_scope",
  "inclusion_criteria",
  "exclusion_criteria",
] as const;

/** Nothing the engine writes into a purpose field may contain any of these (case-insensitive). */
const FORBIDDEN = [
  "Condition coverage for",
  "Allergen-class coverage for",
  "Drug-Allergy coverage for",
  "Auto Terminologist",
  "Proactive Sweep",
  "flagged by",
  "A human steward should refine",
  "(e.g.,",
  "Not validated",
];
function expectPublishable(purpose: Record<string, string>) {
  for (const f of FIELDS) {
    const text = purpose[f];
    expect(isVsacSafe(text), `${f} is ASCII`).toBe(true);
    expect(text).not.toMatch(/[^\x20-\x7E]/);
    expect(text, `${f} has no nested quotes`).not.toMatch(/"[^"]*"[^"\s,.;)]*"[^"]*"/);
    for (const phrase of FORBIDDEN)
      expect(text.toLowerCase(), `${f} must not contain "${phrase}"`).not.toContain(
        phrase.toLowerCase(),
      );
  }
}

describe("composePurpose templates", () => {
  it("condition with a descendant rule", () => {
    const p = composePurpose({
      kind: "condition",
      title: "Hypertension",
      codeSystem: "SNOMED CT",
      rule: { code: "38341003", display: "Hypertensive disorder" },
    });
    expect(p).toEqual({
      clinical_focus:
        "SNOMED CT diagnosis concepts for Hypertension, used in SPEHR for clinical decision support, diagnosis coding and population reporting. Defined as the concept Hypertensive disorder and all of its descendants.",
      data_element_scope: "Diagnosis, Active",
      inclusion_criteria:
        "Includes SNOMED CT concept 38341003 (Hypertensive disorder) and all of its hierarchical descendant concepts.",
      exclusion_criteria: "Excludes inactive and retired concepts.",
    });
  });

  it("condition, extensional single concept: title lowercased, acronyms kept", () => {
    const p = composePurpose({
      kind: "condition",
      title: "Atrial Fibrillation",
      codeSystem: "SNOMED CT",
      codes: [{ code: "49436004", display: "Atrial fibrillation" }],
    });
    expect(p.clinical_focus).toBe(
      "SNOMED CT concept for atrial fibrillation, used in SPEHR for clinical decision support, diagnosis coding and population reporting.",
    );
    expect(p.inclusion_criteria).toBe("Includes SNOMED CT concept 49436004 (Atrial fibrillation).");
    expect(
      composePurpose({ kind: "condition", title: "COPD", codeSystem: "SNOMED CT" }).clinical_focus,
    ).toContain("concept for COPD,");
  });

  it("several codes are listed by code and display, at most ten, never with an example list", () => {
    const codes = Array.from({ length: 12 }, (_, i) => ({ code: `${100 + i}`, display: `D${i}` }));
    const p = composePurpose({
      kind: "condition",
      title: "Sepsis",
      codeSystem: "SNOMED CT",
      codes,
    });
    expect(p.inclusion_criteria).toBe(
      "Includes SNOMED CT concepts 100 (D0); 101 (D1); 102 (D2); 103 (D3); 104 (D4); 105 (D5); 106 (D6); 107 (D7); 108 (D8); 109 (D9); and 2 more concepts in the code list.",
    );
    expect(p.clinical_focus).toContain("concepts for sepsis,");
    expectPublishable(p);
  });

  it("allergen / drug-class need", () => {
    const p = composePurpose({
      kind: "allergen",
      title: "Penicillins",
      codeSystem: "RxNorm",
      dataElementScope: "Medication, Administered or Medication, Order",
      codes: [{ code: "723", display: "Amoxicillin" }],
    });
    expect(p.clinical_focus).toBe(
      "Medications and substances in the Penicillins class (RxNorm), used in SPEHR to detect drug-allergy conflicts in clinical decision support.",
    );
    expect(p.data_element_scope).toBe("Medication, Administered or Medication, Order"); // kept for non-conditions
    expectPublishable(p);
  });

  it("any other need still reads as a finished sentence", () => {
    const p = composePurpose({ kind: "other", title: "Anticoagulants", codeSystem: "RxNorm" });
    expect(p.clinical_focus).toBe(
      "RxNorm concepts for anticoagulants, used in SPEHR for clinical decision support.",
    );
    expectPublishable(p);
  });
});

describe("request names and kinds", () => {
  it("reads the topic out of the sweep's request names", () => {
    expect(requestTopic('Condition coverage for "Hypertension"')).toBe("Hypertension");
    expect(requestTopic('Allergen-class coverage for "Penicillins"')).toBe("Penicillins");
    expect(requestTopic("Drug-Allergy coverage for Penicillins")).toBe("Penicillins");
    expect(requestTopic('Condition coverage for "Foo "bar""')).toBe("Foo bar");
    expect(requestTopic("Anticoagulants")).toBe("Anticoagulants");
  });
  it("classifies requests and stored purposes", () => {
    expect(purposeKindForRequest('Condition coverage for "X"')).toBe("condition");
    expect(purposeKindForRequest('Allergen-class coverage for "X"')).toBe("allergen");
    expect(purposeKindForRequest("Drug-Allergy coverage for X")).toBe("allergen");
    expect(purposeKindForRequest("Anticoagulants")).toBe("other");
    expect(purposeKindOf({ clinical_focus: 'for "Condition coverage for "X""' })).toBe("condition");
    expect(purposeKindOf({ clinical_focus: 'for "Allergen-class coverage for "X""' })).toBe(
      "allergen",
    );
    expect(purposeKindOf({ data_element_scope: "Diagnosis, Active" })).toBe("condition");
    expect(
      purposeKindOf(
        composePurpose({
          kind: "allergen",
          title: "X",
          codeSystem: "RxNorm",
          dataElementScope: "Medication",
        }),
      ),
    ).toBe("allergen");
  });
});

describe("forbidden phrases", () => {
  it("finds each phrase case-insensitively and names it", () => {
    for (const phrase of FORBIDDEN)
      expect(findForbiddenPurposePhrase(`x ${phrase.toUpperCase()} y`)).not.toBeNull();
    expect(findForbiddenPurposePhrase("A finished sentence about diagnosis coding.")).toBeNull();
    expect(findForbiddenPurposePhrase(null)).toBeNull();
  });
  it("describeUnpublishablePurpose names the field and the phrase", () => {
    expect(
      describeUnpublishablePurpose({
        title: "Fine",
        purpose: {
          clinical_focus: "flagged by someone",
          inclusion_criteria: "Includes the set (e.g., a, b).",
        },
      }),
    ).toEqual([
      'Clinical focus contains placeholder text that cannot be typed into VSAC as written: "flagged by".',
      'Inclusion criteria contains placeholder text that cannot be typed into VSAC as written: "(e.g.,".',
    ]);
    expect(
      describeUnpublishablePurpose({ title: "Condition coverage for X", purpose: {} }),
    ).toEqual([
      'Title contains placeholder text that cannot be typed into VSAC as written: "Condition coverage for".',
    ]);
  });
});

/* ---------------- the generator (request time) ---------------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeClient(invoke: (action: string, params: Record<string, unknown>) => unknown): any {
  return {
    functions: {
      invoke: vi.fn(
        async (
          _n: string,
          args: { body: { action: string; params: Record<string, unknown> } },
        ) => ({
          data: invoke(args.body.action, args.body.params),
          error: null,
        }),
      ),
    },
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ data: [], error: null })) })),
    })),
  };
}

describe("recommendDefinitionType: purpose text for a sweep-originated request", () => {
  const SWEEP = "Auto Terminologist · Proactive Sweep";

  it("condition, extensional: finished text, no consumer, no request name, no dot, no nested quotes", async () => {
    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [],
        requestedName: 'Condition coverage for "Hypertension"',
        justification: "Active condition on a chart",
        context: { clinicalApplication: "CDS", requestingConsumer: SWEEP },
      },
      makeClient(() => null),
    );
    const purpose = {
      clinical_focus: rec.clinicalFocus,
      data_element_scope: rec.dataElementScope,
      inclusion_criteria: rec.inclusionCriteria,
      exclusion_criteria: rec.exclusionCriteria,
    };
    expectPublishable(purpose);
    expect(rec.clinicalFocus).toMatch(/^SNOMED CT concepts? for hypertension, used in SPEHR for /);
    expect(rec.dataElementScope).toBe("Diagnosis, Active");
    expect(rec.exclusionCriteria).toBe("Excludes inactive and retired concepts.");
  });

  it("condition, intensional: the rule sentence names the root concept", async () => {
    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [{ code: "38341003", display: "Hypertensive disorder" }],
        requestedName: 'Condition coverage for "Hypertension"',
        context: { clinicalApplication: "CDS", requestingConsumer: SWEEP },
      },
      makeClient((action, params) =>
        action === "hierarchyExpand" && params.operator === "descendantOrSelfOf"
          ? {
              codes: [
                { code: "38341003", name: "Hypertensive disorder" },
                { code: "1201005", name: "Benign essential hypertension" },
                { code: "1", name: "x" },
              ],
              count: 3,
              truncated: false,
            }
          : null,
      ),
    );
    expect(rec.recommendedType).toBe("intensional");
    expect(rec.inclusionCriteria).toBe(
      "Includes SNOMED CT concept 38341003 (Hypertensive disorder) and all of its hierarchical descendant concepts.",
    );
    expect(rec.clinicalFocus).toBe(
      "SNOMED CT diagnosis concepts for Hypertension, used in SPEHR for clinical decision support, diagnosis coding and population reporting. Defined as the concept Hypertensive disorder and all of its descendants.",
    );
    expectPublishable({
      clinical_focus: rec.clinicalFocus,
      data_element_scope: rec.dataElementScope,
      inclusion_criteria: rec.inclusionCriteria,
      exclusion_criteria: rec.exclusionCriteria,
    });
  });

  it("allergen class (RxNorm): analogous plain sentence, scope derived as before", async () => {
    const rec = await recommendDefinitionType(
      {
        vocabulary: "RxNorm",
        candidates: [],
        requestedName: 'Allergen-class coverage for "Penicillins"',
        context: { clinicalApplication: "CDS", requestingConsumer: SWEEP },
      },
      makeClient(() => null),
    );
    expect(rec.clinicalFocus).toBe(
      "Medications and substances in the Penicillins class (RxNorm), used in SPEHR to detect drug-allergy conflicts in clinical decision support.",
    );
    expect(rec.dataElementScope).toBe("Medication, Administered or Medication, Order");
    expectPublishable({
      clinical_focus: rec.clinicalFocus,
      data_element_scope: rec.dataElementScope,
      inclusion_criteria: rec.inclusionCriteria,
      exclusion_criteria: rec.exclusionCriteria,
    });
  });
});

/* ---------------- the draft packet ---------------- */

const OLD_FOCUS =
  'The purpose of this value set is to represent SNOMED CT concepts for "Condition coverage for "Hypertension"" for CDS use flagged by Auto Terminologist · Proactive Sweep. A human steward should refine this description with the specific clinical protocol or use case before publishing in VSAC.';

function sweepRequest(over: Record<string, unknown> = {}) {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    requesting_consumer: "Auto Terminologist · Proactive Sweep",
    requested_name: 'Condition coverage for "Hypertension"',
    justification: "Active condition on an admitted patient's chart",
    vocabulary: "SNOMED CT",
    seed_codes: [{ code: "38341003", display: "Hypertensive disorder", vocabulary: "SNOMED CT" }],
    clinical_application: "CDS",
    recommended_type: "extensional",
    clinical_focus: OLD_FOCUS,
    data_element_scope: "Allergy, Intolerance, or Problem List",
    inclusion_criteria:
      "Includes the explicitly reviewed SNOMED CT concept(s) for this request (e.g., Hypertensive disorder).",
    exclusion_criteria: "Excludes inactive/retired concepts.",
    ...over,
  };
}

describe("buildDraftPacketFromRequest: purpose text", () => {
  it("rewrites a request filed with placeholder text, so the draft is publishable as written", () => {
    const { row } = buildDraftPacketFromRequest(sweepRequest(), 12);
    expectPublishable(row.purpose);
    expect(row.title).toBe("Hypertension");
    expect(row.purpose.clinical_focus).toBe(
      "SNOMED CT concept for hypertension, used in SPEHR for clinical decision support, diagnosis coding and population reporting.",
    );
    expect(row.purpose.data_element_scope).toBe("Diagnosis, Active");
    expect(row.purpose.inclusion_criteria).toBe(
      "Includes SNOMED CT concept 38341003 (Hypertensive disorder).",
    );
    // already publishable, so kept as the request had it (promotion rewrites it to the template)
    expect(row.purpose.exclusion_criteria).toBe("Excludes inactive/retired concepts.");
  });

  it("keeps a request's own text when it is already publishable, only made VSAC-safe", () => {
    const { row } = buildDraftPacketFromRequest(
      sweepRequest({
        clinical_focus: "Finished sentence — about hypertension.",
        data_element_scope: "Diagnosis, Active",
        inclusion_criteria:
          "Includes SNOMED CT concept 38341003 (Hypertensive disorder) and all of its hierarchical descendant concepts.",
        exclusion_criteria: "Excludes inactive and retired concepts.",
        recommended_type: "intensional",
      }),
      1,
    );
    expect(row.purpose.clinical_focus).toBe("Finished sentence - about hypertension.");
    expect(row.purpose.inclusion_criteria).toMatch(/^Includes SNOMED CT concept 38341003 /);
  });

  it("never uses the request's justification or application as purpose text", () => {
    const { row } = buildDraftPacketFromRequest(sweepRequest({ clinical_focus: "" }), 1);
    expect(row.purpose.clinical_focus).not.toContain("admitted patient");
    expect(row.purpose.clinical_focus).not.toBe("CDS");
  });

  it("a revision's title and purpose are VSAC-safe too", () => {
    const { row } = buildDraftPacketFromRequest(sweepRequest(), 1, {
      oid: "2.16.840.1.113883.3.9999.1",
      name: "Hypertension – Optum",
      source: "library",
      add_codes: [{ code: "38341003", display: "Hypertensive disorder" }],
    });
    expect(row.title).toBe("Hypertension - Optum");
    expectPublishable(row.purpose);
  });
});
