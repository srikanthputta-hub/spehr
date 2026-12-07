/**
 * Phase 1c: the Auto Terminologist promotes its auto drafts into packets that can pass background
 * verification, and advances the verified ones to Ready to author. Everything here uses a MOCKED fetch (RxNav
 * and a FHIR terminology server) and an in-memory fake database whose packet RPCs emulate the real SQL
 * guarantees the engine relies on (see test-support/fake-packet-rpc.ts). No network, no LLM.
 */
import { describe, expect, it } from "vitest";
import {
  PACKET_INTAKE,
  PACKET_PROMOTE_LIMIT,
  isPromotionBlocked,
  matchDependencies,
  normalizeDependencyName,
  parseDescendantRoot,
  promotionContentHash,
  runAutoTerminologistCycle,
  runPacketPromotionPass,
  runPacketVerificationPass,
  runVsacPacketDraftPass,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import {
  DEMAND_JUSTIFIED_MIN_PATIENTS,
  UMLS_DESCENDANT_MAX_PAGES,
} from "../../supabase/functions/_shared/vsac-packet-verification";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";
import { installPacketRpc } from "./test-support/fake-packet-rpc";
import { TX, VERSION_URI, mockFetch, type Expand } from "./test-support/terminology-mock";
import {
  mockUmls,
  switchOnUmlsHierarchy,
  UMLS_KEY,
  type UmlsMockOpts,
} from "./test-support/umls-mock";

/* ---------------- rows, db, runners ---------------- */

const T0 = Date.parse("2026-12-04T00:00:00.000Z");
const MIN = 60_000;
const H = 60 * MIN;
const DEP1 = "c7c385cd-420c-49b7-8b7e-db17c281f95c";
const DEP2 = "0b1d5d8e-6a9e-4a0b-9f0e-6f1c2d3e4a5b";
const DEP_BOUND = "11111111-1111-4111-8111-111111111111";
const PURPOSE = {
  clinical_focus: "Represents the need.",
  data_element_scope: "Conditions and medications.",
  inclusion_criteria: "Includes the explicitly reviewed RxNorm concept(s) for this request.",
  exclusion_criteria: "Excludes inactive/retired concepts.",
};
const seed = (code: string, display: string): Row => ({
  code,
  display,
  note: `Seed code from the chart (request r1). Not validated: check in VSAC.`,
});

function draft(over: Row = {}): Row {
  return {
    id: "p1",
    slug: "apixaban-p1",
    source: "auto",
    status: "draft",
    title: "Apixaban",
    patient_impact: 3,
    consumer_ref: { dependency_names: [], files: [] },
    purpose: { ...PURPOSE },
    code_system: "RxNorm",
    code_system_version: null,
    definition_type: "extensional",
    grouping_oids: [],
    codes: [],
    excluded_codes: [],
    unverified_codes: [seed("1364430", "apixaban")],
    reuse_candidates: [],
    clinical_questions: [],
    verification_status: "pending",
    verification: {},
    verified_at: null,
    version: 1,
    updated_at: "2026-12-04T00:00:00.000000+00:00",
    ...over,
  };
}

const HYPERTENSION_CRITERIA =
  "Includes SNOMED CT concept 38341003 (Hypertension) and all of its hierarchical descendant concepts.";
function hypertension(over: Row = {}): Row {
  return draft({
    id: "h1",
    slug: "hypertension-h1",
    title: "Hypertension",
    patient_impact: 57,
    code_system: "SNOMED CT",
    definition_type: "intensional",
    purpose: { ...PURPOSE, inclusion_criteria: HYPERTENSION_CRITERIA },
    unverified_codes: [seed("38341003", "Hypertension")],
    ...over,
  });
}

function makeDb(packets: Row[], extra: Record<string, Row[]> = {}) {
  const db = makeFakeDb({
    vsac_authoring_packets: packets,
    value_set_dependencies: [
      { id: DEP1, value_set_name: "Apixaban (Optum)", value_set_id: null },
      { id: DEP2, value_set_name: "apixaban", value_set_id: null },
      { id: DEP_BOUND, value_set_name: "Apixaban", value_set_id: "already-bound" },
      { id: "dep-other", value_set_name: "Heart failure", value_set_id: null },
      // consumers waiting for the sets the advance tests build (a packet nothing waits for is held)
      { id: "dep-htn", value_set_name: "Hypertension", value_set_id: null },
      { id: "dep-t2d", value_set_name: "Type 2 Diabetes", value_set_id: null },
      { id: "dep-t2d-test", value_set_name: "Type 2 Diabetes, test", value_set_id: null },
    ],
    custom_value_sets: [{ name: "Sepsis", status: "published", oid: "1.2.3" }],
    ...extra,
  });
  db.hooks.cloneReads = true; // a real database hands out copies
  const rpc = installPacketRpc(db);
  return { db, rpc };
}
const pk = (db: FakeDb) => db.tables.vsac_authoring_packets;
const logs = (db: FakeDb, action?: string) =>
  (db.tables.auto_terminologist_log ?? []).filter((l) => !action || l.action === action);
const directPacketWrites = (db: FakeDb) =>
  db.writes.filter((w) => w.table === "vsac_authoring_packets");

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

/* ================== extensional RxNorm ================== */

describe("promotion: extensional RxNorm", () => {
  it("moves the relevant active seeds into codes with tty and version, matches the consumer, and writes through ONE RPC", async () => {
    const { db, rpc } = makeDb([
      draft({
        unverified_codes: [
          seed("1364430", "apixaban"),
          seed("1599538", "Eliquis tablet"),
          seed("161", "acetaminophen"),
        ],
      }),
    ]);
    const clock = { t: T0 };
    const out = await promote(db, mockFetch(), clock);
    expect(out).toMatchObject({
      candidates: 1,
      attempted: 1,
      promoted: 1,
      blocked: 0,
      inconclusive: 0,
    });

    expect(rpc.calls).toHaveLength(1);
    const call = rpc.calls[0];
    expect(call.fn).toBe("packet_update_fields");
    expect(call.args.p_actor).toBe("auto-terminologist");
    expect(Object.keys(call.args.p_patch).sort()).toEqual([
      "code_system_version",
      "codes",
      "consumer_ref",
      "purpose", // the four purpose fields are rewritten from the templates at promotion
      "unverified_codes",
    ]);
    expect(directPacketWrites(db)).toEqual([]); // never a direct write, never `status`

    const p = pk(db)[0];
    expect(p.status).toBe("draft");
    expect(p.codes).toEqual([
      expect.objectContaining({
        code: "1364430",
        display: "apixaban",
        tty: "IN",
        validated: true,
      }),
      // the AUTHORITATIVE display replaces the chart's ("Eliquis tablet")
      expect.objectContaining({
        code: "1599538",
        display: "apixaban 5 MG Oral Tablet",
        tty: "SCD",
        validated: true,
      }),
    ]);
    expect(p.codes[0].note).toMatch(/RxNorm 2026-11-02/);
    expect(p.unverified_codes.map((c: Row) => c.code)).toEqual(["161"]);
    expect(p.unverified_codes[0].note).toMatch(/Not promoted by the Auto Terminologist/);
    expect(p.unverified_codes[0].note).toMatch(/no word in common with the need "Apixaban"/);
    expect(p.code_system_version).toBe("RxNorm 2026-11-02");
    // exact name match after dropping "(Optum)"; the bound row and the unrelated one are not matched
    expect(p.consumer_ref.dependency_ids.sort()).toEqual([DEP1, DEP2].sort());
    expect(p.consumer_ref.dependency_names.sort()).toEqual(["Apixaban (Optum)", "apixaban"].sort());
    expect(p.consumer_ref.files).toEqual([]); // existing keys are kept
    expect(p.consumer_ref.promotion).toMatchObject({
      status: "promoted",
      checked_at: new Date(T0).toISOString(),
      versions: { rxnorm: "RxNorm 2026-11-02" },
    });
    expect(p.consumer_ref.promotion.notes).toMatch(/2 code\(s\) confirmed active/);
    // the DB-side trigger reset verification, so the verification pass has work to do
    expect(p.verification_status).toBe("pending");
    expect(logs(db, "packet_promoted")).toHaveLength(1);
  });

  it("takes a packet all the way: promoted -> verified by the verification pass -> advanced to Ready to author", async () => {
    const { db, rpc } = makeDb([draft({ unverified_codes: [seed("1364430", "apixaban")] })]);
    const clock = { t: T0 };
    const f = mockFetch();
    await promote(db, f, clock);

    // a promoted packet is NOT advanced before it has passed verification
    clock.t = T0 + 1 * MIN;
    expect(await promote(db, f, clock)).toMatchObject({ advanced: 0 });
    expect(pk(db)[0].status).toBe("draft");

    clock.t = T0 + 2 * MIN;
    const v = await verify(db, f, clock);
    expect(v).toMatchObject({ attempted: 1, passed: 1 });
    expect(pk(db)[0]).toMatchObject({
      verification_status: "passed",
      verified_at: new Date(T0 + 2 * MIN).toISOString(),
    });

    clock.t = T0 + 3 * MIN;
    const out = await promote(db, f, clock);
    expect(out).toMatchObject({ advanced: 1, attempted: 0 });
    const transition = rpc.calls.filter((c) => c.fn === "packet_transition");
    expect(transition).toHaveLength(1);
    expect(transition[0].args).toEqual({
      p_packet_id: "p1",
      p_to: "ready_to_author",
      p_actor: "auto-terminologist",
      p_note: "Passed promotion and background verification",
    });
    expect(pk(db)[0].status).toBe("ready_to_author");
    expect(logs(db, "packet_advanced")).toHaveLength(1);

    // idempotent: nothing left to do
    clock.t = T0 + 4 * MIN;
    const before = rpc.calls.length;
    expect(await promote(db, f, clock)).toMatchObject({
      candidates: 0,
      attempted: 0,
      promoted: 0,
      advanced: 0,
    });
    expect(rpc.calls).toHaveLength(before);
  });

  it("a second run right after promoting writes nothing and asks the terminology servers nothing", async () => {
    const { db, rpc } = makeDb([draft()]);
    const clock = { t: T0 };
    await promote(db, mockFetch(), clock);
    const rpcBefore = rpc.calls.length;
    const logsBefore = logs(db).length;
    const f2 = mockFetch();
    clock.t = T0 + 5 * MIN;
    const out = await promote(db, f2, clock);
    expect(out).toMatchObject({ attempted: 0, promoted: 0, blocked: 0, advanced: 0 });
    expect(f2.calls).toEqual([]);
    expect(rpc.calls).toHaveLength(rpcBefore);
    expect(logs(db)).toHaveLength(logsBefore);
  });

  it("does NOT advance when verification has not passed, passed before the promotion, a question is open, or a person edited it afterwards", async () => {
    const base = draft({ title: "Apixaban" });
    const promoted = (over: Row, promoAt = T0 + 10 * MIN): Row => {
      const row = draft({
        ...over,
        codes: [{ code: "1364430", display: "apixaban", tty: "IN", validated: true }],
        unverified_codes: [],
        code_system_version: "RxNorm 2026-11-02",
      });
      row.consumer_ref = { ...row.consumer_ref, dependency_ids: [DEP1] };
      row.consumer_ref.promotion = {
        status: "promoted",
        checked_at: new Date(promoAt).toISOString(),
        content_hash: promotionContentHash(row),
      };
      return row;
    };
    const passed = (at: number): Row => ({
      verification_status: "passed",
      verified_at: new Date(at).toISOString(),
    });
    const cases: Array<[string, Row, boolean]> = [
      ["verified after the promotion", { id: "ok", ...passed(T0 + 11 * MIN) }, true],
      ["verification still pending", { id: "pending" }, false],
      ["verification failed", { id: "failed", verification_status: "failed" }, false],
      ["a pass that predates the promotion", { id: "stale", ...passed(T0 + 5 * MIN) }, false],
      [
        "an open clinical question",
        { id: "q", ...passed(T0 + 11 * MIN), clinical_questions: [{ id: "q1", decision: null }] },
        false,
      ],
    ];
    const rows = cases.map(([, over]) => promoted({ ...base, ...over }));
    // edited by a person after the promotion (content differs from what was fingerprinted), then re-verified
    const edited = promoted({ ...base, id: "edited", ...passed(T0 + 12 * MIN) });
    edited.unverified_codes = [seed("161", "acetaminophen")];
    rows.push(edited);
    // blocked is never advanced
    rows.push(
      draft({
        id: "blocked",
        ...passed(T0 + 12 * MIN),
        consumer_ref: {
          promotion: { status: "blocked", reason: "x", checked_at: new Date(T0).toISOString() },
        },
      }),
    );
    // revisions are completed by a person
    const rev = promoted({ ...base, id: "rev", ...passed(T0 + 12 * MIN) });
    rev.consumer_ref.revises = {
      oid: "2.16.840.1.1.1",
      name: "X",
      source: "library",
      add_codes: [],
    };
    rows.push(rev);

    const { db, rpc } = makeDb(rows);
    const clock = { t: T0 + 20 * MIN };
    const out = await promote(db, mockFetch(), clock);
    expect(out.advanced).toBe(1);
    const moved = rpc.calls
      .filter((c) => c.fn === "packet_transition")
      .map((c) => c.args.p_packet_id);
    expect(moved).toEqual(["ok"]);
    for (const r of pk(db)) expect(r.status).toBe(r.id === "ok" ? "ready_to_author" : "draft");
  });
});

/* ================== relevance guard / blocked ================== */

describe("promotion: relevance guard and blocking", () => {
  const latex = () =>
    draft({
      id: "l1",
      slug: "latex-l1",
      title: "Latex",
      patient_impact: 4,
      unverified_codes: [
        seed("2193", "azithromycin"),
        seed("1298839", "azithromycin 250 MG Oral Tablet"),
        seed("2191", "amoxicillin-clavulanate"),
        seed("161", "acetaminophen"),
      ],
    });

  it("blocks the 'Latex' draft (antibiotic seeds), writes the reason, never promotes, logs once", async () => {
    const { db, rpc } = makeDb([latex()]);
    const clock = { t: T0 };
    const out = await promote(db, mockFetch(), clock);
    expect(out).toMatchObject({ attempted: 1, promoted: 0, blocked: 1 });
    const p = pk(db)[0];
    expect(p.codes).toEqual([]);
    expect(p.unverified_codes).toHaveLength(4); // untouched
    expect(p.consumer_ref.promotion).toMatchObject({
      status: "blocked",
      checked_at: new Date(T0).toISOString(),
    });
    expect(p.consumer_ref.promotion.reason).toMatch(
      /^Seed codes are unrelated to the need \(.*azithromycin.*acetaminophen.*\); a person must review the request\.$/,
    );
    expect(Object.keys(rpc.calls[0].args.p_patch)).toEqual(["consumer_ref"]);
    expect(isPromotionBlocked(p.consumer_ref)).toBe(true);
    expect(logs(db, "packet_promotion_blocked")).toHaveLength(1);
    expect(logs(db, "packet_promotion_blocked")[0].message).toMatch(/waiting for a person/);
    expect(p.status).toBe("draft");
  });

  it("re-checks a blocked packet at most every 24h; an unchanged answer refreshes checked_at but is not logged or counted again", async () => {
    const { db, rpc } = makeDb([latex()]);
    const clock = { t: T0 };
    await promote(db, mockFetch(), clock);
    const rpcAfterFirst = rpc.calls.length;

    clock.t = T0 + 23 * H;
    const f = mockFetch();
    expect(await promote(db, f, clock)).toMatchObject({ attempted: 0, blocked: 0 });
    expect(f.calls).toEqual([]);
    expect(rpc.calls).toHaveLength(rpcAfterFirst);

    clock.t = T0 + 25 * H;
    const out = await promote(db, mockFetch(), clock);
    expect(out).toMatchObject({ attempted: 1, blocked: 0, promoted: 0 }); // same reason: not a new state
    expect(rpc.calls).toHaveLength(rpcAfterFirst + 1);
    expect(pk(db)[0].consumer_ref.promotion.checked_at).toBe(new Date(T0 + 25 * H).toISOString());
    expect(logs(db, "packet_promotion_blocked")).toHaveLength(1);
  });

  it("a blocked packet that a person then fixes is promoted at the next re-check", async () => {
    const { db } = makeDb([latex()]);
    const clock = { t: T0 };
    await promote(db, mockFetch(), clock);
    pk(db)[0].title = "Azithromycin";
    clock.t = T0 + 25 * H;
    expect(await promote(db, mockFetch(), clock)).toMatchObject({ promoted: 1 });
    expect(pk(db)[0].consumer_ref.promotion.status).toBe("promoted");
    expect(pk(db)[0].codes.map((c: Row) => c.code)).toEqual(["2193", "1298839"]);
  });

  it("an INACTIVE seed is never promoted; the active relevant one is, and the reason is kept on the leftover", async () => {
    const { db } = makeDb([
      draft({
        unverified_codes: [seed("1364430", "apixaban"), seed("999001", "apixaban (retired)")],
      }),
    ]);
    await promote(db, mockFetch(), { t: T0 });
    const p = pk(db)[0];
    expect(p.codes.map((c: Row) => c.code)).toEqual(["1364430"]);
    expect(p.unverified_codes.map((c: Row) => c.code)).toEqual(["999001"]);
    expect(p.unverified_codes[0].note).toMatch(/not active in RxNorm \(RxNav status Remapped\)/);
  });

  it("when the only relevant seeds are inactive the packet is blocked and the reason says which", async () => {
    const { db } = makeDb([draft({ unverified_codes: [seed("999001", "apixaban (retired)")] })]);
    const out = await promote(db, mockFetch(), { t: T0 });
    expect(out).toMatchObject({ promoted: 0, blocked: 1 });
    const reason = pk(db)[0].consumer_ref.promotion.reason;
    expect(reason).toMatch(/not active in RxNorm/);
    expect(reason).toMatch(/999001/);
    expect(pk(db)[0].codes).toEqual([]);
  });

  it("a seed the authority does not know is not promoted", async () => {
    const { db } = makeDb([draft({ unverified_codes: [seed("123456789", "apixaban mystery")] })]);
    const out = await promote(db, mockFetch(), { t: T0 });
    expect(out.blocked).toBe(1);
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/unknown to RxNorm/);
  });

  it.each(["LOINC", "ICD-10-CM", "MedDRA", "ICD-10"])(
    "%s has no automatic check: blocked, no terminology request at all",
    async (system) => {
      const { db } = makeDb([draft({ code_system: system })]);
      const f = mockFetch();
      const out = await promote(db, f, { t: T0 });
      expect(out).toMatchObject({ attempted: 1, blocked: 1, promoted: 0 });
      expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(
        new RegExp(`no authoritative automatic check for ${system} yet`, "i"),
      );
      expect(f.calls).toEqual([]);
      expect(pk(db)[0].unverified_codes).toHaveLength(1); // left as drafted
    },
  );

  it("grouping definitions, an RxNorm 'intensional' rule and a packet with no seeds are blocked for a person", async () => {
    const { db } = makeDb([
      draft({ id: "g", slug: "g", definition_type: "grouping", title: "Group" }),
      draft({ id: "r", slug: "r", definition_type: "intensional" }),
      draft({ id: "n", slug: "n", unverified_codes: [] }),
    ]);
    const f = mockFetch();
    const out = await promote(db, f, { t: T0 });
    expect(out.blocked).toBe(3);
    const reasons = Object.fromEntries(pk(db).map((r) => [r.id, r.consumer_ref.promotion.reason]));
    expect(reasons.g).toMatch(/Grouping value sets are assembled by a person/);
    expect(reasons.r).toMatch(/Only descendant-or-self rules over SNOMED CT/);
    expect(reasons.n).toMatch(/no seed codes/);
    expect(f.calls).toEqual([]);
  });

  it("revisions, and drafts a person already entered codes into, are left alone", async () => {
    const rev = draft({ id: "rev", slug: "rev" });
    rev.consumer_ref.revises = {
      oid: "2.16.840.1.1.1",
      name: "X",
      source: "library",
      add_codes: [],
    };
    const human = draft({
      id: "human",
      slug: "human",
      codes: [{ code: "161", display: "acetaminophen", validated: true }],
    });
    const { db, rpc } = makeDb([rev, human]);
    const f = mockFetch();
    const out = await promote(db, f, { t: T0 });
    expect(out).toMatchObject({ candidates: 1, attempted: 0, promoted: 0, blocked: 0 });
    expect(f.calls).toEqual([]);
    expect(rpc.calls).toEqual([]);
  });
});

