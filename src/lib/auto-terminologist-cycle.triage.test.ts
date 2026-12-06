/**
 * Auto Terminologist triage: every need is reused, upgraded (a new version of an existing value
 * set) or ordered new. Pure function matrix, then the draft pass against the in-memory database.
 * No network.
 */
import { describe, expect, it } from "vitest";
import {
  buildDraftPacketFromRequest,
  loadCoverage,
  normalizeVocabulary,
  runAutoTerminologistCycle,
  runVsacPacketDraftPass,
  selectPacketsToDraft,
  triageNeed,
  type CoverageEntry,
  type PacketCandidate,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { buildEntryChecklist } from "../../supabase/functions/_shared/vsac-packet-checklist";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";
import { coverageTokens } from "../../supabase/functions/_shared/auto-terminologist-cycle";

const OID = "2.16.840.1.113883.3.9999.1";
const SNOMED = "SNOMED CT";
const rid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const seed = (code: string, vocabulary = SNOMED, display = `Display ${code}`) => ({
  code,
  display,
  vocabulary,
});

function entry(over: Partial<CoverageEntry> & { name: string }): CoverageEntry {
  return {
    tokens: coverageTokens(over.name),
    codes: [],
    source: "library",
    oid: OID,
    vocabulary: SNOMED,
    upgradable: true,
    ...over,
  };
}
const codes = (...c: string[]) => c.map((code) => ({ code }));

describe("normalizeVocabulary", () => {
  it("treats the common spellings of one vocabulary as equal", () => {
    expect(normalizeVocabulary("SNOMED CT")).toBe(normalizeVocabulary("SNOMEDCT"));
    expect(normalizeVocabulary("SNOMEDCT_US")).toBe(normalizeVocabulary("snomed ct"));
    expect(normalizeVocabulary("http://snomed.info/sct")).toBe("snomedct");
    expect(normalizeVocabulary("ICD-10-CM")).toBe(normalizeVocabulary("ICD10CM"));
    expect(normalizeVocabulary("ICD-10")).toBe(normalizeVocabulary("ICD10CM"));
    expect(normalizeVocabulary("RxNorm")).toBe(normalizeVocabulary("RXNORM"));
    expect(normalizeVocabulary("ICD-10-PCS")).not.toBe(normalizeVocabulary("ICD-10-CM"));
    expect(normalizeVocabulary("")).toBe("");
    expect(normalizeVocabulary(null)).toBe("");
  });
});

describe("triageNeed (pure)", () => {
  const gerd = entry({ name: "GERD", codes: codes("1", "2", "3") });

  it("no match -> new", () => {
    const t = triageNeed("Asthma", [seed("99")], SNOMED, [gerd]);
    expect(t).toMatchObject({ disposition: "new", addCodes: [] });
    expect(t.matched).toBeUndefined();
    expect(t.reason).toBe("No value set in the library or in authoring covers this need.");
  });

  it("no coverage at all -> new", () => {
    expect(triageNeed("Asthma", [seed("99")], SNOMED, []).disposition).toBe("new");
  });

  it("published library set with every seed a member -> reuse", () => {
    const t = triageNeed("GERD", [seed("1"), seed("2")], SNOMED, [gerd]);
    expect(t.disposition).toBe("reuse");
    expect(t.matched).toBe(gerd);
    expect(t.addCodes).toEqual([]);
    expect(t.reason).toBe(
      `Covered by library value set 'GERD' (OID ${OID}); all seed codes are members.`,
    );
  });

  it("published library set lacking two same-vocabulary seeds -> upgrade with exactly those codes", () => {
    const t = triageNeed(
      "GERD",
      [seed("1"), seed("40", SNOMED, "Forty"), seed("41", SNOMED, "Forty-one")],
      SNOMED,
      [gerd],
    );
    expect(t.disposition).toBe("upgrade");
    expect(t.matched).toBe(gerd);
    expect(t.addCodes).toEqual([
      { code: "40", display: "Forty" },
      { code: "41", display: "Forty-one" },
    ]);
    expect(t.reason).toBe(
      `Library value set 'GERD' (OID ${OID}) lacks 2 code(s) seen in the chart: 40, 41.`,
    );
  });

  it("a rule-based set (descendants of a root, no listed codes) is reused, never upgraded by adding its own root", () => {
    const ruleSet = entry({
      name: "Chest pain",
      codes: [],
      ruleRoot: "29857009",
      source: "packet",
      status: "published",
    });
    const t = triageNeed("Chest pain", [seed("29857009", SNOMED, "chest pain")], SNOMED, [ruleSet]);
    expect(t.disposition).toBe("reuse");
    expect(t.addCodes).toEqual([]);
    expect(t.reason).toMatch(/defined by a rule \(descendants and self of 29857009\)/);
  });

  it("a set with no code list and no known rule root is still reused, never upgraded", () => {
    const t = triageNeed("GERD", [seed("40")], SNOMED, [entry({ name: "GERD", codes: [] })]);
    expect(t.disposition).toBe("reuse");
    expect(t.reason).toMatch(/rule rather than a code list/);
  });

  it("seed-code membership alone is never coverage: a different name with a member code is 'new'", () => {
    // was: "matches by seed-code membership even when the names differ" (old behaviour, retired)
    const t = triageNeed("Something else", [seed("1"), seed("77")], SNOMED, [gerd]);
    expect(t.disposition).toBe("new");
    expect(t.matched).toBeUndefined();
    expect(t.addCodes).toEqual([]);
  });

  it("only seeds of the entry's vocabulary count as missing; the rest are ignored", () => {
    const t = triageNeed("GERD", [seed("1"), seed("55555", "ICD-10-CM"), seed("40")], SNOMED, [
      gerd,
    ]);
    expect(t.addCodes.map((c) => c.code)).toEqual(["40"]);
  });

  it("normalised spellings compare equal (SNOMEDCT vs SNOMED CT, ICD10CM vs ICD-10-CM)", () => {
    const icd = entry({ name: "GERD", codes: codes("K21"), vocabulary: "ICD-10-CM" });
    expect(triageNeed("GERD", [seed("K21.9", "ICD10CM")], null, [icd]).disposition).toBe("upgrade");
    const sn = entry({ name: "GERD", codes: codes("1"), vocabulary: "SNOMEDCT" });
    expect(triageNeed("GERD", [seed("2", "SNOMED CT")], null, [sn]).disposition).toBe("upgrade");
  });

  it("falls back to the request vocabulary for a seed without one", () => {
    const t = triageNeed("GERD", [{ code: "40", display: "x" }], SNOMED, [gerd]);
    expect(t.disposition).toBe("upgrade");
  });

  it("vocabulary differs -> reuse, never an upgrade", () => {
    const t = triageNeed("GERD", [seed("40", "ICD-10-CM")], "ICD-10-CM", [gerd]);
    expect(t.disposition).toBe("reuse");
    expect(t.addCodes).toEqual([]);
    expect(t.reason).toMatch(/different vocabulary/);
  });

  it("unknown vocabulary (entry or seeds) -> reuse", () => {
    const noVocab = entry({ name: "GERD", codes: codes("1"), vocabulary: null });
    expect(triageNeed("GERD", [seed("40")], SNOMED, [noVocab]).disposition).toBe("reuse");
    const t = triageNeed("GERD", [{ code: "40" }], null, [gerd]);
    expect(t.disposition).toBe("reuse");
    expect(t.reason).toMatch(/not known/);
  });

  it.each(["authoring_in_vsac", "submitted_for_steward"])(
    "a packet still in %s cannot be revised -> reuse",
    (status) => {
      const p = entry({
        name: "GERD",
        source: "packet",
        status,
        oid: null,
        codes: codes("1"),
        upgradable: false,
      });
      const t = triageNeed("GERD", [seed("40")], SNOMED, [p]);
      expect(t.disposition).toBe("reuse");
      expect(t.reason).toMatch(/still being authored in VSAC/);
    },
  );

  it("a ready_to_author packet covers a name match and cannot be revised -> reuse, with a readable reason", () => {
    // Live case: a draft 'Essential hypertension' was ordered while 'Hypertension' waited in To author.
    const p = entry({
      name: "Hypertension",
      source: "packet",
      status: "ready_to_author",
      oid: null,
      codes: [],
      upgradable: false,
    });
    const t = triageNeed("Essential hypertension", [seed("59621000")], SNOMED, [p]);
    expect(t.disposition).toBe("reuse");
    expect(t.matched).toBe(p);
    expect(t.reason).toBe(
      "Covered by authoring packet 'Hypertension'; it is ready to be authored in VSAC (To author) and cannot be revised yet.",
    );
  });

  it("a library set with no OID cannot be revised -> reuse", () => {
    const t = triageNeed("GERD", [seed("40")], SNOMED, [
      entry({ name: "GERD", oid: null, upgradable: false }),
    ]);
    expect(t.disposition).toBe("reuse");
    expect(t.reason).toMatch(/no VSAC OID/);
  });

  it("a published packet with an OID missing a code -> upgrade", () => {
    const p = entry({
      name: "GERD",
      source: "packet",
      status: "published",
      codes: codes("1"),
    });
    const t = triageNeed("GERD", [seed("1"), seed("40")], SNOMED, [p]);
    expect(t).toMatchObject({ disposition: "upgrade", addCodes: [{ code: "40" }] });
    expect(t.reason).toMatch(/^Authoring packet 'GERD'/);
  });

  it("prefers the entry holding the most seeds, then a library set over a packet", () => {
    const lib = entry({ name: "GERD", codes: codes("1") });
    const pkt = entry({
      name: "GERD",
      source: "packet",
      status: "published",
      oid: "9.9.9",
      codes: codes("1", "40"),
    });
    expect(triageNeed("GERD", [seed("1"), seed("40")], SNOMED, [lib, pkt]).matched).toBe(pkt);
    expect(triageNeed("GERD", [seed("1")], SNOMED, [pkt, lib]).matched).toBe(lib);
  });

  it("lists at most 10 missing codes in the reason but returns all of them", () => {
    const many = Array.from({ length: 12 }, (_, i) => seed(String(100 + i)));
    const t = triageNeed("GERD", many, SNOMED, [gerd]);
    expect(t.addCodes).toHaveLength(12);
    expect(t.reason).toContain("lacks 12 code(s)");
    expect(t.reason).toContain("and 2 more");
  });

  it("does not mutate its inputs", () => {
    const seeds = [seed("1"), seed("40")];
    const before = JSON.stringify([seeds, gerd]);
    triageNeed("GERD", seeds, SNOMED, [gerd]);
    expect(JSON.stringify([seeds, gerd])).toBe(before);
  });
});

describe("loadCoverage fields", () => {
  it("carries oid, vocabulary, source and upgradable; a packet that is also a library row counts once", async () => {
    const db = makeFakeDb({
      custom_value_sets: [
        { id: "v1", name: "GERD", status: "published", oid: OID, vocabulary: SNOMED, codes: [] },
        { id: "v2", name: "Asthma", status: "published", oid: null, system: "RxNorm", codes: [] },
      ],
      vsac_authoring_packets: [
        // the library row's own packet: dropped, only the library entry stays
        {
          id: "p1",
          title: "GERD",
          status: "imported",
          vsac_oid: OID,
          code_system: SNOMED,
          custom_value_set_id: "v1",
          codes: [],
        },
        { id: "p2", title: "Sepsis", status: "published", vsac_oid: "1.2.3", code_system: "LOINC" },
        { id: "p3", title: "Stroke", status: "published", vsac_oid: null },
        { id: "p4", title: "Pneumonia", status: "authoring_in_vsac", vsac_oid: "4.5.6" },
        { id: "p5", title: "Anemia", status: "submitted_for_steward", vsac_oid: "4.5.7" },
        {
          id: "p6",
          title: "Gout",
          status: "bound",
          vsac_oid: "7.8.9",
          custom_value_set_id: "gone",
        },
      ],
    });
    const cov = (await loadCoverage(db))!;
    const by = (n: string) => cov.find((c) => c.name === n)!;
    expect(cov.filter((c) => c.name === "GERD")).toHaveLength(1);
    expect(by("GERD")).toMatchObject({
      source: "library",
      oid: OID,
      vocabulary: SNOMED,
      upgradable: true,
    });
    expect(by("Asthma")).toMatchObject({ oid: null, vocabulary: "RxNorm", upgradable: false });
    expect(by("Sepsis")).toMatchObject({
      source: "packet",
      oid: "1.2.3",
      vocabulary: "LOINC",
      upgradable: true,
    });
    expect(by("Stroke").upgradable).toBe(false);
    expect(by("Pneumonia").upgradable).toBe(false);
    expect(by("Anemia").upgradable).toBe(false);
    expect(by("Gout").upgradable).toBe(true);
  });

  it("ignores a revision packet: it carries only the codes to add, not the set", async () => {
    const db = makeFakeDb({
      vsac_authoring_packets: [
        {
          id: "p1",
          title: "GERD",
          status: "published",
          vsac_oid: OID,
          consumer_ref: { revises: { oid: OID, name: "GERD" } },
          codes: [{ code: "40" }],
        },
      ],
    });
    expect(await loadCoverage(db)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/*  The draft pass                                                     */
/* ------------------------------------------------------------------ */

const decisions = (db: FakeDb) => db.tables.terminology_decisions ?? [];
const packets = (db: FakeDb) => db.tables.vsac_authoring_packets ?? [];
const logs = (db: FakeDb) => db.tables.auto_terminologist_log ?? [];

function request(over: Row = {}): Row {
  return {
    id: rid(1),
    requesting_consumer: "Safety Alerts Engine",
    requested_name: 'Condition coverage for "GERD"',
    justification: "Patients with GERD",
    priority: "normal",
    vocabulary: SNOMED,
    seed_codes: [seed("1"), seed("40", SNOMED, "Forty"), seed("41", SNOMED, "Forty-one")],
    request_type: "create",
    status: "awaiting_steward",
    recommended_type: "extensional",
    requested_at: "2026-11-20T00:00:00Z",
    umls_candidates: {
      keyword: "GERD",
      hits: [{ code: "999", display: "A UMLS suggestion", vocabulary: SNOMED }],
    },
    known_vsac_candidates: [{ oid: "1.1.1", name: "Known" }],
    vsac_discovery_result: null,
    vsac_expansion_preview: null,
    ...over,
  };
}

const gerdSet = (over: Row = {}): Row => ({
  id: "v1",
  name: "GERD",
  status: "published",
  oid: OID,
  vocabulary: SNOMED,
  codes: [{ code: "1" }],
  ...over,
});

describe("draft pass: reuse", () => {
  const reuseDb = () =>
    makeFakeDb({
      terminology_requests: [request({ seed_codes: [seed("1")] })],
      custom_value_sets: [gerdSet()],
    });

  it("writes no packet and exactly one terminology_decisions row, and leaves the request alone", async () => {
    const db = reuseDb();
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 1, reused: 1, covered: 1, drafted: 0, upgrades: 0 });
    expect(packets(db)).toHaveLength(0);
    expect(decisions(db)).toHaveLength(1);
    expect(decisions(db)[0]).toMatchObject({
      decision: "reuse_existing",
      reason_code: "covered",
      decided_by: "auto-terminologist",
      request_id: rid(1),
      packet_id: null,
      rationale: `Covered by library value set 'GERD' (OID ${OID}); all seed codes are members.`,
    });
    expect(db.writes.map((w) => w.table)).toEqual(["terminology_decisions"]);
    expect(db.writes.filter((w) => w.table === "terminology_requests")).toHaveLength(0);
  });

  it("is idempotent: a second run reads but writes nothing", async () => {
    const db = reuseDb();
    await runVsacPacketDraftPass(db);
    const writes = db.writes.length;
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ reused: 1, drafted: 0 });
    expect(db.writes.length).toBe(writes);
    expect(decisions(db)).toHaveLength(1);
  });

  it("records one row per request, not per cycle", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({ seed_codes: [seed("1")] }),
        request({ id: rid(2), requested_name: "GERD again", seed_codes: [seed("1")] }),
      ],
      custom_value_sets: [gerdSet()],
    });
    await runVsacPacketDraftPass(db);
    await runVsacPacketDraftPass(db);
    expect(
      decisions(db)
        .map((d) => d.request_id)
        .sort(),
    ).toEqual([rid(1), rid(2)]);
  });

  it("a decision lookup failure skips the pass with no writes", async () => {
    const db = reuseDb();
    const failing = {
      ...db,
      from: (t: string) =>
        t === "terminology_decisions"
          ? {
              select: () => ({
                in: () => ({ in: async () => ({ data: null, error: { message: "boom" } }) }),
              }),
            }
          : db.from(t),
    };
    const out = await runVsacPacketDraftPass(failing as never);
    expect(out).toMatchObject({ skipped: "decision-lookup-failed", drafted: 0 });
    expect(db.writes).toHaveLength(0);
  });

  it("an unpublished library set does not reuse: the need is new", async () => {
    const db = makeFakeDb({
      terminology_requests: [request()],
      custom_value_sets: [gerdSet({ status: "draft" })],
    });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ reused: 0, newNeeds: 1, drafted: 1 });
    expect(decisions(db)).toHaveLength(0);
  });
});

