import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  reads: [] as string[],
  answers: {} as Record<string, () => { data: unknown; error: { message: string } | null }>,
}));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const query: Record<string, unknown> = {};
    for (const step of ["select", "eq", "in", "maybeSingle"]) query[step] = () => query;
    query.then = (ok: (v: unknown) => unknown) => {
      db.reads.push(table);
      return Promise.resolve(db.answers[table]!()).then(ok);
    };
    return query;
  };
  return { supabase: { from } };
});

const DOWN = () => ({ data: null, error: { message: "exceed_egress_quota" } });
const readsOf = (table: string) => db.reads.filter((t) => t === table).length;

describe("a cohort whose value set could not be read", () => {
  beforeEach(() => {
    vi.resetModules();
    db.reads.length = 0;
    db.answers = {
      custom_value_sets: DOWN,
      patients: () => ({
        data: [{ mrn: "A", last_name: "Adams", snomed_codes: ["22298006"] }],
        error: null,
      }),
      conditions: () => ({ data: [], error: null }),
    };
  });

  it("is unknown, not empty, and reads no patients for nothing", async () => {
    const { loadAdmittedCohort } = await import("@/hooks/useCohortCounts");
    expect(await loadAdmittedCohort("High Acuity ED Presentations")).toBeNull();
    expect(db.reads).toEqual(["custom_value_sets"]);
  });

  it("is read at the next turn, and only a good answer is kept", async () => {
    const { loadAdmittedCohort } = await import("@/hooks/useCohortCounts");
    expect(await loadAdmittedCohort("High Acuity ED Presentations")).toBeNull();
    db.answers.custom_value_sets = () => ({
      data: { codes: [{ code: "22298006" }] },
      error: null,
    });
    const mrns = async () =>
      (await loadAdmittedCohort("High Acuity ED Presentations"))?.map((p) => p.mrn);
    expect(await mrns()).toEqual(["A"]);
    expect(await mrns()).toEqual(["A"]);
    expect(readsOf("custom_value_sets")).toBe(2);
  });

  it("is zero when the set was read and holds no codes", async () => {
    db.answers.custom_value_sets = () => ({ data: { codes: [] }, error: null });
    const { loadAdmittedCohort } = await import("@/hooks/useCohortCounts");
    expect(await loadAdmittedCohort("High Acuity ED Presentations")).toEqual([]);
  });
});
