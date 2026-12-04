import { beforeEach, describe, expect, it } from "vitest";
import {
  buildDraftPacketFromRequest,
  coverageTokens,
  isCovered,
  loadCoverage,
  type CoverageEntry,
  normalizePacketTitle,
  PACKET_INTAKE,
  runAutoTerminologistCycle,
  runVsacPacketDraftPass,
  selectPacketsToDraft,
  type PacketCandidate,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { buildEntryChecklist } from "../../supabase/functions/_shared/vsac-packet-checklist";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";

const packets = (db: FakeDb) => db.tables.vsac_authoring_packets ?? [];
const audits = (db: FakeDb) => db.tables.audit_events ?? [];
const logs = (db: FakeDb, action?: string) =>
  (db.tables.auto_terminologist_log ?? []).filter((l) => !action || l.action === action);

function request(over: Row = {}): Row {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    requesting_consumer: "Safety Alerts Engine",
    requested_name: 'Condition coverage for "GERD"',
    justification: "Patients with GERD have no value set",
    priority: "normal",
    vocabulary: "SNOMED CT",
    seed_codes: [{ code: "235595009", display: "GERD", vocabulary: "SNOMED CT" }],
    request_type: "create",
    status: "awaiting_steward",
    recommended_type: "extensional",
    requested_at: "2026-11-20T00:00:00Z",
    umls_candidates: null,
    known_vsac_candidates: null,
    vsac_discovery_result: null,
    vsac_expansion_preview: null,
    last_logged_state_hash: null,
    quality_gate_notes: null,
    ...over,
  };
}