describe("draft pass: upgrade", () => {
  const upgradeDb = (extra: Record<string, Row[]> = {}) =>
    makeFakeDb({
      terminology_requests: [request()],
      terminology_request_evidence: [{ id: "e1", request_id: rid(1), mrn: "A1" }],
      custom_value_sets: [gerdSet()],
      ...extra,
    });

  it("drafts a revision packet: revises, unverified add codes, empty codes, plain notes", async () => {
    const db = upgradeDb();
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({
      candidates: 1,
      reused: 0,
      drafted: 1,
      upgrades: 1,
      newNeeds: 0,
      admitted: 1,
    });
    expect(packets(db)).toHaveLength(1);
    const row = packets(db)[0];
    expect(row).toMatchObject({
      title: "GERD",
      status: "draft",
      source: "auto",
      codes: [],
      request_id: rid(1),
      definition_type: "extensional",
    });
    expect(row.consumer_ref.revises).toEqual({
      oid: OID,
      name: "GERD",
      source: "library",
      add_codes: [
        { code: "40", display: "Forty" },
        { code: "41", display: "Forty-one" },
      ],
    });
    expect(row.unverified_codes.map((c: Row) => c.code)).toEqual(["40", "41"]);
    // no UMLS suggestion, no reuse candidates, the already-present seed is not listed
    expect(row.reuse_candidates).toEqual([]);
    expect(row.notes).toContain(`NEW VERSION of GERD (${OID}): do not create a new value set.`);
    expect(row.entry_checklist.join("\n")).toContain("Do not create a new value set");
    expect(row.entry_checklist.join("\n")).not.toContain("Create a new value set named");
    expect(decisions(db)).toHaveLength(0);
    expect(logs(db).filter((l) => l.action === "packet_drafted")).toHaveLength(1);
    expect(logs(db)[0].message).toMatch(/NEW VERSION packet for 'GERD'/);
  });

  it("does not treat the revision's title as a duplicate of the set it revises (imported packet with the same title)", async () => {
    const db = upgradeDb({
      vsac_authoring_packets: [
        {
          id: "old",
          slug: "gerd-old",
          title: "GERD",
          status: "imported",
          source: "auto",
          vsac_oid: OID,
          custom_value_set_id: "v1",
          codes: [],
        },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 1, upgrades: 1, duplicates: 0 });
  });

  it("does not draft a second open revision of the same OID", async () => {
    const db = upgradeDb({
      vsac_authoring_packets: [
        {
          id: "open",
          slug: "gerd-v2",
          title: "GERD",
          status: "draft",
          source: "auto",
          request_id: rid(50),
          consumer_ref: { revises: { oid: OID, name: "GERD" } },
          codes: [],
        },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 0, duplicates: 1, admitted: 1 });
    expect(packets(db)).toHaveLength(1);
  });

  it("two requests that upgrade the same OID in one cycle yield one packet", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request(),
        request({
          id: rid(2),
          requested_name: "GERD flare",
          seed_codes: [seed("1"), seed("77", SNOMED, "GERD flare")],
        }),
      ],
      custom_value_sets: [gerdSet()],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 1, upgrades: 1, duplicates: 1 });
  });

  it("a revision of one OID does not block a revision of another", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request(),
        request({
          id: rid(2),
          requested_name: "Asthma",
          seed_codes: [seed("500", SNOMED, "Asthma")],
        }),
      ],
      custom_value_sets: [
        gerdSet(),
        gerdSet({ id: "v2", name: "Asthma", oid: "2.2.2", codes: [{ code: "1" }] }),
      ],
    });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ drafted: 2, upgrades: 2 });
  });

  it("a revision only of a set that exists in the library OR a published packet; a packet still in authoring is reused", async () => {
    const db = makeFakeDb({
      terminology_requests: [request()],
      vsac_authoring_packets: [
        {
          id: "a",
          slug: "gerd-a",
          title: "GERD",
          status: "authoring_in_vsac",
          source: "manual",
          vsac_oid: OID,
          code_system: SNOMED,
          codes: [{ code: "1" }],
        },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ reused: 1, drafted: 0 });
    expect(decisions(db)[0].rationale).toMatch(/still being authored in VSAC/);
  });

  it("an upgrade from a published packet records source 'packet'", async () => {
    const db = makeFakeDb({
      terminology_requests: [request()],
      vsac_authoring_packets: [
        {
          id: "a",
          slug: "gerd-a",
          title: "GERD",
          status: "published",
          source: "manual",
          vsac_oid: OID,
          code_system: SNOMED,
          codes: [{ code: "1" }],
        },
      ],
    });
    await runVsacPacketDraftPass(db);
    const row = packets(db).find((p) => p.request_id === rid(1))!;
    expect(row.consumer_ref.revises).toMatchObject({ oid: OID, source: "packet" });
  });

  it("upgrades share the WIP cap with new needs", async () => {
    const open = Array.from({ length: 9 }, (_, i) => ({
      id: `o${i}`,
      slug: `open-${i}`,
      title: `Open ${i}`,
      status: "draft",
      source: "auto",
    }));
    const db = makeFakeDb({
      terminology_requests: [
        request(),
        request({
          id: rid(2),
          requested_name: "Asthma",
          seed_codes: [seed("500", SNOMED, "Asthma")],
        }),
      ],
      custom_value_sets: [
        gerdSet(),
        gerdSet({ id: "v2", name: "Asthma", oid: "2.2.2", codes: [{ code: "1" }] }),
      ],
      vsac_authoring_packets: open,
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ admitted: 2, drafted: 1, upgrades: 1, atCapacity: true });
  });

  it("upgrades obey the sweep intake threshold like new needs", async () => {
    const db = makeFakeDb({
      terminology_requests: [request({ requesting_consumer: "Proactive sweep" })],
      custom_value_sets: [gerdSet()],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 1, deferred: 1, admitted: 0, drafted: 0 });
    expect(db.writes).toHaveLength(0);
  });

  it("new needs are unchanged: seeds and UMLS suggestions unverified, codes empty, new-value-set checklist", async () => {
    const db = makeFakeDb({ terminology_requests: [request()] });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 1, newNeeds: 1, upgrades: 0, reused: 0 });
    const row = packets(db)[0];
    expect(row.consumer_ref.revises).toBeUndefined();
    expect(row.codes).toEqual([]);
    expect(row.unverified_codes.map((c: Row) => c.code)).toEqual(["1", "40", "41", "999"]);
    expect(row.notes).not.toContain("NEW VERSION");
    expect(row.entry_checklist.join("\n")).toContain('Create a new value set named exactly "GERD"');
    expect(decisions(db)).toHaveLength(0);
  });

  it("mixed batch: one reuse, one upgrade, one new", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({ id: rid(1), seed_codes: [seed("1")] }), // reuse
        request({
          id: rid(2),
          requested_name: "Asthma",
          seed_codes: [seed("500", SNOMED, "Asthma")],
        }), // upgrade
        request({
          id: rid(3),
          requested_name: "Sepsis",
          seed_codes: [seed("600", SNOMED, "Sepsis")],
        }), // new
      ],
      custom_value_sets: [
        gerdSet(),
        gerdSet({ id: "v2", name: "Asthma", oid: "2.2.2", codes: [{ code: "1" }] }),
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({
      candidates: 3,
      reused: 1,
      covered: 1,
      upgrades: 1,
      newNeeds: 1,
      drafted: 2,
    });
    expect(decisions(db)).toHaveLength(1);
  });
});

