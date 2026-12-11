/**
 * Drug-allergy CLASS packets: the Auto Terminologist defines an allergy class (Sulfa, Codeine, Cefazolin) from
 * RxNorm, not from the drugs ordered for allergic patients. Everything here uses a MOCKED RxNav (the exact
 * request shapes the engine sends) and an in-memory fake database whose packet RPCs emulate the real SQL
 * guarantees the engine relies on. No network, no LLM.
 */
import { describe, expect, it } from "vitest";
import {
  PACKET_BACKLOG_CAP,
  PACKET_INTAKE,
  isCovered,
  loadCoverage,
  normalizeDependencyName,
  runAutoTerminologistCycle,
  runPacketVerificationPass,
  runVsacPacketDraftPass,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import {
  ALLERGEN_CLASSES,
  allergenClassForRequest,
  interpretDecisions,
  resolveAllergenClass,
} from "../../supabase/functions/_shared/allergen-class-definitions";
import {
  buildClassPurpose,
  evaluateCombination,
  matchClassDependencies,
  runAllergenClassPacketPass,
} from "../../supabase/functions/_shared/allergen-class-packets";
import {
  allergyMatchesValueSet,
  classTokens,
  classTokensWithAliases,
  extensionalContains,
  substanceMatchesClass,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import { findForbiddenPurposePhrase } from "../../supabase/functions/_shared/vsac-purpose-text";
import { describeVsacUnsafeText } from "../../supabase/functions/_shared/vsac-safe-text";
import type { FetchLike } from "../../supabase/functions/_shared/vsac-packet-verification";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";
import { installPacketRpc } from "./test-support/fake-packet-rpc";

/* ---------------- a mocked RxNav ---------------- */

type Concept = { rxcui: string; name: string; tty: string };
const C = (rxcui: string, name: string, tty: string): Concept => ({ rxcui, name, tty });
const CONCEPTS: Concept[] = [
  // sulfonamide antibacterials
  C("10180", "sulfamethoxazole", "IN"),
  C("10171", "sulfadiazine", "IN"),
  C("10200", "sulfisoxazole", "IN"),
  C("10167", "sulfacetamide", "IN"),
  C("10172", "sulfamethizole", "IN"),
  C("10829", "trimethoprim", "IN"),
  C("9524", "sulfasalazine", "IN"),
  C("8638", "prednisolone", "IN"),
  C("1001", "sulfamethoxazole sodium", "PIN"),
  C("1002", "sulfacetamide sodium", "PIN"),
  C("202", "sulfamethoxazole / trimethoprim", "MIN"),
  C("204", "prednisolone / sulfacetamide", "MIN"),
  // phenanthrene opioids
  C("7052", "morphine", "IN"),
  C("2670", "codeine", "IN"),
  C("5489", "hydrocodone", "IN"),
  C("7804", "oxycodone", "IN"),
  C("3423", "hydromorphone", "IN"),
  C("7814", "oxymorphone", "IN"),
  C("3345", "dihydrocodeine", "IN"),
  C("161", "acetaminophen", "IN"),
  C("7243", "naltrexone", "IN"),
  C("10689", "tramadol", "IN"),
  C("2001", "morphine sulfate", "PIN"),
  C("2002", "codeine phosphate", "PIN"),
  C("301", "morphine / naltrexone", "MIN"),
  C("302", "acetaminophen / codeine", "MIN"),
  C("303", "codeine / tramadol", "MIN"),
  C("304", "acetaminophen / hydrocodone", "MIN"),
  C("305", "codeine / sulfamethoxazole", "MIN"),
  C("306", "codeine / mystery", "MIN"),
  // cefazolin
  C("2180", "cefazolin", "IN"),
  C("4001", "cefazolin sodium", "PIN"),
  // a brand that "best match" can return for a name
  C("999", "Zorcaine Brand Kit", "BN"),
];
const BY_ID = new Map(CONCEPTS.map((c) => [c.rxcui, c]));
const key = (n: string) =>
  n
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
// IN -> related PIN / MIN, MIN -> its ingredients (as RxNav lists them)
const RELATED: Record<string, Partial<Record<"PIN" | "MIN" | "IN", string[]>>> = {
  "10180": { PIN: ["1001"], MIN: ["202", "305"] },
  "10167": { PIN: ["1002"], MIN: ["204"] },
  "7052": { PIN: ["2001"], MIN: ["301"] },
  "2670": { PIN: ["2002"], MIN: ["302", "303", "305", "306"] },
  "5489": { MIN: ["304"] },
  "2180": { PIN: ["4001"] },
  "202": { IN: ["10180", "10829"] },
  "204": { IN: ["8638", "10167"] },
  "301": { IN: ["7052", "7243"] },
  "302": { IN: ["161", "2670"] },
  "303": { IN: ["2670", "10689"] },
  "304": { IN: ["161", "5489"] },
  "305": { IN: ["2670", "10180"] },
  "306": { IN: [] },
};

type RxOpts = {
  /** name -> candidate RxCUIs ("best match" result); anything not listed resolves by exact name. */
  names?: Record<string, string[]>;
  /** respond 503 to URLs matching this */
  down?: (url: string) => boolean;
};
function rxnav(opts: RxOpts = {}) {
  const calls: string[] = [];
  const res = (status: number, body: unknown) => ({ status, json: async () => body });
  const fn: FetchLike = async (url) => {
    calls.push(url);
    if (opts.down?.(url)) return res(503, null);
    if (url === "https://rxnav.nlm.nih.gov/REST/version.json")
      return res(200, { version: "02-Nov-2026", apiVersion: "3.1.358" });
    let m = url.match(/\/rxcui\.json\?name=([^&]+)&search=2$/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const ids =
        opts.names?.[key(name)] ??
        CONCEPTS.filter((c) => c.tty === "IN" && key(c.name) === key(name)).map((c) => c.rxcui);
      return res(200, { idGroup: { name, ...(ids.length ? { rxnormId: ids } : {}) } });
    }
    m = url.match(/\/rxcui\/(\d+)\/(historystatus|properties)\.json$/);
    if (m) {
      const c = BY_ID.get(m[1]);
      if (m[2] === "historystatus")
        return res(200, {
          rxcuiStatusHistory: { metaData: { status: c ? "Active" : "UNKNOWN" }, attributes: {} },
        });
      return res(
        200,
        c ? { properties: { rxcui: c.rxcui, name: c.name, tty: c.tty, suppress: "N" } } : {},
      );
    }
    m = url.match(/\/rxcui\/(\d+)\/related\.json\?tty=(PIN|MIN|IN)$/);
    if (m) {
      const ids = RELATED[m[1]]?.[m[2] as "PIN" | "MIN" | "IN"] ?? [];
      return res(200, {
        relatedGroup: {
          rxcui: m[1],
          termType: [m[2]],
          conceptGroup: [
            {
              tty: m[2],
              ...(ids.length
                ? {
                    conceptProperties: ids.map((id) => ({
                      rxcui: id,
                      name: BY_ID.get(id)!.name,
                      tty: m![2],
                      suppress: "N",
                    })),
                  }
                : {}),
            },
          ],
        },
      });
    }
    throw new Error(`unmocked url ${url}`);
  };
  return { fn, calls };
}

/* ---------------- rows, db, runners ---------------- */

const T0 = Date.parse("2026-12-06T00:00:00.000Z");
const MINUTE = 60_000;
const DEP_SULFA = "c7c385cd-420c-49b7-8b7e-db17c281f95c";
const DEP_SULFA_ALLERGENS = "0b1d5d8e-6a9e-4a0b-9f0e-6f1c2d3e4a5b";
const DEP_BOUND = "11111111-1111-4111-8111-111111111111";
const DEP_CEPH = "22222222-2222-4222-8222-222222222222";
const ORDERED = [
  { code: "1364430", display: "apixaban", vocabulary: "RxNorm" },
  { code: "161", display: "acetaminophen", vocabulary: "RxNorm" },
];

let n = 0;
function request(subject: string, over: Row = {}): Row {
  n += 1;
  return {
    id: `req-${subject.toLowerCase().replace(/\W+/g, "-")}-${n}`,
    requesting_consumer: "Safety Alerts Engine",
    requested_name: `Drug-Allergy coverage for "${subject}"`,
    status: "awaiting_steward",
    request_type: "create",
    priority: "high",
    requested_at: `2026-12-05T10:${String(n).padStart(2, "0")}:00.000Z`,
    seed_codes: ORDERED,
    related_mrn: "MRN1",
    ...over,
  };
}
const junkDraft = (requestId: string, title: string, over: Row = {}): Row => ({
  id: `junk-${requestId}`,
  slug: `${title.toLowerCase()}-junk`,
  request_id: requestId,
  source: "auto",
  status: "draft",
  title,
  patient_impact: 1,
  consumer_ref: { dependency_names: [], files: [] },
  purpose: {},
  code_system: "RxNorm",
  definition_type: "extensional",
  codes: [],
  excluded_codes: [],
  unverified_codes: [{ code: "1364430", display: "apixaban", note: "seed" }],
  clinical_questions: [],
  verification_status: "failed",
  verified_at: null,
  updated_at: "2026-12-05T00:00:00.000000+00:00",
  ...over,
});

function makeDb(requests: Row[], extra: Record<string, Row[]> = {}) {
  const db = makeFakeDb({
    terminology_requests: requests,
    value_set_dependencies: [
      { id: DEP_SULFA, value_set_name: "Sulfonamide Drugs", value_set_id: null },
      { id: DEP_SULFA_ALLERGENS, value_set_name: "sulfa allergens (Optum)", value_set_id: null },
      { id: DEP_BOUND, value_set_name: "Sulfonamide Drugs", value_set_id: "already-bound" },
      { id: DEP_CEPH, value_set_name: "Cephalosporin Drugs", value_set_id: null },
      { id: "dep-other", value_set_name: "Heart failure", value_set_id: null },
    ],
    custom_value_sets: [{ name: "Sepsis", status: "published", oid: "1.2.3" }],
    ...extra,
  });
  db.hooks.cloneReads = true;
  const rpc = installPacketRpc(db);
  return { db, rpc };
}
const pk = (db: FakeDb) => db.tables.vsac_authoring_packets ?? [];
const classPk = (db: FakeDb, k: string) => pk(db).find((p) => p.consumer_ref?.class?.key === k)!;
const logs = (db: FakeDb, action?: string) =>
  (db.tables.auto_terminologist_log ?? []).filter((l) => !action || l.action === action);
const packetWrites = (db: FakeDb) => db.writes.filter((w) => w.table === "vsac_authoring_packets");

const run = (db: FakeDb, f: { fn: FetchLike }, clock: { t: number }, over: Row = {}) =>
  runAllergenClassPacketPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
    ...over,
  });
