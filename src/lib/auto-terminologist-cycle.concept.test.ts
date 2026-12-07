/**
 * Engine guardrails after the 2026-12-05 incident (39 auto drafts advanced and authored in one night):
 *  1. concept-level duplicate check (draft pass: reuse; promotion and advance: blocked),
 *  2. eligibility of a SNOMED condition need (concept type, rule size, extensional size),
 *  3. backpressure on the publish backlog (cap 10 waiting for the steward, at most 5 advanced per cycle).
 * Mocked terminology server and the in-memory fake database; no network.
 */
import { describe, expect, it } from "vitest";
import {
  PACKET_ADVANCE_PER_CYCLE,
  PACKET_BACKLOG_CAP,
  PACKET_BACKLOG_STATUSES,
  conditionConceptCodes,
  promotionContentHash,
  runAutoTerminologistCycle,
  runPacketPromotionPass,
  runPacketVerificationPass,
  runVsacPacketDraftPass,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";
import { installPacketRpc } from "./test-support/fake-packet-rpc";
import {
  TX,
  VERSION_URI,
  mockFetch,
  type SnomedEntry,
  type SubsumesAnswer,
} from "./test-support/terminology-mock";

/* ---------------- ids and fixtures ---------------- */

// Opaque SNOMED CT ids for the incident's concepts.
const CHEST_PAIN = "29857009";
const RETROSTERNAL = "161971000";
const CRUSHING = "23924001";
const SEPSIS = "91302008";
const PRESSURE = "20361005"; // the wrong-type concept: tag (physical force)
const SNOMED = "SNOMED CT";
const rid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const T0 = Date.parse("2026-12-05T00:00:00.000Z");
const MIN = 60_000;

const TABLE: Record<string, SnomedEntry> = {
  [CHEST_PAIN]: { display: "Chest pain" },
  [RETROSTERNAL]: { display: "Retrosternal pain" },
  [CRUSHING]: { display: "Crushing chest pain" },
  [SEPSIS]: { display: "Sepsis" },
  [PRESSURE]: { display: "Pressure" },
};
// eight more concepts, "Topic 1" .. "Topic 8", for the backlog tests
const topicCode = (n: number) => String(5000100 + n);
for (let n = 1; n <= 12; n++) TABLE[topicCode(n)] = { display: `Topic ${n}` };

const decisions = (db: FakeDb) => db.tables.terminology_decisions ?? [];
const packets = (db: FakeDb) => db.tables.vsac_authoring_packets ?? [];
const logs = (db: FakeDb, action?: string) =>
  (db.tables.auto_terminologist_log ?? []).filter((l) => !action || l.action === action);

/** A condition-kind purpose (what purposeKindOf reads as "condition"). */
const CONDITION_PURPOSE_FOR_DRAFT = (title: string) => ({
  clinical_focus: `SNOMED CT concept for ${title.toLowerCase()}, used in SPEHR for clinical decision support, diagnosis coding and population reporting.`,
  data_element_scope: "Diagnosis, Active",
  inclusion_criteria: `Includes SNOMED CT concept ${title}.`,
  exclusion_criteria: "Excludes inactive and retired concepts.",
});

/* ================== the draft pass ================== */

describe("draft pass: concept-level coverage", () => {
  const conditionReq = (n: number, name: string, code: string, over: Row = {}): Row => ({
    id: rid(n),
    requesting_consumer: "Safety Alerts Engine",
    requested_name: `Condition coverage for "${name}"`,
    justification: `Patients with ${name}`,
    priority: "normal",
    vocabulary: SNOMED,
    seed_codes: [{ code, display: name, vocabulary: SNOMED }],
    request_type: "create",
    status: "awaiting_steward",
    recommended_type: "intensional",
    requested_at: `2026-12-0${(n % 9) + 1}T00:00:00Z`,
    umls_candidates: null,
    known_vsac_candidates: null,
    vsac_discovery_result: null,
    vsac_expansion_preview: null,
    ...over,
  });
  /** A packet already authored (or on its way) as "descendants and self of <root>". */
  const authored = (n: number, title: string, root: string, over: Row = {}): Row => ({
    id: `auth-${n}`,
    slug: `authored-${n}`,
    title,
    status: "ready_to_author",
    source: "auto",
    request_id: rid(900 + n),
    code_system: SNOMED,
    vsac_oid: null,
    codes: [],
    consumer_ref: {
      dependency_ids: ["dep-1"],
      rule: { type: "descendant-or-self", code: root, display: title, expansion_total: 12 },
    },
    ...over,
  });
  const run = (db: FakeDb, f = mockFetch({ tx: TABLE }), over: Row = {}) =>
    runVsacPacketDraftPass(db as never, {
      fetchImpl: f.fn,
      sleep: async () => {},
      rateGapMs: 0,
      snomedFhirBase: TX,
      ...over,
    });

  it("conditionConceptCodes: only SNOMED seeds of a CONDITION request", () => {
    expect(conditionConceptCodes(conditionReq(1, "Chest pain", CHEST_PAIN))).toEqual([CHEST_PAIN]);
    // an allergen class's seeds are candidates to check, not the class
    expect(
      conditionConceptCodes(
        conditionReq(1, "Penicillin", CHEST_PAIN, {
          requested_name: 'Allergen-class coverage for "Penicillin"',
        }),
      ),
    ).toEqual([]);
    expect(conditionConceptCodes(conditionReq(1, "X", "E11.9", { vocabulary: "ICD-10" }))).toEqual(
      [],
    );
    expect(conditionConceptCodes(conditionReq(1, "X", "123"))).toEqual([]); // not an SCTID
    expect(
      conditionConceptCodes(
        conditionReq(1, "X", CHEST_PAIN, {
          vocabulary: null,
          seed_codes: [{ code: CHEST_PAIN, display: "X" }],
        }),
      ),
    ).toEqual([]); // no vocabulary anywhere: not assumed to be SNOMED
  });

  it("an identical root (the exact duplicate of the incident) becomes a REUSE: no packet, one idempotent audit row, no request", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Thoracic discomfort", CHEST_PAIN)],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    const f = mockFetch({ tx: TABLE });
    const out = await run(db, f);
    expect(out).toMatchObject({ candidates: 1, reused: 1, covered: 1, drafted: 0, errors: 0 });
    expect(packets(db)).toHaveLength(1); // only the authored one
    expect(decisions(db)).toEqual([
      expect.objectContaining({
        request_id: rid(1),
        decision: "reuse_existing",
        reason_code: "covered",
        rationale: `Concept ${CHEST_PAIN} is contained in Chest pain (${CHEST_PAIN})`,
        decided_by: "auto-terminologist",
      }),
    ]);
    expect(f.calls).toEqual([]); // the same root needs no terminology request
    // the request row itself is untouched
    expect(db.writes.filter((w) => w.table === "terminology_requests")).toEqual([]);
    // idempotent: the next cycle writes nothing
    const writes = db.writes.length;
    expect(await run(db, f)).toMatchObject({ reused: 1, drafted: 0 });
    expect(db.writes).toHaveLength(writes);
  });

  it("a descendant of an existing rule root (via $subsumes) is a REUSE with a readable reason", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Substernal discomfort", RETROSTERNAL)],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    const f = mockFetch({ tx: TABLE, subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } });
    const out = await run(db, f);
    expect(out).toMatchObject({ reused: 1, drafted: 0 });
    expect(decisions(db)[0].rationale).toBe(
      `Concept ${RETROSTERNAL} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(f.subsumesCalls()).toEqual([`${CHEST_PAIN}>${RETROSTERNAL}`]); // R subsumes C, in that order
    expect(packets(db)).toHaveLength(1);
  });

  it("a member of a CONDITION-kind extensional set (one-code Hyperlipidemia) is a REUSE (no request)", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Lipid disorder", SEPSIS)],
      vsac_authoring_packets: [
        authored(1, "Hyperlipidemia", SEPSIS, {
          consumer_ref: {},
          codes: [{ code: SEPSIS, display: "Hyperlipidemia", validated: true }],
          purpose: CONDITION_PURPOSE_FOR_DRAFT("Hyperlipidemia"),
        }),
      ],
    });
    const f = mockFetch({ tx: TABLE });
    const out = await run(db, f);
    expect(out).toMatchObject({ reused: 1, drafted: 0 });
    expect(decisions(db)[0].rationale).toBe(
      `Concept ${SEPSIS} is contained in Hyperlipidemia (listed in its codes)`,
    );
    expect(f.calls).toEqual([]);
  });

  it("an ED cohort that merely lists the stroke code never covers 'Ischemic stroke' (#112): a NEW draft, the cohort is a reuse candidate", async () => {
    const cohortRows = [
      authored(1, "High Acuity ED Presentations", "999999", {
        consumer_ref: {},
        codes: [{ code: SEPSIS }, { code: "1" }],
        purpose: { ...CONDITION_PURPOSE_FOR_DRAFT("ED"), data_element_scope: "Encounter reason" },
      }),
    ];
    const lib = {
      id: "v1",
      name: "Sepsis Indicators",
      status: "published",
      oid: "1.2.3",
      vocabulary: SNOMED,
      codes: [{ code: SEPSIS }],
    };
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Ischemic stroke", SEPSIS)],
      vsac_authoring_packets: cohortRows,
      custom_value_sets: [lib],
    });
    const f = mockFetch({ tx: TABLE });
    const out = await run(db, f);
    expect(out).toMatchObject({ reused: 0, drafted: 1, newNeeds: 1 });
    expect(decisions(db)).toEqual([]);
    const row = packets(db).find((p) => p.request_id === rid(1))!;
    expect(row.reuse_candidates.map((c: Row) => c.name)).toEqual(
      expect.arrayContaining(["High Acuity ED Presentations", "Sepsis Indicators"]),
    );
    expect(f.calls).toEqual([]);
  });

  it("a candidate BROADER than an existing set is NOT covered: drafted, with the set listed as a reuse candidate", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Chest pain", CHEST_PAIN)],
      terminology_request_evidence: [{ id: "e1", request_id: rid(1), mrn: "A1" }],
      vsac_authoring_packets: [authored(1, "Retrosternal discomfort", RETROSTERNAL)],
    });
    const f = mockFetch({
      tx: TABLE,
      subsumes: { [`${RETROSTERNAL}>${CHEST_PAIN}`]: "subsumed-by" },
    });
    const out = await run(db, f);
    expect(out).toMatchObject({ reused: 0, drafted: 1, newNeeds: 1 });
    expect(decisions(db)).toEqual([]);
    const row = packets(db).find((p) => p.request_id === rid(1))!;
    expect(row.reuse_candidates).toEqual([
      expect.objectContaining({
        name: "Retrosternal discomfort",
        source: "packet",
        fit: "check_in_vsac",
        note: expect.stringMatching(/broader than the existing set Retrosternal discomfort/),
      }),
    ]);
  });

  it.each(["withdrawn", "rejected"])(
    "a %s packet is ignored: the need is drafted",
    async (status) => {
      const db = makeFakeDb({
        terminology_requests: [conditionReq(1, "Thoracic discomfort", CHEST_PAIN)],
        vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN, { status })],
      });
      const f = mockFetch({ tx: TABLE });
      expect(await run(db, f)).toMatchObject({ reused: 0, drafted: 1 });
      expect(decisions(db)).toEqual([]);
    },
  );

  it("a draft or needs-decision packet is not coverage either", async () => {
    for (const status of ["draft", "needs_clinical_decision"]) {
      const db = makeFakeDb({
        terminology_requests: [conditionReq(1, "Thoracic discomfort", CHEST_PAIN)],
        vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN, { status })],
      });
      expect(await run(db)).toMatchObject({ reused: 0, drafted: 1 });
    }
  });

  it("an INCONCLUSIVE check (503, 429, calibration down) drafts nothing and writes nothing", async () => {
    for (const mode of ["503", "429", "down"] as const) {
      const db = makeFakeDb({
        terminology_requests: [conditionReq(1, "Substernal discomfort", RETROSTERNAL)],
        vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
      });
      const f =
        mode === "down"
          ? mockFetch({ tx: TABLE, down: true })
          : mockFetch({ tx: TABLE, subsumes: () => mode as SubsumesAnswer });
      const out = await run(db, f);
      expect(out).toMatchObject({ candidates: 1, drafted: 0, reused: 0, conceptInconclusive: 1 });
      expect(packets(db)).toHaveLength(1);
      expect(db.writes).toEqual([]);
    }
  });

  it("the next cycle retries, and drafts once the server answers", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Substernal discomfort", RETROSTERNAL)],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    await run(db, mockFetch({ tx: TABLE, subsumes: () => "503" }));
    expect(packets(db)).toHaveLength(1);
    expect(await run(db, mockFetch({ tx: TABLE }))).toMatchObject({ drafted: 1 });
    expect(packets(db)).toHaveLength(2);
  });

  it("is cached for the pass: two needs about one concept ask the server once", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        conditionReq(1, "Substernal discomfort", RETROSTERNAL),
        conditionReq(2, "Retrosternal discomfort", RETROSTERNAL),
      ],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    const f = mockFetch({ tx: TABLE, subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } });
    expect(await run(db, f)).toMatchObject({ reused: 2, drafted: 0 });
    expect(f.subsumesCalls()).toEqual([`${CHEST_PAIN}>${RETROSTERNAL}`]);
    expect(decisions(db)).toHaveLength(2);
  });

  it("asks about at most 60 entries per need", async () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      authored(i, `Set ${i}`, String(7000000 + i), { request_id: rid(500 + i) }),
    );
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Substernal discomfort", RETROSTERNAL)],
      vsac_authoring_packets: many,
    });
    const f = mockFetch({ tx: TABLE });
    expect(await run(db, f)).toMatchObject({ drafted: 1 });
    expect(f.subsumesCalls()).toHaveLength(60);
  });

  it("a covered need frees its slot: with one slot left, the next need is drafted", async () => {
    const open = Array.from({ length: 9 }, (_, i) => ({
      id: `o${i}`,
      slug: `open-${i}`,
      title: `Open ${i}`,
      status: "draft",
      source: "auto",
    }));
    const db = makeFakeDb({
      terminology_requests: [
        conditionReq(1, "Thoracic discomfort", CHEST_PAIN, { priority: "urgent" }),
        conditionReq(2, "Sepsis", SEPSIS),
      ],
      vsac_authoring_packets: [...open, authored(1, "Chest pain", CHEST_PAIN)],
    });
    const out = await run(db);
    expect(out).toMatchObject({ reused: 1, drafted: 1 });
    expect(packets(db).find((p) => p.request_id === rid(2))).toBeDefined();
    expect(packets(db).find((p) => p.request_id === rid(1))).toBeUndefined();
  });

  it("needs that are not conditions, and conditions in another vocabulary, are not checked", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        conditionReq(1, "Penicillin", CHEST_PAIN, {
          requested_name: 'Allergen-class coverage for "Penicillin"',
          seed_codes: [{ code: CHEST_PAIN, display: "Penicillin", vocabulary: SNOMED }],
        }),
        conditionReq(2, "Type 2 diabetes", "E11.9", {
          vocabulary: "ICD-10",
          seed_codes: [{ code: "E11.9", display: "Type 2 diabetes", vocabulary: "ICD-10" }],
        }),
      ],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    const f = mockFetch({ tx: TABLE });
    const out = await run(db, f);
    expect(out.reused).toBe(0);
    expect(f.calls).toEqual([]);
  });

  it("runAutoTerminologistCycle passes the draft options through (edge function wiring)", async () => {
    const db = makeFakeDb({
      terminology_requests: [conditionReq(1, "Substernal discomfort", RETROSTERNAL)],
      vsac_authoring_packets: [authored(1, "Chest pain", CHEST_PAIN)],
    });
    db.functions.invoke.mockResolvedValue({ data: { result: { results: [] } }, error: null });
    const f = mockFetch({ tx: TABLE, subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } });
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      draftPackets: { fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0, snomedFhirBase: TX },
    });
    expect(out.packets).toMatchObject({ reused: 1, drafted: 0 });
    expect(
      logs(db, "cycle_summary").at(-1)?.message ?? logs(db, "heartbeat").at(-1)?.message,
    ).toMatch(/1 reused/);
  });
});

/* ================== promotion: eligibility and coverage ================== */

const CONDITION_PURPOSE = (title: string, code: string) => ({
  clinical_focus: `SNOMED CT diagnosis concepts for ${title}, used in SPEHR for clinical decision support, diagnosis coding and population reporting. Defined as the concept ${title} and all of its descendants.`,
  data_element_scope: "Diagnosis, Active",
  inclusion_criteria: `Includes SNOMED CT concept ${code} (${title}) and all of its hierarchical descendant concepts.`,
  exclusion_criteria: "Excludes inactive and retired concepts.",
});
const ALLERGEN_PURPOSE = (title: string, code: string) => ({
  clinical_focus: `Medications and substances in the ${title} class (SNOMED CT), used in SPEHR to detect drug-allergy conflicts in clinical decision support.`,
  data_element_scope: "Allergy, Active",
  inclusion_criteria: `Includes SNOMED CT concept ${code} (${title}) and all of its hierarchical descendant concepts.`,
  exclusion_criteria: "Excludes inactive and retired concepts.",
});
const seedRow = (code: string, display: string): Row => ({
  code,
  display,
  note: "Seed code from the chart (request r1). Not validated: check in VSAC.",
});

let packetSeq = 0;
/** A condition draft defined as "descendants and self of <code>". */
function ruleDraft(code: string, title: string, over: Row = {}): Row {
  packetSeq += 1;
  return {
    id: `d${packetSeq}`,
    slug: `draft-${packetSeq}`,
    source: "auto",
    status: "draft",
    request_id: rid(100 + packetSeq),
    title,
    patient_impact: 57,
    consumer_ref: { dependency_names: [], dependency_ids: ["dep-1"], files: [] },
    purpose: CONDITION_PURPOSE(title, code),
    code_system: SNOMED,
    code_system_version: null,
    definition_type: "intensional",
    grouping_oids: [],
    codes: [],
    excluded_codes: [],
    unverified_codes: [seedRow(code, title)],
    reuse_candidates: [],
    clinical_questions: [],
    verification_status: "pending",
    verification: {},
    verified_at: null,
    version: 1,
    updated_at: "2026-12-05T00:00:00.000000+00:00",
    ...over,
  };
}
/** A condition draft with a list of codes. */
function listDraft(title: string, codes: Array<[string, string]>, over: Row = {}): Row {
  packetSeq += 1;
  return ruleDraft(codes[0][0], title, {
    definition_type: "extensional",
    purpose: {
      ...CONDITION_PURPOSE(title, codes[0][0]),
      inclusion_criteria: `Includes SNOMED CT concepts ${codes.map(([c, d]) => `${c} (${d})`).join("; ")}.`,
    },
    unverified_codes: codes.map(([c, d]) => seedRow(c, d)),
    ...over,
  });
}
const existing = (title: string, root: string | null, over: Row = {}): Row => ({
  id: `ex-${title}`,
  slug: `ex-${title}`,
  title,
  status: "ready_to_author",
  source: "auto",
  request_id: rid(700 + title.length),
  code_system: SNOMED,
  vsac_oid: null,
  codes: [],
  consumer_ref: root
    ? {
        dependency_ids: ["dep-1"],
        rule: { type: "descendant-or-self", code: root, display: title, expansion_total: 12 },
      }
    : { dependency_ids: ["dep-1"] },
  ...over,
});

function makeDb(rows: Row[], extra: Record<string, Row[]> = {}) {
  const db = makeFakeDb({
    vsac_authoring_packets: rows,
    value_set_dependencies: [],
    custom_value_sets: [],
    ...extra,
  });
  db.hooks.cloneReads = true;
  const rpc = installPacketRpc(db);
  return { db, rpc };
}
const clockAt = (t = T0) => ({ t });
const promote = (
  db: FakeDb,
  f: ReturnType<typeof mockFetch>,
  clock: { t: number },
  over: Row = {},
) =>
  runPacketPromotionPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
    snomedFhirBase: TX,
    ...over,
  });
const verify = (db: FakeDb, f: ReturnType<typeof mockFetch>, clock: { t: number }) =>
  runPacketVerificationPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
    snomedFhirBase: TX,
  });
const fetchFor = (over: NonNullable<Parameters<typeof mockFetch>[0]> = {}) =>
  mockFetch({
    tx: TABLE,
    expand: { [CHEST_PAIN]: 40, [RETROSTERNAL]: 12, [SEPSIS]: 80, [PRESSURE]: 9 },
    ...over,
  });
const reasonOf = (row: Row) => row.consumer_ref.promotion.reason as string;

describe("promotion: eligibility of a SNOMED condition need", () => {
  it.each([
    ["finding", "finding"],
    ["disorder", "disorder"],
    ["disease", "disease"],
  ])("a (%s) root is promoted", async (_l, tag) => {
    const { db } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain")]);
    const out = await promote(db, fetchFor({ tags: { [CHEST_PAIN]: tag } }), clockAt());
    expect(out).toMatchObject({ promoted: 1, blocked: 0 });
    expect(packets(db)[0].consumer_ref.rule).toMatchObject({
      code: CHEST_PAIN,
      expansion_total: 40,
    });
  });

  it.each(["physical force", "event", "procedure", "substance", "morphologic abnormality"])(
    "a (%s) root is BLOCKED: concept type is not a condition; nothing but the blocked note is written",
    async (tag) => {
      const { db, rpc } = makeDb([ruleDraft(PRESSURE, "Pressure")]);
      const out = await promote(db, fetchFor({ tags: { [PRESSURE]: tag } }), clockAt());
      expect(out).toMatchObject({ promoted: 0, blocked: 1 });
      const p = packets(db)[0];
      expect(reasonOf(p)).toBe(`concept type '${tag}' is not a condition`);
      expect(p.consumer_ref.rule).toBeUndefined();
      expect(p.codes).toEqual([]);
      expect(rpc.calls).toHaveLength(1);
      expect(Object.keys(rpc.calls[0].args.p_patch)).toEqual(["consumer_ref"]);
      expect(logs(db, "packet_promotion_blocked")).toHaveLength(1);
    },
  );

  it("the FSN is read from the designation, not from the preferred term (a synonym ends in parentheses too)", async () => {
    const f = fetchFor({ tags: { [PRESSURE]: "physical force" } });
    const { db } = makeDb([ruleDraft(PRESSURE, "Pressure")]);
    await promote(db, f, clockAt());
    expect(f.designationCalls()).toHaveLength(1);
    expect(new URL(f.designationCalls()[0]).searchParams.get("code")).toBe(PRESSURE);
  });

  it("a concept with no tagged fully specified name is not confirmed as a condition", async () => {
    const { db } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain")]);
    await promote(db, fetchFor({ tags: { [CHEST_PAIN]: null } }), clockAt());
    expect(reasonOf(packets(db)[0])).toBe("concept type 'unknown' is not a condition");
  });

  it("a failed designation lookup is INCONCLUSIVE: nothing is written", async () => {
    const { db, rpc } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain")]);
    const f = mockFetch({
      tx: TABLE,
      expand: { [CHEST_PAIN]: 40 },
      onFetch: (u) => {
        if (u.endsWith("property=designation")) throw new Error("socket hang up");
      },
    });
    const out = await promote(db, f, clockAt());
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
    expect(packets(db)[0].consumer_ref.promotion).toBeUndefined();
  });

  it.each([
    [4, false],
    [5, true],
    [1, false],
    [2105, true],
  ])("a rule that expands to %i concept(s): promoted = %s", async (total, ok) => {
    const { db } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain")]);
    const out = await promote(db, fetchFor({ expand: { [CHEST_PAIN]: total } }), clockAt());
    expect(out).toMatchObject(ok ? { promoted: 1, blocked: 0 } : { promoted: 0, blocked: 1 });
    if (!ok)
      expect(reasonOf(packets(db)[0])).toBe(
        `too small to be a value set: ${total} concept(s); a person should decide whether it belongs in a larger set`,
      );
  });

  it.each([
    [1, false],
    [2, false],
    [3, true],
  ])("an extensional condition set with %i confirmed code(s): promoted = %s", async (n, ok) => {
    const codes: Array<[string, string]> = [
      [CHEST_PAIN, "Chest pain"],
      [RETROSTERNAL, "Retrosternal pain"],
      [CRUSHING, "Crushing chest pain"],
    ].slice(0, n) as Array<[string, string]>;
    const { db } = makeDb([listDraft("Chest pain", codes)]);
    const out = await promote(db, fetchFor(), clockAt());
    expect(out).toMatchObject(ok ? { promoted: 1, blocked: 0 } : { promoted: 0, blocked: 1 });
    if (!ok)
      expect(reasonOf(packets(db)[0])).toBe(
        "single-concept set; a descendant rule would be better; needs a person",
      );
  });

  it("an extensional set is judged on its CONFIRMED codes, not its seeds (inactive seeds do not count)", async () => {
    const { db } = makeDb([
      listDraft("Chest pain", [
        [CHEST_PAIN, "Chest pain"],
        [RETROSTERNAL, "Retrosternal pain"],
        ["6096002", "Chest pain retired"],
      ]),
    ]);
    const f = fetchFor({
      tx: { ...TABLE, "6096002": { display: "Chest pain retired", inactive: true } },
    });
    const out = await promote(db, f, clockAt());
    expect(out.blocked).toBe(1);
    expect(reasonOf(packets(db)[0])).toMatch(/single-concept set/);
  });

  it("every code of an extensional condition set must be a condition", async () => {
    const { db } = makeDb([
      listDraft("Chest pain", [
        [CHEST_PAIN, "Chest pain"],
        [RETROSTERNAL, "Retrosternal pain"],
        [CRUSHING, "Crushing chest pain"],
      ]),
    ]);
    const out = await promote(db, fetchFor({ tags: { [CRUSHING]: "procedure" } }), clockAt());
    expect(out.blocked).toBe(1);
    expect(reasonOf(packets(db)[0])).toBe(
      `concept type 'procedure' is not a condition (${CRUSHING} Crushing chest pain)`,
    );
  });

  it("NON-condition packets are not judged: an allergen-class rule of 3 concepts, tagged (substance), is promoted with no designation lookup", async () => {
    const draft = ruleDraft(PRESSURE, "Pressure", {
      purpose: ALLERGEN_PURPOSE("Pressure", PRESSURE),
    });
    const { db } = makeDb([draft]);
    const f = fetchFor({ tags: { [PRESSURE]: "substance" }, expand: { [PRESSURE]: 3 } });
    const out = await promote(db, f, clockAt());
    expect(out).toMatchObject({ promoted: 1, blocked: 0 });
    expect(f.designationCalls()).toEqual([]);
    expect(packets(db)[0].consumer_ref.rule.expansion_total).toBe(3);
  });

  it("NON-condition extensional SNOMED packets with one code are not judged either", async () => {
    const draft = listDraft("Pressure", [[PRESSURE, "Pressure"]], {
      purpose: { ...ALLERGEN_PURPOSE("Pressure", PRESSURE), inclusion_criteria: "Includes it." },
    });
    const { db } = makeDb([draft]);
    const out = await promote(db, fetchFor({ tags: { [PRESSURE]: "substance" } }), clockAt());
    expect(out).toMatchObject({ promoted: 1, blocked: 0 });
  });
});

describe("promotion: concept-level coverage", () => {
  it("the SAME root as a set that is ready to author: BLOCKED with the readable reason; never advances", async () => {
    const { db, rpc } = makeDb([
      ruleDraft(CHEST_PAIN, "Chest pain syndrome"),
      existing("Chest pain", CHEST_PAIN),
    ]);
    const out = await promote(db, fetchFor(), clockAt());
    expect(out).toMatchObject({ promoted: 0, blocked: 1 });
    const draft = packets(db).find((p) => p.status === "draft")!;
    expect(reasonOf(draft)).toBe(
      `Concept ${CHEST_PAIN} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(draft.consumer_ref.rule).toBeUndefined();
    expect(rpc.calls.filter((c) => c.fn === "packet_transition")).toEqual([]);
    expect(logs(db, "packet_promotion_blocked")).toHaveLength(1);
    // quiet on the next cycle
    const again = await promote(db, fetchFor(), clockAt(T0 + 5 * MIN));
    expect(again).toMatchObject({ attempted: 0, blocked: 0, advanced: 0 });
  });

  it("a DESCENDANT of an authored rule root (via $subsumes) is BLOCKED", async () => {
    const { db } = makeDb([
      ruleDraft(RETROSTERNAL, "Retrosternal pain"),
      existing("Chest pain", CHEST_PAIN),
    ]);
    const f = fetchFor({ subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } });
    const out = await promote(db, f, clockAt());
    expect(out).toMatchObject({ promoted: 0, blocked: 1 });
    const draft = packets(db).find((p) => p.status === "draft")!;
    expect(reasonOf(draft)).toBe(
      `Concept ${RETROSTERNAL} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(f.subsumesCalls()).toEqual([`${CHEST_PAIN}>${RETROSTERNAL}`]);
  });

  it("a MEMBER of a CONDITION-kind set is BLOCKED; a cohort that merely lists the code never blocks", async () => {
    const cond = existing("Hyperlipidemia", null, {
      codes: [{ code: SEPSIS, display: "x", validated: true }],
      purpose: CONDITION_PURPOSE_FOR_DRAFT("Hyperlipidemia"),
    });
    const a = makeDb([ruleDraft(SEPSIS, "Sepsis"), cond]);
    expect((await promote(a.db, fetchFor(), clockAt())).blocked).toBe(1);
    expect(reasonOf(packets(a.db).find((p) => p.status === "draft")!)).toBe(
      `Concept ${SEPSIS} is contained in Hyperlipidemia (listed in its codes)`,
    );
    const cohort = existing("High Acuity ED Presentations", null, {
      codes: [{ code: SEPSIS }],
      purpose: { ...CONDITION_PURPOSE_FOR_DRAFT("ED"), data_element_scope: "Encounter reason" },
    });
    const lib = {
      id: "v1",
      name: "Infection indicators",
      status: "published",
      oid: "1.2.3",
      vocabulary: SNOMED,
      codes: [{ code: SEPSIS }],
    };
    const b = makeDb([ruleDraft(SEPSIS, "Sepsis"), cohort], { custom_value_sets: [lib] });
    expect(await promote(b.db, fetchFor(), clockAt())).toMatchObject({ promoted: 1, blocked: 0 });
  });

  it("a candidate BROADER than an authored set is promoted, and the overlap is in its note", async () => {
    const { db } = makeDb([
      ruleDraft(CHEST_PAIN, "Chest pain"),
      existing("Retrosternal pain", RETROSTERNAL),
    ]);
    const f = fetchFor({ subsumes: { [`${RETROSTERNAL}>${CHEST_PAIN}`]: "subsumed-by" } });
    const out = await promote(db, f, clockAt());
    expect(out).toMatchObject({ promoted: 1, blocked: 0 });
    const draft = packets(db).find((p) => p.status === "draft")!;
    expect(draft.consumer_ref.promotion.notes).toMatch(
      /broader than the existing set Retrosternal pain/,
    );
  });

  it.each(["withdrawn", "rejected"])(
    "a %s packet with the same root is ignored",
    async (status) => {
      const { db } = makeDb([
        ruleDraft(CHEST_PAIN, "Chest pain syndrome"),
        existing("Chest pain", CHEST_PAIN, { status }),
      ]);
      expect(await promote(db, fetchFor(), clockAt())).toMatchObject({ promoted: 1, blocked: 0 });
    },
  );

  it("a packet drafted from the SAME request is the request's own and never covers it", async () => {
    const draft = ruleDraft(CHEST_PAIN, "Chest pain syndrome", { request_id: rid(42) });
    const { db } = makeDb([draft, existing("Chest pain", CHEST_PAIN, { request_id: rid(42) })]);
    expect(await promote(db, fetchFor(), clockAt())).toMatchObject({ promoted: 1, blocked: 0 });
  });

  it("an INCONCLUSIVE hierarchy lookup writes nothing and retries next cycle", async () => {
    const { db, rpc } = makeDb([
      ruleDraft(RETROSTERNAL, "Retrosternal pain"),
      existing("Chest pain", CHEST_PAIN),
    ]);
    const out = await promote(db, fetchFor({ subsumes: () => "503" }), clockAt());
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
    expect(logs(db)).toEqual([]);
    // the next cycle, with the server back, promotes
    const next = await promote(db, fetchFor(), clockAt(T0 + MIN));
    expect(next).toMatchObject({ promoted: 1 });
  });

  it("an extensional condition set wholly inside an authored set is BLOCKED; one code outside it is not", async () => {
    const codes: Array<[string, string]> = [
      [CHEST_PAIN, "Chest pain"],
      [RETROSTERNAL, "Retrosternal pain"],
      [CRUSHING, "Crushing chest pain"],
    ];
    const root = "999999";
    const inside = fetchFor({
      subsumes: (a, b) =>
        a === root && codes.some(([c]) => c === b) ? "subsumes" : "not-subsumed",
    });
    const a = makeDb([listDraft("Chest pain", codes), existing("Pain", root)]);
    expect((await promote(a.db, inside, clockAt())).blocked).toBe(1);
    const partly = fetchFor({
      subsumes: (x, b) => (x === root && b !== CRUSHING ? "subsumes" : "not-subsumed"),
    });
    const b = makeDb([listDraft("Chest pain", codes), existing("Pain", root)]);
    expect((await promote(b.db, partly, clockAt())).promoted).toBe(1);
  });
});

/* ================== advance: a sibling authored by now, the backlog ================== */

/** Promote then verify every draft, leaving them ready to advance. */
async function readyToAdvance(db: FakeDb, f: ReturnType<typeof mockFetch>, clock: { t: number }) {
  await promote(db, f, clock);
  clock.t += MIN;
  await verify(db, f, clock);
  clock.t += MIN;
}
const topicDrafts = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ruleDraft(topicCode(i + 1), `Topic ${i + 1}`));
const topicFetch = (over: NonNullable<Parameters<typeof mockFetch>[0]> = {}) =>
  mockFetch({
    tx: TABLE,
    expand: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [topicCode(i + 1), 20 + i])),
    ...over,
  });
const awaitingRows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `w${i}`,
    slug: `waiting-${i}`,
    title: `Waiting ${i}`,
    status: PACKET_BACKLOG_STATUSES[i % PACKET_BACKLOG_STATUSES.length],
    source: i % 2 ? "manual" : "auto",
    code_system: SNOMED,
    codes: [],
    consumer_ref: {},
  }));

describe("advance: two drafts of one concept in the same cycle (the incident's exact duplicate)", () => {
  it("the first advances, the second is BLOCKED as covered by it", async () => {
    const a = ruleDraft(CHEST_PAIN, "Chest pain");
    const b = ruleDraft(CHEST_PAIN, "Chest pain syndrome");
    const { db, rpc } = makeDb([a, b]);
    const f = fetchFor();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    expect(packets(db).map((p) => p.verification_status)).toEqual(["passed", "passed"]);
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 1, blocked: 1, errors: 0 });
    expect(packets(db).find((p) => p.id === a.id)!.status).toBe("ready_to_author");
    const second = packets(db).find((p) => p.id === b.id)!;
    expect(second.status).toBe("draft");
    expect(reasonOf(second)).toBe(
      `Concept ${CHEST_PAIN} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(rpc.calls.filter((c) => c.fn === "packet_transition")).toHaveLength(1);
    // and it stays out: nothing advances on the next cycle
    clock.t += MIN;
    expect(await promote(db, f, clock)).toMatchObject({ advanced: 0 });
  });

  it("a descendant draft that becomes ready after its ancestor advanced is blocked too", async () => {
    const a = ruleDraft(CHEST_PAIN, "Chest pain");
    const b = ruleDraft(RETROSTERNAL, "Retrosternal pain");
    const { db } = makeDb([a, b]);
    const f = fetchFor({ subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } });
    const clock = clockAt();
    // nothing is authored yet, so both promote; then both pass verification
    await readyToAdvance(db, f, clock);
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 1, blocked: 1 });
    expect(packets(db).find((p) => p.id === a.id)!.status).toBe("ready_to_author");
    expect(reasonOf(packets(db).find((p) => p.id === b.id)!)).toMatch(
      /Concept 161971000 is contained in Chest pain/,
    );
  });

  it("an inconclusive check at advance time advances nothing and writes nothing", async () => {
    const { db, rpc } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain"), existing("Pain", "999999")]);
    const clock = clockAt();
    const f = fetchFor();
    await readyToAdvance(db, f, clock);
    const before = rpc.calls.length;
    const out = await promote(db, fetchFor({ subsumes: () => "503" }), clock);
    expect(out).toMatchObject({ advanced: 0, blocked: 0, inconclusive: 1 });
    expect(rpc.calls).toHaveLength(before);
    expect(packets(db).find((p) => p.status === "draft")).toBeDefined();
  });

  it("a promoted packet from before the guardrails (rule of 3 concepts) is blocked at advance", async () => {
    const { db } = makeDb([ruleDraft(CHEST_PAIN, "Chest pain")]);
    const f = fetchFor();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    // age it: a rule recorded when 1..4 concepts were still allowed
    const row = packets(db)[0];
    row.consumer_ref.rule.expansion_total = 3;
    row.consumer_ref.promotion.content_hash = promotionContentHash(row);
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 0, blocked: 1 });
    expect(reasonOf(packets(db)[0])).toMatch(/too small to be a value set: 3 concept/);
  });
});

