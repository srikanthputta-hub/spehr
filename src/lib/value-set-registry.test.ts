import { describe, expect, it, vi } from "vitest";
import {
  codesInPublishedSets,
  recommendDefinitionType,
  suggestedRootConceptForStorage,
  linkPendingDependencies,
  describeLinkedDependency,
  formatDependencyLinkedMessages,
  summarizeLinkedDependenciesForToast,
  isValidVsacOid,
  loadPublishedValueSetsForConsumer,
  type LinkedDependency,
} from "./value-set-registry";
import { makeFakeDb } from "./test-support/fake-supabase";

/**
 * H16: "Link VSAC OID" / "Import from VSAC" used to accept any non-empty
 * string with no format validation at all.
 */
describe("isValidVsacOid — H16 OID format validation", () => {
  it("accepts a real, dot-separated numeric VSAC OID", () => {
    expect(isValidVsacOid("2.16.840.1.113883.3.464.1003.103.12.1001")).toBe(true);
    expect(isValidVsacOid("2.16.1")).toBe(true);
  });

  it("rejects the exact junk string QA reported", () => {
    expect(isValidVsacOid("not-a-valid-oid")).toBe(false);
  });

  it("rejects empty, whitespace-only, single-segment, and malformed input", () => {
    expect(isValidVsacOid("")).toBe(false);
    expect(isValidVsacOid("   ")).toBe(false);
    expect(isValidVsacOid("12345")).toBe(false); // a single arc isn't a real OID
    expect(isValidVsacOid("2.16..1")).toBe(false); // empty segment
    expect(isValidVsacOid("2.16.1.")).toBe(false); // trailing dot
    expect(isValidVsacOid(".2.16.1")).toBe(false); // leading dot
    expect(isValidVsacOid("2.16.1a")).toBe(false); // non-numeric segment
    expect(isValidVsacOid("2.16.01.1")).toBe(false); // leading zero on a multi-digit arc
  });

  it("tolerates surrounding whitespace", () => {
    expect(isValidVsacOid("  2.16.1  ")).toBe(true);
  });
});

/**
 * Tests for the 4 capabilities layered onto recommendDefinitionType():
 *   1. possible-existing-coverage check
 *   2. RxNorm product/dose-form -> ingredient normalization
 *   3. inclusion/exclusion (VSAC Purpose) prose + binding-strength table
 *   4. conservative "grouping" recommendation
 *
 * All UMLS/RxNav traffic and the published-value-set lookup are faked via
 * the injectable `client` param (functions.invoke + from) — no network, no
 * real Supabase project needed.
 */

type InvokeHandler = (action: string, params: Record<string, unknown>) => unknown;

