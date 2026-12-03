// @vitest-environment node
/**
 * Runs the REAL Phase 1 migration followed by the REAL Phase 1b migration
 * (supabase/migrations/20261204000000_*.sql) in an in-memory Postgres (PGlite)
 * and exercises what 1b promises: the verification columns, the invalidation
 * trigger, the tightened packet_transition, packet_mark_authored, the grants,
 * and that the Phase 1 guarantees still hold. The harness is the same as the
 * Phase 1 test's (roles with permissive default privileges that the migrations
 * must REVOKE away, stubbed external tables, touch_updated_at()).
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
const idOf = async (slug: string) =>
  (await one("select id from vsac_authoring_packets where slug = $1", [slug])).id as string;
const get = (id: string) => one("select * from vsac_authoring_packets where id = $1", [id]);

const transition = (id: string, to: string, actor = "Owner", note: string | null = null) =>
  one("select * from packet_transition($1, $2, $3, $4)", [id, to, actor, note]);
const markAuthored = (
  id: string,
  author = "Claude in Chrome",
  actor = "Owner",
  note: string | null = null,
) => one("select * from packet_mark_authored($1, $2, $3, $4)", [id, author, actor, note]);

/** The engine's write: service_role updates verification_* directly. */
const engineVerdict = (id: string, status: "passed" | "failed" | "pending") =>
  one(
    `update vsac_authoring_packets
        set verification_status = $2,
            verified_at = case when $2 = 'passed' then now() end,
            verification = '{"checks":[]}'::jsonb
      where id = $1 returning *`,
    [id, status],
  );

const decideAll = async (id: string) => {
  const qs = (await get(id)).clinical_questions as Array<{ id: string }>;
  for (const question of qs) {
    await one(
      "select * from packet_record_decision($1, $2, 'decided yes', 'rationale', 'Clinician A')",
      [id, question.id],
    );
  }
};
/** decided + ready_to_author, still pending verification */
const readyUnverified = async (slug: string) => {
  const id = await idOf(slug);
  await decideAll(id);
  await transition(id, "ready_to_author");
  return id;
};
/** decided + ready_to_author + verification passed */
const readyVerified = async (slug: string) => {
  const id = await readyUnverified(slug);
  await engineVerdict(id, "passed");
  return id;
};

beforeEach(async () => {
  db = new PGlite();
  await db.exec(HARNESS);
  await db.exec(PHASE1);
  await db.exec(PHASE1B);
});
afterEach(async () => {
  await db.close();
});

describe("1b migration: shape and idempotency", () => {
  it("adds the four columns; every seed starts pending with no statuses changed", async () => {
    const rows = await q(
      "select slug, status, verification_status, verification, verified_at, authored_at from vsac_authoring_packets",
    );
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      expect(r.status).toBe("needs_clinical_decision");
      expect(r.verification_status).toBe("pending");
      expect(r.verification).toEqual({});
      expect(r.verified_at).toBeNull();
      expect(r.authored_at).toBeNull();
    }
  });

  it("running it a second time changes nothing (rows, audit, constraints, triggers)", async () => {
    const snap = () =>
      one(`select
        (select count(*) from vsac_authoring_packets)::int p,
        (select count(*) from audit_events)::int a,
        (select count(*) from pg_constraint where conrelid = 'vsac_authoring_packets'::regclass)::int c,
        (select count(*) from pg_trigger where tgrelid = 'vsac_authoring_packets'::regclass and not tgisinternal)::int t,
        (select count(*) from information_schema.columns where table_name = 'vsac_authoring_packets')::int cols,
        (select count(*) from vsac_authoring_packets where verification_status = 'pending')::int pending`);
    const before = await snap();
    await db.exec(PHASE1B);
    await db.exec(PHASE1B);
    expect(await snap()).toEqual(before);
    expect(before.pending).toBe(5);
  });

  it("CHECKs: only pending/passed/failed; verification must be an object; passed needs verified_at", async () => {
    const id = await idOf("nsaids");
    await expect(
      q("update vsac_authoring_packets set verification_status = 'ok' where id = $1", [id]),
    ).rejects.toThrow(/verification_status_chk/);
    await expect(
      q("update vsac_authoring_packets set verification = '[]'::jsonb where id = $1", [id]),
    ).rejects.toThrow(/verification_shape_chk/);
    await expect(
      q("update vsac_authoring_packets set verification_status = 'passed' where id = $1", [id]),
    ).rejects.toThrow(/verified_at_chk/);
  });
});

