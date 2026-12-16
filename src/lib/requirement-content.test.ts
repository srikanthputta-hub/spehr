/**
 * Requirement content: the Auto Terminologist authors what goes into a value set spehr requires (pure rules, the
 * authoring run against a fake UMLS/RxNav port, the requirement pass wiring, and verification of a content brief).
 */
import { describe, expect, it, vi } from "vitest";
import attributes from "@/data/value-set-attributes.json";
import {
  CONTENT_MAX_CODES,
  RULE_MAX,
  RULE_MIN,
  SEARCH_PLAN_REGISTRY,
  assembleContent,
  chooseVocabulary,
  derivedSearchTerms,
  filterMembers,
  inertJustification,
  liveMatchColumns,
  liveMatchText,
  normText,
  parseRxNavRelated,
  planDefinition,
  planSearch,
  rankRootHits,
  readAuthoredContent,
  selectDrugCodes,
  shapeLiveMatches,
  type AuthoredContent,
  type ContentRequirement,
} from "../../supabase/functions/_shared/requirement-content";
import {
  authorRequirementContent,
  directUmlsContentPort,
  setProxyTimingForTests,
  umlsProxyContentPort,
  type ContentPort,
  type LiveCounts,
} from "../../supabase/functions/_shared/requirement-content-io";
import {
  buildRequirementPacketRow,
  contentPatch,
  notesWithContent,
  runRequirementPacketPass,
} from "../../supabase/functions/_shared/requirement-packets";
import {
  INTENSIONAL_EXPANSION_MAX,
  INTENSIONAL_EXPANSION_MIN,
  MAX_CODES,
  exactPublishedOverlap,
  verifyPacket,
} from "../../supabase/functions/_shared/vsac-packet-verification";
import { makeFakeDb } from "./test-support/fake-supabase";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: () => ({}) },
}));

const NOW = "2026-12-15T10:00:00.000Z";

const req = (over: Partial<ContentRequirement> = {}): ContentRequirement => ({
  name: "Cephalosporin Allergens",
  consumer: "Safety Alerts Engine · Drug-Allergy",
  purpose: "cephalosporin",
  lookup_mode: "allergen",
  vocabulary_hint: "SNOMED CT",
  required: false,
  ...over,
});

describe("bounds are the verification bounds", () => {
  it("pins the list cap and the rule bounds to vsac-packet-verification", () => {
    expect(CONTENT_MAX_CODES).toBe(MAX_CODES);
    expect(RULE_MIN).toBe(INTENSIONAL_EXPANSION_MIN);
    expect(RULE_MAX).toBe(INTENSIONAL_EXPANSION_MAX);
  });
});

describe("vocabulary and search plan", () => {
  it("chooses the vocabulary from how the consumer looks the set up", () => {
    expect(chooseVocabulary(req())).toBe("SNOMED CT");
    expect(chooseVocabulary(req({ lookup_mode: "drug" }))).toBe("RxNorm");
    expect(
      chooseVocabulary(
        req({
          name: "Chronic Condition Risk-Adjustment Diagnoses",
          lookup_mode: "by_clinical_application",
          purpose: "ICD-10 risk-adjustment charge line matching",
          vocabulary_hint: "ICD-10-CM",
        }),
      ),
    ).toBe("ICD-10-CM");
    expect(
      chooseVocabulary(
        req({
          name: "CT Abdomen and Pelvis",
          lookup_mode: "by_name",
          purpose: "imaging charge",
          vocabulary_hint: null,
        }),
      ),
    ).toBe("CPT");
    expect(
      chooseVocabulary(
        req({ name: "Isolation Precaution Diagnoses", lookup_mode: "by_name", purpose: null }),
      ),
    ).toBe("SNOMED CT");
  });

  it("matches live data where spehr stores each vocabulary", () => {
    expect(liveMatchColumns("SNOMED CT", "substance")).toEqual(["allergies.substance_snomed"]);
    expect(liveMatchColumns("SNOMED CT", "condition")).toEqual([
      "conditions.snomed_code",
      "patients.snomed_codes",
    ]);
    expect(liveMatchColumns("RxNorm", "drug")).toEqual([
      "medication_orders.rxnorm_code",
      "allergies.substance_rxcui",
    ]);
    expect(liveMatchColumns("ICD-10-CM", "condition")).toEqual(["conditions.icd10_code"]);
    expect(liveMatchColumns("CPT", "procedure")).toEqual(["procedures.cpt_code"]);
    expect(liveMatchColumns("LOINC", "observation")).toEqual([
      "lab_orders.loinc_code",
      "lab_results.loinc_code",
    ]);
  });

  it("derives search terms from the name and a slug purpose, without list words", () => {
    expect(derivedSearchTerms(req())).toEqual(["cephalosporin"]);
    expect(
      derivedSearchTerms(
        req({
          name: "Penicillin Allergy RXNORM(optum)",
          purpose: "penicillin",
          lookup_mode: "drug",
        }),
      ),
    ).toEqual(["penicillin"]);
  });

  it("drugs start from SNOMED CT substances; registry sets are member lists", () => {
    const drug = planSearch(req({ name: "Penicillin Allergy RXNORM(optum)", lookup_mode: "drug" }));
    expect(drug).toMatchObject({
      vocabulary: "RxNorm",
      searchVocabulary: "SNOMED CT",
      rootKind: "substance",
      shape: "one_root",
    });
    const iso = planSearch(
      req({ name: "Isolation Precaution Diagnoses", lookup_mode: "by_name", purpose: null }),
    );
    expect(iso).toMatchObject({ shape: "members", source: "registry", kind: "condition" });
  });

  it("keeps the registry in step with the per-code attributes spehr already holds", () => {
    for (const [setName, codes] of Object.entries(attributes as Record<string, unknown>)) {
      if (setName.startsWith("_")) continue;
      const plan = SEARCH_PLAN_REGISTRY[normText(setName)];
      expect(plan, setName).toBeTruthy();
      const terms = new Set(plan.terms.map(normText));
      for (const a of Object.values(codes as Record<string, { display: string }>))
        expect(terms.has(normText(a.display)), `${setName}: ${a.display}`).toBe(true);
    }
  });
});

