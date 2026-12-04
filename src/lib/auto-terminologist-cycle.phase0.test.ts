import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  processPendingTerminologyRequests,
  runAutoTerminologistCycle,
  runProactiveSweepPass,
  runValueSetStalenessPass,
  stateHash,
  umlsSearchKeyword,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";

const DAY = 24 * 60 * 60_000;
const logs = (db: FakeDb, action?: string) =>
  (db.tables.auto_terminologist_log ?? []).filter((l) => !action || l.action === action);
const reqs = (db: FakeDb) => db.tables.terminology_requests ?? [];

function request(over: Row = {}): Row {
  return {
    id: "r1",
    requesting_consumer: "Auto Terminologist · Proactive Sweep",
    requested_name: 'Condition coverage for "GERD"',
    justification: "j",
    priority: "normal",
    vocabulary: "SNOMED CT",
    seed_codes: [{ code: "235595009", display: "GERD", vocabulary: "SNOMED CT" }],
    request_type: "create",
    status: "pending",
    recommended_type: "extensional",
    requested_at: "2026-11-20T00:00:00Z",
    umls_candidates: null,
    last_logged_state_hash: null,
    quality_gate_notes: null,
    ...over,
  };
}

function umlsHits(n: number, ok = true) {
  return {
    data: ok
      ? {
          result: {
            results: Array.from({ length: n }, (_, i) => ({
              ui: String(100000000 + i),
              name: `Hit ${i}`,
            })),
          },
        }
      : null,
    error: ok ? null : { message: "down" },
  };
}