function makeClient(opts: { invoke: InvokeHandler; publishedSets?: PublishedRow[] }) {
  const sets = makeFakeDb({
    custom_value_sets: (opts.publishedSets ?? []).map((v) => ({ ...v, status: "published" })),
  });
  return {
    functions: {
      invoke: vi.fn(
        async (
          _name: string,
          args: { body: { action: string; params: Record<string, unknown> } },
        ) => {
          const result = await opts.invoke(args.body.action, args.body.params);
          if (result instanceof Error) return { data: null, error: result };
          return { data: result, error: null };
        },
      ),
    },
    from: vi.fn((table: string) => sets.from(table)),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

type PublishedRow = { id: string; name: string; oid: string | null; codes: unknown };

describe("recommendDefinitionType — capability 2: RxNorm ingredient normalization", () => {
  it("normalizes a product-level RxNorm candidate to its ingredient and keeps the original code for traceability", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "rxnormDetail" && params.rxcui === "861007") {
          return { properties: { tty: "SCD", name: "Amoxicillin 500 MG Oral Capsule" } };
        }
        if (action === "rxnormRelated" && params.rxcui === "861007" && params.tty === "IN") {
          return {
            relatedGroup: {
              conceptGroup: [
                { tty: "IN", conceptProperties: [{ rxcui: "723", name: "Amoxicillin" }] },
              ],
            },
          };
        }
        return null;
      },
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "RxNorm",
        candidates: [{ code: "861007", display: "amoxicillin 500 MG Oral Capsule" }],
      },
      client,
    );

    expect(rec.recommendedType).toBe("extensional"); // RxNorm has no governed hierarchy in UMLS
    expect(rec.seedCodes).toEqual([
      { code: "861007", display: "amoxicillin 500 MG Oral Capsule", vocabulary: "RxNorm" },
    ]);
    expect(rec.reasoning).toContain("Normalized from product-level RxNorm 861007");
    expect(rec.reasoning).toContain("ingredient-level RxNorm 723 (Amoxicillin)");
    // The purpose text is typed into VSAC as written, so it carries no traceability commentary.
    expect(rec.inclusionCriteria).toBe("Includes RxNorm concept 723 (Amoxicillin).");
    expect(rec.exclusionCriteria).toBe("Excludes inactive and retired concepts.");
  });

  it("leaves an already-ingredient-level RxNorm candidate untouched (no normalization note)", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "rxnormDetail" && params.rxcui === "723") {
          return { properties: { tty: "IN", name: "Amoxicillin" } };
        }
        throw new Error(`unexpected call: ${action}`);
      },
    });

    const rec = await recommendDefinitionType(
      { vocabulary: "RxNorm", candidates: [{ code: "723", display: "Amoxicillin" }] },
      client,
    );

    expect(rec.reasoning).not.toContain("Normalized from");
    expect(rec.inclusionCriteria).not.toContain("ingredient (TTY=IN) level");
  });

  it("falls back to the original candidate (no crash) when RxNav calls fail", async () => {
    const client = makeClient({
      invoke: () => {
        throw new Error("network down");
      },
    });

    const rec = await recommendDefinitionType(
      { vocabulary: "RxNorm", candidates: [{ code: "861007", display: "some product" }] },
      client,
    );

    expect(rec.recommendedType).toBe("extensional");
    expect(rec.seedCodes[0]).toEqual({
      code: "861007",
      display: "some product",
      vocabulary: "RxNorm",
    });
  });

  it("leaves non-RxNorm vocabularies untouched (never calls rxnormDetail/rxnormRelated)", async () => {
    const invoke = vi.fn((_action: string, _params: Record<string, unknown>) => null);
    const client = makeClient({ invoke });
    await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [{ code: "22298006", display: "MI" }] },
      client,
    );
    for (const call of invoke.mock.calls) {
      expect(call[0]).not.toBe("rxnormDetail");
      expect(call[0]).not.toBe("rxnormRelated");
    }
  });
});