describe("ranking roots", () => {
  it("never takes a drug product or an allergy finding as a substance root", () => {
    const ranked = rankRootHits(
      "cephalosporin",
      [
        { code: "1", name: "Product containing cephalosporin" },
        { code: "2", name: "Allergy to cephalosporin" },
        { code: "3", name: "Cephalosporin" },
        { code: "3", name: "Cephalosporin" },
      ],
      "substance",
    );
    expect(ranked.map((r) => r.code)).toEqual(["3"]);
  });

  it("prefers the exact name, then fewer extra words", () => {
    const ranked = rankRootHits(
      "heart failure",
      [
        { code: "a", name: "Acute on chronic heart failure" },
        { code: "b", name: "Heart failure" },
        { code: "c", name: "History of heart failure" },
      ],
      "condition",
    );
    expect(ranked[0].code).toBe("b");
    expect(ranked.map((r) => r.code)).not.toContain("c");
  });
});

describe("rule or list", () => {
  const root = { code: "373262009", display: "Cephalosporin", term: "cephalosporin" };
  const members = (n: number) => [
    { code: root.code, name: root.display },
    ...Array.from({ length: n }, (_, i) => ({ code: `${1000 + i}`, name: `Cef ${i}` })),
  ];

  it("one SNOMED root within the bounds is a descendants-and-self rule", () => {
    const d = planDefinition({ shape: "one_root", kind: "substance" }, "SNOMED CT", [
      { root, members: members(20), truncated: false },
    ]);
    expect(d.kind).toBe("rule");
    if (d.kind === "rule") {
      expect(d.rule).toMatchObject({
        type: "descendant-or-self",
        code: root.code,
        expansion_total: 21,
      });
      expect(d.members).toHaveLength(21);
    }
  });

  it("a root whose expansion would need a code left out by meaning becomes a list", () => {
    const d = planDefinition({ shape: "one_root", kind: "condition" }, "SNOMED CT", [
      {
        root: { code: "56717001", display: "Tuberculosis", term: "Tuberculosis" },
        members: [
          { code: "56717001", name: "Tuberculosis" },
          { code: "154283005", name: "Pulmonary tuberculosis" },
          { code: "11999007", name: "Inactive tuberculosis" },
        ],
        truncated: false,
      },
    ]);
    expect(d.kind).toBe("list");
    if (d.kind === "list") {
      expect(d.codes.map((c) => c.code)).toEqual(["56717001", "154283005"]);
      expect(d.excluded).toEqual([
        expect.objectContaining({ code: "11999007", reason: expect.stringMatching(/inactive/) }),
      ]);
    }
  });

  it("a list over the cap keeps the roots and codes in live use first", () => {
    const d = planDefinition(
      { shape: "members", kind: "condition" },
      "SNOMED CT",
      [{ root, members: members(10), truncated: false }],
      { maxCodes: 3, liveCodes: new Set(["1009"]) },
    );
    expect(d.kind).toBe("list");
    if (d.kind === "list") {
      expect(d.codes.map((c) => c.code)).toEqual([root.code, "1009", "1000"]);
      expect(d.trimmed).toBe(8);
    }
  });

  it("records obsolete rows as excluded with the reason", () => {
    const f = filterMembers(
      [
        { code: "1", name: "A" },
        { code: "2", name: "B", obsolete: true },
        { code: "1", name: "A again" },
      ],
      "condition",
      "SNOMED CT",
    );
    expect(f.kept).toEqual([{ code: "1", display: "A" }]);
    expect(f.excluded).toEqual([{ code: "2", display: "B", reason: "obsolete in SNOMED CT" }]);
  });
});

