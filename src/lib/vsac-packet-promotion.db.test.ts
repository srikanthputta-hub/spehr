// @vitest-environment node
/**
 * The promotion pass against the REAL Phase 1 + Phase 1b migrations in an in-memory Postgres (PGlite):
 * its writes go through the real packet_update_fields / packet_transition as service_role, so the whitelist,
 * the `codes` CHECK, the verification-invalidating trigger, the audit rows and the grants are the real ones.
 * Reads come from a snapshot of the database taken before each pass; RxNav and the FHIR server are mocked.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  promotionContentHash,
  runPacketPromotionPass,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { makeFakeDb } from "./test-support/fake-supabase";
import { TX, mockFetch } from "./test-support/terminology-mock";

const read = (f: string) =>
  readFileSync(resolve(__dirname, "../../supabase/migrations", f), "utf8");
const PHASE1 = read("20261203150000_phase1_vsac_authoring_packets.sql");
const PHASE1B = read("20261204000000_phase1b_verified_authoring_board.sql");

const HARNESS = `
  create role anon; create role authenticated; create role service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create table terminology_requests(id uuid primary key default gen_random_uuid(), status text, updated_at timestamptz);
  create table custom_value_sets(id uuid primary key default gen_random_uuid(), name text, status text, oid text);
  create table value_set_dependencies(id uuid primary key default gen_random_uuid(), value_set_name text, value_set_id uuid);
  create function touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
`;

let db: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> =>
  (await db.query<Row>(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

beforeEach(async () => {
  db = new PGlite();
  await db.exec(HARNESS);
  await db.exec(PHASE1);
  await db.exec(PHASE1B);
});
afterEach(async () => {
  await db.close();
});

const PURPOSE = {
  clinical_focus: "Represents the need.",
  data_element_scope: "Medications.",
  inclusion_criteria: "Includes the explicitly reviewed RxNorm concept(s) for this request.",
  exclusion_criteria: "Excludes inactive/retired concepts.",
};

async function insertDraft(over: Row = {}): Promise<string> {
  const r = {
    slug: "apixaban-aaaa1111",
    title: "Apixaban",
    patient_impact: 3,
    code_system: "RxNorm",
    definition_type: "extensional",
    purpose: PURPOSE,
    unverified_codes: [{ code: "1364430", display: "apixaban", note: "Seed code from the chart." }],
    consumer_ref: { dependency_names: [], files: [] },
    ...over,
  };
  const row = await one(
    `insert into vsac_authoring_packets
       (slug, source, status, title, patient_impact, code_system, definition_type, purpose, unverified_codes, consumer_ref)
     values ($1, 'auto', 'draft', $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) returning id`,
    [
      r.slug,
      r.title,
      r.patient_impact,
      r.code_system,
      r.definition_type,
      JSON.stringify(r.purpose),
      JSON.stringify(r.unverified_codes),
      JSON.stringify(r.consumer_ref),
    ],
  );
  return row.id as string;
}

/** A client whose reads are a snapshot of the real tables and whose RPCs run the real SQL as service_role. */
async function client() {
  const fake = makeFakeDb({
    vsac_authoring_packets: await q("select * from vsac_authoring_packets"),
    value_set_dependencies: await q("select * from value_set_dependencies"),
    custom_value_sets: await q("select * from custom_value_sets"),
  });
  fake.hooks.cloneReads = true;
  const calls: Array<{ fn: string; args: Row }> = [];
  fake.rpc.mockImplementation(async (fn: string, args: Row) => {
    calls.push({ fn, args });
    await db.exec("set role service_role");
    try {
      if (fn === "packet_update_fields") {
        const r = await one("select * from packet_update_fields($1, $2::jsonb, $3)", [
          args.p_packet_id,
          JSON.stringify(args.p_patch),
          args.p_actor,
        ]);
        return { data: r, error: null };
      }
      if (fn === "packet_transition") {
        const r = await one("select * from packet_transition($1, $2, $3, $4)", [
          args.p_packet_id,
          args.p_to,
          args.p_actor,
          args.p_note ?? null,
        ]);
        return { data: r, error: null };
      }
      return { data: null, error: null };
    } catch (e) {
      return {
        data: null,
        error: { message: e instanceof Error ? e.message : String(e), code: "" },
      };
    } finally {
      await db.exec("reset role");
    }
  });
  return { fake, calls };
}

const run = async (f: ReturnType<typeof mockFetch>, over: Row = {}) => {
  const c = await client();
  const out = await runPacketPromotionPass(c.fake as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    snomedFhirBase: TX,
    ...over,
  });
  return { out, ...c };
};

/** What the engine's verification pass writes on a pass (service_role updates verification_* directly). */
const engineVerdict = (id: string, status: "passed" | "failed") =>
  one(
    `update vsac_authoring_packets
        set verification_status = $2,
            verified_at = case when $2 = 'passed' then clock_timestamp() end,
            verification = '{"checks":[]}'::jsonb
      where id = $1 returning *`,
    [id, status],
  );