describe("buildDraftPacketFromRequest / checklist for a revision", () => {
  it("lists only the codes to add and keeps the title of the revised set", () => {
    const { row } = buildDraftPacketFromRequest(request(), 2, {
      oid: OID,
      name: "GERD (adult)",
      source: "library",
      add_codes: [{ code: "40", display: "Forty" }],
    });
    expect(row.title).toBe("GERD (adult)");
    expect(row.unverified_codes.map((c: Row) => c.code)).toEqual(["40"]);
    expect(row.codes).toEqual([]);
    expect(row.consumer_ref.revises.add_codes).toEqual([{ code: "40", display: "Forty" }]);
  });

  it("buildEntryChecklist for a revision never says to create a new value set", () => {
    const steps = buildEntryChecklist({
      title: "GERD",
      unverified_codes: [{ code: "40", display: "Forty" }],
      consumer_ref: { revises: { oid: OID, name: "GERD" } },
    });
    const text = steps.join("\n");
    expect(text).toContain(`NEW VERSION of "GERD" (OID ${OID})`);
    expect(text).toContain("Keep every code");
    expect(text).not.toMatch(/Create a new value set named/);
  });
});

describe("selectPacketsToDraft with revisions (pure)", () => {
  const cand = (n: number, title: string, oid?: string): PacketCandidate => ({
    req: { id: rid(n), requesting_consumer: "Safety Alerts Engine", priority: "normal" },
    impact: 1,
    title,
    ...(oid ? { revises: { oid, name: title, source: "library", add_codes: [] } } : {}),
  });

  it("a revision ignores same-titled open packets but not an open revision of its OID", () => {
    expect(selectPacketsToDraft([cand(1, "GERD", OID)], ["GERD"], 0).selected).toHaveLength(1);
    const blocked = selectPacketsToDraft([cand(1, "GERD", OID)], ["GERD"], 0, undefined, [OID]);
    expect(blocked).toMatchObject({ duplicates: 1, selected: [] });
  });

  it("a new need is still blocked by a same-titled open packet", () => {
    expect(selectPacketsToDraft([cand(1, "GERD")], ["gerd"], 0).duplicates).toBe(1);
  });
});