/* ================== SNOMED CT extensional ================== */

describe("promotion: extensional SNOMED CT", () => {
  const sepsis = (over: Row = {}) =>
    draft({
      id: "s1",
      slug: "sepsis-s1",
      title: "Sepsis",
      code_system: "SNOMED CT",
      unverified_codes: [seed("91302008", "Sepsis"), seed("6096002", "Sepsis retired")],
      ...over,
    });

  it("promotes the active relevant concept, records the International release, leaves the inactive one", async () => {
    const { db } = makeDb([sepsis()]);
    const out = await promote(db, mockFetch(), { t: T0 });
    expect(out.promoted).toBe(1);
    const p = pk(db)[0];
    expect(p.codes).toEqual([
      expect.objectContaining({ code: "91302008", display: "Sepsis", validated: true }),
    ]);
    expect(p.codes[0].tty).toBeUndefined();
    expect(p.unverified_codes.map((c: Row) => c.code)).toEqual(["6096002"]);
    expect(p.unverified_codes[0].note).toMatch(/inactive in SNOMED CT/);
    expect(p.code_system_version).toBe("SNOMED CT International 20260701");
    expect(p.consumer_ref.promotion.versions).toEqual({
      snomed: "SNOMED CT International 20260701",
    });
  });

  it("keeps a code system version a person already entered", async () => {
    const { db } = makeDb([sepsis({ code_system_version: "SNOMED CT International 20260101" })]);
    await promote(db, mockFetch(), { t: T0 });
    expect(pk(db)[0].code_system_version).toBe("SNOMED CT International 20260101");
  });

  it("a terminology server that cannot be calibrated is inconclusive: nothing written", async () => {
    const { db, rpc } = makeDb([sepsis()]);
    const out = await promote(db, mockFetch({ down: true }), { t: T0 });
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
  });
});