const verify = (db: FakeDb, f: { fn: FetchLike }, clock: { t: number }) =>
  runPacketVerificationPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
  });

/** What the dashboard does: records an answer (the DB trigger then resets verification to pending). */
function decide(db: FakeDb, packetId: string, answers: Record<string, string>) {
  const p = pk(db).find((r) => r.id === packetId)!;
  p.clinical_questions = p.clinical_questions.map((q: Row) =>
    q.id in answers
      ? { ...q, decision: answers[q.id], decided_by: "Dr Example", decided_at: "2026-12-06" }
      : q,
  );
  p.verification_status = "pending";
  p.verified_at = null;
}
const recommended = (k: string): Record<string, string> =>
  Object.fromEntries(
    ALLERGEN_CLASSES.find((c) => c.key === k)!.questions.map((q) => [q.id, q.options[0]]),
  );

/* ================== the registry ================== */

describe("allergen class registry", () => {
  it("resolves aliases regardless of case, quotes and spacing", () => {
    for (const s of ["Sulfa", "sulfa", '"Sulfa"', "  SULFA  Drugs ", "Co-Trimoxazole", "Bactrim"])
      expect(resolveAllergenClass(s)?.key).toBe("sulfonamide-antibacterials");
    for (const s of ["Codeine", "MORPHINE", "'Opiates'", "Narcotics", "hydromorphone"])
      expect(resolveAllergenClass(s)?.key).toBe("phenanthrene-opioids");
    for (const s of ["Cefazolin", "Ancef", "kefzol"])
      expect(resolveAllergenClass(s)?.key).toBe("cefazolin");
  });

  it("leaves Penicillin, Eggs, Latex and everything else to a person", () => {
    for (const s of ["Penicillin", "Eggs", "Latex", "", "Sulfa allergy", "Peanut", "Cephalosporin"])
      expect(resolveAllergenClass(s)).toBeNull();
  });

  it("a REQUEST resolves only through an allergy request name with the quoted allergy", () => {
    expect(allergenClassForRequest('Drug-Allergy coverage for "Sulfa"')?.key).toBe(
      "sulfonamide-antibacterials",
    );
    expect(allergenClassForRequest('Allergen-class coverage for "Morphine"')?.key).toBe(
      "phenanthrene-opioids",
    );
    expect(allergenClassForRequest('Allergy-class coverage for "Cefazolin"')?.key).toBe(
      "cefazolin",
    );
    expect(allergenClassForRequest('Drug-Allergy coverage for "Penicillin"')).toBeNull();
    expect(allergenClassForRequest('Drug-Allergy coverage for "Eggs"')).toBeNull();
    expect(allergenClassForRequest("Morphine")).toBeNull(); // a bare request is not an allergy request
    expect(allergenClassForRequest('Condition coverage for "Sulfa"')).toBeNull();
    expect(allergenClassForRequest(null)).toBeNull();
  });

  it("is well formed: VSAC-safe titles, unique aliases, recommended answer first, every question answerable", () => {
    const aliases = ALLERGEN_CLASSES.flatMap((c) => c.aliases);
    expect(new Set(aliases.map((a) => a.toLowerCase())).size).toBe(aliases.length);
    for (const c of ALLERGEN_CLASSES) {
      expect(c.title).toMatch(/^[A-Za-z0-9 ]+$/); // no hyphen or punctuation: VSAC rejects them in a name
      expect(c.members.length).toBeGreaterThan(0);
      expect(c.includeCombinations).toBe(true);
      expect(c.questions.length).toBeGreaterThan(0);
      for (const q of c.questions) {
        expect(q.options.length).toBeGreaterThanOrEqual(2);
        expect(q.options[0]).toMatch(/recommended|Include sulfasalazine|Cefazolin only/);
        // every option has a defined effect: a held option, or text for the purpose
        for (const o of q.options)
          expect(
            c.heldOptions.some((h) => h.questionId === q.id && h.option === o) ||
              c.decisionText.some((t) => t.questionId === q.id && t.option === o),
          ).toBe(true);
      }
    }
  });

  it("interprets answers: recommended is ready, a broad or free-text answer holds", () => {
    const sulfa = ALLERGEN_CLASSES[0];
    const ready = interpretDecisions(
      sulfa,
      sulfa.questions.map((q) => ({ id: q.id, decision: q.options[0].toUpperCase() })),
    );
    expect(ready).toMatchObject({ kind: "ready" });
    expect(ready.kind === "ready" && ready.extraMembers).toEqual([
      { name: "sulfasalazine", rxcui: "9524" },
    ]);
    const held = interpretDecisions(sulfa, [
      { id: "sulfasalazine", decision: "Exclude sulfasalazine" },
      { id: "non-antibiotic-sulfonamides", decision: "Yes, include non-antibiotic sulfonamides" },
    ]);
    expect(held).toMatchObject({ kind: "hold" });
    expect(
      interpretDecisions(sulfa, [
        { id: "sulfasalazine", decision: "whatever the clinician typed" },
        { id: "non-antibiotic-sulfonamides", decision: sulfa.questions[1].options[0] },
      ]),
    ).toMatchObject({ kind: "hold" });
  });
});