describe("recommendDefinitionType — capability 1: possible existing coverage", () => {
  it("flags a strong code-overlap match against a published value set", async () => {
    const client = makeClient({
      invoke: () => null,
      publishedSets: [
        {
          id: "vs-1",
          name: "Some Existing Value Set",
          oid: "2.16.840.1.113883.3.555",
          codes: [{ code: "A1" }, { code: "A2" }, { code: "A3" }, { code: "A4" }, { code: "A5" }],
        },
      ],
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [
          { code: "A1", display: "c1" },
          { code: "A2", display: "c2" },
          { code: "A3", display: "c3" },
          { code: "A4", display: "c4" },
        ],
        requestedName: "Totally Different Name",
      },
      client,
    );

    expect(rec.possibleExistingMatch).not.toBeNull();
    expect(rec.possibleExistingMatch?.value_set_id).toBe("vs-1");
    expect(rec.possibleExistingMatch?.match_reason).toContain("4/4");
  });

  it("flags a strong fuzzy name match even with no code overlap", async () => {
    const client = makeClient({
      invoke: () => null,
      publishedSets: [
        { id: "vs-2", name: "Sulfonamide Allergy Clinical Findings", oid: "2.16.1", codes: [] },
      ],
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [],
        requestedName: 'sulfonamide allergy clinical findings"',
      },
      client,
    );

    expect(rec.possibleExistingMatch?.value_set_id).toBe("vs-2");
  });

  it("never blocks filing when no match is found", async () => {
    const client = makeClient({ invoke: () => null, publishedSets: [] });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Brand New Thing" },
      client,
    );
    expect(rec.possibleExistingMatch).toBeNull();
    expect(rec.recommendedType).toBe("extensional");
  });

  it("degrades gracefully (null match) when the published-sets lookup throws", async () => {
    const client = {
      functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
      from: vi.fn(() => {
        throw new Error("db unreachable");
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Anything" },
      client,
    );
    expect(rec.possibleExistingMatch).toBeNull();
  });
});

describe("recommendDefinitionType — capability 3: VSAC Purpose fields + binding strength", () => {
  const cases: Array<{
    label: string;
    context: { clinicalApplication?: string; requestingConsumer?: string };
    expected: "required" | "extensible" | "preferred" | "example";
  }> = [
    {
      label: "Safety Alerts Engine",
      context: { requestingConsumer: "Safety Alerts Engine", clinicalApplication: "CDS" },
      expected: "required",
    },
    {
      label: "Auto Doc (CDS)",
      context: { requestingConsumer: "Auto Doc", clinicalApplication: "CDS" },
      expected: "preferred",
    },
    {
      label: "Auto Admin (Billing)",
      context: { requestingConsumer: "Auto Admin", clinicalApplication: "Billing" },
      expected: "extensible",
    },
    { label: "unclassified", context: {}, expected: "example" },
  ];

  for (const c of cases) {
    it(`maps ${c.label} -> ${c.expected}`, async () => {
      const client = makeClient({ invoke: () => null });
      const rec = await recommendDefinitionType(
        { vocabulary: "SNOMED CT", candidates: [], context: c.context },
        client,
      );
      expect(rec.recommendedBindingStrength).toBe(c.expected);
    });
  }

  it("Auto Doc's own CDS application doesn't get swept into Safety Alert's required binding", async () => {
    // Regression check for the consumer-before-application precedence rule.
    const client = makeClient({ invoke: () => null });
    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [],
        context: { requestingConsumer: "Auto Doc", clinicalApplication: "CDS" },
      },
      client,
    );
    expect(rec.recommendedBindingStrength).toBe("preferred");
  });

  it("derives Data Element Scope from vocabulary (RxNorm -> medication category)", async () => {
    const client = makeClient({
      invoke: (action, params) =>
        action === "rxnormDetail" ? { properties: { tty: "IN", name: "x" } } : null,
    });
    const rec = await recommendDefinitionType(
      {
        vocabulary: "RxNorm",
        candidates: [{ code: "723", display: "Amoxicillin" }],
        requestedName: "Antibiotics",
      },
      client,
    );
    expect(rec.dataElementScope).toBe("Medication, Administered or Medication, Order");
  });

  it("derives Data Element Scope from an allergy-shaped request name", async () => {
    const client = makeClient({ invoke: () => null });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Penicillin Allergy Findings" },
      client,
    );
    expect(rec.dataElementScope).toBe("Allergy, Intolerance, or Problem List");
  });

  it("defaults Data Element Scope to Diagnosis, Active when nothing more specific fits", async () => {
    const client = makeClient({ invoke: () => null });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Something Unclassified" },
      client,
    );
    expect(rec.dataElementScope).toBe("Diagnosis, Active");
  });

  it("leaves inclusionCriteria/exclusionCriteria blank only for grouping, filled otherwise", async () => {
    const client = makeClient({ invoke: () => null });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "X" },
      client,
    );
    expect(rec.recommendedType).toBe("extensional");
    expect(rec.inclusionCriteria.length).toBeGreaterThan(0);
    expect(rec.exclusionCriteria.length).toBeGreaterThan(0);
    expect(rec.clinicalFocus.length).toBeGreaterThan(0);
  });
});

