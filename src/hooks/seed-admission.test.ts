import { beforeEach, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: { message: string; code?: string } | null };

const state = vi.hoisted(() => ({
  /** Answers of bed_management, in the order they are asked for. */
  beds: [] as unknown[],
  deleted: [] as string[],
  /** The patient's own row was asked for: the next step after the bed. */
  wentOn: false,
}));

vi.mock("@/integrations/supabase/client", () => {
  /** A query whose every step returns itself and whose end gives the answer. */
  const query = (answer: () => unknown): unknown =>
    new Proxy(() => {}, {
      get: (_, step) =>
        step === "then" ? (ok: (v: unknown) => void) => ok(answer()) : () => query(answer),
    });
  return {
    supabase: {
      from: (table: string) =>
        table === "bed_management"
          ? query(() => state.beds.shift())
          : {
              select: () => {
                state.wentOn = true;
                return query(() => ({ data: null, error: null }));
              },
              update: () => query(() => ({ data: null, error: null })),
              delete: () => ({
                eq: async (_: string, mrn: string) => {
                  state.deleted.push(mrn);
                  return { data: null, error: null };
                },
              }),
            },
    },
  };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { claimBedForAdmission, seedAdmission } from "./useAIAutomation";

const patient = { id: "p1", mrn: "MRN-1", facility_name: "Memorial" } as Parameters<
  typeof seedAdmission
>[0];
const none: Reply = { data: null, error: null };
const free: Reply = {
  data: [{ id: "b1", room_number: "101", bed_letter: "A" }],
  error: null,
};
const failed: Reply = { data: null, error: { message: "exceed_egress_quota" } };

beforeEach(() => {
  state.deleted = [];
  state.wentOn = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

it.each([
  ["their bed could not be read", [failed]],
  ["the free beds could not be read", [none, failed]],
  ["the bed could not be reserved", [none, free, failed]],
])("keeps the patient when %s", async (_, beds) => {
  state.beds = beds;
  await seedAdmission(patient, { manual: true });
  expect(state.beds).toEqual([]);
  expect(state.deleted).toEqual([]);
});

it("takes the patient back only when the beds were read and none is free", async () => {
  state.beds = [none, { data: [], error: null }];
  await seedAdmission(patient, { manual: true });
  expect(state.deleted).toEqual(["MRN-1"]);
});

it("does not call beds full when the reservation failed", async () => {
  state.beds = [free, failed];
  await expect(claimBedForAdmission("Memorial", "MRN-1")).rejects.toThrow(
    "The bed could not be reserved. The database has reached its data limit. The patient was not admitted.",
  );
});

it("goes on with the orders without looking for a bed when the caller has reserved one", async () => {
  state.beds = [failed];
  void seedAdmission(patient, { manual: true, room: "101-A" }).catch(() => {});
  await vi.waitFor(() => expect(state.wentOn).toBe(true));
  expect(state.beds).toEqual([failed]);
  expect(state.deleted).toEqual([]);
});

it("gives no third bed to somebody who is in two", async () => {
  state.beds = [{ data: [{ id: "b1", room_number: "101", bed_letter: "A" }], error: null }, free];
  void seedAdmission(patient, { manual: true }).catch(() => {});
  await vi.waitFor(() => expect(state.wentOn).toBe(true));
  expect(state.beds).toEqual([free]);
});