describe("drugs", () => {
  it("keeps ingredients, clinical drugs and packs; records suppressed ones", () => {
    const rows = parseRxNavRelated({
      relatedGroup: {
        conceptGroup: [
          {
            tty: "SCD",
            conceptProperties: [
              {
                rxcui: "308191",
                name: "amoxicillin 500 MG Oral Capsule",
                tty: "SCD",
                suppress: "N",
              },
            ],
          },
          {
            tty: "BN",
            conceptProperties: [{ rxcui: "9", name: "Amoxil", tty: "BN", suppress: "N" }],
          },
          {
            tty: "SBD",
            conceptProperties: [{ rxcui: "10", name: "old", tty: "SBD", suppress: "O" }],
          },
          { tty: "SCDC" },
        ],
      },
    });
    const sel = selectDrugCodes([{ code: "723", name: "amoxicillin", tty: "IN" }, ...rows]);
    expect(sel.codes.map((c) => [c.code, c.tty])).toEqual([
      ["723", "IN"],
      ["308191", "SCD"],
    ]);
    expect(sel.excluded).toEqual([
      expect.objectContaining({ code: "10", reason: expect.stringMatching(/suppressed/) }),
    ]);
  });

  it("trims to the cap keeping codes in live use, then ingredients", () => {
    const sel = selectDrugCodes(
      [
        { code: "1", name: "a", tty: "SBD" },
        { code: "2", name: "b", tty: "SCD" },
        { code: "3", name: "c", tty: "IN" },
      ],
      { maxCodes: 2, liveCodes: new Set(["1"]) },
    );
    expect(sel.codes.map((c) => c.code)).toEqual(["1", "3"]);
    expect(sel.trimmed).toBe(1);
  });
});

describe("live matches and inert sets", () => {
  it("counts records per table for member codes only", () => {
    const live = shapeLiveMatches(
      { "allergies.substance_snomed": { "764146007": 184, "999": 3 } },
      ["764146007"],
    );
    expect(live).toMatchObject({ total: 184, by_table: { "allergies.substance_snomed": 184 } });
    expect(liveMatchText(live)).toBe("184 live records (184 in allergies)");
  });

  it("a set matching no live record is still authored, with a warning, because its consumer is waiting", () => {
    const parts = {
      vocabulary: "SNOMED CT" as const,
      kind: "substance" as const,
      definition: "extensional" as const,
      rule: null,
      codes: [{ code: "1", display: "X" }],
      excluded: [],
      roots: [{ code: "1", display: "X", term: "x" }],
      live: shapeLiveMatches({ "allergies.substance_snomed": {} }, ["1"]),
      rationale: [],
      code_system_version: null,
    };
    const c = assembleContent(req(), parts, NOW);
    expect(c.status).toBe("authored");
    expect(c.hold_reason).toBeNull();
    expect(c.rationale.join(" ")).toMatch(/No live record carries these codes yet/);
    const kept = assembleContent(
      req(),
      { ...parts, notes: "keep without live match: new safety alert ships next week" },
      NOW,
    );
    expect(kept.status).toBe("authored");
    expect(kept.rationale.join(" ")).toMatch(/kept because: new safety alert/);
    expect(inertJustification("x\n keep without live match: why")).toBe("why");
  });
});

/* ------------------------------------------------------------------ */
/*  The authoring run, against a fake port                             */
/* ------------------------------------------------------------------ */

function fakePort(over: Partial<ContentPort> & { live?: LiveCounts } = {}): ContentPort {
  return {
    search: async () => [],
    isA: async () => true,
    expand: async (code) => ({ rows: [{ code, name: "" }], truncated: false }),
    crosswalk: async () => [],
    rxProperties: async () => "unknown",
    rxRelated: async () => [],
    verify: async () => ({ outcome: "active" }),
    version: async () => "test release",
    liveCounts: async (columns) =>
      Object.fromEntries(columns.map((c) => [c, over.live?.[c] ?? {}])) as LiveCounts,
    ...over,
  };
}