describe("invalidation trigger", () => {
  const CONTENT_EDITS: Array<[string, string]> = [
    ["title", "title = 'Renamed'"],
    ["consumer_ref", `consumer_ref = '{"dependency_ids":[]}'::jsonb`],
    ["purpose", `purpose = '{"clinical_focus":"x"}'::jsonb`],
    ["code_system", "code_system = 'ICD-10'"],
    ["code_system_version", "code_system_version = 'RxNorm 2099-01-01'"],
    ["definition_type", "definition_type = 'intensional'"],
    ["grouping_oids", "grouping_oids = '{1.2.3}'"],
    ["codes", `codes = '[{"code":"1","display":"x","validated":true}]'::jsonb`],
    ["excluded_codes", `excluded_codes = '[{"display":"x","reason":"r"}]'::jsonb`],
  ];

  for (const [col, set] of CONTENT_EDITS) {
    it(`a direct edit of ${col} sends a passed packet back to pending and clears verified_at`, async () => {
      const id = await readyVerified("nsaids");
      expect((await get(id)).verification_status).toBe("passed");
      const after = await one(
        `update vsac_authoring_packets set ${set} where id = $1 returning *`,
        [id],
      );
      expect(after.verification_status).toBe("pending");
      expect(after.verified_at).toBeNull();
    });
  }

  it("a failed packet is also reset to pending by an edit (so the engine re-checks it)", async () => {
    const id = await idOf("nsaids");
    await engineVerdict(id, "failed");
    const after = await one(
      "update vsac_authoring_packets set title = 'New title' where id = $1 returning *",
      [id],
    );
    expect(after.verification_status).toBe("pending");
  });

  it("an edit through packet_update_fields invalidates a pass", async () => {
    const id = await readyVerified("nsaids");
    const after = await one("select * from packet_update_fields($1, $2::jsonb, 'Editor')", [
      id,
      JSON.stringify({ title: "NSAIDs (edited)" }),
    ]);
    expect(after.verification_status).toBe("pending");
    expect(after.verified_at).toBeNull();
    await expect(markAuthored(id)).rejects.toThrow(/not passed background verification/);
  });

  it("non-content writes keep the pass: notes, priority, patient_impact, the verification write itself", async () => {
    const id = await readyVerified("nsaids");
    for (const set of [
      "notes = 'a note'",
      "priority = 'high'",
      "patient_impact = 7",
      "reuse_candidates = '[]'::jsonb",
    ]) {
      const r = await one(`update vsac_authoring_packets set ${set} where id = $1 returning *`, [
        id,
      ]);
      expect(r.verification_status, set).toBe("passed");
      expect(r.verified_at, set).not.toBeNull();
    }
  });

  it("when one UPDATE both edits content and sets verification_status, the explicit status wins", async () => {
    const id = await idOf("nsaids");
    const r = await one(
      `update vsac_authoring_packets
          set title = 'Both', verification_status = 'passed', verified_at = now()
        where id = $1 returning *`,
      [id],
    );
    expect(r.verification_status).toBe("passed");
  });

  it("recording a clinical decision resets a failed (undecided) packet to pending", async () => {
    const id = await idOf("sepsis-indicators");
    await engineVerdict(id, "failed");
    const qs = (await get(id)).clinical_questions as Array<{ id: string }>;
    const r = await one("select * from packet_record_decision($1, $2, 'Keep', 'because', 'Clin')", [
      id,
      qs[0].id,
    ]);
    expect(r.verification_status).toBe("pending");
  });
});

describe("packet_transition into authoring_in_vsac", () => {
  it("refuses a pending, failed or invalidated packet, allows a passed one", async () => {
    const id = await readyUnverified("nsaids");
    await expect(transition(id, "authoring_in_vsac")).rejects.toThrow(
      /not passed background verification/,
    );
    await engineVerdict(id, "failed");
    await expect(transition(id, "authoring_in_vsac")).rejects.toThrow(
      /not passed background verification/,
    );
    await engineVerdict(id, "passed");
    await one("update vsac_authoring_packets set title = 'Edited after pass' where id = $1", [id]);
    await expect(transition(id, "authoring_in_vsac")).rejects.toThrow(
      /not passed background verification/,
    );
    await engineVerdict(id, "passed");
    const r = await transition(id, "authoring_in_vsac");
    expect(r.status).toBe("authoring_in_vsac");
  });

  it("other transitions are unaffected by verification (withdraw, back to needs_clinical_decision)", async () => {
    const id = await readyUnverified("nsaids");
    expect((await transition(id, "needs_clinical_decision")).status).toBe(
      "needs_clinical_decision",
    );
    expect((await transition(id, "withdrawn", "Owner", "not needed")).status).toBe("withdrawn");
  });

  it("still enforces the Phase 1 undecided-question gate before the verification gate", async () => {
    const id = await idOf("nsaids");
    await engineVerdict(id, "passed");
    await expect(transition(id, "ready_to_author")).rejects.toThrow(
      /clinical question\(s\) are still undecided/,
    );
  });
});