describe("promotion against the real packet RPCs", () => {
  it("promotes through packet_update_fields: codes pass the validated CHECK, the edit is audited and resets verification", async () => {
    const id = await insertDraft();
    const before = await one("select * from vsac_authoring_packets where id = $1", [id]);
    const { out } = await run(mockFetch());
    expect(out).toMatchObject({ promoted: 1, errors: 0 });

    const p = await one("select * from vsac_authoring_packets where id = $1", [id]);
    expect(p.status).toBe("draft");
    expect(p.codes).toEqual([
      expect.objectContaining({ code: "1364430", display: "apixaban", tty: "IN", validated: true }),
    ]);
    expect(p.unverified_codes).toEqual([]);
    expect(p.code_system_version).toBe("RxNorm 2026-11-02");
    expect(p.consumer_ref.promotion).toMatchObject({ status: "promoted" });
    expect(p.version).toBe(before.version + 1);
    expect(p.verification_status).toBe("pending"); // the Phase 1b trigger
    const audit = await q(
      "select operation, actor, detail from audit_events where data_context = $1 and operation = 'fields_edited'",
      [`vsac_packet:${p.slug}`],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe("auto-terminologist");
    expect(Object.keys(audit[0].detail.after).sort()).toEqual([
      "code_system_version",
      "codes",
      "consumer_ref",
      "purpose",
      "unverified_codes",
    ]);
  });

  it("the whole path in Postgres: promote -> verification pass -> advance to ready_to_author, audited as auto-terminologist", async () => {
    const id = await insertDraft();
    const f = mockFetch();
    await run(f);

    // not advanced while verification is pending
    let r = await run(f);
    expect(r.out.advanced).toBe(0);
    expect(
      (await one("select status from vsac_authoring_packets where id = $1", [id])).status,
    ).toBe("draft");

    // verification passes AFTER the promotion (clock_timestamp is later than checked_at)
    await new Promise((res) => setTimeout(res, 5));
    await engineVerdict(id, "passed");
    r = await run(f);
    expect(r.out.advanced).toBe(1);
    expect(r.calls.at(-1)).toMatchObject({
      fn: "packet_transition",
      args: {
        p_to: "ready_to_author",
        p_actor: "auto-terminologist",
        p_note: "Passed promotion and background verification",
      },
    });
    const p = await one("select * from vsac_authoring_packets where id = $1", [id]);
    expect(p.status).toBe("ready_to_author");
    expect(p.verification_status).toBe("passed"); // a transition is not a content edit
    expect(p.notes).toContain("Passed promotion and background verification");
    const t = await one(
      "select actor, detail from audit_events where operation = 'status_changed' and data_context = $1 order by at desc limit 1",
      [`vsac_packet:${p.slug}`],
    );
    expect(t.actor).toBe("auto-terminologist");
    expect(t.detail).toMatchObject({ from: "draft", to: "ready_to_author" });

    // and nothing more to do
    r = await run(f);
    expect(r.out).toMatchObject({ candidates: 0, advanced: 0, attempted: 0 });
  });

  it("the content fingerprint survives the jsonb round trip, and a person's edit after promotion blocks the advance", async () => {
    const id = await insertDraft();
    await run(mockFetch());
    const p = await one("select * from vsac_authoring_packets where id = $1", [id]);
    expect(p.consumer_ref.promotion.content_hash).toBe(promotionContentHash(p));

    await new Promise((res) => setTimeout(res, 5));
    await one("select * from packet_update_fields($1, $2::jsonb, 'A. Person')", [
      id,
      JSON.stringify({ code_system_version: "RxNorm 2026-10-05" }),
    ]);
    await engineVerdict(id, "passed"); // re-verified after the person's edit
    const r = await run(mockFetch());
    expect(r.out.advanced).toBe(0);
    expect(
      (await one("select status from vsac_authoring_packets where id = $1", [id])).status,
    ).toBe("draft");
  });

  it("an intensional rule packet: rule recorded in consumer_ref, nothing in codes, then advanced after verification", async () => {
    const id = await insertDraft({
      slug: "hypertension-bbbb2222",
      title: "Hypertension",
      patient_impact: 57,
      code_system: "SNOMED CT",
      definition_type: "intensional",
      purpose: {
        ...PURPOSE,
        inclusion_criteria:
          "Includes SNOMED CT concept 38341003 (Hypertension) and all of its hierarchical descendant concepts.",
      },
      unverified_codes: [
        { code: "38341003", display: "Hypertension", note: "Seed code from the chart." },
      ],
    });
    const f = mockFetch({ expand: { "38341003": 2105 } });
    const { out } = await run(f);
    expect(out).toMatchObject({ promoted: 1, errors: 0 });
    const p = await one("select * from vsac_authoring_packets where id = $1", [id]);
    expect(p.codes).toEqual([]);
    expect(p.unverified_codes).toEqual([]);
    expect(p.consumer_ref.rule).toEqual({
      type: "descendant-or-self",
      code: "38341003",
      display: "Hypertension",
      expansion_total: 2105,
    });
    expect(p.code_system_version).toBe("SNOMED CT International 20260701");
    await new Promise((res) => setTimeout(res, 5));
    await engineVerdict(id, "passed");
    expect((await run(f)).out.advanced).toBe(1);
  });

  it("a blocked packet is written through the same RPC with only consumer_ref changed", async () => {
    const id = await insertDraft({
      slug: "latex-cccc3333",
      title: "Latex",
      unverified_codes: [
        { code: "2193", display: "azithromycin", note: "Seed code from the chart." },
      ],
    });
    const { out } = await run(mockFetch());
    expect(out).toMatchObject({ blocked: 1, promoted: 0, errors: 0 });
    const p = await one("select * from vsac_authoring_packets where id = $1", [id]);
    expect(p.codes).toEqual([]);
    expect(p.unverified_codes).toHaveLength(1);
    expect(p.consumer_ref.promotion).toMatchObject({ status: "blocked" });
    expect(p.status).toBe("draft");
    const audit = await one(
      "select detail from audit_events where operation = 'fields_edited' and data_context = $1",
      [`vsac_packet:${p.slug}`],
    );
    expect(audit.detail.keys).toEqual(["consumer_ref"]);
  });
});