/* ================== intensional SNOMED CT ================== */

describe("promotion: intensional descendant-or-self rule", () => {
  it("parses the root, checks it is active, records the expansion total and the rule; the root seed leaves unverified_codes", async () => {
    const { db, rpc } = makeDb([hypertension()]);
    const f = mockFetch({ expand: { "38341003": 2105 } });
    const out = await promote(db, f, { t: T0 });
    expect(out).toMatchObject({ attempted: 1, promoted: 1, blocked: 0 });
    const p = pk(db)[0];
    expect(p.consumer_ref.rule).toEqual({
      type: "descendant-or-self",
      code: "38341003",
      display: "Hypertension",
      expansion_total: 2105,
      // what the author should see in VSAC (US Edition) next to what was verified (International)
      expected: {
        international: { edition: "SNOMED CT International 20260701", total: 2105 },
        us: { edition: "SNOMED CT US Edition", total: 2105 },
      },
    });
    expect(p.definition_type).toBe("intensional");
    expect(p.codes).toEqual([]);
    expect(p.unverified_codes).toEqual([]);
    expect(p.code_system_version).toBe("SNOMED CT International 20260701");
    expect(p.consumer_ref.promotion.status).toBe("promoted");
    expect(rpc.calls[0].args.p_actor).toBe("auto-terminologist");

    // the expansion was asked for as a total only
    const [expandUrl] = f.expandCalls();
    const u = new URL(expandUrl);
    expect(u.searchParams.get("count")).toBe("0");
    expect(u.searchParams.get("url")).toBe(`${VERSION_URI}?fhir_vs=isa/38341003`);
  });

  it("the promoted rule packet then passes background verification deterministically (demand-justified: 57 patients)", async () => {
    const { db } = makeDb([hypertension()]);
    const clock = { t: T0 };
    const f = mockFetch({ expand: { "38341003": 2105 } });
    await promote(db, f, clock);
    clock.t = T0 + MIN;
    expect(await verify(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    const names = pk(db)[0].verification.checks.map((c: Row) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(["intensional_root_active", "intensional_expansion"]),
    );
    clock.t = T0 + 2 * MIN;
    expect(await promote(db, f, clock)).toMatchObject({ advanced: 1 });
    expect(pk(db)[0].status).toBe("ready_to_author");
  });

  it.each([
    ["5001", 5001, /expands to 5001 concept/],
    ["0", 0, /expands to 0 concept/],
  ])(
    "an expansion of %s concepts is outside 1..5000: blocked with the number in the reason",
    async (_l, total, re) => {
      const { db } = makeDb([hypertension()]);
      const out = await promote(db, mockFetch({ expand: { "38341003": total } }), { t: T0 });
      expect(out).toMatchObject({ promoted: 0, blocked: 1 });
      expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(re);
      expect(pk(db)[0].consumer_ref.rule).toBeUndefined();
    },
  );

  it("a rule packet whose text was rewritten after promotion is promoted again (so it can advance); an extensional one is left to a person", async () => {
    const { db } = makeDb([hypertension()]);
    const clock = { t: T0 };
    await promote(db, mockFetch({ expand: { "38341003": 2105 } }), clock);
    const first = pk(db)[0].consumer_ref.promotion.content_hash;
    expect(first).toBeTruthy();

    // the purpose text is rewritten afterwards: the stored hash no longer matches
    pk(db)[0].title = "Hypertension (reworded)";
    clock.t = T0 + 5 * MIN;
    const out = await promote(db, mockFetch({ expand: { "38341003": 2105 } }), clock);
    expect(out).toMatchObject({ attempted: 1 });
    const promo = pk(db)[0].consumer_ref.promotion;
    expect(promo.status).toBe("promoted");
    expect(promo.content_hash).toBe(promotionContentHash(pk(db)[0]));
    expect(promo.content_hash).not.toBe(first);

    // once the hash matches again nothing more happens
    clock.t = T0 + 6 * MIN;
    expect(await promote(db, mockFetch(), clock)).toMatchObject({ attempted: 0, promoted: 0 });
  });

  it("the bounds are inclusive: 1 and 5000 promote", async () => {
    for (const total of [1, 5000]) {
      const { db } = makeDb([hypertension()]);
      const out = await promote(db, mockFetch({ expand: { "38341003": total } }), { t: T0 });
      expect(out.promoted).toBe(1);
      expect(pk(db)[0].consumer_ref.rule.expansion_total).toBe(total);
    }
  });

  it("falls back to count=1 when the server will not answer count=0", async () => {
    const { db } = makeDb([hypertension()]);
    const f = mockFetch({ expand: { "38341003": "total-only-with-count-1" } });
    const out = await promote(db, f, { t: T0 });
    expect(out.promoted).toBe(1);
    expect(pk(db)[0].consumer_ref.rule.expansion_total).toBe(77);
    // the verification totals first (count 0, then 1), then the two reference expansions
    expect(f.expandCalls().map((u) => new URL(u).searchParams.get("count"))).toEqual([
      "0",
      "1",
      "201",
    ]);
  });

  it.each([
    ["a 503", "503" as Expand],
    ["a response with no total at all", "no-total" as Expand],
    ["an unknown ValueSet (404)", "404" as Expand],
  ])("%s on the expansion is INCONCLUSIVE: nothing is written", async (_l, expand) => {
    const { db, rpc } = makeDb([hypertension()]);
    const out = await promote(db, mockFetch({ expand: { "38341003": expand } }), { t: T0 });
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
    expect(pk(db)[0].consumer_ref.promotion).toBeUndefined();
    expect(logs(db)).toEqual([]);
  });

  it("an inactive root is blocked; an unknown root is blocked; an unrelated root is blocked", async () => {
    const inactive = hypertension({
      id: "a",
      slug: "a",
      title: "Retired concept",
      purpose: {
        ...PURPOSE,
        inclusion_criteria: HYPERTENSION_CRITERIA.replace("38341003", "6096002"),
      },
      unverified_codes: [seed("6096002", "Retired concept")],
    });
    const unknown = hypertension({
      id: "b",
      slug: "b",
      purpose: {
        ...PURPOSE,
        inclusion_criteria: HYPERTENSION_CRITERIA.replace("38341003", "999999999"),
      },
    });
    const unrelated = hypertension({
      id: "c",
      slug: "c",
      title: "Latex",
      unverified_codes: [seed("2193", "azithromycin")],
    });
    const { db } = makeDb([inactive, unknown, unrelated]);
    const out = await promote(db, mockFetch({ expand: { "38341003": 10 } }), { t: T0 });
    expect(out.blocked).toBe(3);
    const r = Object.fromEntries(pk(db).map((x) => [x.id, x.consumer_ref.promotion.reason]));
    expect(r.a).toMatch(/not active in SNOMED CT/);
    expect(r.b).toMatch(/not active in SNOMED CT|not found in SNOMED CT/);
    expect(r.c).toMatch(/unrelated to the need "Latex"/);
  });

  it("a root that IS the chart seed code is relevant even when its name shares no word with the title", async () => {
    const { db } = makeDb([hypertension({ title: "High blood pressure" })]);
    const out = await promote(db, mockFetch({ expand: { "38341003": 10 } }), { t: T0 });
    expect(out.promoted).toBe(1);
  });

  it.each([
    ["no inclusion criteria", { inclusion_criteria: "" }],
    [
      "no concept id",
      { inclusion_criteria: "Includes all of its hierarchical descendant concepts." },
    ],
    [
      "two concepts",
      { inclusion_criteria: `${HYPERTENSION_CRITERIA} Also concept 91302008 (Sepsis).` },
    ],
    [
      "another number besides the root",
      { inclusion_criteria: `${HYPERTENSION_CRITERIA} Release 20260701.` },
    ],
    [
      "a number in the exclusion criteria",
      { exclusion_criteria: "Excludes concept 91302008 and its children." },
    ],
    [
      "no 'descendant' wording",
      { inclusion_criteria: "Includes SNOMED CT concept 38341003 (Hypertension) only." },
    ],
    [
      "an exception",
      {
        inclusion_criteria: `${HYPERTENSION_CRITERIA.replace(".", "")}, except pregnancy-induced forms.`,
      },
    ],
  ])("an unparseable rule (%s) is blocked with no expansion request", async (_l, purposeOver) => {
    const { db } = makeDb([hypertension({ purpose: { ...PURPOSE, ...purposeOver } })]);
    const f = mockFetch({ expand: { "38341003": 10 } });
    const out = await promote(db, f, { t: T0 });
    expect(out).toMatchObject({ promoted: 0, blocked: 1 });
    expect(pk(db)[0].consumer_ref.promotion.status).toBe("blocked");
    expect(pk(db)[0].consumer_ref.rule).toBeUndefined();
    expect(f.expandCalls()).toEqual([]);
  });
});

describe("parseDescendantRoot / matchDependencies (pure)", () => {
  it("parses the engine's own sentence and nothing looser", () => {
    expect(parseDescendantRoot({ inclusion_criteria: HYPERTENSION_CRITERIA })).toEqual({
      ok: true,
      code: "38341003",
    });
    expect(
      parseDescendantRoot({
        inclusion_criteria:
          "Includes SNOMED CT concept 91302008 (Sepsis) and all descendant concepts.",
        exclusion_criteria: "Excludes inactive/retired concepts.",
      }),
    ).toEqual({ ok: true, code: "91302008" });
    expect(parseDescendantRoot(null)).toMatchObject({ ok: false });
    expect(
      parseDescendantRoot({ inclusion_criteria: "concept 123 and descendants" }),
    ).toMatchObject({
      ok: false,
    });
  });

  it("normalises dependency names: case, parentheticals, punctuation", () => {
    expect(normalizeDependencyName("  Heart-Failure  (Optum) ")).toBe("heart failure");
    expect(normalizeDependencyName(null)).toBe("");
  });

  it("matches exact names first; token-set equality only when there is no exact match", () => {
    const deps = [
      { id: "1", value_set_name: "Heart Failure (Optum)" },
      { id: "2", value_set_name: "heart failure" },
      { id: "3", value_set_name: "Failure of the heart" },
      { id: "4", value_set_name: "Heart failure diagnoses" },
      { id: "5", value_set_name: "Asthma" },
    ];
    expect(matchDependencies("Heart failure", deps).map((d) => d.id)).toEqual(["1", "2"]);
    // no exact name: "Heart failure diagnoses" has the same non-generic tokens as "Heart Failure"
    expect(matchDependencies("Heart failure disease", deps.slice(3)).map((d) => d.id)).toEqual([
      "4",
    ]);
    expect(matchDependencies("Gout", deps)).toEqual([]);
    expect(matchDependencies("", deps)).toEqual([]);
  });
});

/* ================== transient trouble, races, bounds ================== */

describe("promotion: transient trouble, races and bounds", () => {
  it("RxNav down (503) -> INCONCLUSIVE: no RPC, no log, packet untouched; the next cycle promotes it", async () => {
    const { db, rpc } = makeDb([draft()]);
    const clock = { t: T0 };
    const out = await promote(db, mockFetch({ down: true }), clock);
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
    expect(logs(db)).toEqual([]);
    expect(pk(db)[0].codes).toEqual([]);
    expect(pk(db)[0].consumer_ref.promotion).toBeUndefined();
    clock.t = T0 + 10 * MIN;
    expect(await promote(db, mockFetch(), clock)).toMatchObject({ promoted: 1, inconclusive: 0 });
  });

  it("a dependency lookup that fails is inconclusive too (nothing written)", async () => {
    const { db, rpc } = makeDb([draft()]);
    const broken = {
      ...db,
      from: (t: string) =>
        t === "value_set_dependencies"
          ? {
              select: () => ({
                is: () => ({ limit: async () => ({ data: null, error: { message: "boom" } }) }),
              }),
            }
          : db.from(t),
    };
    const out = await runPacketPromotionPass(broken as never, {
      fetchImpl: mockFetch().fn,
      sleep: async () => {},
      rateGapMs: 0,
      now: () => T0,
    });
    expect(out).toMatchObject({ inconclusive: 1, promoted: 0 });
    expect(rpc.calls).toEqual([]);
  });

  it("a packet edited while its codes were being looked up is not overwritten", async () => {
    const { db, rpc } = makeDb([draft()]);
    let edited = false;
    const f = mockFetch({
      onFetch: () => {
        if (!edited) {
          edited = true;
          pk(db)[0].updated_at = "2026-12-04T00:00:00.999999+00:00"; // a person saved meanwhile
        }
      },
    });
    const out = await promote(db, f, { t: T0 });
    expect(out).toMatchObject({ attempted: 1, promoted: 0, inconclusive: 1 });
    expect(rpc.calls).toEqual([]);
  });

  it("examines at most PACKET_PROMOTE_LIMIT (15) packets per cycle, highest patient impact first, and the rest next cycle", async () => {
    expect(PACKET_PROMOTE_LIMIT).toBe(15);
    const rows = Array.from({ length: 17 }, (_, i) =>
      draft({ id: `p${i}`, slug: `p${i}`, patient_impact: 30 - i }),
    );
    const { db, rpc } = makeDb(rows);
    const clock = { t: T0 };
    const first = await promote(db, mockFetch(), clock);
    expect(first).toMatchObject({ candidates: 17, attempted: 15, promoted: 15 });
    expect(rpc.calls.map((c) => c.args.p_packet_id)).toEqual(
      Array.from({ length: 15 }, (_, i) => `p${i}`),
    );
    clock.t = T0 + 10 * MIN;
    expect(await promote(db, mockFetch(), clock)).toMatchObject({ attempted: 2, promoted: 2 });
  });

  it("stops starting packets once the wall-clock budget is nearly spent", async () => {
    const { db, rpc } = makeDb([draft()]);
    const f = mockFetch();
    const out = await promote(db, f, { t: T0 }, { deadlineMs: 10_000 });
    expect(out).toMatchObject({ attempted: 0, promoted: 0 });
    expect(f.calls).toEqual([]);
    expect(rpc.calls).toEqual([]);
  });

  it("respects the kill switch: automation off -> no terminology request, no write", async () => {
    const { db, rpc } = makeDb([draft()], {
      system_settings: [{ id: 1, automation_enabled: false }],
    });
    const f = mockFetch();
    const out = await promote(db, f, { t: T0 });
    expect(out).toMatchObject({ attempted: 0, skipped: "automation-off" });
    expect(f.calls).toEqual([]);
    expect(rpc.calls).toEqual([]);
  });

  it("a missing RPC (migration not applied) or no write access stops the pass quietly", async () => {
    const a = makeDb([draft()]);
    a.rpc.setFailure({ code: "PGRST202", message: "Could not find the function" });
    expect(await promote(a.db, mockFetch(), { t: T0 })).toMatchObject({
      errors: 1,
      promoted: 0,
      skipped: "migration-not-applied",
    });
    const b = makeDb([draft()]);
    b.rpc.setFailure({ code: "42501", message: "permission denied" });
    expect(await promote(b.db, mockFetch(), { t: T0 })).toMatchObject({
      skipped: "no-write-access",
    });
    const c = makeDb([draft()]);
    c.rpc.setFailure({ code: "P0001", message: "something else" });
    const other = await promote(c.db, mockFetch(), { t: T0 });
    expect(other.errors).toBe(1);
    expect(other.skipped).toBeUndefined();
  });

  it("a client without rpc is skipped, not crashed", async () => {
    const db = makeFakeDb({ vsac_authoring_packets: [draft()] });
    const { rpc: _rpc, ...noRpc } = db;
    const out = await runPacketPromotionPass(noRpc as never, { now: () => T0 });
    expect(out.skipped).toBe("no-rpc");
  });
});

/* ================== WIP cap, intake constant, cycle wiring ================== */

describe("promotion: WIP cap and cycle wiring", () => {
  it("blocked auto packets do not count toward the WIP cap (they wait for a person)", async () => {
    const open = (n: number, blocked: number): Row[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `open-${i}`,
        slug: `open-${i}`,
        title: `Open packet ${i}`,
        source: "auto",
        status: "draft",
        request_id: null,
        consumer_ref:
          i < blocked
            ? { promotion: { status: "blocked", reason: "x", checked_at: "2026-12-03T00:00:00Z" } }
            : { promotion: { status: "promoted", checked_at: "2026-12-03T00:00:00Z" } },
      }));
    const reqs = [1, 2, 3, 4].map(
      (n) =>
        ({
          id: `1111111${n}-2222-3333-4444-555555555555`,
          requesting_consumer: "Safety Alerts Engine",
          requested_name: `Topic ${n}`,
          priority: "normal",
          vocabulary: "SNOMED CT",
          seed_codes: [{ code: `5000${n}`, display: `Topic ${n}`, vocabulary: "SNOMED CT" }],
          request_type: "create",
          status: "awaiting_steward",
          recommended_type: "extensional",
          requested_at: "2026-11-20T00:00:00Z",
        }) as Row,
    );
    // 10 open, none blocked: at the cap, nothing drafted
    let db = makeFakeDb({ terminology_requests: reqs, vsac_authoring_packets: open(10, 0) });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ drafted: 0, atCapacity: true });
    // 10 open of which 3 are blocked: three slots are free
    db = makeFakeDb({ terminology_requests: reqs, vsac_authoring_packets: open(10, 3) });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ drafted: 3, atCapacity: true });
  });

  it("the verification module's demand threshold is the intake threshold", () => {
    expect(DEMAND_JUSTIFIED_MIN_PATIENTS).toBe(PACKET_INTAKE.sweepMinPatients);
  });

  it("the browser copy (no promotePackets) never touches packets; the edge opt-in promotes BEFORE verification, so one cycle ends with a verified packet", async () => {
    const dep = { id: DEP1, value_set_name: "Apixaban", value_set_id: null };
    const { db, rpc } = makeDb([draft({ patient_impact: 3 })], { value_set_dependencies: [dep] });
    const off = await runAutoTerminologistCycle(db as never, "holder");
    expect(off.packetPromotion?.skipped).toBe("not-enabled");
    expect(rpc.calls).toEqual([]);

    const f = mockFetch();
    const opts = { fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0, snomedFhirBase: TX };
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      promotePackets: opts,
      verifyPackets: opts,
    });
    expect(out.packetPromotion).toMatchObject({ promoted: 1, advanced: 0 });
    expect(out.packetVerification).toMatchObject({ attempted: 1, passed: 1 });
    expect(pk(db)[0]).toMatchObject({ status: "draft", verification_status: "passed" });
    const summary = logs(db).find((l) => l.action === "cycle_summary");
    expect(summary?.message).toMatch(/; promoted 1[^,]/);

    // next cycle: advanced, and the summary says so (only the non-zero parts)
    const out2 = await runAutoTerminologistCycle(db as never, "holder", {
      promotePackets: opts,
      verifyPackets: opts,
    });
    expect(out2.packetPromotion).toMatchObject({ promoted: 0, advanced: 1 });
    expect(pk(db)[0].status).toBe("ready_to_author");
    const last = logs(db)
      .filter((l) => l.action === "cycle_summary")
      .at(-1);
    expect(last?.message).toMatch(/; advanced 1 to To author/);
    expect(last?.message).not.toMatch(/promoted 0|blocked/);
  });
});