describe("the MIN rule", () => {
  const members = new Set(["10180"]);
  const none = new Set<string>();
  it("keeps a combination of a member with an ordinary companion (trimethoprim)", () => {
    expect(
      evaluateCombination(
        [
          { rxcui: "10180", name: "sulfamethoxazole" },
          { rxcui: "10829", name: "trimethoprim" },
        ],
        members,
        none,
        none,
      ),
    ).toEqual({ keep: true });
  });
  it("drops one with no member, an excluded ingredient, another class's member, or an unreadable list", () => {
    const ing = (...names: string[]) => names.map((name, i) => ({ rxcui: `x${i}`, name }));
    expect(evaluateCombination(ing("trimethoprim"), members, none, none)).toMatchObject({
      keep: false,
    });
    expect(
      evaluateCombination(
        [{ rxcui: "10180", name: "sulfamethoxazole" }, ...ing("tramadol")],
        members,
        new Set(["tramadol"]),
        none,
      ),
    ).toMatchObject({ keep: false, reason: expect.stringMatching(/leaves out/) });
    expect(
      evaluateCombination(
        [{ rxcui: "10180", name: "sulfamethoxazole" }, ...ing("codeine")],
        members,
        none,
        new Set(["codeine"]),
      ),
    ).toMatchObject({ keep: false, reason: expect.stringMatching(/different allergy class/) });
    expect(evaluateCombination([], members, none, none)).toMatchObject({ keep: false });
  });
});

/* ================== building a class ================== */

