// @vitest-environment node
/**
 * Runs the real Phase 1 migration (supabase/migrations/20261203150000_*.sql)
 * in an in-memory Postgres (PGlite) and exercises the governance it promises:
 * the state machine, the clinical-decision gate, author <> steward, the
 * append-only log tables, the grants, and idempotency.
 *
 * The harness stubs only what the migration depends on: the Supabase roles
 * (with Supabase's permissive default privileges, which the migration must
 * REVOKE away), terminology_requests / custom_value_sets /
 * value_set_dependencies (id + the few columns the RPCs read) and
 * touch_updated_at().
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261203150000_phase1_vsac_authoring_packets.sql"),
  "utf8",
);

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

const transition = (id: string, to: string, actor = "Owner", note: string | null = null) =>
  one("select * from packet_transition($1, $2, $3, $4)", [id, to, actor, note]);
const decideAll = async (slug: string) => {
  const id = await idOf(slug);
  const qs = (
    await one("select clinical_questions from vsac_authoring_packets where id = $1", [id])
  ).clinical_questions as Array<{ id: string }>;
  for (const question of qs) {
    await one("select * from packet_record_decision($1, $2, $3, $4, $5)", [
      id,
      question.id,
      "decided yes",
      "clinical rationale",
      "Clinician A",
    ]);
  }
  return id;
};
const toAuthoring = async (slug: string) => {
  const id = await decideAll(slug);
  await transition(id, "ready_to_author");
  await transition(id, "authoring_in_vsac");
  return id;
};
const toPublished = async (slug: string) => {
  const id = await toAuthoring(slug);
  await one("select * from packet_record_vsac_result($1, $2, $3, $4, $5, $6)", [
    id,
    "2.16.840.1.113762.1.4.9999.1",
    "20261203",
    "Steward S",
    "Author A",
    "Owner",
  ]);
  await transition(id, "submitted_for_steward");
  await transition(id, "published");
  return id;
};

beforeEach(async () => {
  db = new PGlite();
  await db.exec(HARNESS);
  await db.exec(MIGRATION);
});
afterEach(async () => {
  await db.close();
});

describe("migration: shape, seed and idempotency", () => {
  it("running it a second time changes nothing", async () => {
    const before = await one(
      "select (select count(*) from vsac_authoring_packets)::int p, (select count(*) from audit_events)::int a, (select count(*) from terminology_decisions)::int d",
    );
    await db.exec(MIGRATION);
    const after = await one(
      "select (select count(*) from vsac_authoring_packets)::int p, (select count(*) from audit_events)::int a, (select count(*) from terminology_decisions)::int d",
    );
    expect(before).toEqual({ p: 5, a: 5, d: 0 });
    expect(after).toEqual(before);
  });

  it("seeds the five packets, each open for clinical decision, one 'created' audit row each", async () => {
    const rows = await q(
      "select slug, status, source, priority, jsonb_array_length(codes) n, jsonb_array_length(clinical_questions) cq from vsac_authoring_packets order by slug",
    );
    expect(rows.map((r) => [r.slug, r.n, r.cq])).toEqual([
      ["anticoagulants", 30, 3],
      ["high-acuity-ed-presentations", 17, 4],
      ["nsaids", 34, 4],
      ["penicillin-class-drugs", 39, 3],
      ["sepsis-indicators", 6, 3],
    ]);
    for (const r of rows) {
      expect(r.status).toBe("needs_clinical_decision");
      expect(r.source).toBe("seed");
      expect(r.priority).toBe("normal");
    }
    const audits = await q(
      "select data_context, operation from audit_events order by data_context",
    );
    expect(audits).toHaveLength(5);
    expect(audits.every((a) => a.operation === "created")).toBe(true);
  });

  it("every seeded code is validated, and no question is pre-decided", async () => {
    const bad = await one(`
      select
        (select count(*) from vsac_authoring_packets p, jsonb_array_elements(p.codes) c where c->'validated' is distinct from 'true'::jsonb)::int unvalidated,
        (select count(*) from vsac_authoring_packets p, jsonb_array_elements(p.clinical_questions) c where c->'decision' <> 'null'::jsonb)::int decided`);
    expect(bad).toEqual({ unvalidated: 0, decided: 0 });
  });

  it("keeps unvalidated codes out of `codes` (CHECK holds even for a direct insert)", async () => {
    await expect(
      q(
        `insert into vsac_authoring_packets (slug, title, codes) values ('x-direct', 'X', '[{"code":"1","display":"a","validated":false}]')`,
      ),
    ).rejects.toThrow(/codes_validated_chk/);
    await expect(
      q(
        `insert into vsac_authoring_packets (slug, title, codes) values ('x-direct', 'X', '[{"code":"1","display":"a"}]')`,
      ),
    ).rejects.toThrow(/codes_validated_chk/);
  });

  it("seeds Sepsis SIRS and the held-out stroke signs as unverified, never in codes", async () => {
    const r = await one(`
      select
        (select codes @> '[{"code":"238149007"}]' from vsac_authoring_packets where slug='sepsis-indicators') sirs_in_codes,
        (select unverified_codes @> '[{"code":"238149007"}]' from vsac_authoring_packets where slug='sepsis-indicators') sirs_unverified,
        (select codes @> '[{"code":"289195008"}]' from vsac_authoring_packets where slug='high-acuity-ed-presentations') slurred_in_codes`);
    expect(r).toEqual({ sirs_in_codes: false, sirs_unverified: true, slurred_in_codes: false });
  });
});

describe("grants and RLS", () => {
  const TABLES = ["vsac_authoring_packets", "terminology_decisions", "audit_events"];

  it("anon and authenticated can only SELECT; service_role can write", async () => {
    for (const t of TABLES) {
      for (const role of ["anon", "authenticated"]) {
        const p = await one(
          `select has_table_privilege('${role}', 'public.${t}', 'select') s,
                  has_table_privilege('${role}', 'public.${t}', 'insert') i,
                  has_table_privilege('${role}', 'public.${t}', 'update') u,
                  has_table_privilege('${role}', 'public.${t}', 'delete') d,
                  has_table_privilege('${role}', 'public.${t}', 'truncate') tr`,
        );
        expect(p, `${role} on ${t}`).toEqual({ s: true, i: false, u: false, d: false, tr: false });
      }
      const sr = await one(
        `select has_table_privilege('service_role', 'public.${t}', 'insert') i, has_table_privilege('service_role', 'public.${t}', 'select') s`,
      );
      expect(sr).toEqual({ i: true, s: true });
      const rls = await one(`select relrowsecurity r from pg_class where relname = '${t}'`);
      expect(rls.r).toBe(true);
    }
  });

  it("an anon session really cannot write directly, and can read", async () => {
    await db.exec("set role anon");
    try {
      const read = await q("select count(*)::int n from vsac_authoring_packets");
      expect(read[0].n).toBe(5);
      await expect(
        q("insert into vsac_authoring_packets (slug, title) values ('anon-made', 'x')"),
      ).rejects.toThrow(/permission denied/);
      await expect(q("update vsac_authoring_packets set status = 'published'")).rejects.toThrow(
        /permission denied/,
      );
      await expect(q("delete from audit_events")).rejects.toThrow(/permission denied/);
      await expect(
        q("insert into audit_events (data_context, operation, actor) values ('x','created','me')"),
      ).rejects.toThrow(/permission denied/);
      await expect(
        q(
          "insert into terminology_decisions (decision, rationale, decided_by) values ('a','b','c')",
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(q("truncate audit_events")).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role");
    }
  });

  it("anon can call the six RPCs (and they work) but not the internal helpers", async () => {
    for (const fn of [
      "packet_transition(uuid,text,text,text)",
      "packet_update_fields(uuid,jsonb,text)",
      "packet_record_decision(uuid,text,text,text,text)",
      "packet_record_vsac_result(uuid,text,text,text,text,text)",
      "packet_link_import(uuid,uuid,text)",
      "packet_link_binding(uuid,uuid[],text,text)",
    ]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect(
          (await one(`select has_function_privilege('${role}', 'public.${fn}', 'execute') x`)).x,
        ).toBe(true);
      }
      expect(
        (
          await one(
            `select p.prosecdef d, p.proconfig c from pg_proc p where p.oid = 'public.${fn}'::regprocedure`,
          )
        ).d,
      ).toBe(true);
    }
    for (const fn of [
      "_packet_actor(text)",
      "_packet_lock(uuid)",
      "vsac_packets_guard()",
      "log_table_append_only()",
    ]) {
      expect(
        (await one(`select has_function_privilege('anon', 'public.${fn}', 'execute') x`)).x,
      ).toBe(false);
      expect(
        (await one(`select has_function_privilege('authenticated', 'public.${fn}', 'execute') x`))
          .x,
      ).toBe(false);
    }
    const id = await idOf("nsaids");
    await db.exec("set role anon");
    try {
      const r = await one(
        "select * from packet_record_decision($1, 'q4', 'Include', 'because', 'Anon Actor')",
        [id],
      );
      expect(r.clinical_questions[3].decision).toBe("Include");
    } finally {
      await db.exec("reset role");
    }
  });
});

describe("append-only tables", () => {
  it("audit_events and terminology_decisions reject UPDATE, DELETE and TRUNCATE", async () => {
    const id = await idOf("anticoagulants");
    await one("select * from packet_record_decision($1, 'q1', 'a', 'b', 'Clinician')", [id]);
    expect((await one("select count(*)::int n from terminology_decisions")).n).toBe(1);
    for (const sql of [
      "update audit_events set actor = 'tamper'",
      "delete from audit_events",
      "truncate audit_events",
      "update terminology_decisions set rationale = 'tamper'",
      "delete from terminology_decisions",
      "truncate terminology_decisions",
    ]) {
      await expect(q(sql), sql).rejects.toThrow(/append-only/);
    }
  });
});

describe("state machine", () => {
  it("rejects invalid transitions, unknown statuses, and any move out of a terminal status", async () => {
    const id = await idOf("anticoagulants");
    await expect(transition(id, "published")).rejects.toThrow(
      /invalid transition needs_clinical_decision -> published/,
    );
    await expect(transition(id, "bound")).rejects.toThrow(/invalid transition/);
    await expect(transition(id, "draft")).rejects.toThrow(/invalid transition/);
    await expect(transition(id, "needs_clinical_decision")).rejects.toThrow(/invalid transition/);
    await expect(transition(id, "nonsense")).rejects.toThrow(/unknown target status/);
    await expect(transition(id, "withdrawn")).rejects.toThrow(/note \(the reason\) is required/);
    const w = await transition(id, "withdrawn", "Owner", "duplicate of another packet");
    expect(w.status).toBe("withdrawn");
    for (const to of ["draft", "needs_clinical_decision", "ready_to_author", "withdrawn"]) {
      await expect(transition(id, to, "Owner", "x")).rejects.toThrow(/terminal/);
    }
    // the withdraw wrote a decision row and an audit row
    const dec = await one("select * from terminology_decisions where packet_id = $1", [id]);
    expect(dec).toMatchObject({ decision: "withdrawn", decided_by: "Owner" });
  });

  it("requires an actor on every RPC", async () => {
    const id = await idOf("anticoagulants");
    await expect(transition(id, "withdrawn", "  ", "why")).rejects.toThrow(/actor is required/);
    await expect(
      one("select * from packet_transition($1, 'withdrawn', null, 'why')", [id]),
    ).rejects.toThrow(/actor is required/);
    await expect(
      one("select * from packet_record_decision($1, 'q1', 'a', 'b', '')", [id]),
    ).rejects.toThrow(/actor is required/);
  });

  it("the status column cannot be changed outside the RPCs, even by a privileged writer", async () => {
    const id = await idOf("anticoagulants");
    await expect(
      q("update vsac_authoring_packets set status = 'published' where id = $1", [id]),
    ).rejects.toThrow(/only change through packet_transition/);
    // other columns of the packet stay writable for a privileged writer, and updated_at is touched
    await q("update vsac_authoring_packets set patient_impact = 7 where id = $1", [id]);
    expect(
      (await one("select patient_impact from vsac_authoring_packets where id = $1", [id]))
        .patient_impact,
    ).toBe(7);
    // slug and source are immutable
    await expect(
      q("update vsac_authoring_packets set slug = 'renamed' where id = $1", [id]),
    ).rejects.toThrow(/immutable/);
    await expect(
      q("update vsac_authoring_packets set source = 'manual' where id = $1", [id]),
    ).rejects.toThrow(/immutable/);
  });

  it("blocks ready_to_author until EVERY clinical question is decided", async () => {
    const id = await idOf("anticoagulants"); // 3 questions
    await expect(transition(id, "ready_to_author")).rejects.toThrow(
      /3 clinical question\(s\) are still undecided/,
    );
    await one(
      "select * from packet_record_decision($1, 'q1', 'Add aspirin to NSAIDs', 'DOAC + aspirin is the commonest combination', 'Dr A')",
      [id],
    );
    await one(
      "select * from packet_record_decision($1, 'q2', 'Accept flush matches', 'low risk', 'Dr A')",
      [id],
    );
    await expect(transition(id, "ready_to_author")).rejects.toThrow(
      /1 clinical question\(s\) are still undecided/,
    );
    const afterThird = await one(
      "select * from packet_record_decision($1, 'q3', 'Drop them', 'not marketed', 'Dr A')",
      [id],
    );
    expect(
      afterThird.clinical_questions.every(
        (c: Row) => c.decision && c.decided_by === "Dr A" && c.decided_at && c.rationale,
      ),
    ).toBe(true);
    const r = await transition(id, "ready_to_author");
    expect(r.status).toBe("ready_to_author");
    expect(
      (await one("select count(*)::int n from terminology_decisions where packet_id = $1", [id])).n,
    ).toBe(3);
    // a draft with no questions at all may go straight to ready_to_author
    await q(
      "insert into vsac_authoring_packets (slug, title, source, status) values ('no-questions', 'No Questions', 'manual', 'draft')",
    );
    const nq = await idOf("no-questions");
    expect((await transition(nq, "ready_to_author")).status).toBe("ready_to_author");
  });

  it("rejects blank decisions/rationales and unknown question ids", async () => {
    const id = await idOf("nsaids");
    await expect(
      one("select * from packet_record_decision($1, 'q1', '', 'r', 'A')", [id]),
    ).rejects.toThrow(/decision is required/);
    await expect(
      one("select * from packet_record_decision($1, 'q1', 'd', '  ', 'A')", [id]),
    ).rejects.toThrow(/rationale is required/);
    await expect(
      one("select * from packet_record_decision($1, 'q99', 'd', 'r', 'A')", [id]),
    ).rejects.toThrow(/no clinical question with id q99/);
    await expect(
      one("select * from packet_record_decision($1, 'q1', 'd', 'r', 'A')", [
        "00000000-0000-0000-0000-000000000000",
      ]),
    ).rejects.toThrow(/not found/);
  });

  it("published requires VSAC OID, steward, author, and author <> steward (case/space-insensitive)", async () => {
    const id = await toAuthoring("anticoagulants");
    await transition(id, "submitted_for_steward");
    await expect(transition(id, "published")).rejects.toThrow(/record the VSAC OID first/);
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '1', null, null, 'Owner')",
      [id],
    );
    await expect(transition(id, "published")).rejects.toThrow(/steward .* is not recorded/);
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '1', 'Jane  Q Steward', null, 'Owner')",
      [id],
    );
    await expect(transition(id, "published")).rejects.toThrow(/author is not recorded/);
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '1', null, ' jane q  steward ', 'Owner')",
      [id],
    );
    await expect(transition(id, "published")).rejects.toThrow(/must be different people/);
    expect(
      (await one("select status from vsac_authoring_packets where id = $1", [id])).status,
    ).toBe("submitted_for_steward");
    await one(
      "select * from packet_record_vsac_result($1, '2.16.840.1.113762.1.4.9999.1', '1', null, 'Alex Author', 'Owner')",
      [id],
    );
    const p = await transition(id, "published");
    expect(p.status).toBe("published");
    const dec = await one(
      "select * from terminology_decisions where packet_id = $1 and decision = 'published'",
      [id],
    );
    expect(dec.second_reviewer).toBe("Jane  Q Steward");
  });

  it("validates the VSAC OID and the status it may be recorded in", async () => {
    const id = await idOf("anticoagulants");
    await expect(
      one("select * from packet_record_vsac_result($1, '2.16.840.1.1', '1', 's', 'a', 'Owner')", [
        id,
      ]),
    ).rejects.toThrow(/can only be recorded while authoring_in_vsac/);
    const a = await toAuthoring("nsaids");
    for (const bad of [
      "",
      "abc",
      "1",
      "1.2.",
      "1..2",
      "1.2.x",
      "1.2.3; drop table audit_events",
      " ",
    ]) {
      await expect(
        one("select * from packet_record_vsac_result($1, $2, '1', 's', 'a', 'Owner')", [a, bad]),
        bad,
      ).rejects.toThrow(/invalid VSAC OID/);
    }
  });

  it("mirrors a published packet onto its request, leaving finished requests alone", async () => {
    const req = (
      await one(
        "insert into terminology_requests (status) values ('awaiting_steward') returning id",
      )
    ).id;
    const done = (
      await one("insert into terminology_requests (status) values ('resolved') returning id")
    ).id;
    const a = await toAuthoring("anticoagulants");
    const b = await toAuthoring("nsaids");
    await q("update vsac_authoring_packets set request_id = $2 where id = $1", [a, req]);
    await q("update vsac_authoring_packets set request_id = $2 where id = $1", [b, done]);
    for (const [id, slug] of [
      [a, "anticoagulants"],
      [b, "nsaids"],
    ] as const) {
      await one(
        "select * from packet_record_vsac_result($1, $2, '1', 'Steward S', 'Author A', 'Owner')",
        [id, slug === "nsaids" ? "2.16.840.1.1.2" : "2.16.840.1.1.1"],
      );
      await transition(id, "submitted_for_steward");
      await transition(id, "published");
    }
    expect((await one("select status from terminology_requests where id = $1", [req])).status).toBe(
      "authored_in_vsac",
    );
    expect(
      (await one("select status from terminology_requests where id = $1", [done])).status,
    ).toBe("resolved");
  });

  it("import -> bound: needs the import link, then dependencies or a 'no consumer:' note; sets a 365-day review", async () => {
    const id = await toPublished("anticoagulants");
    await expect(transition(id, "imported")).rejects.toThrow(/link the imported value set first/);
    await expect(
      one("select * from packet_link_import($1, '00000000-0000-0000-0000-000000000000', 'Owner')", [
        id,
      ]),
    ).rejects.toThrow(/not found/);
    const wrong = (
      await one(
        "insert into custom_value_sets (name, status, oid) values ('Other', 'draft', '9.9.9') returning id",
      )
    ).id;
    await expect(
      one("select * from packet_link_import($1, $2, 'Owner')", [id, wrong]),
    ).rejects.toThrow(/has OID 9.9.9 but the packet was published as/);
    const cvs = (
      await one(
        "insert into custom_value_sets (name, status, oid) values ('Anticoagulants', 'draft', '2.16.840.1.113762.1.4.9999.1') returning id",
      )
    ).id;
    const linked = await one("select * from packet_link_import($1, $2, 'Owner')", [id, cvs]);
    expect(linked.custom_value_set_id).toBe(cvs);
    expect(linked.status).toBe("published");
    expect((await transition(id, "imported")).status).toBe("imported");

    await expect(transition(id, "bound")).rejects.toThrow(/bind at least one dependency/);
    await expect(transition(id, "bound", "Owner", "nobody waits")).rejects.toThrow(
      /bind at least one dependency/,
    );
    await expect(
      one("select * from packet_link_binding($1, '{}'::uuid[], 'Owner', null)", [id]),
    ).rejects.toThrow(/no consumer:/);
    await expect(
      one("select * from packet_link_binding($1, '{}'::uuid[], 'Owner', 'no consumer:')", [id]),
    ).rejects.toThrow(/no consumer:/);
    await expect(
      one(
        "select * from packet_link_binding($1, ARRAY['00000000-0000-0000-0000-000000000000']::uuid[], 'Owner', null)",
        [id],
      ),
    ).rejects.toThrow(/not found/);

    const dep = (
      await one(
        "insert into value_set_dependencies (value_set_name, value_set_id) values ('Anticoagulants', null) returning id",
      )
    ).id;
    const b = await one("select * from packet_link_binding($1, ARRAY[$2]::uuid[], 'Owner', null)", [
      id,
      dep,
    ]);
    expect(b.bound_dependency_ids).toEqual([dep]);
    // binding is done by the RPC itself: the dependency now points at the import,
    // and the audit row remembers what it pointed at before (here: nothing)
    expect(
      (await one("select value_set_id from value_set_dependencies where id = $1", [dep]))
        .value_set_id,
    ).toBe(cvs);
    const audit = await one(
      "select detail from audit_events where operation = 'binding_linked' and data_context = 'vsac_packet:anticoagulants'",
    );
    expect(audit.detail.dependency_ids).toEqual([dep]);
    expect(audit.detail.previous_value_set_ids).toEqual({ [dep]: null });
    expect(b.status).toBe("imported"); // linking never moves the status
    const bound = await transition(id, "bound");
    expect(bound.status).toBe("bound");
    const days = (
      await one(
        "select extract(epoch from (review_due_at - now())) / 86400 d from vsac_authoring_packets where id = $1",
        [id],
      )
    ).d;
    expect(Number(days)).toBeGreaterThan(364.9);
    expect(Number(days)).toBeLessThan(365.1);

    // terminal: frozen for everyone, RPCs and direct writes alike
    await expect(
      one("select * from packet_update_fields($1, '{\"notes\":\"x\"}', 'Owner')", [id]),
    ).rejects.toThrow(/can no longer be edited/);
    await expect(
      q("update vsac_authoring_packets set notes = 'x' where id = $1", [id]),
    ).rejects.toThrow(/terminal status/);
    await expect(transition(id, "withdrawn", "Owner", "x")).rejects.toThrow(/terminal/);
  });

  it("allows bound with a 'no consumer:' note and keeps that note on the packet", async () => {
    const id = await toPublished("sepsis-indicators");
    const cvs = (
      await one(
        "insert into custom_value_sets (name, status) values ('Sepsis Indicators', 'draft') returning id",
      )
    ).id;
    await one("select * from packet_link_import($1, $2, 'Owner')", [id, cvs]);
    await transition(id, "imported");
    const b = await transition(id, "bound", "Owner", "No Consumer: dependency was retired");
    expect(b.status).toBe("bound");
    expect(b.notes).toContain("No Consumer: dependency was retired");
    expect(b.bound_dependency_ids).toEqual([]);
  });

  it("walks the backward edges too (ready <-> needs decision, authoring <-> ready, submitted -> authoring/rejected)", async () => {
    const id = await decideAll("nsaids");
    await transition(id, "ready_to_author");
    expect((await transition(id, "needs_clinical_decision")).status).toBe(
      "needs_clinical_decision",
    );
    await transition(id, "ready_to_author");
    await transition(id, "authoring_in_vsac");
    expect((await transition(id, "ready_to_author")).status).toBe("ready_to_author");
    await transition(id, "authoring_in_vsac");
    await transition(id, "submitted_for_steward");
    expect((await transition(id, "authoring_in_vsac")).status).toBe("authoring_in_vsac");
    await transition(id, "submitted_for_steward");
    await expect(transition(id, "rejected")).rejects.toThrow(/note \(the reason\) is required/);
    expect((await transition(id, "rejected", "Steward", "codes incomplete")).status).toBe(
      "rejected",
    );
  });
});

describe("packet_update_fields", () => {
  const upd = (id: string, patch: unknown, actor = "Owner") =>
    one("select * from packet_update_fields($1, $2::jsonb, $3)", [
      id,
      JSON.stringify(patch),
      actor,
    ]);

  it("edits whitelisted fields, bumps version, audits before/after, stores hostile text literally", async () => {
    const id = await idOf("nsaids");
    const evil = "x'; DROP TABLE audit_events; --";
    const r = await upd(id, {
      title: evil,
      priority: "high",
      notes: null,
      entry_checklist: ["one", "two"],
    });
    expect(r.title).toBe(evil);
    expect(r.priority).toBe("high");
    expect(r.version).toBe(2);
    expect(r.entry_checklist).toEqual(["one", "two"]);
    const a = await one("select * from audit_events where operation = 'fields_edited'");
    expect(a.detail.keys).toEqual(["entry_checklist", "notes", "priority", "title"]);
    expect(a.detail.before.title).toBe("NSAIDs");
    expect(a.detail.after.title).toBe(evil);
    expect((await one("select count(*)::int n from audit_events")).n).toBe(6);
  });

  it("rejects non-whitelisted keys (status, slug, version, vsac_*, clinical_questions, ids)", async () => {
    const id = await idOf("nsaids");
    for (const key of [
      "status",
      "slug",
      "version",
      "vsac_oid",
      "authored_by",
      "clinical_questions",
      "id",
      "bound_dependency_ids",
      "custom_value_set_id",
      "request_id",
      "review_due_at",
    ]) {
      await expect(upd(id, { [key]: "x" }), key).rejects.toThrow(
        /not editable through packet_update_fields/,
      );
    }
  });

  it("validates each field's shape", async () => {
    const id = await idOf("nsaids");
    const cases: Array<[unknown, RegExp]> = [
      [{}, /patch is empty/],
      [[1], /must be a JSON object/],
      [{ title: "" }, /title must be/],
      [{ title: 5 }, /title must be/],
      [{ priority: "urgent" }, /priority must be/],
      [{ definition_type: "magic" }, /definition_type must be/],
      [{ consumer_ref: [] }, /consumer_ref must be a JSON object/],
      [{ purpose: { clinical_focus: "x", sneaky: "y" } }, /purpose may only contain/],
      [{ purpose: { clinical_focus: 4 } }, /purpose may only contain/],
      [{ codes: "x" }, /codes must be a JSON array/],
      [{ codes: [{ code: "1", display: "d", validated: false }] }, /validated = true/],
      [{ codes: [{ code: "1", display: "d" }] }, /validated = true/],
      [{ codes: [{ code: " ", display: "d", validated: true }] }, /validated = true/],
      [{ excluded_codes: [{ display: "d" }] }, /needs a display and a reason/],
      [{ unverified_codes: [{ code: "1" }] }, /needs a display/],
      [{ reuse_candidates: [{ oid: "nope", name: "n" }] }, /valid OID and a name/],
      [{ entry_checklist: [1] }, /array of non-empty strings/],
      [{ grouping_oids: ["x"] }, /array of OIDs/],
    ];
    for (const [patch, re] of cases)
      await expect(upd(id, patch), JSON.stringify(patch)).rejects.toThrow(re);
    expect(
      (await one("select version from vsac_authoring_packets where id = $1", [id])).version,
    ).toBe(1);
  });

  it("accepts validated codes and unverified codes in their own lists", async () => {
    const id = await idOf("nsaids");
    const r = await upd(id, {
      codes: [{ code: "5640", display: "ibuprofen", tty: "IN", validated: true }],
      unverified_codes: [{ code: "1191", display: "aspirin", note: "check in VSAC" }],
      definition_type: "grouping",
      grouping_oids: ["2.16.840.1.113762.1.4.1213.9"],
    });
    expect(r.codes).toHaveLength(1);
    expect(r.unverified_codes).toHaveLength(1);
    expect(r.grouping_oids).toEqual(["2.16.840.1.113762.1.4.1213.9"]);
  });

  it("is refused once authoring has started", async () => {
    const id = await toAuthoring("nsaids");
    await expect(upd(id, { notes: "late" })).rejects.toThrow(/can no longer be edited/);
  });
});

describe("audit trail", () => {
  it("every RPC writes exactly one audit row in the same transaction; a failing RPC writes none", async () => {
    const id = await idOf("anticoagulants");
    const count = async () => (await one("select count(*)::int n from audit_events")).n as number;
    const base = await count();
    await expect(transition(id, "published")).rejects.toThrow();
    await expect(
      one("select * from packet_update_fields($1, '{\"status\":\"x\"}', 'o')", [id]),
    ).rejects.toThrow();
    expect(await count()).toBe(base);
    await one("select * from packet_record_decision($1, 'q1', 'd', 'r', 'Dr A')", [id]);
    expect(await count()).toBe(base + 1);
    await one("select * from packet_update_fields($1, '{\"notes\":\"n\"}', 'Owner')", [id]);
    expect(await count()).toBe(base + 2);
    const ops = (
      await q(
        "select operation, actor from audit_events where data_context = 'vsac_packet:anticoagulants' order by at, operation",
      )
    ).map((r) => r.operation);
    expect(ops).toEqual(expect.arrayContaining(["created", "decision_recorded", "fields_edited"]));
    const dec = await one(
      "select actor, detail from audit_events where operation = 'decision_recorded'",
    );
    expect(dec.actor).toBe("Dr A");
    expect(dec.detail.questions_still_undecided).toBe(2);
  });
});

describe("contract clarifications (lead, 2026-12-03)", () => {
  it("1. packet_link_binding sets value_set_dependencies.value_set_id itself, and needs the import linked first", async () => {
    const id = await toPublished("nsaids");
    const cvs = (
      await one(
        "insert into custom_value_sets (name, status) values ('NSAIDs', 'draft') returning id",
      )
    ).id;
    const old = (
      await one(
        "insert into custom_value_sets (name, status) values ('Old', 'published') returning id",
      )
    ).id;
    const d1 = (
      await one(
        "insert into value_set_dependencies (value_set_name, value_set_id) values ('NSAIDs', null) returning id",
      )
    ).id;
    const d2 = (
      await one(
        "insert into value_set_dependencies (value_set_name, value_set_id) values ('NSAIDs', $1) returning id",
        [old],
      )
    ).id;
    const other = (
      await one(
        "insert into value_set_dependencies (value_set_name, value_set_id) values ('Unrelated', null) returning id",
      )
    ).id;
    // while published the binding RPC refuses outright (wrong status)
    await expect(
      one("select * from packet_link_binding($1, ARRAY[$2]::uuid[], 'Owner', null)", [id, d1]),
    ).rejects.toThrow(/only be linked while imported/);
    await one("select * from packet_link_import($1, $2, 'Owner')", [id, cvs]);
    await transition(id, "imported");
    // the import link can vanish (ON DELETE SET NULL): binding must say so, not silently bind to NULL
    await q("update vsac_authoring_packets set custom_value_set_id = null where id = $1", [id]);
    await expect(
      one("select * from packet_link_binding($1, ARRAY[$2]::uuid[], 'Owner', null)", [id, d1]),
    ).rejects.toThrow(/no imported value set yet/);
    await q("update vsac_authoring_packets set custom_value_set_id = $2 where id = $1", [id, cvs]);
    await expect(
      one(
        "select * from packet_link_binding($1, ARRAY[$2, '00000000-0000-0000-0000-000000000000']::uuid[], 'Owner', null)",
        [id, d1],
      ),
    ).rejects.toThrow(/not found/);
    expect(
      (await one("select value_set_id from value_set_dependencies where id = $1", [d1]))
        .value_set_id,
    ).toBeNull(); // all-or-nothing

    const r = await one(
      "select * from packet_link_binding($1, ARRAY[$2, $3]::uuid[], 'Owner', null)",
      [id, d1, d2],
    );
    expect([...r.bound_dependency_ids].sort()).toEqual([d1, d2].sort());
    expect(r.status).toBe("imported");
    const deps = await q(
      "select id, value_set_id from value_set_dependencies order by value_set_name",
    );
    expect(deps.find((d) => d.id === d1)!.value_set_id).toBe(cvs);
    expect(deps.find((d) => d.id === d2)!.value_set_id).toBe(cvs);
    expect(deps.find((d) => d.id === other)!.value_set_id).toBeNull();
    const audit = await one("select detail from audit_events where operation = 'binding_linked'");
    expect(audit.detail.previous_value_set_ids).toEqual({ [d1]: null, [d2]: old });
    expect((await transition(id, "bound")).status).toBe("bound");
  });

  it("2. link_import never changes status; transition appends its note to notes so 'no consumer:' is readable either way", async () => {
    const id = await toPublished("penicillin-class-drugs");
    const cvs = (
      await one(
        "insert into custom_value_sets (name, status) values ('Penicillin Class Drugs', 'draft') returning id",
      )
    ).id;
    expect((await one("select * from packet_link_import($1, $2, 'Owner')", [id, cvs])).status).toBe(
      "published",
    );
    const imp = await transition(id, "imported", "Owner", "imported from VSAC");
    expect(imp.notes).toContain("imported from VSAC");
    // the note given to the previous transition is on the packet; a later plain transition still works off notes
    await q(
      "update vsac_authoring_packets set notes = notes || E'\\nno consumer: nothing waits on it' where id = $1",
      [id],
    );
    const b = await transition(id, "bound");
    expect(b.status).toBe("bound");
    expect(b.notes).toContain("no consumer: nothing waits on it");
    // a note passed at the bound transition itself is appended, too
    const id2 = await toPublished("sepsis-indicators");
    const cvs2 = (
      await one(
        "insert into custom_value_sets (name, status) values ('Sepsis Indicators', 'draft') returning id",
      )
    ).id;
    await one("select * from packet_link_import($1, $2, 'Owner')", [id2, cvs2]);
    await transition(id2, "imported");
    const b2 = await transition(id2, "bound", "Owner", "no consumer: retired");
    expect(b2.notes).toContain("no consumer: retired");
    // every transition note lands in notes, not only the audit row
    const id3 = await idOf("nsaids");
    const w = await transition(id3, "withdrawn", "Owner", "duplicate of anticoagulants work");
    expect(w.notes).toContain("duplicate of anticoagulants work");
    expect(
      (
        await one(
          "select notes from audit_events where operation = 'status_changed' and data_context = 'vsac_packet:nsaids'",
        )
      ).notes,
    ).toBe("duplicate of anticoagulants work");
  });

  it("3. packet_record_vsac_result keeps stored values when an argument is null, so the OID can be recorded first", async () => {
    const id = await toAuthoring("anticoagulants");
    const oid = "2.16.840.1.113762.1.4.9999.7";
    const a = await one(
      "select * from packet_record_vsac_result($1, $2, null, null, null, 'Owner')",
      [id, oid],
    );
    expect(a).toMatchObject({
      vsac_oid: oid,
      vsac_version: null,
      vsac_steward: null,
      authored_by: null,
    });
    const b = await one(
      "select * from packet_record_vsac_result($1, $2, '20261203', 'Steward S', 'Author A', 'Owner')",
      [id, oid],
    );
    expect(b).toMatchObject({
      vsac_version: "20261203",
      vsac_steward: "Steward S",
      authored_by: "Author A",
    });
    const c = await one(
      "select * from packet_record_vsac_result($1, $2, null, null, null, 'Owner')",
      [id, oid],
    );
    expect(c).toMatchObject({
      vsac_version: "20261203",
      vsac_steward: "Steward S",
      authored_by: "Author A",
    }); // not wiped
    const d = await one(
      "select * from packet_record_vsac_result($1, $2, '20261204', null, null, 'Owner')",
      [id, oid],
    );
    expect(d).toMatchObject({ vsac_version: "20261204", vsac_steward: "Steward S" });
    // equal author/steward is accepted while recording; it is the publish transition that refuses
    await one("select * from packet_record_vsac_result($1, $2, null, 'Same', 'same', 'Owner')", [
      id,
      oid,
    ]);
    await transition(id, "submitted_for_steward");
    await expect(transition(id, "published")).rejects.toThrow(/must be different people/);
  });

  it("4. all clinical questions must be decided before ANY transition into ready_to_author, from draft too", async () => {
    await q(
      `insert into vsac_authoring_packets (slug, title, status, clinical_questions) values
       ('draft-with-questions', 'Draft With Questions', 'draft',
        '[{"id":"q1","question":"?","decision":null,"rationale":null,"decided_by":null,"decided_at":null}]')`,
    );
    const id = await idOf("draft-with-questions");
    await expect(transition(id, "ready_to_author")).rejects.toThrow(
      /1 clinical question\(s\) are still undecided/,
    );
    expect(
      (await one("select status from vsac_authoring_packets where id = $1", [id])).status,
    ).toBe("draft");
    await one("select * from packet_record_decision($1, 'q1', 'yes', 'because', 'Dr A')", [id]);
    expect((await transition(id, "ready_to_author")).status).toBe("ready_to_author");
    // and again when coming back from authoring_in_vsac with a question reopened
    await transition(id, "authoring_in_vsac");
    await q(
      `update vsac_authoring_packets set clinical_questions = clinical_questions || '[{"id":"q2","question":"new?","decision":null}]'::jsonb where id = $1`,
      [id],
    );
    await expect(transition(id, "ready_to_author")).rejects.toThrow(
      /1 clinical question\(s\) are still undecided/,
    );
  });
});