/* ================== UMLS code systems: ICD-10-CM, LOINC, MedDRA, HCPCS ================== */

const UMLS_VERSION = "UMLS 2026AB (ICD10CM)";
const ICD_SEEDS = {
  "E11.9": { name: "Type 2 diabetes mellitus without complications" },
  "E11.8": { name: "Type 2 diabetes mellitus with unspecified complications", obsolete: true },
  "E11.7": { name: "Type 2 diabetes mellitus with multiple complications", suppressible: true },
  "I50.9": { name: "Heart failure, unspecified" },
};
const umls = (opts: UmlsMockOpts = {}) => mockUmls(opts);
const promoteU = (db: FakeDb, f: ReturnType<typeof umls>, clock: { t: number }, over: Row = {}) =>
  promote(db, f as never, clock, { umlsApiKey: UMLS_KEY, ...over });
const verifyU = (db: FakeDb, f: ReturnType<typeof umls>, clock: { t: number }) =>
  runPacketVerificationPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
    snomedFhirBase: TX,
    umlsApiKey: UMLS_KEY,
  });
const noKeyAnywhere = (db: FakeDb, rpc: { calls: unknown[] }) => {
  expect(JSON.stringify(db.tables)).not.toContain(UMLS_KEY);
  expect(JSON.stringify(db.writes)).not.toContain(UMLS_KEY);
  expect(JSON.stringify(rpc.calls)).not.toContain(UMLS_KEY);
};