describe("advance: publish backlog limit (backpressure)", () => {
  it("exports the limits", () => {
    expect(PACKET_BACKLOG_CAP).toBe(10);
    expect(PACKET_ADVANCE_PER_CYCLE).toBe(5);
    expect(PACKET_BACKLOG_STATUSES).toEqual([
      "ready_to_author",
      "authoring_in_vsac",
      "submitted_for_steward",
    ]);
  });

  it("10 sets waiting for the steward: NOTHING advances this cycle", async () => {
    const { db, rpc } = makeDb([...topicDrafts(3), ...awaitingRows(10)]);
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 0, backlogPaused: true, awaitingSteward: 10, errors: 0 });
    expect(rpc.calls.filter((c) => c.fn === "packet_transition")).toEqual([]);
    expect(packets(db).filter((p) => p.status === "draft")).toHaveLength(3);
  });

  it("every status of the backlog counts, and others do not", async () => {
    const others = [
      "draft",
      "needs_clinical_decision",
      "published",
      "imported",
      "bound",
      "withdrawn",
      "rejected",
    ].map((status, i) => ({
      id: `o${i}`,
      slug: `o${i}`,
      title: `Other ${i}`,
      status,
      source: "auto",
      consumer_ref: {},
      codes: [],
    }));
    const { db } = makeDb([...topicDrafts(1), ...awaitingRows(3), ...others]);
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    // the 'draft' row among the others is not a ready packet (it was never promoted)
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ awaitingSteward: 3, backlogPaused: false, advanced: 1 });
  });

  it("9 waiting: advances, but never more than 5 in one cycle", async () => {
    const { db } = makeDb([...topicDrafts(8), ...awaitingRows(9)]);
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 5, backlogPaused: false, awaitingSteward: 9 });
    expect(
      packets(db).filter(
        (p) => p.source === "auto" && p.id.startsWith("d") && p.status === "ready_to_author",
      ),
    ).toHaveLength(5);
    expect(logs(db, "packet_advanced")).toHaveLength(5);
    expect(logs(db, "packet_backlog_paused")).toEqual([]);
    // next cycle: 14 are waiting, so the pause engages and the other 3 stay put
    clock.t += MIN;
    const next = await promote(db, f, clock);
    expect(next).toMatchObject({ advanced: 0, backlogPaused: true, awaitingSteward: 14 });
  });

  it("no backlog: 8 verified packets advance 5, then the other 3 on the next cycle", async () => {
    const { db } = makeDb(topicDrafts(8));
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    expect((await promote(db, f, clock)).advanced).toBe(5);
    clock.t += MIN;
    expect((await promote(db, f, clock)).advanced).toBe(3);
  });

  it("logs the pause ONCE (no per-cycle spam), then one line when it resumes", async () => {
    const { db } = makeDb([...topicDrafts(2), ...awaitingRows(10)]);
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    for (let i = 0; i < 4; i++) {
      await promote(db, f, clock);
      clock.t += MIN;
    }
    const paused = logs(db, "packet_backlog_paused");
    expect(paused).toHaveLength(1);
    expect(paused[0].message).toMatch(/paused: 10 sets are waiting for the steward to publish/);
    expect(logs(db, "packet_backlog_resumed")).toEqual([]);

    // the steward publishes some: below the cap, the pause ends and that is logged once
    for (const w of packets(db)
      .filter((p) => p.id.startsWith("w"))
      .slice(0, 4))
      w.status = "published";
    paused[0].run_at = "2026-12-04T00:00:00.000Z"; // the pause line is older than the resume line
    for (let i = 0; i < 3; i++) {
      await promote(db, f, clock);
      clock.t += MIN;
    }
    const resumed = logs(db, "packet_backlog_resumed");
    expect(resumed).toHaveLength(1);
    expect(resumed[0].message).toMatch(/resumed: 6 sets are waiting for the steward/);
    expect(logs(db, "packet_backlog_paused")).toHaveLength(1);
  });

  it("a quiet backlog that never paused logs nothing", async () => {
    const { db } = makeDb([...topicDrafts(2), ...awaitingRows(3)]);
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    await promote(db, f, clock);
    expect(logs(db, "packet_backlog_paused")).toEqual([]);
    expect(logs(db, "packet_backlog_resumed")).toEqual([]);
  });

  it("with nothing ready to advance the backlog is not counted and nothing is flagged", async () => {
    const { db } = makeDb(awaitingRows(12));
    const out = await promote(db, topicFetch(), clockAt());
    expect(out).toMatchObject({ backlogPaused: false, awaitingSteward: 0 });
    expect(logs(db)).toEqual([]);
  });

  it("when the queue cannot be counted nothing advances (fail closed)", async () => {
    const { db } = makeDb(topicDrafts(2));
    const f = topicFetch();
    const clock = clockAt();
    await readyToAdvance(db, f, clock);
    const failing = {
      ...db,
      from: (t: string) => {
        const q = db.from(t) as unknown as Record<string, unknown>;
        if (t !== "vsac_authoring_packets") return q;
        const origIn = (q.in as (c: string, v: unknown[]) => unknown).bind(q);
        q.in = (c: string, v: unknown[]) => {
          if (Array.isArray(v) && v.includes("authoring_in_vsac"))
            return {
              then: (res: (x: unknown) => unknown) =>
                res({ data: null, error: { message: "boom" } }),
            };
          return origIn(c, v);
        };
        return q;
      },
    };
    const out = await runPacketPromotionPass(failing as never, {
      fetchImpl: f.fn,
      sleep: async () => {},
      rateGapMs: 0,
      now: () => clock.t,
      snomedFhirBase: TX,
    });
    expect(out).toMatchObject({ advanced: 0, errors: 1, backlogPaused: false });
  });

  it("the cycle log line names the pause only when it is on", async () => {
    const { db } = makeDb([...topicDrafts(2), ...awaitingRows(10)]);
    const f = topicFetch();
    const opts = { fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0, snomedFhirBase: TX };
    const clock = clockAt(Date.now());
    const cycle = () =>
      runAutoTerminologistCycle(db as never, "holder", {
        promotePackets: opts,
        verifyPackets: opts,
      });
    const first = await cycle(); // promotes and verifies in one cycle
    expect(first.packetPromotion).toMatchObject({ backlogPaused: false });
    const paused = await cycle();
    expect(paused.packetPromotion).toMatchObject({ backlogPaused: true, advanced: 0 });
    const line = logs(db)
      .filter((l) => l.action === "cycle_summary" || l.action === "heartbeat")
      .at(-1)!;
    expect(line.message).toMatch(/paused: 10 sets are waiting for the steward to publish/);
    // the steward catches up: the phrase disappears
    for (const w of packets(db).filter((p) => p.id.startsWith("w"))) w.status = "published";
    const open = await cycle();
    expect(open.packetPromotion).toMatchObject({ backlogPaused: false, advanced: 2 });
    const last = logs(db)
      .filter((l) => l.action === "cycle_summary")
      .at(-1)!;
    expect(last.message).not.toMatch(/paused:/);
    expect(clock.t).toBeGreaterThan(0);
  });
});