describe("buildDraftPacketFromRequest", () => {
  it("puts seeds in unverified_codes, never in codes, and does not mutate the request", () => {
    const req = request();
    const before = JSON.stringify(req);
    const { row } = buildDraftPacketFromRequest(req, 3);
    expect(row.codes).toEqual([]);
    expect(row.unverified_codes.map((c: Row) => c.code)).toEqual(["235595009"]);
    expect(row).toMatchObject({
      source: "auto",
      status: "draft",
      priority: "normal",
      patient_impact: 3,
      title: "GERD",
      code_system: "SNOMED CT",
      definition_type: "extensional",
      request_id: req.id,
    });
    expect(row.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(row.entry_checklist.length).toBeGreaterThan(8);
    expect(JSON.stringify(req)).toBe(before);
  });

  it("adds UMLS hits as unverified suggestions (deduplicated against the seeds)", () => {
    const { row, umlsCount } = buildDraftPacketFromRequest(
      request({
        umls_candidates: {
          keyword: "GERD",
          sab: "SNOMEDCT_US",
          hits: [
            { code: "235595009", display: "GERD", vocabulary: "SNOMED CT" },
            { code: "698065002", display: "GERD without esophagitis", vocabulary: "SNOMED CT" },
          ],
        },
      }),
      1,
    );
    expect(umlsCount).toBe(1);
    expect(row.codes).toEqual([]);
    expect(row.unverified_codes.map((c: Row) => c.code)).toEqual(["235595009", "698065002"]);
    expect(row.unverified_codes[1].note).toMatch(/suggestion only|A suggestion only/i);
  });

  it("builds reuse candidates from the discovery result, known candidates and the preview, deduplicated and OID-checked", () => {
    const { row } = buildDraftPacketFromRequest(
      request({
        vsac_expansion_preview: {
          oid: "2.16.840.1.1.1",
          title: "Preview Set",
          total: 12,
          publisher: "TJC",
        },
        vsac_discovery_result: {
          considered: [
            {
              oid: "2.16.840.1.1.2",
              name: "Rejected Set",
              publisher: "NLM",
              total: 5,
              outcome: "rejected",
              reason: "covers 0 of 1 seeds",
            },
            { oid: "2.16.840.1.1.1", name: "dup", outcome: "accepted" },
            { oid: "not-an-oid", name: "bad", outcome: "accepted" },
          ],
        },
        known_vsac_candidates: [
          { oid: "2.16.840.1.1.3", name: "Known", title: "Known Title", publisher: "AMA" },
        ],
      }),
      0,
    );
    expect(row.reuse_candidates.map((r: Row) => [r.oid, r.fit])).toEqual([
      ["2.16.840.1.1.1", "candidate"],
      ["2.16.840.1.1.2", "not_a_fit"],
      ["2.16.840.1.1.3", "check_in_vsac"],
    ]);
    expect(row.reuse_candidates[0]).toMatchObject({
      name: "Preview Set",
      steward: "TJC",
      expansion_size: 12,
    });
  });
});

describe("runVsacPacketDraftPass", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = makeFakeDb({
      terminology_requests: [request()],
      terminology_request_evidence: [
        { id: "e1", request_id: "11111111-2222-3333-4444-555555555555", mrn: "A1" },
        { id: "e2", request_id: "11111111-2222-3333-4444-555555555555", mrn: "A2" },
      ],
    });
  });

  it("drafts one packet with an audit row, patient impact from evidence, and leaves the request untouched", async () => {
    const seedsBefore = JSON.stringify(db.tables.terminology_requests[0].seed_codes);
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 1, drafted: 1, errors: 0 });
    expect(packets(db)).toHaveLength(1);
    expect(packets(db)[0]).toMatchObject({
      source: "auto",
      status: "draft",
      codes: [],
      patient_impact: 2,
      priority: "normal",
      request_id: "11111111-2222-3333-4444-555555555555",
    });
    expect(audits(db)).toHaveLength(1);
    expect(audits(db)[0]).toMatchObject({ operation: "created", actor: "auto-terminologist" });
    expect(audits(db)[0].data_context).toBe(`vsac_packet:${packets(db)[0].slug}`);
    expect(logs(db, "packet_drafted")).toHaveLength(1);
    // never touches the request row or its seed codes
    expect(JSON.stringify(db.tables.terminology_requests[0].seed_codes)).toBe(seedsBefore);
    expect(db.writes.filter((w) => w.table === "terminology_requests")).toHaveLength(0);
  });

  it("is idempotent: a second run writes and logs nothing", async () => {
    await runVsacPacketDraftPass(db);
    const writes = db.writes.length;
    const logRows = logs(db).length;
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 0, drafted: 0 });
    expect(db.writes.length).toBe(writes);
    expect(logs(db).length).toBe(logRows);
    expect(packets(db)).toHaveLength(1);
  });

  it("treats a lost race (23505 on insert) as done, not as an error", async () => {
    db.hooks.beforeInsert = (table) => {
      if (table === "vsac_authoring_packets")
        db.tables.vsac_authoring_packets = [
          { id: "winner", slug: "other", request_id: "11111111-2222-3333-4444-555555555555" },
        ];
    };
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 0, errors: 0 });
    expect(audits(db)).toHaveLength(0);
  });

  it("only considers awaiting_steward create requests with coded seeds", async () => {
    db = makeFakeDb({
      terminology_requests: [
        request({ id: "a", requested_name: "A pending", status: "pending" }),
        request({ id: "b", requested_name: "B clarification", status: "clarification_needed" }),
        request({ id: "c", requested_name: "C empty seeds", seed_codes: [] }),
        request({
          id: "d",
          requested_name: "D blank code",
          seed_codes: [{ code: " ", display: "x", vocabulary: "SNOMED CT" }],
        }),
        request({ id: "e", requested_name: "E deprecate", request_type: "deprecate" }),
        request({ id: "f", requested_name: "F ok" }),
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out.drafted).toBe(1);
    expect(packets(db).map((p) => p.request_id)).toEqual(["f"]);
  });

  it("drafts at most 10 per cycle, highest priority first, then stops at the WIP cap until slots free up", async () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      request({
        id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
        requested_name: `Request ${i}`,
        priority: i === 11 ? "high" : "normal",
        requested_at: `2026-11-${String(10 + i).padStart(2, "0")}T00:00:00Z`,
      }),
    );
    db = makeFakeDb({ terminology_requests: rows });
    const first = await runVsacPacketDraftPass(db);
    expect(first).toMatchObject({ candidates: 12, admitted: 12, drafted: 10, atCapacity: true });
    expect(packets(db).map((p) => p.request_id)).toContain(rows[11].id); // the high-priority one went first
    // 10 open auto packets = the WIP cap: nothing more is drafted
    const second = await runVsacPacketDraftPass(db);
    expect(second).toMatchObject({ candidates: 2, drafted: 0, atCapacity: true });
    expect(packets(db)).toHaveLength(10);
    // a packet is bound -> one slot frees up per bound packet
    packets(db)[0].status = "bound";
    packets(db)[1].status = "rejected";
    const third = await runVsacPacketDraftPass(db);
    expect(third).toMatchObject({ candidates: 2, drafted: 2, atCapacity: false });
    expect(packets(db)).toHaveLength(12);
    expect(new Set(packets(db).map((p) => p.slug)).size).toBe(12);
  });

  it("stops after a permission error instead of retrying every request", async () => {
    const denied = {
      ...db,
      from: (t: string) =>
        t === "vsac_authoring_packets"
          ? {
              select: () => ({
                in: async () => ({ data: [], error: null }),
                not: async () => ({ data: [], error: null }),
              }),
              insert: () => ({
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: { code: "42501", message: "permission denied" },
                  }),
                }),
              }),
            }
          : db.from(t),
    };
    const out = await runVsacPacketDraftPass(denied as never);
    expect(out).toMatchObject({ drafted: 0, errors: 1, skipped: "no-write-access" });
  });
});