function diabetes(over: Row = {}): Row {
  return draft({
    id: "d1",
    slug: "diabetes-d1",
    title: "Type 2 Diabetes",
    patient_impact: 30,
    code_system: "ICD-10",
    unverified_codes: [
      seed("E11.9", "Type 2 diabetes"),
      seed("E11.8", "Type 2 diabetes with complications"),
      seed("I50.9", "Heart failure"),
    ],
    ...over,
  });
}

describe("promotion: extensional ICD-10-CM via UMLS", () => {
  it("moves the relevant ACTIVE seeds into codes with the UMLS display and version; obsolete, suppressible and unrelated ones stay in unverified_codes", async () => {
    const { db, rpc } = makeDb([
      diabetes({
        unverified_codes: [
          seed("E11.9", "Type 2 diabetes"),
          seed("E11.8", "Type 2 diabetes with complications"),
          seed("E11.7", "Type 2 diabetes with multiple complications"),
          seed("I50.9", "Heart failure"),
        ],
      }),
    ]);
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS } });
    const out = await promoteU(db, f, { t: T0 });
    expect(out).toMatchObject({ attempted: 1, promoted: 1, blocked: 0, inconclusive: 0 });

    expect(rpc.calls).toHaveLength(1);
    expect(rpc.calls[0].fn).toBe("packet_update_fields");
    expect(rpc.calls[0].args.p_actor).toBe("auto-terminologist");
    expect(directPacketWrites(db)).toEqual([]);
    const p = pk(db)[0];
    expect(p.status).toBe("draft");
    expect(p.codes).toEqual([
      expect.objectContaining({
        code: "E11.9",
        display: "Type 2 diabetes mellitus without complications", // UMLS's display, not the chart's
        validated: true,
      }),
    ]);
    expect(p.codes[0].note).toMatch(/Confirmed active in ICD-10-CM \(UMLS 2026AB/);
    expect(p.code_system_version).toBe(UMLS_VERSION);
    expect(p.consumer_ref.promotion).toMatchObject({
      status: "promoted",
      versions: { umls: UMLS_VERSION },
    });
    const left = Object.fromEntries(p.unverified_codes.map((c: Row) => [c.code, c.note]));
    expect(Object.keys(left).sort()).toEqual(["E11.7", "E11.8", "I50.9"]);
    expect(left["E11.8"]).toMatch(/obsolete in ICD-10-CM \(UMLS obsolete = true\)/);
    expect(left["E11.7"]).toMatch(/suppressible in ICD-10-CM/);
    expect(left["I50.9"]).toMatch(/no word in common with the need "Type 2 Diabetes"/);
    // calibration (the canary E11.9 is also a seed: asked twice) + one lookup per seed
    expect(f.conceptCalls()).toHaveLength(5);
    expect(f.conceptCalls()[0]).toContain("/source/ICD10CM/E11.9?");
    expect(logs(db, "packet_promoted")).toHaveLength(1);
    noKeyAnywhere(db, rpc);
  });

  it("holds a verified packet that nothing in spehr waits for: it stays a draft and the hold is logged", async () => {
    // "Hypertension" is waited for (dep-htn); a differently named set is not
    const { db } = makeDb([hypertension({ title: "High blood pressure" })]);
    const clock = { t: T0 };
    const f = mockFetch({ expand: { "38341003": 2105 } });
    await promote(db, f, clock);
    clock.t = T0 + MIN;
    expect(await verify(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    clock.t = T0 + 2 * MIN;
    expect(await promote(db, f, clock)).toMatchObject({ advanced: 0, heldNoUse: 1 });
    expect(pk(db)[0].status).toBe("draft");
    expect(logs(db, "packet_held_no_use")).toHaveLength(1);
  });

  it("takes an ICD-10 packet all the way: promoted -> verified -> advanced to Ready to author", async () => {
    const { db, rpc } = makeDb([diabetes()]);
    const clock = { t: T0 };
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS } });
    await promoteU(db, f, clock);
    clock.t = T0 + 2 * MIN;
    expect(await verifyU(db, f, clock)).toMatchObject({ attempted: 1, passed: 1, failed: 0 });
    expect(pk(db)[0].verification.versions.umls).toBe(UMLS_VERSION);
    clock.t = T0 + 3 * MIN;
    expect(await promoteU(db, f, clock)).toMatchObject({ advanced: 1 });
    expect(pk(db)[0].status).toBe("ready_to_author");
    noKeyAnywhere(db, rpc);
  });

  it("the HRRP-shaped draft (ICD-10 extensional, seeds whose names share words with the title) promotes and then verifies", async () => {
    const title = "CMS Hospital Readmissions Reduction Program (HRRP) Conditions";
    const { db, rpc } = makeDb(
      [
        draft({
          id: "hrrp",
          slug: "hrrp-conditions",
          title,
          patient_impact: 3,
          code_system: "ICD-10",
          unverified_codes: [
            seed("I50.9", "Heart failure, unspecified"),
            seed("J18.9", "Pneumonia, unspecified organism"),
            seed("Y92.230", "Patient room in hospital"),
            seed("Y92.238", "Other place in hospital"),
          ],
        }),
      ],
      { value_set_dependencies: [{ id: DEP1, value_set_name: title, value_set_id: null }] },
    );
    const f = umls({
      concepts: {
        ICD10CM: {
          "I50.9": { name: "Heart failure, unspecified" },
          "J18.9": { name: "Pneumonia, unspecified organism" },
          "Y92.230": {
            name: "Patient room in hospital as the place of occurrence of the external cause",
          },
          "Y92.238": {
            name: "Other place in hospital as the place of occurrence of the external cause",
          },
        },
      },
    });
    const clock = { t: T0 };
    expect(await promoteU(db, f, clock)).toMatchObject({ promoted: 1, blocked: 0 });
    const p = pk(db)[0];
    expect(p.codes.map((c: Row) => c.code)).toEqual(["Y92.230", "Y92.238"]);
    // the relevance guard is the same as for every other system: disease names that share no word
    // with the title stay with the person
    expect(p.unverified_codes.map((c: Row) => c.code)).toEqual(["I50.9", "J18.9"]);
    expect(p.consumer_ref.dependency_ids).toEqual([DEP1]);
    clock.t = T0 + MIN;
    expect(await verifyU(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    clock.t = T0 + 2 * MIN;
    expect(await promoteU(db, f, clock)).toMatchObject({ advanced: 1 });
    noKeyAnywhere(db, rpc);
  });

  it("an HRRP draft whose seeds are only disease names is blocked as unrelated (the guard is unchanged)", async () => {
    const { db } = makeDb([
      draft({
        id: "hrrp",
        slug: "hrrp-conditions",
        title: "CMS Hospital Readmissions Reduction Program (HRRP) Conditions",
        code_system: "ICD-10",
        unverified_codes: [seed("I50.9", "Heart failure"), seed("J18.9", "Pneumonia")],
      }),
    ]);
    const f = umls({
      concepts: {
        ICD10CM: {
          "I50.9": { name: "Heart failure, unspecified" },
          "J18.9": { name: "Pneumonia, unspecified organism" },
        },
      },
    });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1, promoted: 0 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(
      /^Seed codes are unrelated to the need/,
    );
    expect(pk(db)[0].codes).toEqual([]);
  });

  it("when the only relevant seeds are obsolete the packet is blocked and the reason says which", async () => {
    const { db } = makeDb([diabetes({ unverified_codes: [seed("E11.8", "Type 2 diabetes")] })]);
    const out = await promoteU(db, umls({ concepts: { ICD10CM: ICD_SEEDS } }), { t: T0 });
    expect(out).toMatchObject({ blocked: 1, promoted: 0 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(
      /not active in ICD-10-CM \(Type 2 diabetes E11\.8: obsolete in ICD-10-CM/,
    );
  });

  it("an unknown seed (404) is not promoted", async () => {
    const { db } = makeDb([diabetes({ unverified_codes: [seed("E11.99", "Type 2 diabetes")] })]);
    const out = await promoteU(db, umls({ concepts: { ICD10CM: ICD_SEEDS } }), { t: T0 });
    expect(out.blocked).toBe(1);
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/E11\.99: not found in ICD-10-CM/);
  });

  it("a dotless seed (E119) is not an ICD-10-CM code as written: it is left for a person, not corrected", async () => {
    const { db } = makeDb([
      diabetes({
        unverified_codes: [seed("E11.9", "Type 2 diabetes"), seed("E119", "Type 2 diabetes")],
      }),
    ]);
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS } });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ promoted: 1 });
    const p = pk(db)[0];
    expect(p.codes.map((c: Row) => c.code)).toEqual(["E11.9"]);
    expect(p.unverified_codes[0]).toMatchObject({ code: "E119" });
    expect(p.unverified_codes[0].note).toMatch(
      /not a valid ICD-10-CM code \(uppercase, with the dot/,
    );
    expect(f.calls.some((u) => u.includes("E119"))).toBe(false);
  });

  it("keeps a code system version a person already entered", async () => {
    const { db } = makeDb([diabetes({ code_system_version: "ICD-10-CM FY2027" })]);
    await promoteU(db, umls({ concepts: { ICD10CM: ICD_SEEDS } }), { t: T0 });
    expect(pk(db)[0].code_system_version).toBe("ICD-10-CM FY2027");
    expect(pk(db)[0].consumer_ref.promotion.versions.umls).toBe(UMLS_VERSION);
  });
});