describe("recommendDefinitionType — capability 4: conservative grouping recommendation", () => {
  it("recommends grouping when the shared parent's children strongly match >=2 published value sets", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "hierarchyExpand" && params.operator === "parentOf") {
          return { codes: [{ code: "P1", name: "Parent Concept" }], count: 1, truncated: false };
        }
        if (action === "hierarchyExpand" && params.operator === "childOf" && params.code === "P1") {
          return {
            codes: [
              { code: "C1", name: "Child One Value Set" },
              { code: "C2", name: "Child Two Value Set" },
            ],
            count: 2,
            truncated: false,
          };
        }
        return null;
      },
      publishedSets: [
        { id: "vs-c1", name: "Child One Value Set", oid: "2.16.1", codes: [] },
        { id: "vs-c2", name: "Child Two Value Set", oid: "2.16.2", codes: [] },
      ],
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [
          { code: "A1", display: "a" },
          { code: "A2", display: "b" },
        ],
        requestedName: "Comprehensive Grouping",
      },
      client,
    );

    expect(rec.recommendedType).toBe("grouping");
    if (rec.recommendedType === "grouping") {
      expect(rec.componentValueSets.map((c) => c.value_set_id).sort()).toEqual(["vs-c1", "vs-c2"]);
      expect(rec.inclusionCriteria).toBe("");
      expect(rec.exclusionCriteria).toBe("");
      expect(rec.clinicalFocus.length).toBeGreaterThan(0);
      expect(rec.dataElementScope.length).toBeGreaterThan(0);
    }
    expect(rec.reasoning).toContain("Parent Concept");

    // suggestedRootConceptForStorage should carry componentValueSets
    // alongside the root code/display (documented jsonb-reuse shape).
    const stored = suggestedRootConceptForStorage(rec);
    expect(stored?.componentValueSets).toHaveLength(2);
    expect(stored?.code).toBe("P1");
  });

  it("falls through to the normal intensional/extensional logic when <2 children match", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "hierarchyExpand" && params.operator === "parentOf") {
          return { codes: [{ code: "P1", name: "Parent Concept" }], count: 1, truncated: false };
        }
        if (action === "hierarchyExpand" && params.operator === "childOf") {
          return {
            codes: [{ code: "C1", name: "Child One Value Set" }],
            count: 1,
            truncated: false,
          };
        }
        if (action === "hierarchyExpand" && params.operator === "descendantOrSelfOf") {
          return {
            codes: [
              { code: "P1", name: "Parent Concept" },
              { code: "A1", name: "a" },
              { code: "A2", name: "b" },
            ],
            count: 3,
            truncated: false,
          };
        }
        return null;
      },
      publishedSets: [{ id: "vs-c1", name: "Child One Value Set", oid: "2.16.1", codes: [] }],
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [
          { code: "A1", display: "a" },
          { code: "A2", display: "b" },
        ],
      },
      client,
    );

    expect(rec.recommendedType).toBe("intensional");
  });

  it("never recommends grouping for a single-candidate request (no shared-parent path at all)", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "hierarchyExpand" && params.operator === "descendantOrSelfOf") {
          return {
            codes: [
              { code: "A1", name: "a" },
              { code: "A2", name: "b" },
            ],
            count: 2,
            truncated: false,
          };
        }
        return null;
      },
      publishedSets: [
        { id: "vs-c1", name: "Child One Value Set", oid: "2.16.1", codes: [] },
        { id: "vs-c2", name: "Child Two Value Set", oid: "2.16.2", codes: [] },
      ],
    });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [{ code: "A1", display: "a" }] },
      client,
    );
    expect(rec.recommendedType).not.toBe("grouping");
  });
});

describe("recommendDefinitionType — Gap 1: external VSAC-catalog candidates", () => {
  it("surfaces active, steward-published vsacSearch candidates and mentions them in reasoning", async () => {
    const client = makeClient({
      invoke: (action, params) => {
        if (action === "vsacSearch") {
          expect(params.query).toBe("Penicillins");
          return {
            candidates: [
              {
                oid: "2.16.840.1.113883.3.464.1003.196.12.1001",
                name: "Penicillins",
                title: "Penicillins",
                publisher: "National Committee for Quality Assurance (NCQA)",
                status: "active",
              },
            ],
          };
        }
        return null;
      },
    });

    const rec = await recommendDefinitionType(
      {
        vocabulary: "SNOMED CT",
        candidates: [],
        requestedName: "Drug-Allergy coverage for Penicillins",
      },
      client,
    );

    expect(rec.knownVsacCandidates).toHaveLength(1);
    expect(rec.knownVsacCandidates?.[0]).toEqual({
      oid: "2.16.840.1.113883.3.464.1003.196.12.1001",
      name: "Penicillins",
      title: "Penicillins",
      publisher: "National Committee for Quality Assurance (NCQA)",
    });
    expect(rec.reasoning).toContain(
      "actively-published VSAC value set(s) from recognized steward(s)",
    );
    expect(rec.reasoning).toContain("NCQA");
  });

  it("filters out inactive and unpublished-by-no-steward candidates", async () => {
    const client = makeClient({
      invoke: (action) => {
        if (action === "vsacSearch") {
          return {
            candidates: [
              {
                oid: "1.1",
                name: "Retired One",
                title: null,
                publisher: "NCQA",
                status: "retired",
              },
              { oid: "1.2", name: "No Steward", title: null, publisher: null, status: "active" },
              {
                oid: "1.3",
                name: "No Steward Blank",
                title: null,
                publisher: "",
                status: "active",
              },
            ],
          };
        }
        return null;
      },
    });

    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Something" },
      client,
    );

    expect(rec.knownVsacCandidates).toEqual([]);
    expect(rec.reasoning).not.toContain("actively-published VSAC value set(s)");
  });

  it("never blocks filing when vsacSearch fails", async () => {
    const client = makeClient({
      invoke: (action) => {
        if (action === "vsacSearch") throw new Error("network down");
        return null;
      },
    });

    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [], requestedName: "Anything" },
      client,
    );

    expect(rec.knownVsacCandidates).toEqual([]);
    expect(rec.recommendedType).toBe("extensional");
  });
});