describe("authoring a requirement", () => {
  it("an allergen class becomes one SNOMED substance rule, counted against live allergies", async () => {
    const port = fakePort({
      search: async () => [
        { code: "1", name: "Product containing cephalosporin" },
        { code: "373262009", name: "Cephalosporin" },
      ],
      expand: async () => ({
        rows: [
          { code: "373262009", name: "Cephalosporin" },
          { code: "372565000", name: "Cefazolin" },
          { code: "387511008", name: "Ceftriaxone" },
        ],
        truncated: false,
      }),
      live: { "allergies.substance_snomed": { "387511008": 2, "764146007": 184 } },
    });
    const out = await authorRequirementContent(req(), port, { nowIso: () => NOW });
    expect(out.kind).toBe("content");
    if (out.kind !== "content") return;
    const c = out.content;
    expect(c).toMatchObject({
      status: "authored",
      vocabulary: "SNOMED CT",
      definition: "intensional",
      rule: { code: "373262009", expansion_total: 3 },
      live: { total: 2 },
      code_system_version: "test release",
    });
    expect(c.what_it_will_do).toMatch(
      /^Safety Alerts Engine, Drug-Allergy warns of a cephalosporin allergy/,
    );
    expect(c.purpose.exclusion_criteria).toMatch(/Drug products/);
  });

  it("a substance hit that is not under Substance is skipped", async () => {
    const port = fakePort({
      search: async () => [{ code: "373262009", name: "Cephalosporin" }],
      isA: async () => false,
    });
    const out = await authorRequirementContent(req(), port, { nowIso: () => NOW });
    expect(out.kind === "content" && out.content.status).toBe("held");
  });

  it("a drug set lists RxNorm ingredients and the clinical drugs the orders use", async () => {
    const port = fakePort({
      search: async () => [{ code: "764146007", name: "Penicillin" }],
      expand: async () => ({
        rows: [
          { code: "764146007", name: "Penicillin" },
          { code: "372687004", name: "Amoxicillin" },
        ],
        truncated: false,
      }),
      crosswalk: async (code) =>
        code === "372687004" ? [{ code: "723", name: "amoxicillin" }] : [],
      rxProperties: async (rxcui) => ({
        code: rxcui,
        name: "amoxicillin",
        tty: "IN",
        suppress: "N",
      }),
      rxRelated: async () => [
        { code: "308191", name: "amoxicillin 500 MG Oral Capsule", tty: "SCD", suppress: "N" },
        { code: "562508", name: "amoxicillin / clavulanate", tty: "SCD", suppress: "N" },
      ],
      live: { "medication_orders.rxnorm_code": { "562508": 9 } },
    });
    const out = await authorRequirementContent(
      req({ name: "Penicillin Allergy RXNORM(optum)", purpose: "penicillin", lookup_mode: "drug" }),
      port,
      { nowIso: () => NOW },
    );
    expect(out.kind).toBe("content");
    if (out.kind !== "content") return;
    expect(out.content).toMatchObject({
      status: "authored",
      vocabulary: "RxNorm",
      definition: "extensional",
      live: { total: 9 },
    });
    expect(out.content.codes.map((c) => c.code)).toEqual(["723", "308191", "562508"]);
  });

  it("a member list drops a code the source reports inactive, with the reason", async () => {
    const port = fakePort({
      search: async (term) => [{ code: term === "Measles" ? "14189004" : "56717001", name: term }],
      verify: async (_v, code) =>
        code === "14189004" ? { outcome: "invalid", reason: "inactive" } : { outcome: "active" },
      live: { "conditions.snomed_code": { "56717001": 1 } },
    });
    const out = await authorRequirementContent(
      req({
        name: "Isolation Precaution Diagnoses",
        lookup_mode: "by_name",
        purpose: "isolation-precaution badge",
      }),
      port,
      { nowIso: () => NOW },
    );
    expect(out.kind).toBe("content");
    if (out.kind !== "content") return;
    expect(out.content.definition).toBe("extensional");
    expect(out.content.codes.map((c) => c.code)).toEqual(["56717001"]);
    expect(out.content.excluded).toEqual([
      expect.objectContaining({ code: "14189004", reason: "inactive in SNOMED CT: inactive" }),
    ]);
  });

  it("a lookup that does not answer is a retry, never content", async () => {
    const out = await authorRequirementContent(req(), fakePort({ search: async () => null }), {
      nowIso: () => NOW,
    });
    expect(out.kind).toBe("retry");
  });

  it("no confident root is held for a person, with the reason", async () => {
    const out = await authorRequirementContent(req(), fakePort(), { nowIso: () => NOW });
    expect(out.kind === "content" && out.content).toMatchObject({
      status: "held",
      hold_reason: expect.stringMatching(/No SNOMED CT concept matched/),
    });
  });
});

/* ------------------------------------------------------------------ */
/*  The requirement pass and verification                              */
/* ------------------------------------------------------------------ */

const dep = (over: Record<string, unknown> = {}) => ({
  id: "18385be2-2e8f-4a50-bc34-8ca1dccb1aa0",
  consumer: "Auto Admin — Isolation/Status Flags",
  consumer_file: "src/routes/patient.$mrn.tsx",
  value_set_name: "Isolation Precaution Diagnoses",
  lookup_mode: "by_name",
  required: true,
  purpose: "isolation-precaution badge",
  value_set_id: null,
  ...over,
});

const content = (over: Partial<AuthoredContent> = {}): AuthoredContent => ({
  ...assembleContent(
    req({ name: "Isolation Precaution Diagnoses", lookup_mode: "by_name", purpose: "isolation" }),
    {
      vocabulary: "SNOMED CT",
      kind: "condition",
      definition: "extensional",
      rule: null,
      codes: [
        { code: "56717001", display: "Tuberculosis" },
        { code: "14189004", display: "Measles" },
      ],
      excluded: [{ code: "11999007", display: "Inactive tuberculosis", reason: "latent" }],
      roots: [{ code: "56717001", display: "Tuberculosis", term: "Tuberculosis" }],
      live: shapeLiveMatches({ "conditions.snomed_code": { "56717001": 4 } }, [
        "56717001",
        "14189004",
      ]),
      rationale: [],
      code_system_version: "SNOMED CT International 20260701",
    },
    NOW,
  ),
  ...over,
});