describe("building the opioid class from RxNorm", () => {
  it("resolves members, adds PIN and MIN with TTYs, stamps the release, attaches the questions", async () => {
    const codeine = request("Codeine", { related_mrn: null });
    const { db } = makeDb([codeine], {
      terminology_request_evidence: [
        { request_id: codeine.id, mrn: "A" },
        { request_id: codeine.id, mrn: "B" },
        { request_id: codeine.id, mrn: "C" },
      ],
    });
    const out = await run(db, rxnav(), { t: T0 });
    expect(out).toMatchObject({ requests: 1, created: 1, blocked: 0, inconclusive: 0, errors: 0 });

    expect(pk(db)).toHaveLength(1);
    const p = pk(db)[0];
    expect(p).toMatchObject({
      source: "auto",
      status: "needs_clinical_decision",
      priority: "high",
      title: "Phenanthrene Opioid Drugs",
      code_system: "RxNorm",
      code_system_version: "RxNorm 2026-11-02",
      definition_type: "extensional",
      patient_impact: 3,
      request_id: codeine.id,
      consumer: "Safety Alerts Engine",
      slug: "phenanthrene-opioid-drugs",
    });
    expect(p.consumer_ref.class.key).toBe("phenanthrene-opioids");
    expect(p.consumer_ref.class.aliases).toContain("morphine");
    expect(p.consumer_ref.files).toEqual([]);

    const byTty = (tty: string) =>
      p.codes.filter((c: Row) => c.tty === tty).map((c: Row) => c.code);
    expect(byTty("IN").sort()).toEqual(
      ["7052", "2670", "5489", "7804", "3423", "7814", "3345"].sort(),
    );
    expect(byTty("PIN").sort()).toEqual(["2001", "2002"]);
    // acetaminophen / codeine, acetaminophen / hydrocodone, morphine / naltrexone
    expect(byTty("MIN").sort()).toEqual(["301", "302", "304"]);
    for (const c of p.codes) {
      expect(c.validated).toBe(true);
      expect(c.display).toBeTruthy();
    }
    // nothing the patient was merely ordered (apixaban, acetaminophen alone) is a member
    const codes = p.codes.map((c: Row) => c.code);
    expect(codes).not.toContain("1364430");
    expect(codes).not.toContain("161");
    expect(p.unverified_codes).toEqual([]);

    // left out, with the reason: tramadol combination, other class's combination, unreadable list
    expect(p.excluded_codes.map((c: Row) => c.code).sort()).toEqual(["303", "305", "306"]);
    expect(p.excluded_codes.find((c: Row) => c.code === "303").reason).toMatch(/tramadol/);
    expect(p.excluded_codes.find((c: Row) => c.code === "305").reason).toMatch(
      /different allergy class/,
    );
    expect(p.excluded_codes.find((c: Row) => c.code === "306").reason).toMatch(/could not be read/);

    // the clinical questions, undecided, recommended answer first
    expect(p.clinical_questions).toEqual([
      expect.objectContaining({
        id: "synthetic-opioids",
        decision: null,
        options: [expect.stringMatching(/^Yes, exclude \(recommended/), "No, include all opioids"],
      }),
    ]);
    expect(p.notes).toMatch(/RxNorm 2026-11-02/);
    expect(p.notes).toMatch(/not from the drugs ordered/);

    // one 'created' audit row and one activity line
    const audit = (db.tables.audit_events ?? []).filter((a) => a.operation === "created");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      data_context: "vsac_packet:phenanthrene-opioid-drugs",
      actor: "auto-terminologist",
    });
    expect(logs(db, "allergen_class_packet_created")).toHaveLength(1);
    // written through the insert path only: no RPC
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("an unresolved member BLOCKS with a readable reason and writes no packet; the state is logged once", async () => {
    const sulfa = request("Sulfa");
    const { db } = makeDb([sulfa]);
    const f = rxnav({ names: { sulfadiazine: [] } });
    const out = await run(db, f, { t: T0 });
    expect(out).toMatchObject({ created: 0, blocked: 1 });
    expect(pk(db)).toEqual([]);
    const line = logs(db, "allergen_class_blocked");
    expect(line).toHaveLength(1);
    expect(line[0].message).toMatch(/Sulfonamide Antibacterial Drugs/);
    expect(line[0].message).toMatch(/"sulfadiazine" was not found in RxNorm/);
    expect(line[0].message).toMatch(/person must resolve it/);

    // same state next cycle: nothing more is logged
    await run(db, f, { t: T0 + 10 * MINUTE });
    expect(logs(db, "allergen_class_blocked")).toHaveLength(1);
    expect(pk(db)).toEqual([]);
  });

  it("a name that resolves only to a brand or a non-ingredient blocks too (never accepted as a member)", async () => {
    const { db } = makeDb([request("Cefazolin")]);
    const out = await run(db, rxnav({ names: { cefazolin: ["999", "4001"] } }), { t: T0 });
    expect(out).toMatchObject({ created: 0, blocked: 1 });
    expect(logs(db, "allergen_class_blocked")[0].message).toMatch(/not an ingredient/);
  });

  it("a transient RxNav failure (503) writes nothing and is retried next cycle", async () => {
    const { db } = makeDb([request("Codeine")]);
    const out = await run(db, rxnav({ down: (u) => u.includes("/related.json?tty=MIN") }), {
      t: T0,
    });
    expect(out).toMatchObject({ created: 0, inconclusive: 1, blocked: 0 });
    expect(db.writes).toEqual([]); // not even a log line
    const again = await run(db, rxnav(), { t: T0 + 10 * MINUTE });
    expect(again.created).toBe(1);
    const allDown = makeDb([request("Codeine")]);
    const out2 = await run(allDown.db, rxnav({ down: () => true }), { t: T0 });
    expect(out2).toMatchObject({ created: 0, inconclusive: 1 });
    expect(allDown.db.writes).toEqual([]);
  });

  it("the sulfa class excludes trimethoprim alone, includes sulfamethoxazole / trimethoprim, and links its dependencies", async () => {
    const { db } = makeDb([request("Sulfa")]);
    await run(db, rxnav(), { t: T0 });
    const p = classPk(db, "sulfonamide-antibacterials");
    const codes = p.codes.map((c: Row) => c.code);
    expect(codes).not.toContain("10829"); // trimethoprim ALONE
    expect(codes).toContain("202"); // sulfamethoxazole / trimethoprim
    expect(codes).toContain("204"); // prednisolone / sulfacetamide: companion is not left out
    expect(codes).not.toContain("9524"); // sulfasalazine only after a person says so
    expect(codes).not.toContain("1364430");
    expect(p.excluded_codes.map((c: Row) => c.code)).toEqual(["305"]); // codeine combination: other class
    // unbound dependencies matched by the promotion pass's name normalisation: parentheticals dropped, bound rows ignored
    expect(p.consumer_ref.dependency_ids.sort()).toEqual([DEP_SULFA, DEP_SULFA_ALLERGENS].sort());
    expect(p.consumer_ref.dependency_names.sort()).toEqual(
      ["Sulfonamide Drugs", "sulfa allergens (Optum)"].sort(),
    );
    expect(p.clinical_questions.map((q: Row) => q.id)).toEqual([
      "sulfasalazine",
      "non-antibiotic-sulfonamides",
    ]);
    expect(p.purpose.exclusion_criteria).toMatch(/trimethoprim when it is the only ingredient/);
  });

  it("links the cefazolin dependency only when the normalised name matches exactly", () => {
    const cef = ALLERGEN_CLASSES.find((c) => c.key === "cefazolin")!;
    expect(
      matchClassDependencies(cef, [
        { id: "a", value_set_name: "Cephalosporin Drugs" },
        { id: "b", value_set_name: "cephalosporin drugs (Optum)" },
        { id: "c", value_set_name: "Cephalosporin Allergy" },
        { id: "d", value_set_name: "Cefazolin" },
      ]).map((d) => d.id),
    ).toEqual(["a", "b"]);
    expect(normalizeDependencyName("Cephalosporin Drugs")).toBe("cephalosporin drugs");
  });
});

/* ================== one packet per class; reuse for the rest ================== */

describe("one packet per class", () => {
  it("Codeine and Morphine requests share ONE packet; the second is a recorded reuse; a rerun writes nothing", async () => {
    const codeine = request("Codeine");
    const morphine = request("Morphine");
    const { db } = makeDb([codeine, morphine]);
    const out = await run(db, rxnav(), { t: T0 });
    expect(out).toMatchObject({ requests: 2, created: 1, reused: 1 });
    expect(pk(db)).toHaveLength(1);
    expect(pk(db)[0].request_id).toBe(codeine.id); // the oldest request without a packet

    const decisions = db.tables.terminology_decisions ?? [];
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      request_id: morphine.id,
      decision: "reuse_existing",
      reason_code: "covered",
      decided_by: "auto-terminologist",
    });
    expect(decisions[0].rationale).toMatch(/Phenanthrene Opioid Drugs/);
    expect(decisions[0].rationale).toMatch(/phenanthrene-opioids/);

    // idempotent: the second run writes nothing at all (and does not even need RxNav)
    const before = db.writes.length;
    const f2 = rxnav();
    const again = await run(db, f2, { t: T0 + 10 * MINUTE });
    expect(again).toMatchObject({ created: 0, applied: 0, advanced: 0, errors: 0 });
    expect(db.writes.length).toBe(before);
    expect(f2.calls).toEqual([]);
  });

  it("alias coverage: once the class is authored, 'Morphine' is covered by it, and its own request is not", async () => {
    const codeine = request("Codeine");
    const { db } = makeDb([codeine]);
    await run(db, rxnav(), { t: T0 });
    pk(db)[0].status = "ready_to_author"; // coverage counts ready-to-author sets
    const coverage = (await loadCoverage(db as never))!;
    const entry = coverage.filter((c) => c.source === "packet");
    expect(entry).toHaveLength(1);
    expect(entry[0].requestId).toBe(codeine.id);
    for (const word of ["Morphine", "Opiates", "Hydrocodone", "Phenanthrene", "Opioid"])
      expect(isCovered(word, coverage)).toBe(true);
    expect(isCovered("Cefazolin", coverage)).toBe(false);
    expect(isCovered("Sulfa", coverage)).toBe(false);
    // the request's own packet is excluded the way the draft pass does it
    expect(
      isCovered(
        "Codeine",
        coverage.filter((c) => c.requestId !== codeine.id),
      ),
    ).toBe(false);
  });

  it("a request that still holds a junk draft is skipped; the class packet attaches to another request or none", async () => {
    const sulfa1 = request("Sulfa");
    const sulfa2 = request("Sulfa drugs");
    const cef = request("Cefazolin");
    const junk = [junkDraft(sulfa1.id, "Sulfa"), junkDraft(cef.id, "Cefazolin")];
    const { db } = makeDb([sulfa1, sulfa2, cef], { vsac_authoring_packets: junk });
    const out = await run(db, rxnav(), { t: T0 });
    expect(out).toMatchObject({ created: 2, reused: 0 });
    // sulfa: the oldest request WITHOUT a packet is the second one; cefazolin: all have one -> null
    expect(classPk(db, "sulfonamide-antibacterials").request_id).toBe(sulfa2.id);
    expect(classPk(db, "cefazolin").request_id).toBeNull();
    // the junk drafts are untouched
    expect(pk(db).filter((p) => p.id.startsWith("junk-"))).toEqual(
      junk.map((j) => expect.objectContaining({ id: j.id, status: "draft", title: j.title })),
    );
    expect(packetWrites(db).every((w) => w.op === "insert")).toBe(true);
    // the request holding a junk draft gets no reuse row (it has a packet); the other one carries the class packet
    expect(db.tables.terminology_decisions ?? []).toEqual([]);
  });

  it("a withdrawn junk draft still owns its request id (unique index): the class packet does not collide", async () => {
    const sulfa = request("Sulfa");
    const { db } = makeDb([sulfa], {
      vsac_authoring_packets: [junkDraft(sulfa.id, "Sulfa", { status: "withdrawn" })],
    });
    const out = await run(db, rxnav(), { t: T0 });
    expect(out).toMatchObject({ created: 1, errors: 0 });
    expect(classPk(db, "sulfonamide-antibacterials").request_id).toBeNull();
  });

  it("a class request that is not an allergy request name, and unknown allergies, are left alone", async () => {
    const { db } = makeDb([
      request("Penicillin"),
      request("Eggs"),
      request("Latex"),
      request("Morphine", { requested_name: "Morphine" }),
      request("Sulfa", { request_type: "deprecate" }),
    ]);
    const f = rxnav();
    expect(await run(db, f, { t: T0 })).toMatchObject({ requests: 0, created: 0 });
    expect(f.calls).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it("respects the work-in-progress cap; a packet waiting for a person does not count", async () => {
    const open = (i: number, over: Row = {}) => ({
      id: `open-${i}`,
      slug: `open-${i}`,
      source: "auto",
      status: i % 2 ? "draft" : "needs_clinical_decision",
      title: `Open ${i}`,
      consumer_ref: {},
      ...over,
    });
    const full = Array.from({ length: PACKET_INTAKE.wipCap }, (_, i) => open(i));
    const a = makeDb([request("Codeine")], { vsac_authoring_packets: full });
    const f = rxnav();
    const out = await run(a.db, f, { t: T0 });
    expect(out).toMatchObject({ created: 0, atCapacity: true });
    expect(pk(a.db)).toHaveLength(PACKET_INTAKE.wipCap);
    expect(f.calls).toEqual([]);

    const blocked = full.map((p, i) =>
      i === 0 ? { ...p, consumer_ref: { promotion: { status: "blocked" } } } : p,
    );
    const b = makeDb([request("Codeine")], { vsac_authoring_packets: blocked });
    expect(await run(b.db, rxnav(), { t: T0 })).toMatchObject({ created: 1, atCapacity: false });
  });

  it("stops when the kill switch is off", async () => {
    const { db } = makeDb([request("Codeine")], {
      system_settings: [{ id: 1, automation_enabled: false }],
    });
    const f = rxnav();
    expect(await run(db, f, { t: T0 })).toMatchObject({ created: 0, skipped: "automation-off" });
    expect(f.calls).toEqual([]);
    expect(db.writes).toEqual([]);
  });
});

/* ================== the draft pass leaves class requests alone ================== */

describe("draft pass and cycle wiring", () => {
  it("the draft pass skips every request that resolves to a class, and still drafts the others", async () => {
    const sulfa = request("Sulfa");
    const cef = request("Cefazolin");
    const eggs = request("Eggs");
    const { db } = makeDb([sulfa, cef, eggs]);
    const out = await runVsacPacketDraftPass(db as never, {});
    expect(out.candidates).toBe(1); // only Eggs is a candidate; Sulfa and Cefazolin belong to the class pass
    const touched = [...pk(db), ...(db.tables.terminology_decisions ?? [])].map(
      (r) => r.request_id,
    );
    expect(touched).not.toContain(sulfa.id);
    expect(touched).not.toContain(cef.id);
  });

  it("the cycle runs the class pass BEFORE the draft pass (edge opt-in) and not at all for the browser", async () => {
    const sulfa = request("Sulfa");
    const { db } = makeDb([sulfa]);
    const browser = await runAutoTerminologistCycle(db as never, "holder");
    expect(browser.allergenClassPackets).toBeUndefined();
    expect(pk(db)).toEqual([]);

    const order: string[] = [];
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      draftPackets: true,
      allergenClassPass: async (c) => {
        order.push("class");
        const r = await runAllergenClassPacketPass(c, {
          fetchImpl: rxnav().fn,
          sleep: async () => {},
          rateGapMs: 0,
        });
        order.push("done");
        return r;
      },
    });
    expect(order).toEqual(["class", "done"]);
    expect(out.allergenClassPackets).toMatchObject({ created: 1 });
    expect(pk(db)).toHaveLength(1); // the class packet; the draft pass drafted no junk for Sulfa
    expect(pk(db)[0].consumer_ref.class.key).toBe("sulfonamide-antibacterials");
    expect(out.packets?.candidates).toBe(0);
  });

  it("a pass that throws does not stop the cycle", async () => {
    const { db } = makeDb([request("Sulfa")]);
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      allergenClassPass: async () => {
        throw new Error("boom");
      },
    });
    expect(out.ran).toBe(true);
    expect(out.allergenClassPackets).toBeUndefined();
  });
});