describe("demand pass — unstick the queue", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = makeFakeDb({ terminology_requests: [request()] });
    db.functions.invoke.mockResolvedValue(umlsHits(5));
  });

  it("moves a pending row that already has recommended_type to awaiting_steward instead of skipping it", async () => {
    const out = await processPendingTerminologyRequests(db);
    expect(out.awaitingSteward).toBe(1);
    expect(reqs(db)[0].status).toBe("awaiting_steward");
  });

  it("never mutates seed_codes, even when UMLS returns plenty of hits; hits go to umls_candidates", async () => {
    const before = JSON.stringify(reqs(db)[0].seed_codes);
    await processPendingTerminologyRequests(db);
    expect(JSON.stringify(reqs(db)[0].seed_codes)).toBe(before);
    expect(reqs(db)[0].umls_candidates.hits).toHaveLength(5);
    // and no write anywhere carries a seed_codes key from this pass
    const seedWrites = db.writes.filter(
      (w) =>
        w.table === "terminology_requests" &&
        w.op === "update" &&
        "seed_codes" in (w.payload as Row),
    );
    expect(seedWrites).toHaveLength(0);
  });

  it("searches the cleaned clinical keyword with a less strict search type, not the boilerplate sentence", async () => {
    await processPendingTerminologyRequests(db);
    const body = db.functions.invoke.mock.calls[0][1].body;
    expect(body.params.string).toBe("GERD");
    expect(body.params.searchType).toBe("approximate");
    expect(body.params.sabs).toBe("SNOMEDCT_US");
  });

  it("extracts the keyword from every boilerplate shape the sweep files", () => {
    expect(umlsSearchKeyword('Condition coverage for "Hypertension"')).toBe("Hypertension");
    expect(umlsSearchKeyword('Allergen-class coverage for "Penicillin"')).toBe("Penicillin");
    expect(umlsSearchKeyword('Drug-Allergy coverage for "Sulfa"')).toBe("Sulfa");
    expect(umlsSearchKeyword("Sepsis Indicators")).toBe("Sepsis Indicators");
  });

  it("sends a row with empty seed codes to clarification_needed", async () => {
    db = makeFakeDb({ terminology_requests: [request({ seed_codes: [] })] });
    const out = await processPendingTerminologyRequests(db);
    expect(out.gated).toBe(1);
    expect(reqs(db)[0].status).toBe("clarification_needed");
    expect(reqs(db)[0].quality_gate_notes).toMatch(/No seed codes/);
    expect(db.functions.invoke).not.toHaveBeenCalled(); // nothing to suggest against
  });

  it("re-gates a clarification_needed row and promotes it once seed codes arrive", async () => {
    db = makeFakeDb({
      terminology_requests: [request({ status: "clarification_needed", seed_codes: [] })],
    });
    await processPendingTerminologyRequests(db);
    expect(reqs(db)[0].status).toBe("clarification_needed");
    reqs(db)[0].seed_codes = [{ code: "235595009", display: "GERD", vocabulary: "SNOMED CT" }]; // a merge added one
    await processPendingTerminologyRequests(db);
    expect(reqs(db)[0].status).toBe("awaiting_steward");
  });

  it("leaves rows in other states (vsac_staged, sent_to_vsac, resolved) alone", async () => {
    db = makeFakeDb({
      terminology_requests: [
        request({ id: "a", status: "vsac_staged" }),
        request({ id: "b", status: "sent_to_vsac" }),
        request({ id: "c", status: "resolved" }),
      ],
    });
    const out = await processPendingTerminologyRequests(db);
    expect(out.scanned).toBe(0);
    expect(db.writes).toHaveLength(0);
  });

  it("is quiet on the second pass: no writes, no log rows (state-change logging survives a cold isolate)", async () => {
    await processPendingTerminologyRequests(db);
    const writesAfterFirst = db.writes.length;
    const logsAfterFirst = logs(db).length;
    // a second invocation is a fresh call with no module state carried over
    await processPendingTerminologyRequests(db);
    expect(db.writes.length).toBe(writesAfterFirst);
    expect(logs(db).length).toBe(logsAfterFirst);
  });

  it("logs a seedless request ONCE across many cycles (was one 'requested' row per cycle)", async () => {
    db = makeFakeDb({ terminology_requests: [request({ seed_codes: [] })] });
    for (let i = 0; i < 12; i++) await processPendingTerminologyRequests(db);
    expect(logs(db, "requested")).toHaveLength(1);
    expect(reqs(db)[0].last_logged_state_hash).toBeTruthy();
    expect(reqs(db)[0].last_logged_at).toBeTruthy();
  });

  it("does not log rows the migration already parked as clarification_needed", async () => {
    db = makeFakeDb({
      terminology_requests: [
        request({
          status: "clarification_needed",
          seed_codes: [],
          quality_gate_notes: "No seed codes supplied — no scan match available yet",
        }),
      ],
    });
    await processPendingTerminologyRequests(db);
    await processPendingTerminologyRequests(db);
    expect(logs(db, "requested")).toHaveLength(0);
    expect(reqs(db)[0].last_logged_state_hash).toBeTruthy();
  });

  it("backfills UMLS candidates for rows the migration parked as awaiting_steward, within the per-cycle budget", async () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      request({
        id: `r${i}`,
        requested_name: `Condition coverage for "T${i}"`,
        status: "awaiting_steward",
      }),
    );
    db = makeFakeDb({ terminology_requests: rows });
    db.functions.invoke.mockResolvedValue(umlsHits(3));
    const out = await processPendingTerminologyRequests(db);
    expect(db.functions.invoke).toHaveBeenCalledTimes(25);
    expect(out.umlsCandidates).toBe(25);
    expect(reqs(db).filter((r) => r.umls_candidates).length).toBe(25);
    await processPendingTerminologyRequests(db);
    expect(reqs(db).filter((r) => r.umls_candidates).length).toBe(40); // drained
    expect(db.functions.invoke).toHaveBeenCalledTimes(40); // each row searched exactly once
  });

  it("stops searching after 3 consecutive UMLS failures and leaves candidates NULL for a retry", async () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      request({
        id: `r${i}`,
        requested_name: `Condition coverage for "T${i}"`,
        status: "awaiting_steward",
      }),
    );
    db = makeFakeDb({ terminology_requests: rows });
    db.functions.invoke.mockResolvedValue(umlsHits(0, false));
    await processPendingTerminologyRequests(db);
    expect(db.functions.invoke).toHaveBeenCalledTimes(3);
    expect(reqs(db).every((r) => r.umls_candidates === null)).toBe(true);
  });

  it("records 'UMLS found nothing' as an empty hits list so it is not re-searched forever", async () => {
    db.functions.invoke.mockResolvedValue(umlsHits(0));
    await processPendingTerminologyRequests(db);
    expect(reqs(db)[0].umls_candidates.hits).toEqual([]);
    await processPendingTerminologyRequests(db);
    expect(db.functions.invoke).toHaveBeenCalledTimes(1);
  });
});