describe("the brief carries the content", () => {
  it("writes codes, excluded codes, purpose and the entering checklist", () => {
    const row = buildRequirementPacketRow(dep(), content());
    expect(row.code_system).toBe("SNOMED CT");
    expect(row.code_system_version).toBe("SNOMED CT International 20260701");
    expect(row.codes).toEqual([
      { code: "56717001", display: "Tuberculosis", validated: true },
      { code: "14189004", display: "Measles", validated: true },
    ]);
    expect(row.excluded_codes).toEqual([
      { code: "11999007", display: "Inactive tuberculosis", reason: "latent" },
    ]);
    expect(row.entry_checklist.join(" ")).toMatch(/add exactly the 2 codes listed/);
    expect(row.entry_checklist.join(" ")).toMatch(/reference only/);
    expect(readAuthoredContent(row.consumer_ref)?.live.total).toBe(4);
  });

  it("a rule is written as an intensional definition with consumer_ref.rule and no codes", () => {
    const c = content({
      definition: "intensional",
      rule: {
        type: "descendant-or-self",
        code: "373262009",
        display: "Cephalosporin",
        expansion_total: 40,
      },
    });
    const p = { consumer_ref: buildRequirementPacketRow(dep()).consumer_ref, notes: "first line" };
    const patch = contentPatch(p, dep(), c);
    expect(patch).toMatchObject({
      definition_type: "intensional",
      codes: [],
      consumer_ref: { rule: { code: "373262009" } },
    });
    expect(patch.entry_checklist.join(" ")).toMatch(/descendants and self of 373262009/);
    expect(patch.notes.split("\n")[0]).toBe("first line");
  });

  it("held content records the reason and writes no codes", () => {
    const c = content({ status: "held", hold_reason: "Inert: nothing matches" });
    const patch = contentPatch({ consumer_ref: {}, notes: null }, dep(), c);
    expect(Object.keys(patch).sort()).toEqual(["consumer_ref", "notes"]);
    expect(patch.notes).toMatch(/Held for a person: Inert/);
  });

  it("keeps one content line in notes", () => {
    const once = notesWithContent("a", content());
    expect(notesWithContent(once, content()).match(/Authored content:/g)).toHaveLength(1);
  });
});

describe("the pass authors content and never moves a brief the vs agent is working on", () => {
  const author = (c: AuthoredContent | null) => ({
    perCycle: 5,
    author: vi.fn(async () =>
      c ? { kind: "content" as const, content: c } : { kind: "retry" as const, error: "down" },
    ),
  });
  const brief = (over: Record<string, unknown>) => ({
    id: "pk1",
    request_id: "r1",
    reuse_candidates: [],
    ...buildRequirementPacketRow(dep()),
    ...over,
  });
  const base = (packets: unknown[]) =>
    makeFakeDb({
      value_set_dependencies: [dep()],
      vsac_authoring_packets: packets as never,
      terminology_requests: [
        {
          id: "r1",
          requested_name: "Isolation Precaution Diagnoses",
          request_type: "create",
          status: "awaiting_steward",
          priority: "high",
          umls_candidates: {},
        },
      ],
      custom_value_sets: [],
    });

  it("attaches content to a brief in authoring_in_vsac; its status stays", async () => {
    const db = base([brief({ status: "authoring_in_vsac", verification_status: "passed" })]);
    const out = await runRequirementPacketPass(db as never, { author: author(content()) });
    expect(out.contentAttached).toBe(1);
    const [pk] = db.tables.vsac_authoring_packets;
    expect(pk.status).toBe("authoring_in_vsac");
    expect(readAuthoredContent(pk.consumer_ref)?.codes).toHaveLength(2);
    expect(pk.notes).toMatch(/Authored content: 2 SNOMED CT codes/);
  });

  it("stops starting briefs once the run has too little time left, and one retry does not stop the others", async () => {
    const db = base([
      brief({ id: "pk1", slug: "a", status: "authoring_in_vsac", verification_status: "passed" }),
      brief({ id: "pk2", slug: "b", status: "authoring_in_vsac", verification_status: "passed" }),
      brief({ id: "pk3", slug: "c", status: "authoring_in_vsac", verification_status: "passed" }),
    ]);
    let started = 0;
    const timed = {
      perCycle: 5,
      hasTime: () => started < 2, // time for two briefs only
      author: vi.fn(async () => {
        started += 1;
        return started === 1
          ? { kind: "retry" as const, error: "NLM busy" }
          : { kind: "content" as const, content: content() };
      }),
    };
    const out = await runRequirementPacketPass(db as never, { author: timed });
    expect(timed.author).toHaveBeenCalledTimes(2); // the third was not started
    expect(out.contentRetries).toBe(1);
    expect(out.contentAttached).toBe(1); // the second still got its content despite the first one's retry
  });

  it("authors the lighter brief first, so a heavy one cannot starve it", async () => {
    // "Specialist Consult Triggers" has 16 search terms in the plan registry; "Isolation Precaution Diagnoses" has 7.
    const heavy = brief({
      id: "pk-heavy",
      slug: "heavy",
      title: "Specialist Consult Triggers",
      status: "authoring_in_vsac",
      verification_status: "passed",
    });
    const light = brief({
      id: "pk-light",
      slug: "light",
      title: "Isolation Precaution Diagnoses",
      status: "authoring_in_vsac",
      verification_status: "passed",
    });
    const db = base([heavy, light]);
    const order: string[] = [];
    const timed = {
      perCycle: 5,
      author: vi.fn(async (req: { name: string }) => {
        order.push(req.name);
        return { kind: "content" as const, content: content() };
      }),
    };
    await runRequirementPacketPass(db as never, { author: timed });
    expect(order[0]).toBe("Isolation Precaution Diagnoses");
  });

  it("writes content to a draft through packet_update_fields", async () => {
    const db = base([brief({ status: "draft", verification_status: "pending" })]);
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    (db as unknown as { rpc: unknown }).rpc = rpc;
    const out = await runRequirementPacketPass(db as never, { author: author(content()) });
    expect(out.contentAuthored).toBe(1);
    const call = (
      rpc.mock.calls as unknown as Array<[string, { p_patch: Record<string, unknown> }]>
    ).find((c) => c[0] === "packet_update_fields");
    expect(call?.[1].p_patch.codes).toHaveLength(2);
  });

  it("a held brief is not advanced; an authored and verified one is", async () => {
    const held = content({ status: "held", hold_reason: "Inert" });
    const mk = (c: AuthoredContent) =>
      brief({
        status: "draft",
        verification_status: "passed",
        consumer_ref: { ...buildRequirementPacketRow(dep()).consumer_ref, authored_content: c },
      });
    for (const [c, advanced] of [
      [held, 0],
      [content(), 1],
    ] as const) {
      const db = base([mk(c)]);
      const rpc = vi.fn(async () => ({ data: null, error: null }));
      (db as unknown as { rpc: unknown }).rpc = rpc;
      const out = await runRequirementPacketPass(db as never, { author: author(c) });
      expect(out.advanced).toBe(advanced);
    }
  });

  it("with authoring on, a brief without content is not advanced; a failed lookup stops the run", async () => {
    const db = base([brief({ status: "draft", verification_status: "passed" })]);
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    (db as unknown as { rpc: unknown }).rpc = rpc;
    const out = await runRequirementPacketPass(db as never, { author: author(null) });
    expect(out).toMatchObject({ advanced: 0, contentRetries: 1 });
  });
});