describe("buildVsacImportInsert — shared VSAC import payload (Gap 2)", () => {
  it("builds the same insert shape ValueSetLibrary's Import-from-VSAC dialog has always used", async () => {
    const { buildVsacImportInsert } = await import("./value-set-registry");
    const insert = buildVsacImportInsert(
      {
        oid: "2.16.1",
        name: "Test VS",
        title: "Test Value Set",
        total: 2,
        type: "extensional",
        codes: [
          { code: "A1", display: "a", vocabulary: "SNOMED CT" },
          { code: "A2", display: "b", vocabulary: "SNOMED CT" },
        ],
        publisher: "NCQA",
      },
      "My Imported Value Set",
    );

    expect(insert.name).toBe("My Imported Value Set");
    expect(insert.oid).toBe("2.16.1");
    expect(insert.vocabulary).toBe("SNOMED CT");
    expect(insert.status).toBe("draft");
    expect(insert.codes).toHaveLength(2);
    expect(insert.fhir_url).toBe("http://spehr.live/fhir/ValueSet/my-imported-value-set");
    expect(insert.change_history[0].change).toBe("Imported from VSAC");
  });

  it("falls back to a VSAC-OID-based name when no name is given", async () => {
    const { buildVsacImportInsert } = await import("./value-set-registry");
    const insert = buildVsacImportInsert(
      {
        oid: "2.16.2",
        name: null,
        title: null,
        total: 0,
        type: "extensional",
        codes: [],
        publisher: null,
      },
      "   ",
    );
    expect(insert.name).toBe("VSAC 2.16.2");
  });

  it("records the VSAC publisher as steward", async () => {
    const { buildVsacImportInsert } = await import("./value-set-registry");
    const insert = buildVsacImportInsert(
      {
        oid: "2.16.3",
        name: "Diabetes",
        title: "Diabetes",
        total: 1,
        type: "extensional",
        codes: [{ code: "D1", display: "d", vocabulary: "SNOMED CT" }],
        publisher: "NCQA",
      },
      "Diabetes",
    );
    expect(insert.steward).toBe("NCQA");
  });

  it("leaves steward null when VSAC reports no publisher", async () => {
    const { buildVsacImportInsert } = await import("./value-set-registry");
    const insert = buildVsacImportInsert(
      {
        oid: "2.16.4",
        name: "No Publisher",
        title: null,
        total: 0,
        type: "extensional",
        codes: [],
        publisher: null,
      },
      "No Publisher",
    );
    expect(insert.steward).toBeNull();
  });
});

/**
 * Tests for Gap 3 (close-the-loop): linkPendingDependencies and the
 * human-readable confirmation helpers built on top of it.
 *
 * A fake `value_set_dependencies` table is modeled directly as
 * `.select().eq().is()` / `.update().eq().is()` chains — the exact shape
 * linkPendingDependencies calls — so these never touch a real Supabase
 * project.
 */
type DepRow = {
  id: string;
  consumer: string;
  purpose: string;
  lookup_mode: string | null;
  value_set_name: string;
  value_set_id: string | null;
};