const SWEEP = "Auto Terminologist · Proactive Sweep";
const rid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const evidence = (requestId: string, n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${requestId}-e${i}`,
    request_id: requestId,
    mrn: `M${i}`,
  }));

describe("packet intake policy (runVsacPacketDraftPass)", () => {
  const sweep = (n: number, over: Row = {}) =>
    request({
      id: rid(n),
      requesting_consumer: SWEEP,
      requested_name: `Sweep topic ${n}`,
      ...over,
    });

  it("admits a named consumer with a single patient", async () => {
    const db = makeFakeDb({
      terminology_requests: [request({ id: rid(1), related_mrn: "A1" })],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 1, admitted: 1, deferred: 0, drafted: 1 });
    expect(packets(db)[0]).toMatchObject({ patient_impact: 1 });
  });

  it("defers a sweep request with 9 patients and admits one with 10, touching nothing for the deferred one", async () => {
    const db = makeFakeDb({
      terminology_requests: [sweep(1), sweep(2)],
      terminology_request_evidence: [...evidence(rid(1), 9), ...evidence(rid(2), 10)],
    });
    const before = JSON.stringify(db.tables.terminology_requests);
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 2, admitted: 1, deferred: 1, drafted: 1 });
    expect(packets(db).map((p) => p.request_id)).toEqual([rid(2)]);
    expect(packets(db)[0].patient_impact).toBe(10);
    expect(JSON.stringify(db.tables.terminology_requests)).toBe(before);
    expect(db.writes.filter((w) => w.table === "terminology_requests")).toHaveLength(0);
    // the deferred request is reconsidered next cycle, and still has no packet
    const again = await runVsacPacketDraftPass(db);
    expect(again).toMatchObject({ candidates: 1, admitted: 0, deferred: 1, drafted: 0 });
    expect(packets(db)).toHaveLength(1);
  });

  it("admits a high or urgent priority sweep request with one patient", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        sweep(1, { priority: "high", related_mrn: "A1" }),
        sweep(2, { priority: "urgent" }),
        sweep(3, { priority: "normal", related_mrn: "A1" }),
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 3, admitted: 2, deferred: 1, drafted: 2 });
    expect(
      packets(db)
        .map((p) => p.request_id)
        .sort(),
    ).toEqual([rid(1), rid(2)]);
  });

  it("computes impact with one batched evidence query per 100 requests, not one per request", async () => {
    const rows = Array.from({ length: 120 }, (_, i) =>
      request({ id: rid(i), requested_name: `T ${i}` }),
    );
    const db = makeFakeDb({ terminology_requests: rows });
    const evidenceQueries: unknown[] = [];
    const spy = {
      ...db,
      from: (t: string) => {
        if (t === "terminology_request_evidence") evidenceQueries.push(t);
        return db.from(t);
      },
    };
    await runVsacPacketDraftPass(spy as never);
    expect(evidenceQueries).toHaveLength(2);
  });

  it("WIP cap: with 9 open auto packets only one is drafted; with 10 none, and it reports atCapacity", async () => {
    const open = (n: number): Row[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `open-${i}`,
        slug: `open-${i}`,
        title: `Open packet ${i}`,
        source: "auto",
        status: i % 2 ? "draft" : "needs_clinical_decision",
        request_id: null,
      }));
    const reqs = [1, 2, 3].map((n) => request({ id: rid(n), requested_name: `Topic ${n}` }));
    let db = makeFakeDb({ terminology_requests: reqs, vsac_authoring_packets: open(9) });
    let out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 3, admitted: 3, drafted: 1, atCapacity: true });
    db = makeFakeDb({ terminology_requests: reqs, vsac_authoring_packets: open(10) });
    out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 0, atCapacity: true });
    expect(db.writes.filter((w) => w.table === "vsac_authoring_packets")).toHaveLength(0);
  });

  it("only draft/needs_clinical_decision auto packets count toward the cap", async () => {
    const mk = (i: number, over: Row): Row => ({
      id: `p${i}`,
      slug: `p${i}`,
      title: `P ${i}`,
      ...over,
    });
    const existing = [
      ...Array.from({ length: 5 }, (_, i) => mk(i, { source: "auto", status: "bound" })),
      ...Array.from({ length: 5 }, (_, i) => mk(10 + i, { source: "manual", status: "draft" })),
      ...Array.from({ length: 5 }, (_, i) =>
        mk(20 + i, { source: "auto", status: "ready_to_author" }),
      ),
    ];
    const db = makeFakeDb({
      terminology_requests: [request({ id: rid(1) })],
      vsac_authoring_packets: existing,
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ drafted: 1, atCapacity: false });
  });

  it("skips a candidate whose title matches an existing open packet, ignoring case and punctuation", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({ id: rid(1), requested_name: "Chest pain" }),
        request({ id: rid(2), requested_name: "Fall" }),
      ],
      vsac_authoring_packets: [
        { id: "x", slug: "x", title: "chest  PAIN!", source: "manual", status: "ready_to_author" },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ admitted: 2, duplicates: 1, drafted: 1 });
    expect(
      packets(db)
        .filter((p) => p.request_id)
        .map((p) => p.request_id),
    ).toEqual([rid(2)]);
  });

  it("does not treat a terminal (bound/rejected/withdrawn) packet's title as a duplicate", async () => {
    const db = makeFakeDb({
      terminology_requests: [request({ id: rid(1), requested_name: "Chest pain" })],
      vsac_authoring_packets: [
        { id: "x", slug: "x", title: "Chest pain", source: "auto", status: "withdrawn" },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ duplicates: 0, drafted: 1 });
  });

  it("skips a second candidate that duplicates one chosen in the same cycle", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({
          id: rid(1),
          requested_name: "Abdominal pain",
          requested_at: "2026-11-01T00:00:00Z",
        }),
        request({
          id: rid(2),
          requesting_consumer: "Auto Admin",
          requested_name: "abdominal pain",
          requested_at: "2026-11-02T00:00:00Z",
        }),
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ admitted: 2, duplicates: 1, drafted: 1 });
    expect(packets(db)[0].request_id).toBe(rid(1));
  });

  it("is idempotent for deferred requests: a second run writes and logs nothing", async () => {
    const db = makeFakeDb({ terminology_requests: [sweep(1, { related_mrn: "A1" })] });
    await runVsacPacketDraftPass(db);
    expect(db.writes).toHaveLength(0);
    await runVsacPacketDraftPass(db);
    expect(db.writes).toHaveLength(0);
    expect(logs(db)).toHaveLength(0);
  });
});

describe("coverage: never draft a need that is already covered", () => {
  const PEN_REQ = "11111111-2222-3333-4444-aaaaaaaaaaaa";
  const penReq = (over: Row = {}) =>
    request({
      id: PEN_REQ,
      requested_name: 'Allergen-class coverage for "Penicillin"',
      seed_codes: [{ code: "764146007", display: "Penicillin", vocabulary: "SNOMED CT" }],
      ...over,
    });
  const authored = (status: string, over: Row = {}): Row => ({
    id: `pk-${status}`,
    slug: `pk-${status}`,
    title: "Penicillin Class Drugs",
    source: "manual",
    status,
    codes: [],
    request_id: null,
    ...over,
  });

  it("is covered by a published library set name, and drafts nothing", async () => {
    const db = makeFakeDb({
      terminology_requests: [penReq()],
      custom_value_sets: [
        { id: "v1", name: "Penicillin Allergy RXNORM", status: "published", codes: [] },
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({
      candidates: 1,
      covered: 1,
      reused: 1,
      drafted: 0,
      admitted: 0,
      deferred: 0,
    });
    expect(packets(db)).toHaveLength(0);
    // the only write is the one audit row that records the reuse decision
    expect(db.writes.map((w) => w.table)).toEqual(["terminology_decisions"]);
  });

  it("an unpublished library set does not cover", async () => {
    const db = makeFakeDb({
      terminology_requests: [penReq()],
      custom_value_sets: [{ id: "v1", name: "Penicillin Allergy", status: "draft", codes: [] }],
    });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ covered: 0, drafted: 1 });
  });

  it.each(["authoring_in_vsac", "submitted_for_steward", "published", "imported", "bound"])(
    "is covered by an authored packet titled 'Penicillin Class Drugs' (%s)",
    async (status) => {
      const db = makeFakeDb({
        terminology_requests: [
          penReq({ requested_name: "Penicillin", seed_codes: [{ code: "1" }] }),
        ],
        vsac_authoring_packets: [authored(status)],
      });
      const out = await runVsacPacketDraftPass(db);
      expect(out).toMatchObject({ covered: 1, reused: 1, drafted: 0, admitted: 0, deferred: 0 });
      expect(db.writes.map((w) => w.table)).toEqual(["terminology_decisions"]);
      expect(db.writes.filter((w) => w.table === "terminology_requests")).toHaveLength(0);
    },
  );

  it("is covered by seed-code membership in a coverage entry", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({
          id: rid(1),
          requested_name: "Something unrelated",
          seed_codes: [
            { code: "999", display: "x" },
            { code: "42", display: "y" },
          ],
        }),
      ],
      vsac_authoring_packets: [
        authored("imported", { title: "Zzz Zzzz", codes: [{ code: "42" }] }),
      ],
    });
    expect(await runVsacPacketDraftPass(db)).toMatchObject({ covered: 1, drafted: 0 });
  });

  it.each(["draft", "needs_clinical_decision", "ready_to_author", "withdrawn", "rejected"])(
    "a %s packet does not cover",
    async (status) => {
      const db = makeFakeDb({
        terminology_requests: [penReq({ requested_name: "Penicillin" })],
        vsac_authoring_packets: [authored(status, { codes: [{ code: "764146007" }] })],
      });
      const out = await runVsacPacketDraftPass(db);
      expect(out.covered).toBe(0);
      // draft / needs_clinical_decision / ready_to_author stay open duplicates by exact title only
      expect(out.drafted).toBe(1);
    },
  );

  it("does not count a packet drafted from the SAME request against it", async () => {
    const db = makeFakeDb({
      terminology_requests: [penReq({ requested_name: "Penicillin" })],
      // simulates a packet that has moved on to authoring but whose request is still awaiting_steward
      vsac_authoring_packets: [authored("authoring_in_vsac", { request_id: PEN_REQ })],
    });
    const out = await runVsacPacketDraftPass(db);
    // hasPacket already excludes it (one packet per request): nothing to do, nothing covered
    expect(out).toMatchObject({ candidates: 0, covered: 0, drafted: 0 });
  });

  it("only the covered candidates are removed; the rest are drafted", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        penReq({ requested_name: "Penicillin" }),
        request({ id: rid(2), requested_name: "Chest pain", seed_codes: [{ code: "29857009" }] }),
      ],
      vsac_authoring_packets: [authored("published")],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 2, covered: 1, admitted: 1, drafted: 1 });
    expect(
      packets(db)
        .filter((p) => p.request_id)
        .map((p) => p.request_id),
    ).toEqual([rid(2)]);
  });

  it("a request 'NSAID' is covered by a packet 'NSAIDs'; 'High blood pressure' is not covered by 'High Acuity ED Presentations'", async () => {
    const db = makeFakeDb({
      terminology_requests: [
        request({ id: rid(1), requested_name: "NSAID", seed_codes: [{ code: "1" }] }),
        request({ id: rid(2), requested_name: "High blood pressure", seed_codes: [{ code: "2" }] }),
      ],
      vsac_authoring_packets: [
        authored("published", { id: "a", slug: "a", title: "NSAIDs" }),
        authored("bound", { id: "b", slug: "b", title: "High Acuity ED Presentations" }),
      ],
    });
    const out = await runVsacPacketDraftPass(db);
    expect(out).toMatchObject({ candidates: 2, covered: 1, drafted: 1 });
    expect(
      packets(db)
        .filter((p) => p.request_id)
        .map((p) => p.request_id),
    ).toEqual([rid(2)]);
  });

  it("a coverage lookup failure skips the pass with no writes", async () => {
    const db = makeFakeDb({ terminology_requests: [penReq()] });
    const failing = {
      ...db,
      from: (t: string) =>
        t === "custom_value_sets"
          ? { select: () => ({ eq: async () => ({ data: null, error: { message: "boom" } }) }) }
          : db.from(t),
    };
    const out = await runVsacPacketDraftPass(failing as never);
    expect(out).toMatchObject({ skipped: "coverage-lookup-failed", drafted: 0 });
    expect(db.writes).toHaveLength(0);
  });

  it("loadCoverage reads published sets and authored packets only; null on failure", async () => {
    const db = makeFakeDb({
      custom_value_sets: [
        { name: "NSAIDs", status: "published", codes: [{ code: "1" }] },
        { name: "Hidden", status: "draft", codes: [] },
      ],
      vsac_authoring_packets: [
        authored("bound", { title: "Anticoagulants", codes: [{ code: "2" }], request_id: "r9" }),
        authored("draft", { title: "Not Yet" }),
      ],
    });
    const cov = (await loadCoverage(db))!;
    expect(cov.map((c) => c.name).sort()).toEqual(["Anticoagulants", "NSAIDs"]);
    expect(cov.find((c) => c.name === "Anticoagulants")).toMatchObject({
      tokens: ["anticoagulant"],
      codes: [{ code: "2" }],
      requestId: "r9",
      source: "packet",
    });
    expect(cov.find((c) => c.name === "NSAIDs")).toMatchObject({ source: "library" });
    const failing = {
      from: () => ({ select: () => ({ eq: async () => ({ data: null, error: {} }) }) }),
    };
    expect(await loadCoverage(failing as never)).toBeNull();
  });

  it("the cycle log line appends ', N reused' only when N > 0", async () => {
    const mk = (covered: boolean) =>
      makeFakeDb({
        system_settings: [{ id: 1, automation_enabled: true }],
        terminology_requests: [penReq({ status: "pending", requested_name: "Penicillin" })],
        patients: [],
        custom_value_sets: covered
          ? [{ id: "v", name: "Penicillin Allergy", status: "published", codes: [] }]
          : [],
        value_set_dependencies: [],
      });
    const run = async (db: FakeDb) => {
      db.functions.invoke.mockResolvedValue({ data: { result: { results: [] } }, error: null });
      await runAutoTerminologistCycle(db as never, "holder", { draftPackets: true });
      return (
        logs(db, "heartbeat")[0]?.message ??
        logs(db)
          .map((l) => l.message)
          .join("\n")
      );
    };
    expect(await run(mk(true))).toMatch(/, 1 reused/);
    expect(await run(mk(false))).not.toMatch(/reused|already covered/);
  });
});

describe("isCovered (pure)", () => {
  const entry = (name: string, codes: string[] = [], tokens?: string[]): CoverageEntry => ({
    name,
    tokens: tokens ?? coverageTokens(name),
    codes: codes.map((code) => ({ code })),
    source: "library",
    upgradable: false,
  });
  it("matches a token of the candidate name", () => {
    expect(isCovered("Penicillin", [], [entry("Penicillin Class Drugs")])).toBe(true);
    expect(isCovered("Amoxicillin", [], [entry("Penicillin Class Drugs")])).toBe(false);
  });
  it("normalises plurals on both sides: NSAID vs NSAIDs, Anticoagulants for VTE vs Anticoagulants", () => {
    expect(isCovered("NSAID", [], [entry("NSAIDs")])).toBe(true);
    expect(isCovered("NSAIDs", [], [entry("NSAID")])).toBe(true);
    expect(isCovered("Anticoagulants for VTE", [], [entry("Anticoagulants")])).toBe(true);
    expect(
      isCovered("High acuity ED presentation", [], [entry("High Acuity ED Presentations")]),
    ).toBe(true);
    expect(isCovered("Fluoroquinolone", [], [entry("Fluoroquinolones")])).toBe(true);
    // equality of tokens, not substring: a longer word does not match
    expect(isCovered("Penicillinase", [], [entry("Penicillin")])).toBe(false);
  });
  it("drops generic words from coverage tokens", () => {
    expect(coverageTokens("High Acuity ED Presentations")).toEqual(["acuity"]);
    expect(coverageTokens("Sulfonamide Drug Allergy Interaction Master Alert")).toEqual([
      "sulfonamide",
    ]);
    expect(isCovered("High blood pressure", [], [entry("High Acuity ED Presentations")])).toBe(
      false,
    );
    expect(isCovered("Type 2 diabetes", [], [entry("Type 2 Diabetes Mellitus")])).toBe(true); // via "diabetes", not "type"
    expect(isCovered("Type 1 thing", [], [entry("Type 2 Diabetes Mellitus")])).toBe(false);
    // also guarded when tokens are hand-built
    expect(isCovered("Chronic pain", [], [entry("X", [], ["chronic"])])).toBe(false);
  });
  it("matches an extensional seed code", () => {
    expect(isCovered("Other", [{ code: " 42 " }], [entry("X", ["42"], [])])).toBe(true);
    expect(isCovered("Other", [{ code: "43" }], [entry("X", ["42"], [])])).toBe(false);
  });
  it("an entry with no tokens never covers by name, but still covers by code", () => {
    expect(isCovered("Anything at all", [], [entry("The Class", [], [])])).toBe(false);
    expect(isCovered("Chronic Disease", [], [entry("Chronic Disease Set")])).toBe(false);
    expect(isCovered("", [{ code: "7" }], [entry("The Class", ["7"], [])])).toBe(true);
  });
  it("is false for empty coverage, empty names and blank/missing seeds", () => {
    expect(isCovered("Penicillin", [{ code: "1" }], [])).toBe(false);
    expect(isCovered("", [], [entry("Penicillin")])).toBe(false);
    expect(isCovered("x", [{ code: "" }, {}], [entry("Y", [""], [])])).toBe(false);
    expect(isCovered("x", null, [entry("Y")])).toBe(false);
  });
});

describe("selectPacketsToDraft (pure)", () => {
  const cand = (
    id: string,
    over: {
      consumer?: string;
      priority?: string;
      impact?: number;
      at?: string;
      title?: string;
    } = {},
  ): PacketCandidate => ({
    req: {
      id,
      requesting_consumer: over.consumer ?? "Safety Alerts Engine",
      priority: over.priority ?? "normal",
      requested_at: over.at ?? "2026-11-01T00:00:00Z",
    },
    impact: over.impact ?? 1,
    title: over.title ?? id,
  });
  const ids = (cs: PacketCandidate[]) => cs.map((c) => c.req.id);

  it("exports the default policy", () => {
    expect(PACKET_INTAKE).toEqual({ sweepMinPatients: 10, wipCap: 10 });
  });

  it("orders by priority, then named consumer before sweep, then impact desc, then oldest first", () => {
    const out = selectPacketsToDraft(
      [
        cand("sweep-big", { consumer: SWEEP, impact: 50 }),
        cand("named-old", { impact: 1, at: "2026-10-01T00:00:00Z" }),
        cand("named-new", { impact: 1, at: "2026-11-05T00:00:00Z" }),
        cand("named-big", { impact: 5 }),
        cand("sweep-high", { consumer: SWEEP, priority: "high", impact: 1 }),
        cand("named-urgent", { priority: "urgent", impact: 1 }),
        cand("named-low", { priority: "low", impact: 99 }),
      ],
      [],
      0,
      PACKET_INTAKE,
    );
    expect(ids(out.selected)).toEqual([
      "named-urgent",
      "sweep-high",
      "named-big",
      "named-old",
      "named-new",
      "sweep-big",
      "named-low",
    ]);
  });

  it("counts admitted/deferred and respects min(limit, slots)", () => {
    const cs = [
      cand("a"),
      cand("b"),
      cand("c"),
      cand("s1", { consumer: SWEEP, impact: 9 }),
      cand("s2", { consumer: "auto terminologist · PROACTIVE SWEEP", impact: 10 }),
    ];
    const out = selectPacketsToDraft(cs, [], 8, { sweepMinPatients: 10, wipCap: 10 });
    expect(out).toMatchObject({ admitted: 4, deferred: 1, duplicates: 0, atCapacity: true });
    expect(out.selected).toHaveLength(2);
    const roomy = selectPacketsToDraft(cs, [], 0, { sweepMinPatients: 10, wipCap: 10 });
    expect(roomy.selected).toHaveLength(4);
    expect(roomy.atCapacity).toBe(false);
  });

  it("is not atCapacity when the per-cycle limit, not the WIP cap, bounds the batch", () => {
    const cs = Array.from({ length: 15 }, (_, i) => cand(`n${i}`));
    const out = selectPacketsToDraft(cs, [], 0, { sweepMinPatients: 10, wipCap: 100 });
    expect(out.selected).toHaveLength(10);
    expect(out.atCapacity).toBe(false);
  });

  it("is not atCapacity when full but nothing eligible is waiting", () => {
    const out = selectPacketsToDraft([cand("s", { consumer: SWEEP })], [], 10, PACKET_INTAKE);
    expect(out).toMatchObject({ selected: [], admitted: 0, deferred: 1, atCapacity: false });
  });

  it("dedupes against open titles and earlier picks using normalised titles", () => {
    expect(normalizePacketTitle("  Chest-Pain / (acute) ")).toBe("chest pain acute");
    const out = selectPacketsToDraft(
      [
        cand("1", { title: "Chest pain" }),
        cand("2", { title: "chest   pain", at: "2026-11-02T00:00:00Z" }),
        cand("3", { title: "Fall" }),
      ],
      ["FALL"],
      0,
      PACKET_INTAKE,
    );
    expect(ids(out.selected)).toEqual(["1"]);
    expect(out.duplicates).toBe(2);
  });

  it("treats a missing consumer as named, and does not mutate its input", () => {
    const cs = [{ ...cand("x"), req: { id: "x", requesting_consumer: null, priority: null } }];
    const before = JSON.stringify(cs);
    const out = selectPacketsToDraft(cs, [], 0, PACKET_INTAKE);
    expect(out.admitted).toBe(1);
    expect(JSON.stringify(cs)).toBe(before);
  });
});

describe("cycle wiring", () => {
  function cycleDb() {
    const db = makeFakeDb({
      system_settings: [{ id: 1, automation_enabled: true }],
      terminology_requests: [request({ status: "pending" })],
      patients: [],
      custom_value_sets: [],
      value_set_dependencies: [],
    });
    db.functions.invoke.mockResolvedValue({ data: { result: { results: [] } }, error: null });
    return db;
  }

  it("the browser copy (no draftPackets) never writes packets", async () => {
    const db = cycleDb();
    const out = await runAutoTerminologistCycle(db as never, "holder");
    expect(out.packets?.skipped).toBe("not-enabled");
    expect(
      db.writes.some((w) => w.table === "vsac_authoring_packets" || w.table === "audit_events"),
    ).toBe(false);
  });

  it("with draftPackets, a request parked as awaiting_steward this cycle gets its packet this cycle, once", async () => {
    const db = cycleDb();
    const out = await runAutoTerminologistCycle(db as never, "holder", { draftPackets: true });
    expect(out.packets?.drafted).toBe(1);
    expect(packets(db)).toHaveLength(1);
    expect(db.tables.terminology_requests[0].status).toBe("awaiting_steward");
    const logRows = logs(db).length;
    await runAutoTerminologistCycle(db as never, "holder", { draftPackets: true });
    expect(packets(db)).toHaveLength(1);
    expect(logs(db).length).toBe(logRows + 1); // only the per-cycle heartbeat
    expect(logs(db).at(-1)!.action).toBe("heartbeat");
  });

  it("respects the kill switch", async () => {
    const db = makeFakeDb({
      system_settings: [{ id: 1, automation_enabled: false }],
      terminology_requests: [request()],
    });
    const out = await runAutoTerminologistCycle(db as never, "holder", { draftPackets: true });
    expect(out.ran).toBe(false);
    expect(packets(db)).toHaveLength(0);
  });
});

describe("buildEntryChecklist", () => {
  it("is ordered, plain-language, and tells the author not to add unvalidated or excluded codes", () => {
    const steps = buildEntryChecklist({
      title: "X Set",
      purpose: { clinical_focus: "focus" },
      code_system: "RxNorm",
      code_system_version: "RxNorm 2026-11-02",
      definition_type: "extensional",
      codes: [{ code: "1", display: "a", tty: "IN" }],
      excluded_codes: [{ code: "2", display: "b", reason: "topical." }],
      unverified_codes: [{ code: "3", display: "c" }],
      reuse_candidates: [{ oid: "2.16.840.1.1.1", name: "Other", fit: "check_in_vsac" }],
      clinical_questions: [{ id: "q1", decision: null }],
      consumer_ref: { dependency_names: ["X Set"] },
    });
    expect(steps[0]).toMatch(/Open the VSAC Authoring Tool/);
    expect(
      steps.some((s) => /Reuse check first.*2\.16\.840\.1\.1\.1 "Other" \(check in VSAC\)/.test(s)),
    ).toBe(true);
    expect(
      steps.some((s) => /Do not start authoring until the 1 open clinical question/.test(s)),
    ).toBe(true);
    expect(steps.some((s) => /named exactly "X Set"/.test(s))).toBe(true);
    expect(steps.some((s) => /Do NOT add .* 2 b \(topical\)/.test(s))).toBe(true);
    expect(steps.some((s) => /Check the 1 unverified code/.test(s))).toBe(true);
    expect(steps.some((s) => /1 IN/.test(s))).toBe(true);
    expect(steps.some((s) => /different people|different person/.test(s))).toBe(true);
  });

  it("with no validated codes it says nothing has been validated", () => {
    const steps = buildEntryChecklist({
      title: "Y",
      codes: [],
      unverified_codes: [{ code: "9", display: "z" }],
    });
    expect(steps.some((s) => /No code in this packet has been validated yet/.test(s))).toBe(true);
  });
});