describe("the second run of a cycle (no authoring) keeps the content gate", () => {
  it("does not advance a verified brief without content when content is required", async () => {
    const db = makeFakeDb({
      value_set_dependencies: [dep()],
      vsac_authoring_packets: [
        {
          id: "pk1",
          request_id: "r1",
          reuse_candidates: [],
          ...buildRequirementPacketRow(dep()),
          status: "draft",
          verification_status: "passed",
        },
      ] as never,
      terminology_requests: [],
      custom_value_sets: [],
    });
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    (db as unknown as { rpc: unknown }).rpc = rpc;
    const out = await runRequirementPacketPass(db as never, { requireContent: true });
    expect(out.advanced).toBe(0);
  });
});

describe("verification of a content brief", () => {
  const ctx = (published: Array<{ name: string; oid: string; codes: string[] }> = []) =>
    ({
      env: {} as never,
      lookupDependencies: async () => ({ ok: true as const, found: [dep().id] }),
      publishedValueSets: [],
      publishedCodeSets: published,
      snomed: {
        resolve: async () => ({
          ok: true as const,
          source: {
            label: "fake",
            version: "http://snomed.info/sct/900000000000207008/version/20260701",
            verify: async (code: string) => ({ code, outcome: "active" as const, display: "x" }),
          },
        }),
      },
      nowIso: () => NOW,
    }) as never;

  it("passes when every code is active and no published set has exactly these codes", async () => {
    const out = await verifyPacket(buildRequirementPacketRow(dep(), content()) as never, ctx());
    expect(out.kind).toBe("passed");
    if (out.kind === "passed")
      expect(out.verification.checks.map((c) => c.name)).toEqual(
        expect.arrayContaining(["consumer_waiting", "codes_active", "no_exact_published_overlap"]),
      );
  });

  it("fails when a published set already has exactly these codes", async () => {
    const out = await verifyPacket(
      buildRequirementPacketRow(dep(), content()) as never,
      ctx([{ name: "Isolation", oid: "1.2.3", codes: ["14189004", "56717001"] }]),
    );
    expect(out.kind).toBe("failed");
    expect(exactPublishedOverlap(["a"], [{ name: "x", oid: null, codes: ["a", "b"] }])).toBeNull();
  });

  it("fails a brief whose content is held for a person", async () => {
    const row = buildRequirementPacketRow(dep());
    row.consumer_ref.authored_content = content({ status: "held", hold_reason: "Inert" });
    const out = await verifyPacket(row as never, ctx());
    expect(out.kind).toBe("failed");
  });

  it("a brief without content still passes on its brief fields", async () => {
    const out = await verifyPacket(buildRequirementPacketRow(dep()) as never, ctx());
    expect(out.kind).toBe("passed");
  });
});

