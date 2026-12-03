import { beforeEach, describe, expect, it } from "vitest";
import {
  buildDraftPacketFromRequest,
  runAutoTerminologistCycle,
  runVsacPacketDraftPass,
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

  it("drafts at most 10 per cycle, highest priority first, then drains the rest", async () => {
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
    expect(first).toMatchObject({ candidates: 12, drafted: 10 });
    expect(packets(db).map((p) => p.request_id)).toContain(rows[11].id); // the high-priority one went first
    const second = await runVsacPacketDraftPass(db);
    expect(second).toMatchObject({ candidates: 2, drafted: 2 });
    expect(packets(db)).toHaveLength(12);
    expect(new Set(packets(db).map((p) => p.slug)).size).toBe(12);
  });

  it("stops after a permission error instead of retrying every request", async () => {
    const denied = {
      ...db,
      from: (t: string) =>
        t === "vsac_authoring_packets"
          ? {
              select: () => ({ in: async () => ({ data: [], error: null }) }),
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