describe("promotion: LOINC, HCPCS and MedDRA via UMLS", () => {
  it("LOINC promotes the relevant active seed (extensional)", async () => {
    const { db } = makeDb([
      draft({
        id: "l1",
        slug: "glucose",
        title: "Glucose",
        code_system: "LOINC",
        unverified_codes: [seed("2345-7", "Glucose"), seed("4548-4", "Hemoglobin A1c")],
      }),
    ]);
    const f = umls({
      concepts: { LNC: { "2345-7": { name: "Glucose [Mass/volume] in Serum or Plasma" } } },
    });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ promoted: 1 });
    const p = pk(db)[0];
    expect(p.codes).toEqual([
      expect.objectContaining({
        code: "2345-7",
        display: "Glucose [Mass/volume] in Serum or Plasma",
      }),
    ]);
    expect(p.code_system_version).toBe("UMLS 2026AB (LNC)");
    expect(p.unverified_codes.map((c: Row) => c.code)).toEqual(["4548-4"]);
  });

  it("HCPCS promotes the relevant active seed", async () => {
    const { db } = makeDb([
      draft({
        id: "h1",
        slug: "flu",
        title: "Influenza vaccine administration",
        code_system: "HCPCS",
        unverified_codes: [seed("G0008", "Influenza vaccine administration")],
      }),
    ]);
    expect(await promoteU(db, umls(), { t: T0 })).toMatchObject({ promoted: 1 });
    expect(pk(db)[0].codes[0]).toMatchObject({
      code: "G0008",
      display: "Administration of influenza virus vaccine",
    });
  });

  it.each([401, 403])(
    "MedDRA with a key that is not licensed (HTTP %i): BLOCKED with the license reason; not promoted, not failed, no code written",
    async (status) => {
      const { db, rpc } = makeDb([
        draft({
          id: "m1",
          slug: "nausea",
          title: "Nausea",
          code_system: "MedDRA",
          unverified_codes: [seed("10028813", "Nausea")],
        }),
      ]);
      const f = umls({ deny: { MDR: status } });
      const out = await promoteU(db, f, { t: T0 });
      expect(out).toMatchObject({ attempted: 1, blocked: 1, promoted: 0, inconclusive: 0 });
      const p = pk(db)[0];
      expect(p.consumer_ref.promotion).toMatchObject({ status: "blocked" });
      expect(p.consumer_ref.promotion.reason).toMatch(
        new RegExp(`^UMLS key is not licensed for MDR \\(HTTP ${status}\\)`),
      );
      expect(p.codes).toEqual([]);
      expect(p.verification_status).toBe("pending");
      expect(f.conceptCalls()).toHaveLength(1); // the calibration only
      expect(logs(db, "packet_promotion_blocked")).toHaveLength(1);
      noKeyAnywhere(db, rpc);
    },
  );

  it("a refusal that appears only on a real seed (the canary answered) also blocks", async () => {
    const { db } = makeDb([
      draft({
        id: "h1",
        slug: "flu",
        title: "Pneumococcal vaccine administration",
        code_system: "HCPCS",
        unverified_codes: [seed("G0009", "Pneumococcal vaccine administration")],
      }),
    ]);
    const f = umls({
      override: (u) =>
        u.includes("/G0009?") ? { status: 403, json: async () => null } : undefined,
    });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1, promoted: 0 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/UMLS key is not licensed for HCPCS/);
  });

  it("without a UMLS key these systems are blocked as before, with no request; other systems keep the old text", async () => {
    const { db } = makeDb([
      draft({ id: "a", slug: "a", code_system: "MedDRA" }),
      draft({ id: "b", slug: "b", code_system: "CVX" }),
      draft({ id: "c", slug: "c", code_system: "ICD-10-PCS" }),
    ]);
    const f = umls();
    const out = await promote(db, f as never, { t: T0 }); // no umlsApiKey
    expect(out).toMatchObject({ blocked: 3 });
    const reason = (id: string) => pk(db).find((r) => r.id === id)?.consumer_ref.promotion.reason;
    expect(reason("a")).toBe(
      "No authoritative automatic check for MedDRA yet (no UMLS API key is configured): a person must complete this packet.",
    );
    expect(reason("b")).toBe(
      "No authoritative automatic check for CVX yet: a person must complete this packet.",
    );
    expect(f.calls).toEqual([]);
    // with a key, ICD-10-PCS and CVX are still not a UMLS source this engine checks, so their text
    // (and the fact that they cost no request) is unchanged; MedDRA now goes to UMLS
    const again = await promoteU(db, f, { t: T0 + 25 * H });
    expect(again.blocked).toBe(1); // only MedDRA's reason changed
    expect(reason("a")).not.toMatch(/no UMLS API key/);
    expect(reason("b")).toBe(
      "No authoritative automatic check for CVX yet: a person must complete this packet.",
    );
    expect(reason("c")).toBe(
      "No authoritative automatic check for ICD-10-PCS yet: a person must complete this packet.",
    );
    // only MedDRA's calibration lookup went out (its RxNorm-shaped seed is not a MedDRA code)
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toContain("/source/MDR/10019211?");
  });
});

describe("promotion: trouble is inconclusive and writes nothing", () => {
  it.each([
    ["HTTP 429", () => ({ status: 429, json: async () => null })],
    ["HTTP 503", () => ({ status: 503, json: async () => null })],
    ["a network error", () => new Error("fetch failed")],
    ["an unexpected shape", () => ({ status: 200, json: async () => ({ nope: 1 }) })],
  ])("%s on a seed -> inconclusive, no RPC, no log; the next cycle promotes", async (_l, make) => {
    const { db, rpc } = makeDb([
      diabetes({ unverified_codes: [seed("E11.9", "Type 2 diabetes")] }),
    ]);
    const clock = { t: T0 };
    let on = true;
    const f = umls({
      concepts: { ICD10CM: ICD_SEEDS },
      override: (u) =>
        on && u.includes("/E11.9?") && f.conceptCalls().length > 1 ? (make() as never) : undefined,
    });
    const out = await promoteU(db, f, clock);
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, promoted: 0, blocked: 0 });
    expect(rpc.calls).toEqual([]);
    expect(logs(db)).toEqual([]);
    expect(pk(db)[0].consumer_ref.promotion).toBeUndefined();
    on = false;
    clock.t = T0 + 10 * MIN;
    expect(await promoteU(db, f, clock)).toMatchObject({ promoted: 1, inconclusive: 0 });
  });

  it("a calibration that fails (canary obsolete / 404 / 503) is inconclusive for the whole system: nothing is judged", async () => {
    for (const opts of [
      { concepts: { ICD10CM: { ...ICD_SEEDS, "E11.9": { name: "x", obsolete: true } } } },
      { noCanaries: true, concepts: { ICD10CM: { "E11.8": ICD_SEEDS["E11.8"] } } },
      {
        override: (u: string) =>
          u.includes("/E11.9?") ? { status: 503, json: async () => null } : undefined,
      },
    ] as UmlsMockOpts[]) {
      const { db, rpc } = makeDb([
        diabetes({ unverified_codes: [seed("E11.8", "Type 2 diabetes")] }),
      ]);
      const f = umls(opts);
      const out = await promoteU(db, f, { t: T0 });
      expect(out).toMatchObject({ inconclusive: 1, promoted: 0, blocked: 0 });
      expect(rpc.calls).toEqual([]);
      expect(f.conceptCalls().some((u) => u.includes("/E11.8?"))).toBe(false);
    }
  });

  it("a thrown fetch error that quotes the key leaves no trace of it anywhere", async () => {
    const { db, rpc } = makeDb([diabetes()]);
    const warned: unknown[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => warned.push(a);
    try {
      const f = umls({
        override: (u) => new Error(`request to ${u} failed; token ${UMLS_KEY}`),
      });
      const out = await promoteU(db, f, { t: T0 });
      expect(out).toMatchObject({ inconclusive: 1, promoted: 0 });
    } finally {
      console.warn = orig;
    }
    expect(rpc.calls).toEqual([]);
    expect(JSON.stringify(warned)).not.toContain(UMLS_KEY);
    noKeyAnywhere(db, rpc);
  });
});

describe("promotion: intensional descendant-or-self rules over ICD-10-CM via UMLS (hierarchy support switched on)", () => {
  switchOnUmlsHierarchy();
  const CRITERIA =
    "Includes ICD-10-CM code E11 (Type 2 diabetes mellitus) and all of its hierarchical descendant codes.";
  const rulePacket = (over: Row = {}) =>
    draft({
      id: "r1",
      slug: "t2dm-rule",
      title: "Type 2 Diabetes",
      patient_impact: 40,
      code_system: "ICD-10-CM",
      definition_type: "intensional",
      purpose: { ...PURPOSE, inclusion_criteria: CRITERIA },
      unverified_codes: [seed("E11", "Type 2 diabetes mellitus")],
      ...over,
    });
  const E11 = { ...ICD_SEEDS, E11: { name: "Type 2 diabetes mellitus" } };

  it("records the rule with the live descendant count (self included), the root seed leaves unverified_codes, and verification then passes", async () => {
    const { db, rpc } = makeDb([rulePacket()]);
    const clock = { t: T0 };
    const f = umls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 120 } });
    expect(await promoteU(db, f, clock)).toMatchObject({ promoted: 1, blocked: 0 });
    const p = pk(db)[0];
    expect(p.consumer_ref.rule).toEqual({
      type: "descendant-or-self",
      code: "E11",
      display: "Type 2 diabetes mellitus",
      expansion_total: 121,
    });
    expect(p.codes).toEqual([]);
    expect(p.unverified_codes).toEqual([]);
    expect(p.code_system_version).toBe(UMLS_VERSION);
    expect(p.consumer_ref.promotion.versions).toEqual({ umls: UMLS_VERSION });
    // 120 descendants: pages of 50, 50 and 20; the short page ends it
    expect(f.descendantCalls()).toHaveLength(3);
    clock.t = T0 + MIN;
    expect(await verifyU(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    expect(pk(db)[0].verification.checks.map((c: Row) => c.name)).toEqual(
      expect.arrayContaining(["intensional_root_active", "intensional_expansion"]),
    );
    clock.t = T0 + 2 * MIN;
    expect(await promoteU(db, f, clock)).toMatchObject({ advanced: 1 });
    noKeyAnywhere(db, rpc);
  });

  it("the bound is inclusive: 4999 descendants (5000 with the root) promote", async () => {
    const { db } = makeDb([rulePacket()]);
    const f = umls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 4999 } });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ promoted: 1 });
    expect(pk(db)[0].consumer_ref.rule.expansion_total).toBe(5000);
  });

  it("OVER 5000 concepts is blocked, with the number counted in the reason; nothing but the block is written", async () => {
    const { db, rpc } = makeDb([rulePacket()]);
    const f = umls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 5000 } });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1, promoted: 0 });
    const p = pk(db)[0];
    expect(p.consumer_ref.promotion.reason).toMatch(
      /expands to more than 5000 ICD-10-CM concepts \(5001 counted before stopping\)/,
    );
    expect(p.consumer_ref.rule).toBeUndefined();
    expect(Object.keys(rpc.calls[0].args.p_patch)).toEqual(["consumer_ref"]);
    // it stopped paging as soon as the cap was passed
    expect(f.descendantCalls().length).toBeLessThanOrEqual(101);
  });

  it("a truncated pagination (the list never ends) is blocked with the page and concept counts", async () => {
    const { db } = makeDb([rulePacket()]);
    const f = umls({
      concepts: { ICD10CM: E11 },
      descendants: { "ICD10CM:E11": { endless: true } },
    });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1, promoted: 0 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(
      /could not be counted completely: UMLS was still returning descendants after 105 pages \(50 counted\)/,
    );
    expect(f.descendantCalls()).toHaveLength(UMLS_DESCENDANT_MAX_PAGES);
  });

  it("a descendants error (503, 429, a network error) is inconclusive: no write", async () => {
    for (const make of [
      () => ({ status: 503, json: async () => null }),
      () => ({ status: 429, json: async () => null }),
      () => new Error("fetch failed"),
    ]) {
      const { db, rpc } = makeDb([rulePacket()]);
      const f = umls({
        concepts: { ICD10CM: E11 },
        override: (u) => (u.includes("/descendants") ? (make() as never) : undefined),
      });
      expect(await promoteU(db, f, { t: T0 })).toMatchObject({
        inconclusive: 1,
        promoted: 0,
        blocked: 0,
      });
      expect(rpc.calls).toEqual([]);
    }
  });

  it("a descendants refusal (403) is blocked with the license reason", async () => {
    const { db } = makeDb([rulePacket()]);
    const f = umls({
      concepts: { ICD10CM: E11 },
      override: (u) =>
        u.includes("/descendants") ? { status: 403, json: async () => null } : undefined,
    });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/UMLS key is not licensed for ICD10CM/);
  });

  it("an obsolete root, an unknown root and an unrelated root are blocked", async () => {
    const obsolete = makeDb([rulePacket()]);
    await promoteU(
      obsolete.db,
      umls({
        concepts: {
          ICD10CM: { ...ICD_SEEDS, E11: { name: "Type 2 diabetes mellitus", obsolete: true } },
        },
      }),
      { t: T0 },
    );
    expect(pk(obsolete.db)[0].consumer_ref.promotion.reason).toMatch(
      /root concept E11 is not active in ICD-10-CM: obsolete in ICD-10-CM/,
    );
    const unknown = makeDb([rulePacket()]);
    await promoteU(unknown.db, umls({ concepts: { ICD10CM: ICD_SEEDS } }), { t: T0 });
    expect(pk(unknown.db)[0].consumer_ref.promotion.reason).toMatch(
      /root concept E11 is not active/,
    );
    const unrelated = makeDb([
      rulePacket({ title: "Asthma", unverified_codes: [seed("I50.9", "x")] }),
    ]);
    await promoteU(unrelated.db, umls({ concepts: { ICD10CM: E11 } }), { t: T0 });
    expect(pk(unrelated.db)[0].consumer_ref.promotion.reason).toMatch(
      /root concept E11 \(Type 2 diabetes mellitus\) is unrelated to the need "Asthma"/,
    );
  });

  it("a root that IS the chart seed code is relevant even when its name shares no word with the title", async () => {
    const { db } = makeDb([rulePacket({ title: "Chronic hyperglycemia" })]);
    const f = umls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 3 } });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ promoted: 1 });
  });

  it("a rule whose purpose does not name a single ICD-10-CM root is blocked without a lookup", async () => {
    const { db } = makeDb([
      rulePacket({
        purpose: { ...PURPOSE, inclusion_criteria: "Includes diabetes and its descendants." },
      }),
    ]);
    const f = umls();
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/do not name a root concept/);
    expect(f.descendantCalls()).toEqual([]);
  });
});