describe("cycle log line", () => {
  const run = async (db: FakeDb) => {
    db.functions.invoke.mockResolvedValue({ data: { result: { results: [] } }, error: null });
    await runAutoTerminologistCycle(db as never, "holder", { draftPackets: true });
    return logs(db)
      .map((l) => l.message)
      .join("\n");
  };
  // seeds are named like the need, as the draft-time relevance gate requires
  const gerdSeed = (code: string) => seed(code, SNOMED, "GERD");
  const base = (sets: Row[], seeds = [gerdSeed("235595009")]) =>
    makeFakeDb({
      system_settings: [{ id: 1, automation_enabled: true }],
      terminology_requests: [
        request({ status: "pending", requested_name: "GERD", seed_codes: seeds }),
      ],
      patients: [],
      custom_value_sets: sets,
      value_set_dependencies: [],
    });

  it("', N reused' only when reused > 0, ', M upgrade(s) drafted' only when upgrades > 0", async () => {
    const reused = await run(base([gerdSet({ codes: [{ code: "235595009" }] })]));
    expect(reused).toMatch(/drafted: 0, 1 reused[,.]/);
    expect(reused).not.toMatch(/upgrade\(s\) drafted/);
    const up = await run(
      base(
        [gerdSet({ codes: [{ code: "235595009" }] })],
        [gerdSeed("235595009"), gerdSeed("698065002")],
      ),
    );
    expect(up).toMatch(/drafted: 1, 1 upgrade\(s\) drafted/);
    expect(up).not.toMatch(/reused/);
    const none = await run(base([]));
    expect(none).not.toMatch(/reused|upgrade\(s\) drafted|already covered/);
  });
});