/* ================== purpose text ================== */

describe("purpose text", () => {
  it("is ASCII, built from the shared templates, publishable and VSAC-safe for every class and every answer", () => {
    for (const c of ALLERGEN_CLASSES) {
      const answers = [
        undefined,
        {
          inclusions: c.decisionText.flatMap((t) => (t.inclusion ? [t.inclusion] : [])),
          exclusions: c.decisionText.flatMap((t) => (t.exclusion ? [t.exclusion] : [])),
        },
      ];
      for (const decided of answers) {
        const purpose = buildClassPurpose(c, decided);
        expect(Object.keys(purpose).sort()).toEqual([
          "clinical_focus",
          "data_element_scope",
          "exclusion_criteria",
          "inclusion_criteria",
        ]);
        for (const v of Object.values(purpose)) {
          expect(v).toMatch(/^[\x20-\x7e]+$/);
          expect(findForbiddenPurposePhrase(v)).toBeNull();
        }
        expect(describeVsacUnsafeText({ title: c.title, purpose })).toEqual([]);
        expect(purpose.clinical_focus).toBe(
          `Medications and substances in the ${c.title} class (RxNorm), used in SPEHR to detect drug-allergy conflicts in clinical decision support.`,
        );
        expect(purpose.inclusion_criteria).toMatch(
          /^Includes RxNorm ingredient \(IN\), precise ingredient \(PIN\) and multiple ingredient \(MIN\) concepts for /,
        );
        expect(purpose.exclusion_criteria).toMatch(/^Excludes inactive and retired concepts\./);
        for (const m of c.members) expect(purpose.inclusion_criteria).toContain(m);
      }
    }
  });
});

