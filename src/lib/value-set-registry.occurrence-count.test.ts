import { beforeEach, describe, expect, it } from "vitest";
import { requestTerminologyUpdate } from "../../supabase/functions/_shared/value-set-registry";
import { makeFakeDb, type FakeDb } from "./test-support/fake-supabase";

/**
 * Tests for requestTerminologyUpdate()'s demand tracking, against an
 * in-memory fake that emulates the Phase 0 database behaviours:
 *  - the unique ACTIVE dedup index (pending / awaiting_steward /
 *    clarification_needed), and
 *  - terminology_request_evidence UNIQUE (request_id, mrn) plus the trigger
 *    that makes occurrence_count = number of distinct patients.
 *
 * occurrence_count is "how many distinct patients stand behind this gap",
 * NOT "how many times a sweep re-visited it" (a single row once reached
 * 2,788 that way).
 */

const base = {
  requesting_consumer: "Auto Terminologist · Proactive Sweep",
  requested_name: 'Condition coverage for "Hypertension"',
  justification: "test",
  vocabulary: "SNOMED CT",
};
const seed = [{ code: "38341003", display: "Hypertension", vocabulary: "SNOMED CT" }];

function newDb(): FakeDb {
  const db = makeFakeDb({ custom_value_sets: [] });
  // UMLS/VSAC lookups inside recommendDefinitionType degrade gracefully when
  // the proxy errors — irrelevant to what is under test here.
  db.functions.invoke.mockResolvedValue({ data: null, error: { message: "offline" } });
  return db;
}

const requests = (db: FakeDb) => db.tables.terminology_requests ?? [];
const evidence = (db: FakeDb) => db.tables.terminology_request_evidence ?? [];

describe("requestTerminologyUpdate — distinct-patient occurrence_count", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = newDb();
  });

  it("files a fresh pending request with occurrence_count 1 and records the patient as evidence", async () => {
    await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-1" }, db);

    expect(requests(db)).toHaveLength(1);
    expect(requests(db)[0]).toMatchObject({ status: "pending", occurrence_count: 1 });
    expect(evidence(db)).toEqual([
      expect.objectContaining({ mrn: "MRN-1", source: "Auto Terminologist · Proactive Sweep" }),
    ]);
  });

  it("does NOT inflate the count when the same patient is re-visited (sweep re-check)", async () => {
    for (let i = 0; i < 25; i++) {
      await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-1" }, db);
    }
    expect(requests(db)).toHaveLength(1);
    expect(requests(db)[0].occurrence_count).toBe(1);
    expect(evidence(db)).toHaveLength(1);
  });

  it("counts a second distinct patient and merges a genuinely new seed code, append-only", async () => {
    await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-1" }, db);
    const original = JSON.stringify(requests(db)[0].seed_codes);
    await requestTerminologyUpdate(
      {
        ...base,
        seed_codes: [
          ...seed,
          { code: "I10", display: "Essential hypertension", vocabulary: "ICD-10" },
        ],
        related_mrn: "MRN-2",
      },
      db,
    );
    expect(requests(db)).toHaveLength(1);
    expect(requests(db)[0].occurrence_count).toBe(2);
    // the existing seed is still there, untouched, with the new one appended
    expect(JSON.stringify(requests(db)[0].seed_codes).startsWith(original.slice(0, -1))).toBe(true);
    expect(requests(db)[0].seed_codes.map((c: { code: string }) => c.code)).toEqual([
      "38341003",
      "I10",
    ]);
  });

  it("a hit with no related_mrn files/merges but cannot add a patient", async () => {
    await requestTerminologyUpdate({ ...base, seed_codes: seed }, db);
    await requestTerminologyUpdate({ ...base, seed_codes: seed }, db);
    expect(requests(db)).toHaveLength(1);
    expect(requests(db)[0].occurrence_count).toBe(1);
    expect(evidence(db)).toHaveLength(0);
  });
});

describe("requestTerminologyUpdate — moving a row out of `pending` cannot cause a re-file", () => {
  it.each(["awaiting_steward", "clarification_needed"])(
    "merges into the existing %s request instead of inserting a duplicate",
    async (status) => {
      const db = newDb();
      await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-1" }, db);
      requests(db)[0].status = status; // what the demand pass does
      db.functions.invoke.mockClear();

      await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-2" }, db);

      expect(requests(db)).toHaveLength(1);
      expect(requests(db)[0].occurrence_count).toBe(2);
      // and the merge path no longer pays for UMLS/VSAC lookups it throws away
      expect(db.functions.invoke).not.toHaveBeenCalled();
    },
  );

  it("still files a NEW request once the previous one has left the active states", async () => {
    const db = newDb();
    await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-1" }, db);
    requests(db)[0].status = "sent_to_vsac"; // a human acted on it
    await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-2" }, db);
    expect(requests(db)).toHaveLength(2);
  });

  it("falls back to merging when a concurrent caller wins the insert race (23505)", async () => {
    const db = newDb();
    // A competing writer files the same gap after our existence check but
    // before our insert lands.
    let raced = false;
    db.hooks.beforeInsert = (table) => {
      if (table !== "terminology_requests" || raced) return;
      raced = true;
      requests(db).push({
        id: "raced-1",
        requesting_consumer: base.requesting_consumer,
        requested_name: base.requested_name,
        request_type: "create",
        status: "pending",
        seed_codes: seed,
        occurrence_count: 1,
      });
    };

    await requestTerminologyUpdate({ ...base, seed_codes: seed, related_mrn: "MRN-9" }, db);

    expect(raced).toBe(true);
    expect(requests(db)).toHaveLength(1);
    expect(requests(db)[0].id).toBe("raced-1");
    expect(requests(db)[0].occurrence_count).toBe(1);
    expect(evidence(db).map((e) => e.mrn)).toEqual(["MRN-9"]);
  });
});