/* ------------------------------------------------------------------ */
/*  Name is required for coverage; code membership only suggests        */
/* ------------------------------------------------------------------ */

const STROKE = "422504002";
const edCohort = (over: Partial<CoverageEntry> = {}): CoverageEntry =>
  entry({
    name: "High-Acuity ED Presentations",
    source: "packet",
    status: "authoring_in_vsac",
    oid: null,
    upgradable: false,
    codes: codes(STROKE, "1", "2"),
    ...over,
  });
const NOTE = (c: string) =>
  `Seed code(s) ${c} are members of this set, but the names do not match; a person should check whether it already covers the need.`;

describe("triageNeed: a cohort that contains the code is not coverage", () => {
  it("the live stroke case: new, with the ED packet as a reuse candidate and the exact note", () => {
    const t = triageNeed("Ischemic stroke", [seed(STROKE)], SNOMED, [edCohort()]);
    expect(t.disposition).toBe("new");
    expect(t.matched).toBeUndefined();
    expect(t.addCodes).toEqual([]);
    expect(t.candidates).toEqual([
      {
        name: "High-Acuity ED Presentations",
        oid: null,
        source: "packet",
        note: NOTE(STROKE),
      },
    ]);
    expect(t.reason).not.toMatch(/^Covered by/);
  });

  it("a candidate keeps the OID of a published set, and lists only the codes it holds", () => {
    const lib = entry({ name: "Zzz Cohort", codes: codes("1", "2") });
    const t = triageNeed("Asthma", [seed("1"), seed("2"), seed("3")], SNOMED, [lib]);
    expect(t.disposition).toBe("new");
    expect(t.candidates).toEqual([
      { name: "Zzz Cohort", oid: OID, source: "library", note: NOTE("1, 2") },
    ]);
  });

  it("no code held anywhere: new with no candidates and the plain reason", () => {
    const t = triageNeed("Asthma", [seed("99")], SNOMED, [edCohort()]);
    expect(t).toMatchObject({
      disposition: "new",
      candidates: [],
      reason: "No value set in the library or in authoring covers this need.",
    });
  });

  it("at most 5 candidates, the ones holding the most seed codes first", () => {
    const sets = Array.from({ length: 7 }, (_, i) =>
      entry({
        name: `Cohort ${String.fromCharCode(97 + i)}`,
        codes: codes("1", ...(i === 6 ? ["2", "3"] : [])),
      }),
    );
    const t = triageNeed("Asthma", [seed("1"), seed("2"), seed("3")], SNOMED, sets);
    expect(t.candidates).toHaveLength(5);
    expect(t.candidates[0].name).toBe("Cohort g");
  });

  it("a name-matched entry that also contains the code is still reuse", () => {
    const named = entry({ name: "Ischemic Stroke", codes: codes(STROKE) });
    const t = triageNeed("Ischemic stroke", [seed(STROKE)], SNOMED, [edCohort(), named]);
    expect(t.disposition).toBe("reuse");
    expect(t.matched).toBe(named);
    expect(t.candidates).toEqual([]);
  });

  it("a name match beats a code-only holder; the holder is not even a candidate when the need is covered", () => {
    const named = entry({ name: "Ischemic Stroke", codes: codes("5") });
    const t = triageNeed("Ischemic stroke", [seed(STROKE)], SNOMED, [edCohort(), named]);
    expect(t.matched).toBe(named);
    // the name-matched, upgradable set lacks the code: upgrade (unchanged rule)
    expect(t).toMatchObject({ disposition: "upgrade", addCodes: [{ code: STROKE }] });
  });

  it("'Penicillin' vs 'Penicillin Class Drugs' is still reuse, with or without the code", () => {
    const pen = entry({
      name: "Penicillin Class Drugs",
      source: "packet",
      status: "authoring_in_vsac",
      oid: null,
      upgradable: false,
      codes: [],
    });
    const t = triageNeed("Penicillin", [seed("764146007")], SNOMED, [pen]);
    expect(t.disposition).toBe("reuse");
    expect(t.matched).toBe(pen);
    const held = { ...pen, codes: codes("764146007") };
    expect(triageNeed("Penicillin", [seed("764146007")], SNOMED, [held]).disposition).toBe("reuse");
  });
});

