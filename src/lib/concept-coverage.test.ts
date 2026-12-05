/**
 * Concept-level guardrails (supabase/functions/_shared/concept-coverage.ts): is a SNOMED concept already inside
 * an existing value set, and is it the kind of concept a condition value set is made of? Pure logic against a
 * fake hierarchy client, then the FHIR-backed client against a mocked terminology server. No network.
 */
import { describe, expect, it } from "vitest";
import {
  CONDITION_CONCEPT_TAGS,
  COVERAGE_BREAKER,
  COVERAGE_CONCURRENCY,
  MAX_COVERAGE_CHECKS_PER_NEED,
  MAX_EXTENSIONAL_CODES_CHECKED,
  MIN_EXTENSIONAL_CODES,
  MIN_RULE_EXPANSION,
  checkCodesCovered,
  checkConceptCovered,
  createConceptFhirClient,
  evaluateConditionTag,
  evaluateExtensionalSize,
  evaluateRuleExpansion,
  parseFsnTag,
  parseSubsumesOutcome,
  type ConceptEntry,
  type ConceptFhirClient,
  type FhirResult,
  type SubsumesOutcome,
} from "../../supabase/functions/_shared/concept-coverage";
import {
  createSnomedResolver,
  makeHttpEnv,
  type SnomedResolver,
} from "../../supabase/functions/_shared/vsac-packet-verification";
import { TX, VERSION_URI, designationBody, mockFetch } from "./test-support/terminology-mock";

// Real SNOMED CT ids, used only as opaque identifiers here.
const CHEST_PAIN = "29857009";
const RETROSTERNAL = "161971000";
const FEVER = "386661006";
const BODY_TEMP_HIGH = "703421000"; // not a real claim about the hierarchy: the fake client decides
const SEPSIS = "91302008";

const env = () => makeHttpEnv({ fetchImpl: mockFetch().fn, sleep: async () => {}, rateGapMs: 0 });

function entry(over: Partial<ConceptEntry> & { name: string }): ConceptEntry {
  return {
    source: "packet",
    vocabulary: "SNOMED CT",
    status: "ready_to_author",
    oid: null,
    codes: [],
    ...over,
  };
}

type Answer = SubsumesOutcome | "fail";
/** A hierarchy client answering from a table keyed "ancestorCandidate>code"; records calls and concurrency. */
function fakeClient(answers: Record<string, Answer> = {}, fallback: Answer = "not-subsumed") {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const client: ConceptFhirClient = {
    async subsumes(a, b) {
      calls.push(`${a}>${b}`);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1)); // let the workers overlap
      inFlight -= 1;
      const ans = answers[`${a}>${b}`] ?? fallback;
      return ans === "fail"
        ? { ok: false, error: "SNOMED subsumes: HTTP 503" }
        : { ok: true, value: ans };
    },
    async semanticTag() {
      return { ok: true, value: { tag: "finding", fsn: "x (finding)" } };
    },
  };
  return { client, calls, max: () => maxInFlight };
}

const check = (
  code: string,
  entries: ConceptEntry[],
  fake = fakeClient(),
  over: Record<string, unknown> = {},
) => checkConceptCovered(code, { client: fake.client, env: env(), entries, ...over });

describe("thresholds are exported constants", () => {
  it("MIN_RULE_EXPANSION = 5, MIN_EXTENSIONAL_CODES = 3, 60 checks, 6 in flight", () => {
    expect(MIN_RULE_EXPANSION).toBe(5);
    expect(MIN_EXTENSIONAL_CODES).toBe(3);
    expect(MAX_COVERAGE_CHECKS_PER_NEED).toBe(60);
    expect(COVERAGE_CONCURRENCY).toBe(6);
    expect(CONDITION_CONCEPT_TAGS).toEqual(["disorder", "finding", "disease"]);
  });
});