describe("promotion: intensional rules over UMLS systems are blocked with the shipped configuration (hierarchy off)", () => {
  const CRITERIA =
    "Includes ICD-10-CM code E11 (Type 2 diabetes mellitus) and all of its hierarchical descendant codes.";
  it.each(["ICD-10-CM", "ICD-10", "MedDRA", "LOINC", "HCPCS", "CPT"])(
    "an intensional %s draft is blocked for a person: no lookup, no write but the block",
    async (system) => {
      const { db, rpc } = makeDb([
        draft({
          id: "r1",
          slug: "rule",
          title: "Type 2 Diabetes",
          code_system: system,
          definition_type: "intensional",
          purpose: { ...PURPOSE, inclusion_criteria: CRITERIA },
          unverified_codes: [seed("E11", "Type 2 diabetes mellitus")],
        }),
      ]);
      const f = umls({ concepts: { ICD10CM: { E11: { name: "Type 2 diabetes mellitus" } } } });
      expect(await promoteU(db, f, { t: T0 })).toMatchObject({ blocked: 1, promoted: 0 });
      const p = pk(db)[0];
      expect(p.consumer_ref.promotion.reason).toMatch(
        /^Only extensional .* sets can be promoted automatically \(a .* hierarchy rule is neither checked nor authored automatically\); this .* rule needs a person\.$/,
      );
      expect(p.consumer_ref.rule).toBeUndefined();
      expect(Object.keys(rpc.calls[0].args.p_patch)).toEqual(["consumer_ref"]);
      expect(f.calls).toEqual([]);
    },
  );
});

describe("parseDescendantRoot for UMLS sources", () => {
  it("parses one ICD-10-CM root, and keeps the strict rules", () => {
    const inc = (s: string) => ({ inclusion_criteria: s, exclusion_criteria: "" });
    expect(
      parseDescendantRoot(inc("Includes ICD-10-CM code E11.6 and all descendant codes"), "ICD10CM"),
    ).toEqual({ ok: true, code: "E11.6" });
    expect(
      parseDescendantRoot(inc("Includes concept E11 and all descendants."), "ICD10CM"),
    ).toEqual({ ok: true, code: "E11" });
    expect(
      parseDescendantRoot(inc("Includes code E11 and code E10 and all descendants"), "ICD10CM"),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/more than one concept/) });
    expect(
      parseDescendantRoot(inc("Includes code E11 and all descendants, excluding E11.9"), "ICD10CM"),
    ).toMatchObject({ ok: false });
    expect(parseDescendantRoot(inc("Includes code E11 and its children"), "ICD10CM")).toMatchObject(
      { ok: false, reason: expect.stringMatching(/do not say "descendant"/) },
    );
    expect(
      parseDescendantRoot(inc("Includes code e11 and all descendants"), "ICD10CM"),
    ).toMatchObject({ ok: false });
    expect(
      parseDescendantRoot(
        {
          inclusion_criteria: "Includes code E11 and all descendants",
          exclusion_criteria: "Excludes E11.9",
        },
        "ICD10CM",
      ),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/other numbers \(E11\.9\)/) });
    expect(
      parseDescendantRoot(inc("Includes term 10027599 and all descendant terms"), "MDR"),
    ).toEqual({ ok: true, code: "10027599" });
    expect(
      parseDescendantRoot(inc("Includes code 4548-4 and all descendants"), "LNC"),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/no hierarchy rule/) });
    // the SNOMED form is untouched
    expect(
      parseDescendantRoot(
        inc(
          "Includes SNOMED CT concept 38341003 (Hypertension) and all of its hierarchical descendant concepts.",
        ),
      ),
    ).toEqual({ ok: true, code: "38341003" });
  });
});

describe("promotion: UMLS wiring in the cycle", () => {
  it("the edge opt-in with a UMLS key promotes an ICD-10 draft and verifies it in one cycle; without the key it is blocked", async () => {
    const dep = { id: DEP1, value_set_name: "Type 2 Diabetes", value_set_id: null };
    const { db, rpc } = makeDb([diabetes({ patient_impact: 3 })], {
      value_set_dependencies: [dep],
    });
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS } });
    const base = { fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0, snomedFhirBase: TX };
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      promotePackets: { ...base, umlsApiKey: UMLS_KEY },
      verifyPackets: { ...base, umlsApiKey: UMLS_KEY },
    });
    expect(out.packetPromotion).toMatchObject({ promoted: 1 });
    expect(out.packetVerification).toMatchObject({ attempted: 1, passed: 1 });
    noKeyAnywhere(db, rpc);

    const off = makeDb([diabetes({ patient_impact: 3 })], { value_set_dependencies: [dep] });
    const out2 = await runAutoTerminologistCycle(off.db as never, "holder", {
      promotePackets: base,
      verifyPackets: base,
    });
    expect(out2.packetPromotion).toMatchObject({ promoted: 0, blocked: 1 });
    expect(pk(off.db)[0].consumer_ref.promotion.reason).toMatch(/no UMLS API key is configured/);
  });
});

describe("promotion: the UMLS release label", () => {
  it("falls back to the dated text when the response carries no release link", async () => {
    const { db } = makeDb([diabetes()]);
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS }, release: null });
    expect(await promoteU(db, f, { t: T0 })).toMatchObject({ promoted: 1 });
    expect(pk(db)[0].code_system_version).toBe("UMLS current release (ICD10CM) checked 2026-12-04");
    expect(pk(db)[0].consumer_ref.promotion.versions.umls).toBe(
      "UMLS current release (ICD10CM) checked 2026-12-04",
    );
  });

  it("uses the release id the calibration response names", async () => {
    const { db } = makeDb([diabetes()]);
    const f = umls({ concepts: { ICD10CM: ICD_SEEDS }, release: "2026AA" });
    await promoteU(db, f, { t: T0 });
    expect(pk(db)[0].code_system_version).toBe("UMLS 2026AA (ICD10CM)");
  });
});

/* ================== purpose text is rewritten at promotion ================== */