describe("draft pass: code-only holder", () => {
  const strokeReq = (over: Row = {}) =>
    request({
      id: rid(7),
      requested_name: 'Condition coverage for "Ischemic stroke"',
      seed_codes: [seed(STROKE, SNOMED, "Ischemic stroke")],
      umls_candidates: null,
      known_vsac_candidates: null,
      ...over,
    });
  const edPacket = (over: Row = {}): Row => ({
    id: "ed",
    slug: "ed",
    title: "High-Acuity ED Presentations",
    status: "authoring_in_vsac",
    source: "manual",
    vsac_oid: null,
    code_system: SNOMED,
    codes: [{ code: STROKE }, { code: "1" }],
    ...over,
  });

  it("drafts a NEW packet, writes no reuse decision, and lists the cohort as a reuse candidate", async () => {
    const db = makeFakeDb({
      terminology_requests: [strokeReq()],
      vsac_authoring_packets: [edPacket()],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 1, reused: 0, covered: 0, drafted: 1, newNeeds: 1 });
    expect(decisions(db)).toHaveLength(0);
    const row = packets(db).find((p) => p.request_id === rid(7))!;
    expect(row.title).toBe("Ischemic stroke");
    expect(row.consumer_ref.revises).toBeUndefined();
    expect(row.codes).toEqual([]);
    expect(row.reuse_candidates).toEqual([
      {
        oid: null,
        name: "High-Acuity ED Presentations",
        source: "packet",
        fit: "check_in_vsac",
        note: NOTE(STROKE),
      },
    ]);
  });

  it("the candidate sits alongside the other reuse candidates and never pushes past 10", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        strokeReq({
          known_vsac_candidates: Array.from({ length: 12 }, (_, i) => ({
            oid: `1.2.${i + 1}`,
            name: `Known ${i}`,
          })),
        }),
      ],
      vsac_authoring_packets: [edPacket()],
    });
    await runVsacPacketDraftPass(db);
    const rc = packets(db).find((p) => p.request_id === rid(7))!.reuse_candidates;
    expect(rc).toHaveLength(10);
    expect(rc[0].name).toBe("High-Acuity ED Presentations");
  });

  it("a name-matched set that also holds the code is still reused", async () => {
    const db = makeFakeDb({
      terminology_requests: [strokeReq()],
      custom_value_sets: [
        gerdSet({ name: "Ischemic Stroke", codes: [{ code: STROKE }], oid: OID }),
      ],
    });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ reused: 1, drafted: 0 });
    expect(decisions(db)).toHaveLength(1);
  });

  it("buildDraftPacketFromRequest ignores code-only candidates for a revision", () => {
    const { row } = buildDraftPacketFromRequest(
      strokeReq(),
      1,
      { oid: OID, name: "Stroke", source: "library", add_codes: [{ code: STROKE }] },
      [{ name: "X", oid: null, source: "packet", note: "n" }],
    );
    expect(row.reuse_candidates).toEqual([]);
  });
});