describe("packet_mark_authored", () => {
  it("on a passed ready_to_author packet: sets author, authored_at, status; appends the note; audits once", async () => {
    const id = await readyVerified("nsaids");
    const auditsBefore = (await one("select count(*)::int n from audit_events")).n;
    const r = await markAuthored(id, "  Claude in Chrome  ", "Owner", "saved as draft in VSAC");
    expect(r.status).toBe("authoring_in_vsac");
    expect(r.authored_by).toBe("Claude in Chrome");
    expect(r.authored_at).toBeInstanceOf(Date);
    expect(r.notes).toMatch(/saved as draft in VSAC$/);
    expect(r.verification_status).toBe("passed");
    const audits = await q(
      "select * from audit_events where data_context = 'vsac_packet:nsaids' order by at desc, id limit 1",
    );
    expect((await one("select count(*)::int n from audit_events")).n).toBe(auditsBefore + 1);
    expect(audits[0].operation).toBe("status_changed");
    expect(audits[0].actor).toBe("Owner");
    expect(audits[0].detail).toMatchObject({
      from: "ready_to_author",
      to: "authoring_in_vsac",
      authored_by: "Claude in Chrome",
      via: "mark_authored",
      packet_id: id,
    });
  });

  it("refuses: pending, failed, invalidated, wrong status, undecided question, blank or oversized author", async () => {
    const id = await readyUnverified("nsaids");
    await expect(markAuthored(id)).rejects.toThrow(
      /not passed background verification \(verification status: pending\)/,
    );
    await engineVerdict(id, "failed");
    await expect(markAuthored(id)).rejects.toThrow(/verification status: failed/);
    await engineVerdict(id, "passed");
    await expect(markAuthored(id, "   ")).rejects.toThrow(/author is required/);
    await expect(markAuthored(id, "x".repeat(201))).rejects.toThrow(/1-200 printable/);
    await expect(markAuthored(id, "bad\u0007name")).rejects.toThrow(/1-200 printable/);
    await expect(markAuthored(id, "Claude", "  ")).rejects.toThrow(/actor is required/);
    await expect(markAuthored(id, "Claude", "Owner", "n".repeat(4001))).rejects.toThrow(
      /note is too long/,
    );
    await expect(
      one("select * from packet_mark_authored('00000000-0000-0000-0000-000000000000', 'a', 'b')"),
    ).rejects.toThrow(/not found/);

    // wrong status: needs_clinical_decision even though a (stale) pass is stored
    const other = await idOf("anticoagulants");
    await engineVerdict(other, "passed");
    await expect(markAuthored(other)).rejects.toThrow(/only ready_to_author packets/);

    // invalidated by an edit
    await one(
      "update vsac_authoring_packets set code_system_version = 'RxNorm 2030-01-01' where id = $1",
      [id],
    );
    await expect(markAuthored(id)).rejects.toThrow(/verification status: pending/);

    // an undecided question added behind our back (engine/service writes) blocks it even if 'passed' is forced
    await engineVerdict(id, "passed");
    await one(
      `update vsac_authoring_packets set clinical_questions = clinical_questions || '[{"id":"qx","question":"?","decision":null}]'::jsonb where id = $1`,
      [id],
    );
    expect((await get(id)).verification_status).toBe("pending"); // trigger
    await engineVerdict(id, "passed");
    await expect(markAuthored(id)).rejects.toThrow(/1 clinical question\(s\) are still undecided/);

    // nothing above changed the packet's status or wrote an audit row for mark_authored
    expect((await get(id)).status).toBe("ready_to_author");
    expect((await get(id)).authored_by).toBeNull();
    expect(
      (await one("select count(*)::int n from audit_events where detail->>'via' = 'mark_authored'"))
        .n,
    ).toBe(0);
  });

  it("is not repeatable: a second call fails because the packet is no longer ready_to_author", async () => {
    const id = await readyVerified("nsaids");
    await markAuthored(id);
    await expect(markAuthored(id, "Someone else")).rejects.toThrow(/only ready_to_author packets/);
    expect((await get(id)).authored_by).toBe("Claude in Chrome");
  });

  it("an authored packet can still go on through the Phase 1 flow, and author <> steward still holds at published", async () => {
    const id = await readyVerified("nsaids");
    await markAuthored(id, "Claude in Chrome");
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '20261204', 'Claude in Chrome', null, 'Owner')",
      [id],
    );
    await transition(id, "submitted_for_steward");
    await expect(transition(id, "published")).rejects.toThrow(/must be different people/);
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '20261204', 'Steward S', null, 'Owner')",
      [id],
    );
    expect((await transition(id, "published")).status).toBe("published");
  });

  it("status still cannot be written directly, even by the privileged role", async () => {
    const id = await readyVerified("nsaids");
    await expect(
      q("update vsac_authoring_packets set status = 'authoring_in_vsac' where id = $1", [id]),
    ).rejects.toThrow(/only change through packet_transition/);
  });
});