function makeDependencyClient(opts: { rows: DepRow[]; selectError?: Error; updateError?: Error }) {
  const rows = opts.rows;
  return {
    from: vi.fn((table: string) => {
      if (table !== "value_set_dependencies") {
        throw new Error(`unexpected table: ${table}`);
      }
      return {
        select: vi.fn(() => ({
          eq: vi.fn((col: keyof DepRow, val: string) => ({
            is: vi.fn((col2: keyof DepRow, val2: unknown) => {
              if (opts.selectError) return Promise.resolve({ data: null, error: opts.selectError });
              const matched = rows.filter((r) => r[col] === val && r[col2] === val2);
              return Promise.resolve({
                data: matched.map(({ id, consumer, purpose, lookup_mode }) => ({
                  id,
                  consumer,
                  purpose,
                  lookup_mode,
                })),
                error: null,
              });
            }),
          })),
        })),
        update: vi.fn((patch: Partial<DepRow>) => ({
          eq: vi.fn((col: keyof DepRow, val: string) => ({
            is: vi.fn((col2: keyof DepRow, val2: unknown) => {
              if (opts.updateError) return Promise.resolve({ error: opts.updateError });
              const row = rows.find((r) => r[col] === val);
              // Mirrors a real `UPDATE ... WHERE id = :val AND value_set_id IS NULL`
              // — only actually writes (and only counts as success) when the
              // guard still holds, same race-safety linkPendingDependencies relies on.
              if (row && row[col2] === val2) {
                Object.assign(row, patch);
              }
              return Promise.resolve({ error: null });
            }),
          })),
        })),
      };
    }),
    // Same test-double convention `makeClient` above uses for its `from` —
    // the real `SupabaseClient["from"]` return type is a deep generic
    // PostgrestQueryBuilder chain that a plain object double can't satisfy
    // structurally, so this is cast rather than widened production-side.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe("linkPendingDependencies — Gap 3: close the loop on import", () => {
  it("links a single pending dependency row matching the imported name exactly", async () => {
    const rows: DepRow[] = [
      {
        id: "dep-1",
        consumer: "Safety Alerts Engine",
        purpose: "rule3-high-acuity",
        lookup_mode: "by_name",
        value_set_name: "High-Acuity ED Presentations",
        value_set_id: null,
      },
    ];
    const client = makeDependencyClient({ rows });

    const linked = await linkPendingDependencies(
      "High-Acuity ED Presentations",
      "vs-new-1",
      client,
    );

    expect(linked).toEqual([
      {
        id: "dep-1",
        consumer: "Safety Alerts Engine",
        purpose: "rule3-high-acuity",
        lookup_mode: "by_name",
      },
    ]);
    expect(rows[0].value_set_id).toBe("vs-new-1");
  });

  it("links every row when more than one dependency names the same value set", async () => {
    const rows: DepRow[] = [
      {
        id: "dep-a",
        consumer: "Safety Alerts Engine · Drug-Allergy",
        purpose: "penicillin",
        lookup_mode: "drug",
        value_set_name: "Penicillin Class Drugs",
        value_set_id: null,
      },
      {
        id: "dep-b",
        consumer: "Safety Alerts Engine",
        purpose: "rule1-drug-allergy",
        lookup_mode: "by_name",
        value_set_name: "Penicillin Class Drugs",
        value_set_id: null,
      },
    ];
    const client = makeDependencyClient({ rows });

    const linked = await linkPendingDependencies("Penicillin Class Drugs", "vs-pen", client);

    expect(linked.map((l) => l.id).sort()).toEqual(["dep-a", "dep-b"]);
    expect(rows.every((r) => r.value_set_id === "vs-pen")).toBe(true);
  });

  it("is an exact, case-sensitive match — a differently-cased or partial name is never linked", async () => {
    const rows: DepRow[] = [
      {
        id: "dep-1",
        consumer: "Safety Alerts Engine",
        purpose: "rule4-sepsis",
        lookup_mode: "by_name",
        value_set_name: "Sepsis Indicators",
        value_set_id: null,
      },
    ];
    const client = makeDependencyClient({ rows });

    const linked = await linkPendingDependencies("sepsis indicators", "vs-x", client);

    expect(linked).toEqual([]);
    expect(rows[0].value_set_id).toBeNull();
  });

  it("never touches a dependency row that is already linked", async () => {
    const rows: DepRow[] = [
      {
        id: "dep-1",
        consumer: "Safety Alerts Engine",
        purpose: "rule2-anticoag-bleed",
        lookup_mode: "by_name",
        value_set_name: "Anticoagulants",
        value_set_id: "already-linked",
      },
    ];
    const client = makeDependencyClient({ rows });

    const linked = await linkPendingDependencies("Anticoagulants", "vs-new", client);

    expect(linked).toEqual([]); // the .is("value_set_id", null) select filter excludes it
    expect(rows[0].value_set_id).toBe("already-linked");
  });

  it("returns an empty list (never throws) when no dependency names this value set", async () => {
    const client = makeDependencyClient({ rows: [] });
    const linked = await linkPendingDependencies("Some Brand New Value Set", "vs-1", client);
    expect(linked).toEqual([]);
  });

  it("degrades gracefully (empty list, no throw) when the select fails", async () => {
    const client = makeDependencyClient({ rows: [], selectError: new Error("db down") });
    const linked = await linkPendingDependencies("Anything", "vs-1", client);
    expect(linked).toEqual([]);
  });

  it("skips (but doesn't throw for) a row whose update fails", async () => {
    const rows: DepRow[] = [
      {
        id: "dep-1",
        consumer: "Safety Alerts Engine",
        purpose: "rule2-anticoag-bleed",
        lookup_mode: "by_name",
        value_set_name: "NSAIDs",
        value_set_id: null,
      },
    ];
    const client = makeDependencyClient({ rows, updateError: new Error("rls denied") });
    const linked = await linkPendingDependencies("NSAIDs", "vs-1", client);
    expect(linked).toEqual([]);
  });

  it("is a no-op for an empty/blank imported name", async () => {
    const client = makeDependencyClient({ rows: [] });
    const linked = await linkPendingDependencies("   ", "vs-1", client);
    expect(linked).toEqual([]);
    expect(client.from).not.toHaveBeenCalled();
  });
});

