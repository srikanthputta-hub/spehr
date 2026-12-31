/**
 * A small in-memory stand-in for the slice of supabase-js the Auto
 * Terminologist uses, for unit tests. It is deliberately NOT a Postgres: it
 * emulates exactly the database behaviours the Phase 0 migration adds and the
 * code relies on, so a test fails if the code stops matching them:
 *
 *  - `terminology_requests_active_dedup_idx`: a UNIQUE partial index on
 *    (requesting_consumer, requested_name) for create requests whose status is
 *    pending / awaiting_steward / clarification_needed (insert -> 23505).
 *  - `terminology_request_evidence` UNIQUE (request_id, mrn), and the trigger
 *    that recomputes terminology_requests.occurrence_count as
 *    GREATEST(1, count of evidence rows).
 *  - Phase 1: `vsac_authoring_packets` UNIQUE (slug) and the partial UNIQUE index
 *    on request_id (where not null): a duplicate insert -> 23505.
 *
 * `.or()` is a no-op (callers re-assert their filter in code where it matters).
 */
import { vi } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Write = { table: string; op: "insert" | "update" | "upsert"; payload: unknown };

const ACTIVE = ["pending", "awaiting_steward", "clarification_needed"];

function jsonContains(haystack: unknown, needle: unknown): boolean {
  if (Array.isArray(needle)) {
    return Array.isArray(haystack) && needle.every((n) => haystack.some((h) => jsonContains(h, n)));
  }
  if (needle && typeof needle === "object") {
    if (!haystack || typeof haystack !== "object") return false;
    return Object.entries(needle as Row).every(([k, v]) => jsonContains((haystack as Row)[k], v));
  }
  return haystack === needle;
}