describe("the umls-proxy port retries a transient miss", () => {
  setProxyTimingForTests({ gapMs: 0, waitsMs: [1, 1, 1] });
  const verifier = {
    verify: async () => ({ outcome: "active" as const, display: "x" }),
    version: async () => null,
  };

  it("answers after one failed call instead of failing the whole run", async () => {
    let calls = 0;
    const client = {
      functions: {
        invoke: async () => {
          calls += 1;
          if (calls === 1) return { data: null, error: new Error("cold start") };
          return { data: { matches: [{ code: "7454", name: "Nitrofurantoin" }] }, error: null };
        },
      },
      from: () => ({}),
    };
    const port = umlsProxyContentPort(client as never, verifier, async () => ({}));
    const rows = await port.crosswalk("40710000", "SNOMEDCT_US", "RXNORM");
    expect(rows).toEqual([{ code: "7454", name: "Nitrofurantoin" }]);
    expect(calls).toBe(2);
  });

  it("an empty answer is not a failure: it means no mapping", async () => {
    let calls = 0;
    const client = {
      functions: {
        invoke: async () => {
          calls += 1;
          return { data: { result: null, matches: [] }, error: null };
        },
      },
      from: () => ({}),
    };
    const port = umlsProxyContentPort(client as never, verifier, async () => ({}));
    expect(await port.crosswalk("1340006004", "SNOMEDCT_US", "RXNORM")).toEqual([]);
    expect(calls).toBe(1);
  });

  it("gives up with null after four failed calls (one try and three retries)", async () => {
    let calls = 0;
    const client = {
      functions: {
        invoke: async () => {
          calls += 1;
          return { data: { error: "Upstream 502" }, error: null };
        },
      },
      from: () => ({}),
    };
    const port = umlsProxyContentPort(client as never, verifier, async () => ({}));
    expect(await port.crosswalk("1", "SNOMEDCT_US", "RXNORM")).toBeNull();
    expect(calls).toBe(4);
  });
});