describe("describeLinkedDependency / formatDependencyLinkedMessages / summarizeLinkedDependenciesForToast", () => {
  const dep: LinkedDependency = {
    id: "dep-1",
    consumer: "Safety Alerts Engine",
    purpose: "rule3-high-acuity",
    lookup_mode: null,
  };
  const pairDep: LinkedDependency = {
    id: "dep-2",
    consumer: "Safety Alerts Engine · Drug-Allergy",
    purpose: "penicillin",
    lookup_mode: "allergen",
  };

  it("describeLinkedDependency omits the lookup_mode suffix when there is none", () => {
    expect(describeLinkedDependency(dep)).toBe("Safety Alerts Engine / rule3-high-acuity");
  });

  it("describeLinkedDependency includes the lookup_mode suffix for a Drug-Allergy side", () => {
    expect(describeLinkedDependency(pairDep)).toBe(
      "Safety Alerts Engine · Drug-Allergy / penicillin (allergen)",
    );
  });

  it("formatDependencyLinkedMessages produces one line per dependency, never overclaiming 'active' for a draft import", () => {
    const lines = formatDependencyLinkedMessages(
      "High-Acuity ED Presentations",
      [dep, pairDep],
      false,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      '"High-Acuity ED Presentations" imported and linked — Safety Alerts Engine / rule3-high-acuity is now linked — will activate once this value set is published.',
    );
    expect(lines[1]).toContain("Safety Alerts Engine · Drug-Allergy / penicillin (allergen)");
    for (const line of lines) expect(line).not.toContain("is now active");
  });

  it("formatDependencyLinkedMessages says 'is now active' once the import is already published", () => {
    const lines = formatDependencyLinkedMessages("X", [dep], true);
    expect(lines[0]).toContain("is now active");
    expect(lines[0]).not.toContain("will activate");
  });

  it("summarizeLinkedDependenciesForToast is empty when nothing was linked", () => {
    expect(summarizeLinkedDependenciesForToast([], false)).toBe("");
  });

  it("summarizeLinkedDependenciesForToast names every satisfied dependency", () => {
    const summary = summarizeLinkedDependenciesForToast([dep, pairDep], false);
    expect(summary).toContain("now linked");
    expect(summary).toContain("Safety Alerts Engine / rule3-high-acuity");
    expect(summary).toContain("Safety Alerts Engine · Drug-Allergy / penicillin (allergen)");
  });
});

describe("recommendDefinitionType — never throws", () => {
  it("degrades to extensional when every UMLS call fails", async () => {
    const client = makeClient({
      invoke: () => {
        throw new Error("boom");
      },
    });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: [{ display: "some free text with no code" }] },
      client,
    );
    expect(rec.recommendedType).toBe("extensional");
    expect(rec.seedCodes).toEqual([]);
  });
});