export function makeFakeDb(initial: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(initial)) tables[k] = v.map((r) => ({ ...r }));
  const writes: Write[] = [];
  let seq = 0;
  // Test hook: runs just before each insert's uniqueness check, to simulate a
  // concurrent writer winning a race.
  // `cloneReads`: hand out COPIES of rows from select (as a real database does) instead of the stored
  // objects, so a test can tell "the row I read" from "the row now". Off by default (older tests alias).
  const hooks: { beforeInsert?: (table: string, payload: Row) => void; cloneReads?: boolean } = {};

  const activeConflict = (row: Row): boolean =>
    (row.request_type ?? "create") === "create" &&
    ACTIVE.includes(row.status) &&
    (tables.terminology_requests ?? []).some(
      (r) =>
        r !== row &&
        (r.request_type ?? "create") === "create" &&
        ACTIVE.includes(r.status) &&
        r.requesting_consumer === row.requesting_consumer &&
        r.requested_name === row.requested_name,
    );

  const recountEvidence = (requestId: string) => {
    const n = (tables.terminology_request_evidence ?? []).filter(
      (e) => e.request_id === requestId,
    ).length;
    const req = (tables.terminology_requests ?? []).find((r) => r.id === requestId);
    if (req) req.occurrence_count = Math.max(1, n);
  };

  class Q {
    private filters: Array<(r: Row) => boolean> = [];
    private op: "select" | "insert" | "update" | "upsert" = "select";
    private payload: Row | Row[] = {};
    private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    private wantsRows = false;
    private single_ = false;
    private maybe_ = false;
    private limit_: number | null = null;
    constructor(private table: string) {}
    select() {
      this.wantsRows = true;
      return this;
    }
    insert(p: Row | Row[]) {
      this.op = "insert";
      this.payload = p;
      return this;
    }
    update(p: Row) {
      this.op = "update";
      this.payload = p;
      return this;
    }
    upsert(p: Row, o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
      this.op = "upsert";
      this.payload = p;
      this.upsertOpts = o;
      return this;
    }
    eq(c: string, v: unknown) {
      this.filters.push((r) => r[c] === v);
      return this;
    }
    neq(c: string, v: unknown) {
      this.filters.push((r) => r[c] !== v);
      return this;
    }
    in(c: string, arr: unknown[]) {
      this.filters.push((r) => arr.includes(r[c]));
      return this;
    }
    is(c: string, v: unknown) {
      this.filters.push((r) => (v === null ? r[c] == null : r[c] === v));
      return this;
    }
    not(c: string, o: string, v: unknown) {
      if (o === "in" && typeof v === "string") {
        const set = v.replace(/^\(|\)$/g, "").split(",");
        this.filters.push((r) => !set.includes(String(r[c])));
      } else {
        this.filters.push((r) => (v === null ? r[c] != null : r[c] !== v));
      }
      return this;
    }
    gte(c: string, v: string) {
      this.filters.push((r) => String(r[c] ?? "") >= v);
      return this;
    }
    like(c: string, pattern: string) {
      const re = new RegExp(
        `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
      );
      this.filters.push((r) => re.test(String(r[c] ?? "")));
      return this;
    }
    ilike(c: string, pattern: string) {
      const re = new RegExp(
        `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
        "i",
      );
      this.filters.push((r) => re.test(String(r[c] ?? "")));
      return this;
    }
    /** Array column shares at least one element with `arr` (PostgREST `ov`). */
    overlaps(c: string, arr: unknown[]) {
      this.filters.push((r) => Array.isArray(r[c]) && r[c].some((x: unknown) => arr.includes(x)));
      return this;
    }
    /** jsonb columns only: like the real client, an array of objects does not become valid JSON. */
    contains(c: string, v: unknown) {
      if (Array.isArray(v)) throw new Error("jsonb contains() needs a JSON string, not an array");
      const needle = typeof v === "string" ? JSON.parse(v) : v;
      this.filters.push((r) => jsonContains(r[c], needle));
      return this;
    }
    or() {
      return this;
    }
    order() {
      return this;
    }
    limit(n: number) {
      this.limit_ = n;
      return this;
    }
    single() {
      this.single_ = true;
      return this;
    }
    maybeSingle() {
      this.maybe_ = true;
      return this;
    }
    then(res: (v: { data: unknown; error: unknown }) => unknown, rej?: (e: unknown) => unknown) {
      return Promise.resolve(this.run()).then(res, rej);
    }

    private shape(rows: Row[]): { data: unknown; error: null } {
      const out = hooks.cloneReads ? (JSON.parse(JSON.stringify(rows)) as Row[]) : rows;
      if (this.single_ || this.maybe_) return { data: out[0] ?? null, error: null };
      return { data: out, error: null };
    }

    private insertOne(p: Row): { row?: Row; error?: { code: string; message: string } } {
      hooks.beforeInsert?.(this.table, p);
      const rows = (tables[this.table] ??= []);
      const row: Row = { id: `${this.table}-${++seq}`, ...p };
      // column defaults the real tables have (run_at default now())
      if (this.table === "auto_terminologist_log") row.run_at ??= new Date().toISOString();
      if (this.table === "terminology_decisions") row.decided_at ??= new Date().toISOString();
      if (this.table === "clinical_safety_alerts") row.created_at ??= new Date().toISOString();
      if (this.table === "terminology_requests") {
        row.occurrence_count ??= 1;
        if (activeConflict(row)) return { error: { code: "23505", message: "duplicate key" } };
      }
      if (this.table === "vsac_authoring_packets") {
        const dup = rows.some(
          (r) => r.slug === row.slug || (row.request_id != null && r.request_id === row.request_id),
        );
        if (dup) return { error: { code: "23505", message: "duplicate key" } };
      }
      rows.push(row);
      if (this.table === "terminology_request_evidence") recountEvidence(row.request_id);
      return { row };
    }

    private run(): { data: unknown; error: unknown } {
      const rows = (tables[this.table] ??= []);
      if (this.op === "insert") {
        writes.push({ table: this.table, op: "insert", payload: this.payload });
        const list = Array.isArray(this.payload) ? this.payload : [this.payload];
        const out: Row[] = [];
        for (const p of list) {
          const r = this.insertOne(p);
          if (r.error) return { data: null, error: r.error };
          out.push(r.row!);
        }
        return this.wantsRows ? this.shape(out) : { data: null, error: null };
      }
      if (this.op === "upsert") {
        writes.push({ table: this.table, op: "upsert", payload: this.payload });
        const p = this.payload as Row;
        const keys = (this.upsertOpts.onConflict ?? "id").split(",").map((k) => k.trim());
        const exists = rows.some((r) => keys.every((k) => r[k] === p[k]));
        if (exists) {
          // ignoreDuplicates: nothing inserted, nothing returned
          return this.wantsRows ? this.shape([]) : { data: null, error: null };
        }
        const r = this.insertOne(p);
        if (r.error) return { data: null, error: r.error };
        return this.wantsRows ? this.shape([r.row!]) : { data: null, error: null };
      }
      let matched = rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.limit_ != null) matched = matched.slice(0, this.limit_);
      if (this.op === "update") {
        writes.push({
          table: this.table,
          op: "update",
          payload: { ...this.payload, __where: matched.map((m) => m.id) },
        });
        for (const r of matched) Object.assign(r, this.payload);
        return this.wantsRows ? this.shape(matched) : { data: null, error: null };
      }
      return this.shape(matched);
    }
  }

  const db = {
    tables,
    writes,
    hooks,
    from: (table: string) => new Q(table),
    functions: { invoke: vi.fn() },
    rpc: vi.fn(),
  };
  return db;
}

export type FakeDb = ReturnType<typeof makeFakeDb>;