/* ================== signing off and advancing ================== */

/** A sulfa packet with a consumer dependency, built, decided and verified by the REAL verification pass. */
async function sulfaReadyForSignOff(answers?: Record<string, string>) {
  const { db, rpc } = makeDb([request("Sulfa")]);
  const clock = { t: T0 };
  const f = rxnav();
  await run(db, f, clock);
  const p = classPk(db, "sulfonamide-antibacterials");
  return { db, rpc, clock, f, p, answers: answers ?? recommended("sulfonamide-antibacterials") };
}

describe("advancing a signed-off class packet", () => {
  it("while any question is undecided nothing moves, and a rerun writes nothing", async () => {
    const { db, rpc, clock, f, p } = await sulfaReadyForSignOff();
    decide(db, p.id, {
      sulfasalazine: "Include sulfasalazine (recommended for safety: alerts rather than misses)",
    });
    await verify(db, f, clock);
    const before = db.writes.length;
    const out = await run(db, f, { t: clock.t + MINUTE });
    expect(out).toMatchObject({ applied: 0, advanced: 0, held: 0 });
    expect(rpc.calls).toEqual([]);
    expect(db.writes.length).toBe(before);
    expect(p.status).toBe("needs_clinical_decision");
  });

  it("all decided + verification passed: applies the answers, verifies again, then moves to Ready to author", async () => {
    const { db, rpc, clock, f, p, answers } = await sulfaReadyForSignOff();
    decide(db, p.id, answers);

    // decided but not yet verified: waits
    expect(await run(db, f, clock)).toMatchObject({ applied: 0, advanced: 0 });
    expect(rpc.calls).toEqual([]);

    // the packet as built passes the REAL verification (purpose_publishable, vsac_text_safe, codes, consumer)
    clock.t += MINUTE;
    expect(await verify(db, f, clock)).toMatchObject({ attempted: 1, passed: 1, failed: 0 });
    expect(p.verification_status).toBe("passed");

    // 1. apply: ONE packet_update_fields, never a direct write of content or status
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ applied: 1, advanced: 0 });
    expect(rpc.calls).toHaveLength(1);
    expect(rpc.calls[0].fn).toBe("packet_update_fields");
    expect(rpc.calls[0].args.p_actor).toBe("auto-terminologist");
    expect(Object.keys(rpc.calls[0].args.p_patch).sort()).toEqual([
      "code_system_version",
      "codes",
      "consumer_ref",
      "entry_checklist",
      "excluded_codes",
      "purpose",
    ]);
    expect(packetWrites(db).filter((w) => w.op !== "insert" && w.op !== "update")).toEqual([]);
    // the recommended sulfasalazine answer adds rxcui 9524 (an IN), and the purpose says so
    expect(p.codes.find((c: Row) => c.code === "9524")).toMatchObject({
      display: "sulfasalazine",
      tty: "IN",
      validated: true,
    });
    expect(p.codes.map((c: Row) => c.code)).not.toContain("10829");
    expect(p.purpose.inclusion_criteria).toMatch(/Also includes sulfasalazine/);
    expect(p.purpose.exclusion_criteria).toMatch(/non-antibiotic sulfonamides such as furosemide/);
    expect(p.consumer_ref.class.applied.signature).toContain("sulfasalazine=Include sulfasalazine");
    expect(p.verification_status).toBe("pending"); // the edit reset the pass
    expect(p.status).toBe("needs_clinical_decision");

    // applied but not yet verified again: waits
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ applied: 0, advanced: 0 });
    expect(rpc.calls).toHaveLength(1);

    // 2. verified again -> Ready to author
    clock.t += MINUTE;
    expect(await verify(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ applied: 0, advanced: 1 });
    expect(rpc.calls).toHaveLength(2);
    expect(rpc.calls[1]).toMatchObject({
      fn: "packet_transition",
      args: {
        p_packet_id: p.id,
        p_to: "ready_to_author",
        p_actor: "auto-terminologist",
        p_note: "Class definition signed off and verified",
      },
    });
    expect(p.status).toBe("ready_to_author");
    expect(logs(db, "allergen_class_packet_applied")).toHaveLength(1);
    expect(logs(db, "allergen_class_packet_advanced")).toHaveLength(1);

    // nothing more to do, nothing more written
    const writes = db.writes.length;
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ applied: 0, advanced: 0 });
    expect(rpc.calls).toHaveLength(2);
    expect(db.writes.length).toBe(writes);
  });

  it("answering 'Exclude sulfasalazine' adds no sulfasalazine and says it is excluded", async () => {
    const { db, rpc, clock, f, p } = await sulfaReadyForSignOff();
    decide(db, p.id, {
      sulfasalazine: "Exclude sulfasalazine",
      "non-antibiotic-sulfonamides": recommended("sulfonamide-antibacterials")[
        "non-antibiotic-sulfonamides"
      ],
    });
    await verify(db, f, clock);
    clock.t += MINUTE;
    await run(db, f, clock);
    expect(rpc.calls).toHaveLength(1);
    expect(p.codes.map((c: Row) => c.code)).not.toContain("9524");
    expect(p.purpose.exclusion_criteria).toMatch(/Excludes sulfasalazine\./);
    expect(p.purpose.inclusion_criteria).not.toMatch(/sulfasalazine/);
    clock.t += MINUTE;
    await verify(db, f, clock);
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ advanced: 1 });
    expect(p.status).toBe("ready_to_author");
  });

  it("a non-recommended BROAD option leaves the packet at needs clinical decision with a note, once", async () => {
    const cases: Array<[string, string, Record<string, string>]> = [
      ["Codeine", "phenanthrene-opioids", { "synthetic-opioids": "No, include all opioids" }],
      [
        "Cefazolin",
        "cefazolin",
        { "first-generation-cephalosporins": "Include first-generation cephalosporins" },
      ],
      [
        "Sulfa",
        "sulfonamide-antibacterials",
        {
          ...recommended("sulfonamide-antibacterials"),
          "non-antibiotic-sulfonamides": "Yes, include non-antibiotic sulfonamides",
        },
      ],
      ["Codeine", "phenanthrene-opioids", { "synthetic-opioids": "I think maybe the first one" }],
    ];
    for (const [subject, k, answers] of cases) {
      const { db, rpc } = makeDb([request(subject)]);
      const clock = { t: T0 };
      const f = rxnav();
      await run(db, f, clock);
      const p = classPk(db, k);
      decide(db, p.id, answers);
      await verify(db, f, clock);
      clock.t += MINUTE;
      const out = await run(db, f, clock);
      expect(out).toMatchObject({ held: 1, applied: 0, advanced: 0 });
      expect(p.status).toBe("needs_clinical_decision");
      expect(p.notes).toMatch(/Held for a person: /);
      expect(rpc.calls).toHaveLength(1);
      expect(rpc.calls[0].args.p_patch).toEqual({
        notes: expect.stringMatching(/Held for a person/),
      });
      expect(p.codes.map((c: Row) => c.code)).not.toContain("9524");
      // second run: same state, nothing written, nothing logged
      const writes = db.writes.length;
      expect(await run(db, f, { t: clock.t + MINUTE })).toMatchObject({ held: 0, advanced: 0 });
      expect(db.writes.length).toBe(writes);
      expect(logs(db, "allergen_class_packet_held")).toHaveLength(1);
    }
  });

  it("respects the steward's publish backlog: at the cap nothing advances", async () => {
    const { db, rpc, clock, f, p, answers } = await sulfaReadyForSignOff();
    decide(db, p.id, answers);
    await verify(db, f, clock);
    clock.t += MINUTE;
    await run(db, f, clock); // applied
    clock.t += MINUTE;
    await verify(db, f, clock);
    // ten sets are already waiting on the steward
    for (let i = 0; i < PACKET_BACKLOG_CAP; i++)
      pk(db).push({
        id: `wait-${i}`,
        slug: `wait-${i}`,
        source: "auto",
        status: "ready_to_author",
        title: `W${i}`,
        consumer_ref: {},
      });
    clock.t += MINUTE;
    const out = await run(db, f, clock);
    expect(out).toMatchObject({ advanced: 0, backlogPaused: true });
    expect(p.status).toBe("needs_clinical_decision");
    expect(rpc.calls.filter((c) => c.fn === "packet_transition")).toEqual([]);
    expect(logs(db, "packet_backlog_paused")).toHaveLength(1);
    // the backlog drains: the next cycle advances it
    for (let i = 0; i < PACKET_BACKLOG_CAP; i++) pk(db).pop();
    clock.t += MINUTE;
    expect(await run(db, f, clock)).toMatchObject({ advanced: 1, backlogPaused: false });
    expect(p.status).toBe("ready_to_author");
  });

  it("a packet edited between the read and the write is left for the next cycle", async () => {
    const { db, rpc, clock, f, p, answers } = await sulfaReadyForSignOff();
    decide(db, p.id, answers);
    await verify(db, f, clock);
    clock.t += MINUTE;
    // a person edits the packet while the pass looks codes up
    const edited = rxnav();
    const slow: FetchLike = async (url, init) => {
      if (url.endsWith("/version.json")) p.updated_at = "2026-12-06T00:00:30.000000+00:00";
      return edited.fn(url, init);
    };
    const out = await run(db, { fn: slow }, clock);
    expect(out).toMatchObject({ applied: 0, inconclusive: 1 });
    expect(rpc.calls).toEqual([]);
  });
});