describe("promotion: the four purpose fields are publishable as written", () => {
  const PLACEHOLDER = {
    clinical_focus:
      'The purpose of this value set is to represent RxNorm concepts for "Allergen-class coverage for "Apixaban"" for CDS use flagged by Auto Terminologist · Proactive Sweep. A human steward should refine this description.',
    data_element_scope: "Medication, Administered or Medication, Order",
    inclusion_criteria: "Includes the explicitly reviewed RxNorm concept(s) (e.g., apixaban).",
    exclusion_criteria: "Excludes inactive/retired concepts.",
  };
  const noPlaceholder = (purpose: Row) => {
    for (const v of Object.values(purpose as Record<string, string>)) {
      expect(v).not.toMatch(/[^\x20-\x7E]/);
      expect(v).not.toMatch(
        /Condition coverage for|Allergen-class coverage for|Drug-Allergy coverage for|Auto Terminologist|Proactive Sweep|flagged by|A human steward should refine|\(e\.g\.,|Not validated/i,
      );
    }
  };

  it("extensional: written with the confirmed codes, in the SAME single packet_update_fields call", async () => {
    const { db, rpc } = makeDb([draft({ title: "Apixaban · test", purpose: PLACEHOLDER })]);
    const out = await promote(db, mockFetch(), { t: T0 });
    expect(out).toMatchObject({ promoted: 1 });
    expect(rpc.calls).toHaveLength(1);
    const patch = rpc.calls[0].args.p_patch;
    expect(patch.purpose).toEqual({
      clinical_focus:
        "Medications and substances in the Apixaban, test class (RxNorm), used in SPEHR to detect drug-allergy conflicts in clinical decision support.",
      data_element_scope: "Medication, Administered or Medication, Order",
      inclusion_criteria: "Includes RxNorm concept 1364430 (apixaban).",
      exclusion_criteria: "Excludes inactive and retired concepts.",
    });
    // the old placeholder was an allergen-class request, so the allergen template applies
    expect(patch.title).toBe("Apixaban, test"); // a title VSAC rejects is repaired in the same call
    noPlaceholder(pk(db)[0].purpose);
    expect(pk(db)[0].purpose).toEqual(patch.purpose);
  });

  it("extensional condition: 'concept for {title lowercased}' and a Diagnosis, Active scope", async () => {
    const { db } = makeDb([
      draft({
        purpose: {
          ...PLACEHOLDER,
          clinical_focus: 'concepts for "Condition coverage for "Apixaban"" flagged by X',
          data_element_scope: "Diagnosis, Active",
        },
      }),
    ]);
    await promote(db, mockFetch(), { t: T0 });
    const p = pk(db)[0].purpose;
    expect(p.clinical_focus).toBe(
      "RxNorm concept for apixaban, used in SPEHR for clinical decision support, diagnosis coding and population reporting.",
    );
    expect(p.data_element_scope).toBe("Diagnosis, Active");
    noPlaceholder(p);
  });

  it("intensional rule: names the root as the authoritative terminology reports it", async () => {
    const { db } = makeDb([
      hypertension({
        purpose: {
          ...PLACEHOLDER,
          clinical_focus:
            'The purpose of this value set is to represent SNOMED CT concepts for "Condition coverage for "Hypertension"" for CDS use flagged by Auto Terminologist \u00B7 Proactive Sweep.',
          data_element_scope: "Diagnosis, Active",
          inclusion_criteria: HYPERTENSION_CRITERIA,
        },
      }),
    ]);
    const out = await promote(db, mockFetch({ expand: { "38341003": 2105 } }), { t: T0 });
    expect(out).toMatchObject({ promoted: 1 });
    const p = pk(db)[0].purpose;
    expect(p).toEqual({
      clinical_focus:
        "SNOMED CT diagnosis concepts for Hypertension, used in SPEHR for clinical decision support, diagnosis coding and population reporting. Defined as the concept Hypertension and all of its descendants.",
      data_element_scope: "Diagnosis, Active",
      inclusion_criteria: HYPERTENSION_CRITERIA,
      exclusion_criteria: "Excludes inactive and retired concepts.",
    });
    noPlaceholder(p);
  });

  it("a promoted packet passes verification's text checks, and the content hash still matches (so it advances)", async () => {
    const { db } = makeDb([draft({ purpose: PLACEHOLDER })]);
    const clock = { t: T0 };
    await promote(db, mockFetch(), clock);
    clock.t = T0 + MIN;
    await verify(db, mockFetch(), clock);
    const p = pk(db)[0];
    const names = (p.verification.checks as Array<{ name: string; ok: boolean }>)
      .filter((c) => c.name === "vsac_text_safe" || c.name === "purpose_publishable")
      .map((c) => `${c.name}:${c.ok}`);
    expect(names.sort()).toEqual(["purpose_publishable:true", "vsac_text_safe:true"]);
    expect(p.consumer_ref.promotion.content_hash).toBe(promotionContentHash(p));
  });
});

describe("promotion: UMLS systems use the same purpose templates and text sanitiser", () => {
  const STALE = {
    clinical_focus:
      'concepts for "Type 2 Diabetes" flagged by Auto Terminologist · Proactive Sweep.',
    data_element_scope: "Diagnosis",
    inclusion_criteria: "Includes the explicitly reviewed concept(s) (e.g., E11.9).",
    exclusion_criteria: "Excludes inactive/retired concepts.",
  };
  const ASCII_ONLY = /^[\x20-\x7E]*$/;

  it("the purpose and title are rewritten in the SAME single packet_update_fields call, ASCII-only, with the UMLS display; the content hash matches so the packet advances", async () => {
    const { db, rpc } = makeDb([diabetes({ title: "Type 2 Diabetes · test", purpose: STALE })]);
    const clock = { t: T0 };
    const f = umls({
      concepts: {
        ICD10CM: {
          ...ICD_SEEDS,
          "E11.9": { name: "Type 2 diabetes mellitus without complications – “stable”" },
        },
      },
    });
    expect(await promoteU(db, f, clock)).toMatchObject({ promoted: 1 });
    expect(rpc.calls).toHaveLength(1);
    const patch = rpc.calls[0].args.p_patch;
    expect(Object.keys(patch).sort()).toEqual([
      "code_system_version",
      "codes",
      "consumer_ref",
      "purpose",
      "title",
      "unverified_codes",
    ]);
    expect(patch.title).toBe("Type 2 Diabetes, test");
    expect(patch.purpose.inclusion_criteria).toBe(
      'Includes ICD-10 concept E11.9 (Type 2 diabetes mellitus without complications - "stable").',
    );
    expect(patch.purpose.clinical_focus).toMatch(
      /^ICD-10 concept for type 2 diabetes, test, used in SPEHR/,
    );
    expect(patch.purpose.exclusion_criteria).toBe("Excludes inactive and retired concepts.");
    for (const v of Object.values(patch.purpose as Record<string, string>)) {
      expect(v).toMatch(ASCII_ONLY);
      expect(v).not.toMatch(
        /Auto Terminologist|Proactive Sweep|flagged by|\(e\.g\.,|Not validated/i,
      );
    }
    clock.t = T0 + MIN;
    expect(await verifyU(db, f, clock)).toMatchObject({ passed: 1, failed: 0 });
    const p = pk(db)[0];
    expect(
      (p.verification.checks as Array<{ name: string; ok: boolean }>)
        .filter((c) => c.name === "vsac_text_safe" || c.name === "purpose_publishable")
        .map((c) => `${c.name}:${c.ok}`)
        .sort(),
    ).toEqual(["purpose_publishable:true", "vsac_text_safe:true"]);
    expect(p.consumer_ref.promotion.content_hash).toBe(promotionContentHash(p));
    clock.t = T0 + 2 * MIN;
    expect(await promoteU(db, f, clock)).toMatchObject({ advanced: 1 });
    expect(JSON.stringify(rpc.calls)).not.toContain(UMLS_KEY);
  });

  it("a blocked reason (the license refusal included) is sanitised text too", async () => {
    const { db } = makeDb([
      draft({
        id: "m1",
        slug: "nausea",
        title: "Nausea",
        code_system: "MedDRA",
        unverified_codes: [seed("10028813", "Nausea")],
      }),
    ]);
    await promoteU(db, umls({ deny: { MDR: 403 } }), { t: T0 });
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(ASCII_ONLY);
    expect(pk(db)[0].consumer_ref.promotion.reason).toMatch(/^UMLS key is not licensed for MDR/);
  });

  it("a verification run over a UMLS packet whose purpose is placeholder text fails purpose_publishable, like any other system", async () => {
    const db = makeFakeDb({
      vsac_authoring_packets: [
        {
          id: "p9",
          slug: "t2dm",
          source: "auto",
          status: "draft",
          title: "Type 2 Diabetes",
          patient_impact: 30,
          consumer_ref: { dependency_names: [], files: [] },
          purpose: { ...STALE, inclusion_criteria: "Includes E11.9." },
          code_system: "ICD-10",
          code_system_version: "UMLS 2026AB (ICD10CM)",
          definition_type: "extensional",
          grouping_oids: [],
          codes: [{ code: "E11.9", display: "x", validated: true }],
          excluded_codes: [],
          unverified_codes: [],
          clinical_questions: [],
          verification_status: "pending",
          verification: {},
          verified_at: null,
          updated_at: "2026-12-04T00:00:00.000000+00:00",
        },
      ],
      value_set_dependencies: [],
      custom_value_sets: [],
    });
    const out = await verifyU(db, umls({ concepts: { ICD10CM: ICD_SEEDS } }), { t: T0 });
    expect(out).toMatchObject({ failed: 1, passed: 0 });
    expect(JSON.stringify(db.tables.vsac_authoring_packets[0].verification.failures)).toMatch(
      /placeholder text/,
    );
  });
});

/* ================== expected expansion (what VSAC should report) ================== */

import {
  expandSnomedRuleReference,
  makeHttpEnv,
} from "../../supabase/functions/_shared/vsac-packet-verification";

describe("expandSnomedRuleReference", () => {
  const source = {
    base: TX,
    version: "http://snomed.info/sct/900000000000207008/version/20260701",
  } as unknown as Parameters<typeof expandSnomedRuleReference>[0];
  const respond = (byEdition: Record<string, unknown>) => async (url: string) => {
    const vs = decodeURIComponent(new URL(url).searchParams.get("url") ?? "");
    const key = vs.includes("731000124108") ? "us" : "intl";
    const body = byEdition[key];
    return body === undefined
      ? new Response("no", { status: 500 })
      : new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
  };
  const vsBody = (codes: string[], total = codes.length) => ({
    resourceType: "ValueSet",
    expansion: { total, contains: codes.map((c) => ({ code: c, display: `Display ${c}` })) },
  });
  const env = (f: (u: string) => Promise<Response>) =>
    makeHttpEnv({ fetchImpl: f as never, sleep: async () => {}, rateGapMs: 0 });

  it("returns both editions, the lists, and the concepts only the US Edition adds", async () => {
    const out = await expandSnomedRuleReference(
      source,
      "235595009",
      "SNOMED CT International 20260701",
      env(respond({ intl: vsBody(["1", "2"]), us: vsBody(["1", "2", "3"]) })),
    );
    expect(out?.international).toMatchObject({
      total: 2,
      edition: "SNOMED CT International 20260701",
    });
    expect(out?.us?.total).toBe(3);
    expect(out?.us_only).toEqual([{ code: "3", display: "Display 3" }]);
  });

  it("keeps the total only, never a partial list, when the rule is larger than the list cap", async () => {
    const out = await expandSnomedRuleReference(
      source,
      "235595009",
      "SNOMED CT International 20260701",
      env(respond({ intl: vsBody(["1", "2"], 500), us: vsBody(["1", "2"], 501) })),
    );
    expect(out?.international.total).toBe(500);
    expect(out?.international.codes).toBeUndefined();
    expect(out?.us?.codes).toBeUndefined();
    expect(out?.us_only).toBeUndefined();
  });

  it("is best effort: the US Edition failing keeps the International side; both failing is null; it never throws", async () => {
    const intlOnly = await expandSnomedRuleReference(
      source,
      "235595009",
      "SNOMED CT International 20260701",
      env(respond({ intl: vsBody(["1"]) })),
    );
    expect(intlOnly?.international.total).toBe(1);
    expect(intlOnly?.us).toBeNull();
    const none = await expandSnomedRuleReference(
      source,
      "235595009",
      "SNOMED CT International 20260701",
      env(respond({})),
    );
    expect(none).toBeNull();
    const boom = await expandSnomedRuleReference(
      source,
      "235595009",
      "x",
      env(async () => {
        throw new Error("network down");
      }),
    );
    expect(boom).toBeNull();
    expect(
      await expandSnomedRuleReference({ ...source, base: "" }, "235595009", "x", env(respond({}))),
    ).toBeNull();
  });
});