describe("reuse audit rows: append-only, retractable", () => {
  const reuseSetup = (rows: Row[]) =>
    makeFakeDb({
      terminology_requests: [request({ seed_codes: [seed("1")] })],
      custom_value_sets: [gerdSet()],
      terminology_decisions: rows,
    });
  const row = (decision: string, decidedAt: string): Row => ({
    id: `d-${decision}-${decidedAt}`,
    request_id: rid(1),
    decision,
    rationale: "x",
    decided_by: "someone",
    decided_at: decidedAt,
  });

  it("an existing reuse_existing row is enough: nothing is written", async () => {
    const db = reuseSetup([row("reuse_existing", "2026-12-04T10:00:00Z")]);
    await runVsacPacketDraftPass(db);
    expect(db.writes).toHaveLength(0);
  });

  it("after a later reuse_retracted row, a genuine reuse gets a NEW reuse_existing row, once", async () => {
    const db = reuseSetup([
      row("reuse_existing", "2026-12-04T10:00:00Z"),
      row("reuse_retracted", "2026-12-04T11:00:00Z"),
    ]);
    await runVsacPacketDraftPass(db);
    const ours = decisions(db).filter((d) => d.decided_by === "auto-terminologist");
    expect(ours).toHaveLength(1);
    expect(ours[0]).toMatchObject({ decision: "reuse_existing", request_id: rid(1) });
    expect(decisions(db)).toHaveLength(3); // append-only: the earlier rows are untouched
    const writes = db.writes.length;
    await runVsacPacketDraftPass(db);
    expect(db.writes.length).toBe(writes);
  });

  it("a retraction that is OLDER than the latest reuse_existing does not matter", async () => {
    const db = reuseSetup([
      row("reuse_retracted", "2026-12-04T09:00:00Z"),
      row("reuse_existing", "2026-12-04T10:00:00Z"),
    ]);
    await runVsacPacketDraftPass(db);
    expect(db.writes).toHaveLength(0);
  });

  it("rows are judged per request, and other decision kinds are ignored", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({ seed_codes: [seed("1")] }),
        request({ id: rid(2), requested_name: "GERD again", seed_codes: [seed("1")] }),
      ],
      custom_value_sets: [gerdSet()],
      terminology_decisions: [
        row("reuse_existing", "2026-12-04T10:00:00Z"),
        { ...row("reuse_retracted", "2026-12-04T11:00:00Z"), request_id: rid(2) },
        { ...row("published", "2026-12-04T12:00:00Z"), request_id: rid(1) },
      ],
    });
    await runVsacPacketDraftPass(db);
    const ours = decisions(db).filter((d) => d.decided_by === "auto-terminologist");
    expect(ours.map((d) => d.request_id)).toEqual([rid(2)]);
  });
});