describe("grants after 1b", () => {
  it("anon/authenticated/service_role can EXECUTE packet_mark_authored; it is SECURITY DEFINER with a pinned search_path", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(
        (
          await one(
            `select has_function_privilege('${role}', 'public.packet_mark_authored(uuid,text,text,text)', 'execute') x`,
          )
        ).x,
      ).toBe(true);
    }
    const f = await one(
      "select prosecdef, proconfig from pg_proc where oid = 'public.packet_mark_authored(uuid,text,text,text)'::regprocedure",
    );
    expect(f.prosecdef).toBe(true);
    expect(f.proconfig).toEqual(["search_path=public"]);
    const t = await one(
      "select prosecdef, proconfig from pg_proc where oid = 'public.packet_transition(uuid,text,text,text)'::regprocedure",
    );
    expect(t.prosecdef).toBe(true);
    expect(t.proconfig).toEqual(["search_path=public"]);
  });

  it("the invalidation trigger function is not executable by clients", async () => {
    for (const role of ["anon", "authenticated"]) {
      expect(
        (
          await one(
            `select has_function_privilege('${role}', 'public.vsac_packets_invalidate_verification()', 'execute') x`,
          )
        ).x,
      ).toBe(false);
    }
  });

  it("anon cannot write verification columns or anything else; the only new thing it can do is call the RPC", async () => {
    const id = await readyVerified("nsaids");
    for (const role of ["anon", "authenticated"]) {
      const p = await one(
        `select has_table_privilege('${role}', 'public.vsac_authoring_packets', 'select') s,
                has_table_privilege('${role}', 'public.vsac_authoring_packets', 'insert') i,
                has_table_privilege('${role}', 'public.vsac_authoring_packets', 'update') u,
                has_table_privilege('${role}', 'public.vsac_authoring_packets', 'delete') d,
                has_column_privilege('${role}', 'public.vsac_authoring_packets', 'verification_status', 'update') cu`,
      );
      expect(p).toEqual({ s: true, i: false, u: false, d: false, cu: false });
    }
    await db.exec("set role anon");
    try {
      expect(
        (await q("select verification_status from vsac_authoring_packets where id = $1", [id]))[0]
          .verification_status,
      ).toBe("passed");
      await expect(
        q(
          "update vsac_authoring_packets set verification_status = 'passed', verified_at = now() where id = $1",
          [id],
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        q("update vsac_authoring_packets set authored_at = now() where id = $1", [id]),
      ).rejects.toThrow(/permission denied/);
      // ...but the RPC works for anon, and applies every precondition
      const r = await one(
        "select * from packet_mark_authored($1, 'Claude in Chrome', 'Browser agent')",
        [id],
      );
      expect(r.status).toBe("authoring_in_vsac");
    } finally {
      await db.exec("reset role");
    }
  });

  it("an anon caller still cannot get an unverified packet authored", async () => {
    const id = await readyUnverified("nsaids");
    await db.exec("set role anon");
    try {
      await expect(q("select * from packet_mark_authored($1, 'a', 'b')", [id])).rejects.toThrow(
        /not passed background verification/,
      );
      await expect(
        q("select * from packet_transition($1, 'authoring_in_vsac', 'b')", [id]),
      ).rejects.toThrow(/not passed background verification/);
    } finally {
      await db.exec("reset role");
    }
    expect((await get(id)).status).toBe("ready_to_author");
  });

  it("audit_events and terminology_decisions stay append-only; the audit CHECK is unchanged", async () => {
    await expect(q("update audit_events set actor = 'tamper'")).rejects.toThrow(/append-only/);
    const c = await one(
      "select pg_get_constraintdef(oid) d from pg_constraint where conname = 'audit_events_operation_chk'",
    );
    expect(c.d).toBe(
      "CHECK ((operation = ANY (ARRAY['created'::text, 'status_changed'::text, 'fields_edited'::text, 'decision_recorded'::text, 'vsac_result_recorded'::text, 'import_linked'::text, 'binding_linked'::text])))",
    );
  });
});