/* ================== Safety Alerts Rule 1 finds the class by its aliases ================== */

describe("allergy-to-value-set matching by class aliases", () => {
  const SULFA = "Sulfonamide Antibacterial Drugs";
  const OPIOID = "Phenanthrene Opioid Drugs";
  const CEFAZOLIN = "Cefazolin Drugs";
  const matches = (substance: string, vsName: string) =>
    substanceMatchesClass(substance, classTokensWithAliases(vsName));

  it("a charted Codeine, Morphine, Sulfa, Bactrim or Cefazolin matches its class value set by name", () => {
    for (const a of [
      "Codeine",
      "codeine 30 mg",
      "Morphine",
      "MORPHINE SULFATE",
      "Hydrocodone",
      "Opiates",
      "Narcotic analgesics",
      "opioid",
    ])
      expect(matches(a, OPIOID), a).toBe(true);
    for (const a of [
      "Sulfa",
      "Sulfa drugs",
      "sulfa allergy",
      "Bactrim",
      "Septra DS",
      "Co-Trimoxazole",
      "cotrimoxazole",
      "Sulfamethoxazole",
      "Sulfonamide",
    ])
      expect(matches(a, SULFA), a).toBe(true);
    for (const a of ["Cefazolin", "Ancef", "kefzol"]) expect(matches(a, CEFAZOLIN), a).toBe(true);
  });

  it("matches the library / imported name however VSAC wrote it (tags, case, generic words)", () => {
    for (const name of [
      "Phenanthrene Opioid Drugs",
      "phenanthrene opioid drugs",
      "Phenanthrene Opioid Drugs RXNORM",
      "Phenanthrene Opioid Drugs (RxNorm)",
      "Phenanthrene Opioid",
    ])
      expect(matches("Codeine", name), name).toBe(true);
    expect(matches("Sulfa", "Sulfonamide Antibacterial Drugs (RxNorm)")).toBe(true);
  });

  it("unrelated allergies do not match the sulfa, opioid or cefazolin sets", () => {
    for (const a of [
      "Latex",
      "Penicillin",
      "Eggs",
      "Amoxicillin",
      "Cephalexin",
      "Ceftriaxone",
      "Aspirin",
      "Iodine",
      "Shellfish",
    ]) {
      expect(matches(a, SULFA), `${a} / sulfa`).toBe(false);
      expect(matches(a, OPIOID), `${a} / opioid`).toBe(false);
      expect(matches(a, CEFAZOLIN), `${a} / cefazolin`).toBe(false);
    }
    // no alias leaks across classes
    expect(matches("Codeine", SULFA)).toBe(false);
    expect(matches("Sulfa", OPIOID)).toBe(false);
    expect(matches("Cefazolin", OPIOID)).toBe(false);
    expect(matches("Codeine", CEFAZOLIN)).toBe(false);
  });

  it("names that are not registry classes are unchanged", () => {
    for (const name of [
      "Penicillin Allergy RXNORM",
      "Penicillin Class Drugs",
      "Cephalosporin Drugs",
      "Sulfonamide Drugs",
      "Opioid Analgesics",
      "Hypertension",
      "Sulfa Allergens",
      "",
    ])
      expect(classTokensWithAliases(name), name).toEqual(classTokens(name));
    // "NSAIDs" is a class word, not a drug anyone is charted allergic to, so it carries class aliases.
    expect(matches("Ibuprofen", "NSAIDs")).toBe(true);
    expect(matches("Aspirin", "NSAIDs")).toBe(true);
    expect(matches("Penicillin", "NSAIDs")).toBe(false);
    expect(matches("Codeine", "Opioid Analgesics")).toBe(false);
    expect(matches("Penicillin", "Penicillin Allergy RXNORM")).toBe(true);
  });

  it("the alias list added to each class title is exactly the registry's, with and without hyphens", () => {
    expect(classTokensWithAliases(OPIOID).sort()).toEqual(
      [
        "phenanthrene",
        "opioid",
        "codeine",
        "morphine",
        "hydrocodone",
        "oxycodone",
        "hydromorphone",
        "opiate",
        "opiates",
        "narcotic",
        "narcotics",
      ].sort(),
    );
    expect(classTokensWithAliases(SULFA)).toEqual(
      expect.arrayContaining([
        "sulfa",
        "sulfa drugs",
        "co-trimoxazole",
        "co trimoxazole",
        "bactrim",
      ]),
    );
    expect(classTokensWithAliases(CEFAZOLIN).sort()).toEqual(["ancef", "cefazolin", "kefzol"]);
  });

  it("Rule 1 end to end: a codeine-allergic patient ordered morphine sulfate is alerted, acetaminophen alone is not", async () => {
    // the class value set exactly as the engine builds and a person publishes it
    const { db } = makeDb([request("Codeine")]);
    await run(db, rxnav(), { t: T0 });
    const built = classPk(db, "phenanthrene-opioids");
    const vs = { name: built.title as string, codes: built.codes as Array<{ code: string }> };
    const publishedVs = [
      vs,
      { name: "Penicillin Allergy RXNORM", codes: [{ code: "733" }] },
      { name: "Sulfonamide Antibacterial Drugs", codes: [{ code: "10180" }, { code: "161" }] },
    ];
    // Rule 1: only value sets that contain the ordered drug are considered, then the allergy must match one
    const alerts = (substance: string, orderedCode: string) =>
      publishedVs
        .filter((v) => extensionalContains(v, orderedCode))
        .filter((v) =>
          allergyMatchesValueSet(
            { substance, rxcui: null, snomed: "372290008" },
            v,
            classTokensWithAliases(v.name),
          ),
        )
        .map((v) => v.name);

    expect(alerts("Codeine", "2001")).toEqual(["Phenanthrene Opioid Drugs"]); // morphine sulfate (PIN)
    expect(alerts("codeine 30 mg", "7052")).toEqual(["Phenanthrene Opioid Drugs"]); // morphine
    expect(alerts("Morphine", "302")).toEqual(["Phenanthrene Opioid Drugs"]); // acetaminophen / codeine
    expect(alerts("Codeine", "161")).toEqual([]); // acetaminophen alone is not in the opioid set
    expect(alerts("Latex", "2001")).toEqual([]); // an unrelated allergy is not alerted
    expect(alerts("Penicillin", "2001")).toEqual([]);
    // the same patient ordered a sulfa drug is not alerted by the opioid set
    expect(alerts("Codeine", "10180")).toEqual([]);
  });
});