describe("loadPublishedValueSetsForConsumer — recording reads", () => {
  function fakeClient(rows: unknown[], rpc: ReturnType<typeof vi.fn>) {
    const selects: string[] = [];
    const client = {
      functions: { invoke: async () => ({ data: null, error: null }) },
      from: () => ({
        select: (cols: string) => {
          selects.push(cols);
          return { eq: () => Promise.resolve({ data: rows, error: null }) };
        },
      }),
      rpc,
    };
    return { client: client as never, selects };
  }

  it("records one read per set, adds id to the selected columns, and does not repeat within 10 minutes", async () => {
    const rpc = vi.fn(() => Promise.resolve({ data: null, error: null }));
    const rows = [
      { value_set_name: "A", custom_value_sets: { id: "vs-a", name: "A", status: "published" } },
      { value_set_name: "B", custom_value_sets: { id: "vs-b", name: "B", status: "published" } },
    ];
    const { client, selects } = fakeClient(rows, rpc);
    const key = { consumer: "Test consumer one" };
    const hits = await loadPublishedValueSetsForConsumer(key, "name, status", client);
    expect(hits).toHaveLength(2);
    expect(selects[0]).toContain("id, name, status");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("record_value_set_reads", {
      p_consumer: "Test consumer one",
      p_ids: ["vs-a", "vs-b"],
    });
    await loadPublishedValueSetsForConsumer(key, "name, status", client);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("never fails the consumer when recording the read fails", async () => {
    const rpc = vi.fn(() => Promise.reject(new Error("boom")));
    const rows = [
      { value_set_name: "C", custom_value_sets: { id: "vs-c", name: "C", status: "published" } },
    ];
    const { client } = fakeClient(rows, rpc);
    const hits = await loadPublishedValueSetsForConsumer(
      { consumer: "Test consumer two" },
      undefined,
      client,
    );
    expect(hits).toHaveLength(1);
  });
});

describe("codesInPublishedSets: coverage is asked of the database, never by downloading code lists", () => {
  const setRow = (id: string, status: string, vocabulary: string, ...codes: string[]) => ({
    id,
    name: id,
    status,
    vocabulary,
    codes: codes.map((code) => ({ code, display: code })),
  });
  const db = () =>
    makeFakeDb({
      custom_value_sets: [
        setRow("a", "published", "SNOMED CT", "1", "2"),
        setRow("b", "draft", "SNOMED CT", "3"),
        setRow("c", "published", "RxNorm", "4"),
      ],
    });

  it("counts published sets only, and only the vocabulary asked for", async () => {
    expect(await codesInPublishedSets(db(), ["1", " 2 ", "3", "4", ""])).toEqual(
      new Set(["1", "2", "4"]),
    );
    expect(await codesInPublishedSets(db(), ["1", "4"], "SNOMED CT")).toEqual(new Set(["1"]));
  });

  it("answers null, not 'nothing is covered', when a lookup fails", async () => {
    const q = { select: () => q, eq: () => q, contains: async () => ({ data: null, error: {} }) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await codesInPublishedSets({ from: () => q } as any, ["1"])).toBeNull();
  });
});

describe("possible existing match reads only the code lists that can reach 80%", () => {
  const codes = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ code: String(from + i), display: "d" }));
  const run = async (seedCount: number, held: { code: string }[]) => {
    const client = makeClient({
      invoke: () => null,
      publishedSets: [
        { id: "other", name: "Other", oid: null, codes: codes(9000, 5) },
        { id: "hit", name: "Target", oid: "1.2", codes: held },
      ],
    });
    const rec = await recommendDefinitionType(
      { vocabulary: "SNOMED CT", candidates: codes(1, seedCount), requestedName: "zzzz" },
      client,
    );
    return rec.possibleExistingMatch?.value_set_id ?? null;
  };

  it("finds a set at exactly 80% even when the codes it lacks come first", async () => {
    expect(await run(5, codes(2, 4))).toBe("hit");
    expect(await run(10, codes(3, 8))).toBe("hit");
  });

  it("does not match below 80%", async () => {
    expect(await run(5, codes(1, 3))).toBeNull();
    expect(await run(10, codes(1, 7))).toBeNull();
  });
});