describe("proactive sweep — allergen classes and condition codes", () => {
  const vs: never[] = [];
  function chart(mrn: string, over: Row = {}) {
    return {
      patients: [{ mrn, status: "Admitted" }],
      allergies: [
        {
          mrn,
          status: "active",
          substance: "Penicillin",
          substance_snomed: "764146007",
          substance_rxcui: null,
        },
      ],
      medication_orders: [
        { mrn, rxnorm_code: "29046", rxnorm_display: "Lisinopril" },
        { mrn, rxnorm_code: "1364430", rxnorm_display: "Apixaban" },
        { mrn, rxnorm_code: "723", rxnorm_display: "Amoxicillin" },
      ],
      conditions: [
        {
          mrn,
          clinical_status: "active",
          snomed_code: "38341003",
          snomed_display: "Hypertension",
          icd10_code: null,
          icd10_display: null,
          display_text: "BP high since Tuesday",
        },
      ],
      ...over,
    };
  }

  it("files ONE allergen-class request seeded only with the allergen and its class members", async () => {
    const db = makeFakeDb(chart("MRN-1"));
    await runProactiveSweepPass(db, vs);
    const r = reqs(db).find((x) => x.requested_name.startsWith("Allergen-class"))!;
    expect(r.requested_name).toBe('Allergen-class coverage for "Penicillin"');
    const codes = r.seed_codes.map((s: { code: string }) => s.code).sort();
    expect(codes).toEqual(["723", "764146007"]);
    expect(JSON.stringify(r.seed_codes)).not.toMatch(/Lisinopril|Apixaban|29046|1364430/);
    // none of the legacy shapes are produced any more
    expect(
      reqs(db).some((x) => /^Drug-Allergy coverage|^Allergy-class coverage/.test(x.requested_name)),
    ).toBe(false);
    expect(reqs(db).every((x) => x.seed_codes.length > 0)).toBe(true);
  });

  it("does not file an allergen class that a published value set already covers", async () => {
    const db = makeFakeDb(chart("MRN-1"));
    await runProactiveSweepPass(db, [
      { name: "Penicillin Allergy RXNORM", codes: [{ code: "723" }] } as never,
    ]);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Allergen-class"))).toBe(false);
  });

  it("still files an allergen class when an authoring packet merely CONTAINS its codes (names differ)", async () => {
    const db = makeFakeDb({
      ...chart("MRN-1"),
      vsac_authoring_packets: [
        {
          id: "p",
          slug: "p",
          title: "Zzz Cohort",
          status: "authoring_in_vsac",
          codes: [{ code: "723" }, { code: "764146007" }],
        },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Allergen-class"))).toBe(true);
  });

  it("does not file an allergen class that an authored packet covers", async () => {
    const db = makeFakeDb({
      ...chart("MRN-1"),
      vsac_authoring_packets: [
        {
          id: "p",
          slug: "p",
          title: "Penicillin Class Drugs",
          status: "authoring_in_vsac",
          codes: [],
        },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Allergen-class"))).toBe(false);
    // the (unrelated) condition gap is still filed
    expect(reqs(db).some((x) => x.requested_name.startsWith("Condition coverage"))).toBe(true);
  });

  it("files a condition gap even when an authored packet merely CONTAINS the code (an ED cohort is not a set for the condition)", async () => {
    // was: "does not file a condition gap that an authored packet covers by code membership"
    const db = makeFakeDb({
      ...chart("MRN-1"),
      vsac_authoring_packets: [
        { id: "p", slug: "p", title: "Zzz", status: "bound", codes: [{ code: "38341003" }] },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Condition coverage"))).toBe(true);
  });

  it("does not file a condition gap that an authored packet NAMED for the condition covers", async () => {
    const db = makeFakeDb({
      ...chart("MRN-1"),
      vsac_authoring_packets: [
        { id: "p", slug: "p", title: "Hypertension", status: "authoring_in_vsac", codes: [] },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Condition coverage"))).toBe(false);
  });

  it("still suppresses a condition gap by a PUBLISHED library set's code membership, with unrelated names", async () => {
    const set = { id: "v", name: "Zzz Cohort", status: "published", codes: [{ code: "38341003" }] };
    const db = makeFakeDb({ ...chart("MRN-1"), custom_value_sets: [set] });
    await runProactiveSweepPass(db, [set] as never);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Condition coverage"))).toBe(false);
  });

  it("does NOT suppress a condition gap by a published library set's NAME; an authored packet's name does", async () => {
    // (the earlier test, extended: "Hypertension Indicators" now suppresses by name; the library
    // set "Type 2 Diabetes Mellitus" with unrelated codes still does not)
    const db = makeFakeDb({
      ...chart("MRN-1", {
        conditions: [
          {
            mrn: "MRN-1",
            clinical_status: "active",
            snomed_code: "44054006",
            snomed_display: "Type 2 diabetes mellitus",
            icd10_code: null,
            icd10_display: null,
          },
          {
            mrn: "MRN-1",
            clinical_status: "active",
            snomed_code: "38341003",
            snomed_display: "Hypertension",
            icd10_code: null,
            icd10_display: null,
          },
        ],
      }),
      custom_value_sets: [
        { id: "v", name: "Type 2 Diabetes Mellitus", status: "published", codes: [{ code: "1" }] },
      ],
      vsac_authoring_packets: [
        { id: "p", slug: "p", title: "Hypertension Indicators", status: "bound", codes: [] },
      ],
    });
    await runProactiveSweepPass(db, vs);
    const names = reqs(db)
      .map((x) => x.requested_name)
      .filter((n) => n.startsWith("Condition coverage"));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/diabetes/i);
  });

  it("an allergen class is covered by a packet title that differs only by plural/generic words", async () => {
    const db = makeFakeDb({
      ...chart("MRN-1", {
        allergies: [
          {
            mrn: "MRN-1",
            status: "active",
            substance: "NSAID",
            substance_snomed: null,
            substance_rxcui: "5640",
          },
        ],
      }),
      vsac_authoring_packets: [
        { id: "p", slug: "p", title: "NSAIDs", status: "published", codes: [] },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Allergen-class"))).toBe(false);
  });

  it("a draft packet does not suppress a gap", async () => {
    const db = makeFakeDb({
      ...chart("MRN-1"),
      vsac_authoring_packets: [
        { id: "p", slug: "p", title: "Penicillin Class Drugs", status: "draft", codes: [] },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db).some((x) => x.requested_name.startsWith("Allergen-class"))).toBe(true);
  });

  it("a coverage lookup failure skips the sweep with no writes", async () => {
    const db = makeFakeDb(chart("MRN-1"));
    const failing = {
      ...db,
      from: (t: string) =>
        t === "vsac_authoring_packets"
          ? { select: () => ({ in: async () => ({ data: null, error: { message: "boom" } }) }) }
          : db.from(t),
    };
    const out = await runProactiveSweepPass(failing as never, vs);
    expect(out).toMatchObject({
      skipped: "coverage-lookup-failed",
      patientsChecked: 0,
      gapsFiled: 0,
    });
    expect(db.writes).toHaveLength(0);
  });

  it("repeated sweep visits do not multiply requests or occurrence_count; a second patient counts once", async () => {
    const db = makeFakeDb(chart("MRN-1"));
    for (let i = 0; i < 10; i++) await runProactiveSweepPass(db, vs);
    // simulate the demand pass moving everything out of `pending` in between
    for (const r of reqs(db)) r.status = "awaiting_steward";
    for (let i = 0; i < 10; i++) await runProactiveSweepPass(db, vs);
    const n = reqs(db).length;
    expect(n).toBe(2); // one allergen-class + one condition
    expect(reqs(db).every((r) => r.occurrence_count === 1)).toBe(true);

    db.tables.patients = [{ mrn: "MRN-2", status: "Admitted" }];
    db.tables.allergies.push({
      mrn: "MRN-2",
      status: "active",
      substance: "Penicillin",
      substance_snomed: "764146007",
      substance_rxcui: null,
    });
    db.tables.conditions.push({
      mrn: "MRN-2",
      clinical_status: "active",
      snomed_code: "38341003",
      snomed_display: "Hypertension",
      icd10_code: null,
      icd10_display: null,
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db)).toHaveLength(n);
    expect(reqs(db).every((r) => r.occurrence_count === 2)).toBe(true);
  });

  it("keys conditions by code and names them from snomed_display, not free-text display_text", async () => {
    const db = makeFakeDb({
      patients: [
        { mrn: "MRN-1", status: "Admitted" },
        { mrn: "MRN-2", status: "Admitted" },
      ],
      allergies: [],
      medication_orders: [],
      conditions: [
        {
          mrn: "MRN-1",
          clinical_status: "active",
          snomed_code: "29857009",
          snomed_display: "Chest pain",
          display_text: "Severe chest pain for the last two hours",
        },
        {
          mrn: "MRN-2",
          clinical_status: "active",
          snomed_code: "29857009",
          snomed_display: "Chest pain finding",
          display_text: "Crushing substernal chest pressure radiating to left arm",
        },
      ],
    });
    await runProactiveSweepPass(db, vs);
    expect(reqs(db)).toHaveLength(1); // same code, one request, despite different displays
    expect(reqs(db)[0].requested_name).toBe('Condition coverage for "Chest pain"');
    expect(reqs(db)[0].requested_name).not.toMatch(/two hours|crushing/i);
  });

  it("does not seed a substance code that belongs to a different class (cefazolin charted as 764146007)", async () => {
    const db = makeFakeDb(
      chart("MRN-1", {
        allergies: [
          {
            mrn: "MRN-1",
            status: "active",
            substance: "Cefazolin",
            substance_snomed: "764146007",
            substance_rxcui: null,
          },
        ],
        medication_orders: [{ mrn: "MRN-1", rxnorm_code: "4053", rxnorm_display: "ceftriaxone" }],
      }),
    );
    await runProactiveSweepPass(db, vs);
    const r = reqs(db).find((x) => x.requested_name.startsWith("Allergen-class"))!;
    expect(r.requested_name).toBe('Allergen-class coverage for "Cephalosporin"');
    expect(r.seed_codes.map((s: { code: string }) => s.code)).toEqual(["4053"]);
  });

  it("files nothing for an allergy with no coded seed at all", async () => {
    const db = makeFakeDb(
      chart("MRN-1", {
        allergies: [
          {
            mrn: "MRN-1",
            status: "active",
            substance: "Kryptonite",
            substance_snomed: null,
            substance_rxcui: null,
          },
        ],
        medication_orders: [],
        conditions: [],
      }),
    );
    await runProactiveSweepPass(db, vs);
    expect(reqs(db)).toHaveLength(0);
  });
});

describe("staleness — 365-day clock, persisted state", () => {
  const now = Date.now();
  const vsRow = (id: string, daysAgo: number): Row => ({
    id,
    name: `VS ${id}`,
    codes: [],
    published_at: new Date(now - daysAgo * DAY).toISOString(),
    change_history: [],
    review_due_at: null,
  });

  it("does not flag a value set published 200 days ago (the old 183-day clock would have)", async () => {
    const vs = vsRow("a", 200);
    const db = makeFakeDb({ custom_value_sets: [vs] });
    const out = await runValueSetStalenessPass(db, [vs as never]);
    expect(out.dueForReview).toBe(0);
    expect(logs(db, "review_due")).toHaveLength(0);
    // ...but the persisted due date is recorded
    expect(new Date(db.tables.custom_value_sets[0].review_due_at).getTime()).toBeCloseTo(
      new Date(vs.published_at).getTime() + 365 * DAY,
      -4,
    );
  });

  it("flags a value set past 365 days exactly once, across repeated cycles", async () => {
    const vs = vsRow("b", 400);
    const db = makeFakeDb({ custom_value_sets: [vs] });
    // the fake has no real range filter on run_at ordering issues; rows are inserted by logActivity
    for (let i = 0; i < 6; i++) {
      const out = await runValueSetStalenessPass(db, [db.tables.custom_value_sets[0] as never]);
      expect(out.dueForReview).toBe(1);
    }
    expect(logs(db, "review_due")).toHaveLength(1);
  });

  it("does not rewrite review_due_at when it is already current", async () => {
    const vs = vsRow("c", 100);
    const db = makeFakeDb({ custom_value_sets: [vs] });
    await runValueSetStalenessPass(db, [db.tables.custom_value_sets[0] as never]);
    const writes = db.writes.length;
    await runValueSetStalenessPass(db, [db.tables.custom_value_sets[0] as never]);
    expect(db.writes.length).toBe(writes);
  });
});

describe("cycle guards", () => {
  it("respects the automation_enabled kill switch: no passes run, no requests touched", async () => {
    const db = makeFakeDb({
      system_settings: [{ id: 1, automation_enabled: false }],
      terminology_requests: [request()],
    });
    const out = await runAutoTerminologistCycle(db as never, "holder");
    expect(out).toEqual({ ran: false, reason: "automation-off" });
    expect(db.functions.invoke).not.toHaveBeenCalled();
    expect(reqs(db)[0].status).toBe("pending");
    expect(db.writes.every((w) => w.table === "automation_watchdog_logs")).toBe(true);
  });

  it("stateHash is deterministic and sensitive to its parts", () => {
    expect(stateHash("a", "b")).toBe(stateHash("a", "b"));
    expect(stateHash("a", "b")).not.toBe(stateHash("ab"));
    expect(stateHash("clarification_needed", "x")).not.toBe(stateHash("clarification_needed", "y"));
  });

  it("the whole cycle is quiet at steady state (heartbeat only)", async () => {
    const db = makeFakeDb({
      system_settings: [{ id: 1, automation_enabled: true }],
      terminology_requests: [request()],
      patients: [],
      custom_value_sets: [],
      value_set_dependencies: [],
    });
    db.functions.invoke.mockResolvedValue(umlsHits(2));
    await runAutoTerminologistCycle(db as never, "holder");
    const first = logs(db).length;
    await runAutoTerminologistCycle(db as never, "holder");
    // exactly one new row per cycle: the summary/heartbeat
    expect(logs(db).length).toBe(first + 1);
    expect(logs(db).at(-1)!.action).toBe("heartbeat");
  });
});