describe("the direct NLM port", () => {
  setProxyTimingForTests({ gapMs: 0, waitsMs: [1, 1, 1] });
  const verifier = {
    verify: async () => ({ outcome: "active" as const, display: "x" }),
    version: async () => null,
  };
  type Reply = { status: number; body?: unknown } | Error;
  /** A fetch that answers by the first matching URL fragment; each reply may be a list used one after another. */
  function fakeFetch(routes: Array<[string, Reply | Reply[]]>) {
    const calls: string[] = [];
    const counters = new Map<string, number>();
    const fn = async (url: string) => {
      calls.push(url);
      for (const [frag, reply] of routes) {
        if (!url.includes(frag)) continue;
        const list = Array.isArray(reply) ? reply : [reply];
        const n = counters.get(frag) ?? 0;
        counters.set(frag, n + 1);
        const r = list[Math.min(n, list.length - 1)];
        if (r instanceof Error) throw r;
        return { status: r.status, json: async () => r.body ?? {} };
      }
      return { status: 404, json: async () => ({}) };
    };
    return { fn, calls };
  }
  const port = (routes: Array<[string, Reply | Reply[]]>) => {
    const f = fakeFetch(routes);
    return {
      p: directUmlsContentPort(verifier, async () => ({}), {
        apiKey: "SECRETKEY",
        fetchImpl: f.fn,
      }),
      calls: f.calls,
    };
  };

  it("search returns the concept codes and drops NONE rows", async () => {
    const { p, calls } = port([
      [
        "/search/current",
        {
          status: 200,
          body: {
            result: {
              results: [
                { ui: "426722004", name: "Iodinated contrast media" },
                { ui: "NONE", name: "NONE" },
              ],
            },
          },
        },
      ],
    ]);
    expect(await p.search("Iodinated contrast media", "SNOMEDCT_US")).toEqual([
      { code: "426722004", name: "Iodinated contrast media" },
    ]);
    expect(calls[0]).toContain("searchType=words");
    expect(calls[0]).toContain("returnIdType=sourceUi");
  });

  it("crosswalk: a direct match is returned, and an empty answer falls back to the concept's atoms", async () => {
    const direct = port([
      ["/crosswalk/", { status: 200, body: { result: [{ ui: "7454", name: "nitrofurantoin" }] } }],
    ]);
    expect(await direct.p.crosswalk("1", "SNOMEDCT_US", "RXNORM")).toEqual([
      { code: "7454", name: "nitrofurantoin" },
    ]);
    const fallback = port([
      ["/crosswalk/", { status: 404 }],
      [
        "/content/current/source/SNOMEDCT_US/2",
        { status: 200, body: { result: { concept: "https://x/CUI/C0001" } } },
      ],
      [
        "/CUI/C0001/atoms",
        {
          status: 200,
          body: { result: [{ code: "https://x/RXNORM/99", name: "drug", rootSource: "RXNORM" }] },
        },
      ],
    ]);
    expect(await fallback.p.crosswalk("2", "SNOMEDCT_US", "RXNORM")).toEqual([
      { code: "99", name: "drug" },
    ]);
    const none = port([
      ["/crosswalk/", { status: 404 }],
      ["/content/current/source/SNOMEDCT_US/3", { status: 404 }],
    ]);
    expect(await none.p.crosswalk("3", "SNOMEDCT_US", "RXNORM")).toEqual([]);
  });

  it("retries a 500 and a thrown error, then succeeds", async () => {
    const { p, calls } = port([
      [
        "/crosswalk/",
        [
          { status: 500 },
          new Error("reset"),
          { status: 200, body: { result: [{ ui: "5", name: "x" }] } },
        ],
      ],
    ]);
    expect(await p.crosswalk("1", "SNOMEDCT_US", "RXNORM")).toEqual([{ code: "5", name: "x" }]);
    expect(calls.filter((c) => c.includes("/crosswalk/"))).toHaveLength(3);
  });

  it("answers null (retry the run) when NLM never answers, without leaking the key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { p } = port([["/search/current", { status: 503 }]]);
    expect(await p.search("x", "SNOMEDCT_US")).toBeNull();
    const logged = warn.mock.calls.map((c) => String(c[0])).join(" ");
    expect(logged).toContain("direct lookup failed");
    expect(logged).not.toContain("SECRETKEY");
    warn.mockRestore();
  });

  it("expand lists the root first and follows pages; truncated only at the cap", async () => {
    const page = (from: number, n: number) => ({
      status: 200,
      body: {
        result: Array.from({ length: n }, (_, i) => ({
          ui: String(from + i),
          name: `c${from + i}`,
        })),
      },
    });
    const { p } = port([
      ["/descendants?pageNumber=1", page(1, 50)],
      ["/descendants?pageNumber=2", page(51, 7)],
      [
        "/content/current/source/SNOMEDCT_US/100?",
        { status: 200, body: { result: { name: "Root" } } },
      ],
    ]);
    const ex = await p.expand("100", "SNOMEDCT_US");
    expect(ex?.rows[0]).toEqual({ code: "100", name: "Root" });
    expect(ex?.rows).toHaveLength(58);
    expect(ex?.truncated).toBe(false);
  });

  it("expand stops at a given cap instead of paging through every descendant", async () => {
    const page = (from: number, n: number) => ({
      status: 200,
      body: {
        result: Array.from({ length: n }, (_, i) => ({
          ui: String(from + i),
          name: `c${from + i}`,
        })),
      },
    });
    const { p, calls } = port([
      ["/descendants?pageNumber=1", page(1, 50)],
      ["/descendants?pageNumber=2", page(51, 50)],
      ["/descendants?pageNumber=3", page(101, 50)],
      [
        "/content/current/source/SNOMEDCT_US/100?",
        { status: 200, body: { result: { name: "Root" } } },
      ],
    ]);
    const ex = await p.expand("100", "SNOMEDCT_US", 40);
    expect(ex?.rows).toHaveLength(40);
    expect(ex?.rows[0]).toEqual({ code: "100", name: "Root" });
    expect(ex?.truncated).toBe(true);
    expect(calls.filter((c) => c.includes("/descendants"))).toHaveLength(1);
  });

  it("isA: true for the same code or a listed ancestor, false otherwise", async () => {
    const { p } = port([
      [
        "/ancestors?pageNumber=1",
        { status: 200, body: { result: [{ ui: "105590001", name: "Substance" }] } },
      ],
    ]);
    expect(await p.isA("5", "5", "SNOMEDCT_US")).toBe(true);
    expect(await p.isA("5", "105590001", "SNOMEDCT_US")).toBe(true);
    expect(await p.isA("5", "999", "SNOMEDCT_US")).toBe(false);
  });

  it("RxNav: unknown concept, properties and related", async () => {
    const { p } = port([
      [
        "/rxcui/1/properties.json",
        {
          status: 200,
          body: { properties: { rxcui: "1", name: "Ibuprofen", tty: "IN", suppress: "N" } },
        },
      ],
      ["/rxcui/2/properties.json", { status: 200, body: {} }],
    ]);
    expect(await p.rxProperties("1")).toEqual({
      code: "1",
      name: "Ibuprofen",
      tty: "IN",
      suppress: "N",
    });
    expect(await p.rxProperties("2")).toBe("unknown");
  });
});

describe("runContentAuthoringOnly", () => {
  it("does nothing without a UMLS key", async () => {
    const { runContentAuthoringOnly } =
      await import("../../supabase/functions/_shared/auto-terminologist-cycle");
    const out = await runContentAuthoringOnly({} as never, {
      snomedFhirBase: null,
      umlsApiKey: null,
    });
    expect(out).toEqual({ authored: 0, held: 0, attached: 0, retries: 0, errors: 0 });
  });
});
