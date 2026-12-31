import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  patients: { data: null as unknown, error: null as unknown },
  released: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) =>
      table === "patients"
        ? { select: () => ({ in: async () => state.patients }) }
        : {
            select: () => ({
              eq: async () => ({
                data: [
                  { id: "b1", current_patient_mrn: "MRN-1", status: "Occupied" },
                  { id: "b2", current_patient_mrn: "MRN-2", status: "Occupied" },
                ],
              }),
            }),
            update: () => ({ in: async (_: string, ids: string[]) => state.released.push(ids) }),
          },
  },
}));

import { reconcileOrphanedBeds } from "./admit-patient";

beforeEach(() => {
  state.released = [];
});

it("releases only the bed whose patient is no longer admitted", async () => {
  state.patients = { data: [{ mrn: "MRN-1", status: "Admitted" }], error: null };
  await reconcileOrphanedBeds("Memorial Hospital");
  expect(state.released).toEqual([["b2"]]);
});

it("releases no bed when the patients could not be read", async () => {
  state.patients = { data: null, error: { message: "quota" } };
  await reconcileOrphanedBeds("Memorial Hospital");
  expect(state.released).toEqual([]);
});