describe("checkConceptCovered: the three ways a concept is covered", () => {
  it("the same root (an exact duplicate) is covered with no request", async () => {
    const fake = fakeClient();
    const e = entry({ name: "Chest pain", ruleRoot: CHEST_PAIN });
    const v = await check(CHEST_PAIN, [e], fake);
    expect(v).toMatchObject({ kind: "covered", via: "same-root", root: CHEST_PAIN, entry: e });
    expect(v.kind === "covered" && v.reason).toBe(
      `Concept ${CHEST_PAIN} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(fake.calls).toEqual([]);
  });

  it("a member of a CONDITION-kind extensional set is covered with no request (even a one-code set)", async () => {
    const fake = fakeClient();
    const e = entry({
      name: "Hyperlipidemia",
      purposeKind: "condition",
      codes: [{ code: SEPSIS }],
    });
    const v = await check(SEPSIS, [e], fake);
    expect(v).toMatchObject({ kind: "covered", via: "member", root: null });
    expect(v.kind === "covered" && v.reason).toBe(
      `Concept ${SEPSIS} is contained in Hyperlipidemia (listed in its codes)`,
    );
    expect(fake.calls).toEqual([]);
  });

  it.each([
    ["an ED-presentations cohort", { purposeKind: "other" }],
    ["a drug or allergy set", { purposeKind: "allergen" }],
    ["a library row with no purpose kind", { purposeKind: null, source: "library" as const }],
    ["an entry that never said", {}],
  ])("%s that merely LISTS the code never covers it (#112)", async (_label, over) => {
    const fake = fakeClient();
    const cohort = entry({
      name: "High Acuity ED Presentations",
      codes: [{ code: "1" }, { code: SEPSIS }],
      ...over,
    });
    expect(await check(SEPSIS, [cohort], fake)).toEqual({ kind: "clear", overlaps: [] });
    expect(fake.calls).toEqual([]);
  });

  it("a cohort with a rule root still covers by the root, and a condition set by membership next to a cohort", async () => {
    const cohort = entry({ name: "ED", purposeKind: "other", codes: [{ code: SEPSIS }] });
    const cond = entry({ name: "Sepsis", purposeKind: "condition", codes: [{ code: SEPSIS }] });
    expect(await check(SEPSIS, [cohort, cond])).toMatchObject({ kind: "covered", entry: cond });
    const rooted = entry({ name: "ED", purposeKind: "other", ruleRoot: SEPSIS });
    expect(await check(SEPSIS, [rooted])).toMatchObject({ kind: "covered", via: "same-root" });
  });

  it("a descendant of an entry's rule root is covered: $subsumes(R, C) = subsumes, A = the root, B = the candidate", async () => {
    const fake = fakeClient({ [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" });
    const e = entry({ name: "Chest pain", ruleRoot: CHEST_PAIN });
    const v = await check(RETROSTERNAL, [e], fake);
    expect(v).toMatchObject({ kind: "covered", via: "under-root", root: CHEST_PAIN, entry: e });
    expect(v.kind === "covered" && v.reason).toBe(
      `Concept ${RETROSTERNAL} is contained in Chest pain (${CHEST_PAIN})`,
    );
    expect(fake.calls).toEqual([`${CHEST_PAIN}>${RETROSTERNAL}`]); // never the other way round
  });

  it("equivalent counts as covered", async () => {
    const fake = fakeClient({ [`${CHEST_PAIN}>${RETROSTERNAL}`]: "equivalent" });
    const v = await check(
      RETROSTERNAL,
      [entry({ name: "Chest pain", ruleRoot: CHEST_PAIN })],
      fake,
    );
    expect(v.kind).toBe("covered");
  });

  it("not-subsumed is clear, with no overlap", async () => {
    const v = await check(FEVER, [entry({ name: "Chest pain", ruleRoot: CHEST_PAIN })]);
    expect(v).toEqual({ kind: "clear", overlaps: [] });
  });

  it("a candidate BROADER than an existing set is NOT covered; the set comes back as an overlap note", async () => {
    // $subsumes(R, C) = subsumed-by: R is a descendant of the candidate C
    const fake = fakeClient({ [`${RETROSTERNAL}>${CHEST_PAIN}`]: "subsumed-by" });
    const narrow = entry({
      name: "Retrosternal pain",
      ruleRoot: RETROSTERNAL,
      oid: "2.16.840.1.113883.3.1.1",
      source: "library",
    });
    const v = await check(CHEST_PAIN, [narrow], fake);
    expect(v.kind).toBe("clear");
    if (v.kind !== "clear") return;
    expect(v.overlaps).toHaveLength(1);
    expect(v.overlaps[0]).toMatchObject({ root: RETROSTERNAL, code: CHEST_PAIN, entry: narrow });
    expect(v.overlaps[0].candidate).toMatchObject({
      name: "Retrosternal pain",
      oid: "2.16.840.1.113883.3.1.1",
      source: "library",
    });
    expect(v.overlaps[0].candidate.note).toMatch(/broader than the existing set Retrosternal pain/);
    expect(v.overlaps[0].candidate.note).toMatch(/Not covered/);
  });

  it("a covering entry wins over an overlap found in the same check", async () => {
    const fake = fakeClient({
      [`${RETROSTERNAL}>${CHEST_PAIN}`]: "subsumed-by",
      [`${FEVER}>${CHEST_PAIN}`]: "subsumes",
    });
    const v = await check(
      CHEST_PAIN,
      [
        entry({ name: "Retrosternal pain", ruleRoot: RETROSTERNAL }),
        entry({ name: "Fever", ruleRoot: FEVER }),
      ],
      fake,
    );
    expect(v).toMatchObject({ kind: "covered", via: "under-root" });
  });
});

describe("checkConceptCovered: which entries count", () => {
  it.each(["withdrawn", "rejected"])(
    "a %s packet is ignored, even with the very same root",
    async (status) => {
      const v = await check(CHEST_PAIN, [
        entry({ name: "Chest pain", ruleRoot: CHEST_PAIN, status }),
      ]);
      expect(v).toEqual({ kind: "clear", overlaps: [] });
    },
  );

  it.each([
    "ready_to_author",
    "authoring_in_vsac",
    "submitted_for_steward",
    "published",
    "imported",
    "bound",
  ])("a %s packet counts", async (status) => {
    const v = await check(CHEST_PAIN, [
      entry({ name: "Chest pain", ruleRoot: CHEST_PAIN, status }),
    ]);
    expect(v.kind).toBe("covered");
  });

  it("the request's own packet is ignored (by request id and by packet id)", async () => {
    const own = entry({
      name: "Chest pain",
      ruleRoot: CHEST_PAIN,
      requestId: "r1",
      packetId: "p1",
    });
    expect((await check(CHEST_PAIN, [own], fakeClient(), { ownRequestId: "r1" })).kind).toBe(
      "clear",
    );
    expect((await check(CHEST_PAIN, [own], fakeClient(), { ownPacketId: "p1" })).kind).toBe(
      "clear",
    );
    // another request's packet with the same root does cover it
    expect((await check(CHEST_PAIN, [own], fakeClient(), { ownRequestId: "r2" })).kind).toBe(
      "covered",
    );
  });

  it("only SNOMED CT entries are compared (an 8-digit MedDRA code is SCTID-shaped)", async () => {
    const fake = fakeClient();
    const mdr = entry({
      name: "Headache",
      vocabulary: "MedDRA",
      ruleRoot: CHEST_PAIN,
      codes: [{ code: SEPSIS }],
    });
    const none = entry({ name: "No vocabulary", vocabulary: null, codes: [{ code: SEPSIS }] });
    expect(await check(CHEST_PAIN, [mdr, none], fake)).toEqual({ kind: "clear", overlaps: [] });
    expect(await check(SEPSIS, [mdr, none], fake)).toEqual({ kind: "clear", overlaps: [] });
    expect(fake.calls).toEqual([]);
    // the spellings of SNOMED CT all count
    for (const vocabulary of ["SNOMEDCT_US", "http://snomed.info/sct", "snomed ct"])
      expect(
        (await check(CHEST_PAIN, [entry({ name: "X", vocabulary, ruleRoot: CHEST_PAIN })])).kind,
      ).toBe("covered");
  });

  it("a code that is not a SNOMED CT id is clear without any request", async () => {
    const fake = fakeClient();
    expect(await check("E11.9", [entry({ name: "X", ruleRoot: CHEST_PAIN })], fake)).toEqual({
      kind: "clear",
      overlaps: [],
    });
    expect(fake.calls).toEqual([]);
  });

  it("an entry without a root and without the code costs no request", async () => {
    const fake = fakeClient();
    await check(CHEST_PAIN, [entry({ name: "Cohort", codes: [{ code: "1" }] })], fake);
    expect(fake.calls).toEqual([]);
  });
});

describe("checkConceptCovered: trouble is inconclusive, never 'not covered'", () => {
  it("a failed lookup with nothing found is INCONCLUSIVE", async () => {
    const fake = fakeClient({ [`${CHEST_PAIN}>${FEVER}`]: "fail" });
    const v = await check(FEVER, [entry({ name: "Chest pain", ruleRoot: CHEST_PAIN })], fake);
    expect(v).toEqual({ kind: "inconclusive", error: "SNOMED subsumes: HTTP 503" });
  });

  it("a failed lookup next to a clean one is still inconclusive (the failed entry might cover)", async () => {
    const fake = fakeClient({ [`${CHEST_PAIN}>${FEVER}`]: "fail" });
    const v = await check(
      FEVER,
      [
        entry({ name: "Chest pain", ruleRoot: CHEST_PAIN }),
        entry({ name: "Sepsis", ruleRoot: SEPSIS }),
      ],
      fake,
    );
    expect(v.kind).toBe("inconclusive");
  });

  it("but a covering entry that WAS found is final even if another lookup failed", async () => {
    const fake = fakeClient({
      [`${CHEST_PAIN}>${FEVER}`]: "fail",
      [`${SEPSIS}>${FEVER}`]: "subsumes",
    });
    const v = await check(
      FEVER,
      [
        entry({ name: "Chest pain", ruleRoot: CHEST_PAIN }),
        entry({ name: "Sepsis", ruleRoot: SEPSIS }),
      ],
      fake,
    );
    expect(v).toMatchObject({ kind: "covered", root: SEPSIS });
  });

  it("a client that throws is inconclusive too", async () => {
    const client: ConceptFhirClient = {
      subsumes: async () => {
        throw new Error("boom");
      },
      semanticTag: async () => ({ ok: true, value: { tag: null, fsn: null } }),
    };
    const v = await checkConceptCovered(FEVER, {
      client,
      env: env(),
      entries: [entry({ name: "Chest pain", ruleRoot: CHEST_PAIN })],
    });
    expect(v).toMatchObject({ kind: "inconclusive" });
  });
});

describe("checkConceptCovered: bounded", () => {
  const many = (n: number, names: (i: number) => string = (i) => `Set ${i}`): ConceptEntry[] =>
    Array.from({ length: n }, (_, i) =>
      entry({ name: names(i), ruleRoot: String(100000 + i), packetId: `p${i}` }),
    );

  it("asks about at most 60 entries per need", async () => {
    const fake = fakeClient();
    const v = await check(FEVER, many(100), fake);
    expect(v).toEqual({ kind: "clear", overlaps: [] });
    expect(fake.calls).toHaveLength(MAX_COVERAGE_CHECKS_PER_NEED);
  });

  it("the closest entries by name are the ones asked about", async () => {
    const fake = fakeClient();
    const entries = many(100, (i) => (i >= 90 ? `Chest pain variant ${i}` : `Unrelated ${i}`));
    await check(FEVER, entries, fake, { needName: "Chest pain" });
    const asked = new Set(fake.calls.map((c) => c.split(">")[0]));
    for (let i = 90; i < 100; i++) expect(asked.has(String(100000 + i))).toBe(true);
    expect(asked.size).toBe(60);
  });

  it("never more than 6 in flight, and the workers really do overlap", async () => {
    const fake = fakeClient();
    await check(FEVER, many(40), fake);
    expect(fake.max()).toBeLessThanOrEqual(COVERAGE_CONCURRENCY);
    expect(fake.max()).toBeGreaterThan(1);
    const narrow = fakeClient();
    await check(FEVER, many(40), narrow, { concurrency: 2 });
    expect(narrow.max()).toBeLessThanOrEqual(2);
  });

  it("stops asking once an entry covers", async () => {
    const fake = fakeClient({ "100000>386661006": "subsumes" });
    const v = await check(FEVER, many(60), fake);
    expect(v.kind).toBe("covered");
    expect(fake.calls.length).toBeLessThan(60);
  });
});

describe("checkCodesCovered (a set made of several concepts)", () => {
  const e = entry({ name: "Chest pain", ruleRoot: CHEST_PAIN });
  const run = (codes: string[], fake = fakeClient()) =>
    checkCodesCovered(codes, { client: fake.client, env: env(), entries: [e] });

  it("is covered only when EVERY concept is", async () => {
    const both = fakeClient({
      [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes",
      [`${CHEST_PAIN}>${FEVER}`]: "subsumes",
    });
    expect((await run([RETROSTERNAL, FEVER], both)).kind).toBe("covered");
    const one = fakeClient({ [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" });
    expect((await run([RETROSTERNAL, FEVER], one)).kind).toBe("clear");
  });

  it("stops at the first concept that is not covered", async () => {
    const fake = fakeClient();
    await run([FEVER, RETROSTERNAL, SEPSIS], fake);
    expect(fake.calls).toEqual([`${CHEST_PAIN}>${FEVER}`]);
  });

  it("an inconclusive concept makes the whole answer inconclusive", async () => {
    const fake = fakeClient({
      [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes",
      [`${CHEST_PAIN}>${FEVER}`]: "fail",
    });
    expect((await run([RETROSTERNAL, FEVER], fake)).kind).toBe("inconclusive");
  });

  it("examines at most 10 concepts and ignores duplicates and blanks; no concepts is clear", async () => {
    const fake = fakeClient({}, "subsumes");
    const codes = Array.from({ length: 25 }, (_, i) => String(200000 + i));
    await run([...codes, codes[0], "", " "], fake);
    expect(fake.calls).toHaveLength(MAX_EXTENSIONAL_CODES_CHECKED);
    expect(await run([])).toEqual({ kind: "clear", overlaps: [] });
  });
});

describe("eligibility", () => {
  it.each(["finding", "disorder", "disease", "Finding", " DISORDER "])(
    "(%s) is a condition tag",
    (tag) => expect(evaluateConditionTag(tag)).toEqual({ ok: true }),
  );
  it.each([
    "physical force",
    "event",
    "procedure",
    "substance",
    "morphologic abnormality",
    "situation",
    "body structure",
  ])("(%s) is not a condition", (tag) =>
    expect(evaluateConditionTag(tag)).toEqual({
      ok: false,
      reason: `concept type '${tag}' is not a condition`,
    }),
  );
  it("no tag at all is not confirmed as a condition", () => {
    expect(evaluateConditionTag(null)).toEqual({
      ok: false,
      reason: "concept type 'unknown' is not a condition",
    });
  });

  it("a rule below 5 concepts is too small; 5 is enough", () => {
    expect(evaluateRuleExpansion(4)).toEqual({
      ok: false,
      reason:
        "too small to be a value set: 4 concept(s); a person should decide whether it belongs in a larger set",
    });
    expect(evaluateRuleExpansion(1).ok).toBe(false);
    expect(evaluateRuleExpansion(0).ok).toBe(false);
    expect(evaluateRuleExpansion(5)).toEqual({ ok: true });
    expect(evaluateRuleExpansion(2105)).toEqual({ ok: true });
  });

  it("an extensional set below 3 confirmed codes is a single-concept set; 3 is enough", () => {
    for (const n of [0, 1, 2])
      expect(evaluateExtensionalSize(n)).toEqual({
        ok: false,
        reason: "single-concept set; a descendant rule would be better; needs a person",
      });
    expect(evaluateExtensionalSize(3)).toEqual({ ok: true });
  });
});

describe("parseSubsumesOutcome / parseFsnTag", () => {
  it("reads the outcome and nothing else", () => {
    const body = (v: string) => ({
      resourceType: "Parameters",
      parameter: [{ name: "outcome", valueCode: v }],
    });
    for (const o of ["equivalent", "subsumes", "subsumed-by", "not-subsumed"])
      expect(parseSubsumesOutcome(body(o))).toBe(o);
    expect(parseSubsumesOutcome(body("something-else"))).toBeNull();
    expect(parseSubsumesOutcome({ resourceType: "Parameters", parameter: [] })).toBeNull();
    expect(parseSubsumesOutcome({ resourceType: "OperationOutcome" })).toBeNull();
    expect(parseSubsumesOutcome(null)).toBeNull();
  });

  it("the FSN is the designation that ends with a tag in parentheses, preferring the FSN use code", () => {
    expect(parseFsnTag(designationBody("1", "Chest pain", "finding"))).toEqual({
      tag: "finding",
      fsn: "Chest pain (finding)",
    });
    expect(parseFsnTag(designationBody("1", "Pressure", "physical force")).tag).toBe(
      "physical force",
    );
    // a synonym that also ends in parentheses must not beat the FSN
    const body = designationBody("1", "Pressure", "physical force");
    const synonym = {
      name: "designation",
      part: [
        { name: "use", valueCoding: { code: "900000000000013009" } },
        { name: "value", valueString: "Pressure (misc)" },
      ],
    };
    body.parameter.unshift(synonym as never);
    expect(parseFsnTag(body).tag).toBe("physical force");
  });

  it("no tagged designation, or an unreadable body, is no tag", () => {
    expect(parseFsnTag(designationBody("1", "Chest pain", null))).toEqual({ tag: null, fsn: null });
    expect(parseFsnTag({ resourceType: "Parameters", parameter: [] })).toEqual({
      tag: null,
      fsn: null,
    });
    expect(parseFsnTag("nope")).toEqual({ tag: null, fsn: null });
  });
});

describe("createConceptFhirClient (against a mocked terminology server)", () => {
  const client = (f = mockFetch(), over: Partial<{ resolver: SnomedResolver }> = {}) => ({
    client: createConceptFhirClient(over.resolver ?? createSnomedResolver({ fhirBase: TX })),
    env: makeHttpEnv({ fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0 }),
    f,
  });

  it("asks CodeSystem/$subsumes with the SNOMED system, the release version URI, codeA = ancestor candidate and codeB = the concept", async () => {
    const {
      client: c,
      env: e,
      f,
    } = client(mockFetch({ subsumes: { [`${CHEST_PAIN}>${RETROSTERNAL}`]: "subsumes" } }));
    expect(await c.subsumes(CHEST_PAIN, RETROSTERNAL, e)).toEqual({ ok: true, value: "subsumes" });
    const url = new URL(f.calls.find((u) => u.includes("$subsumes"))!);
    expect(url.pathname).toBe("/r4/CodeSystem/$subsumes");
    expect(url.searchParams.get("system")).toBe("http://snomed.info/sct");
    expect(url.searchParams.get("version")).toBe(VERSION_URI);
    expect(url.searchParams.get("codeA")).toBe(CHEST_PAIN);
    expect(url.searchParams.get("codeB")).toBe(RETROSTERNAL);
  });

  it("answers each pair once per pass (cached), even when asked at the same time", async () => {
    const { client: c, env: e, f } = client();
    const pairs = await Promise.all([
      c.subsumes(CHEST_PAIN, FEVER, e),
      c.subsumes(CHEST_PAIN, FEVER, e),
      c.subsumes(CHEST_PAIN, FEVER, e),
    ]);
    expect(pairs.every((r) => r.ok && r.value === "not-subsumed")).toBe(true);
    await c.subsumes(CHEST_PAIN, FEVER, e);
    expect(f.subsumesCalls()).toEqual([`${CHEST_PAIN}>${FEVER}`]);
    await c.subsumes(FEVER, CHEST_PAIN, e); // the other direction is another question
    expect(f.subsumesCalls()).toHaveLength(2);
  });

  it("the semantic tag is cached per code too", async () => {
    const { client: c, env: e, f } = client(mockFetch({ tags: { [SEPSIS]: "finding" } }));
    expect(await c.semanticTag(SEPSIS, e)).toEqual({
      ok: true,
      value: { tag: "finding", fsn: "Sepsis (finding)" },
    });
    await c.semanticTag(SEPSIS, e);
    expect(f.designationCalls()).toHaveLength(1);
    expect(new URL(f.designationCalls()[0]).searchParams.get("property")).toBe("designation");
  });

  it.each(["503", "429"] as const)(
    "a %s is an error and is NOT cached (the next caller asks again)",
    async (status) => {
      let answer: "503" | "429" | "subsumes" = status;
      const f = mockFetch({ subsumes: () => answer });
      const { client: c, env: e } = client(f);
      const first = await c.subsumes(CHEST_PAIN, FEVER, e);
      expect(first.ok).toBe(false);
      answer = "subsumes";
      expect(await c.subsumes(CHEST_PAIN, FEVER, e)).toEqual({ ok: true, value: "subsumes" });
    },
  );

  it("an unknown concept (404 not-found) is no evidence either way: not-subsumed", async () => {
    const { client: c, env: e } = client(mockFetch({ subsumes: () => "404" }));
    expect(await c.subsumes(CHEST_PAIN, FEVER, e)).toEqual({ ok: true, value: "not-subsumed" });
  });

  it("a response with no outcome is an error, not a guess", async () => {
    const { client: c, env: e } = client(mockFetch({ subsumes: () => "no-outcome" }));
    const r = await c.subsumes(CHEST_PAIN, FEVER, e);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/no Parameters\.outcome/);
  });

  it("a server that is down for good stops being asked after the circuit breaker opens", async () => {
    const f = mockFetch({ down: true });
    const { client: c, env: e } = client(f, {
      // an already-calibrated source, so only the hierarchy requests are counted
      resolver: {
        resolve: async () => ({
          ok: true,
          source: {
            label: "x",
            version: VERSION_URI,
            base: TX,
            verify: async (code: string) => ({ code, outcome: "active" as const }),
          },
        }),
      },
    });
    for (let i = 0; i < COVERAGE_BREAKER + 4; i++)
      expect((await c.subsumes(CHEST_PAIN, String(300000 + i), e)).ok).toBe(false);
    // each failed call is one request plus one retry; after the breaker opens there are none
    expect(f.calls).toHaveLength(COVERAGE_BREAKER * 2);
    const last = (await c.subsumes(CHEST_PAIN, "999999", e)) as FhirResult<never> & {
      error: string;
    };
    expect(last.error).toMatch(/kept failing/);
  });

  it("a SNOMED source with no FHIR server (the UMLS fallback) cannot answer hierarchy questions", async () => {
    const { client: c, env: e } = client(mockFetch(), {
      resolver: {
        resolve: async () => ({
          ok: true,
          source: {
            label: "UMLS",
            version: "UMLS current release (SNOMEDCT_US)",
            verify: async (code: string) => ({ code, outcome: "active" as const }),
          },
        }),
      },
    });
    const r = await c.subsumes(CHEST_PAIN, FEVER, e);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toMatch(/no FHIR terminology server/);
  });

  it("a terminology source that cannot be calibrated is an error", async () => {
    const { client: c, env: e } = client(mockFetch({ down: true }));
    expect((await c.subsumes(CHEST_PAIN, FEVER, e)).ok).toBe(false);
  });
});
