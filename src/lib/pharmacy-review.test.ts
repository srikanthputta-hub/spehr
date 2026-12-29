import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, type Row } from "@/lib/test-support/fake-supabase";

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return h.client;
  },
}));

import {
  OrderMovedOn,
  approveOrder,
  heldReason,
  rejectOrder,
  reviewOutcome,
} from "@/lib/pharmacy-review";

let db: ReturnType<typeof makeFakeDb>;
const order = (status: string): Row => ({
  id: "o1",
  mrn: "MRN-1",
  drug_name: "Amoxicillin 500 mg capsule",
  status,
  facility_name: "Memorial Hospital",
});
const seed = (status: string) => {
  db = makeFakeDb({ medication_orders: [order(status)], cds_overrides: [] });
  h.client = db;
};
const stored = () => db.tables.medication_orders[0];
beforeEach(() => seed("Ordered"));

describe("approving", () => {
  it("releases an order that waits", async () => {
    const r = await approveOrder(order("Ordered") as never, "Elena Rostova, PharmD");
    expect(r).toMatchObject({ status: "Approved", tone: "success" });
    expect(stored()).toMatchObject({ status: "Approved", verified_by: "Elena Rostova, PharmD" });
  });

  it.each([
    "HELD_SAFETY_REVIEW",
    "REJECTED",
    "REJECTED_SAFETY_ALERT",
    "Dispensed",
    "Administered",
    "Approved",
    "Cancelled",
  ])("never touches an order that is %s", async (status) => {
    seed(status);
    await expect(approveOrder(order(status) as never, "P")).rejects.toThrow(/cannot be decided/);
    await expect(rejectOrder(order(status) as never, "P", "wrong dose", null)).rejects.toThrow();
    expect(db.writes).toEqual([]);
  });

  it("writes nothing when the order changed since it was shown", async () => {
    seed("HELD_SAFETY_REVIEW");
    await expect(approveOrder(order("Ordered") as never, "P")).rejects.toThrow(OrderMovedOn);
    expect(stored().status).toBe("HELD_SAFETY_REVIEW");
  });
});

describe("what is reported", () => {
  it("is the status that came back, not the one asked for", () => {
    expect(reviewOutcome("approve", "Approved", "X").tone).toBe("success");
    for (const s of ["HELD_SAFETY_REVIEW", "REJECTED_SAFETY_ALERT", "Ordered", ""]) {
      const r = reviewOutcome("approve", s, "X");
      expect(r.tone, s).toBe("warning");
      expect(r.title, s).toMatch(/^(Not released|The order was not approved)/);
    }
  });
});

describe("rejecting", () => {
  it("needs a reason", async () => {
    await expect(rejectOrder(order("Ordered") as never, "P", "  ", null)).rejects.toThrow(/reason/);
    expect(db.writes).toEqual([]);
  });

  it("keeps the reason with the order changes", async () => {
    const r = await rejectOrder(
      order("Ordered") as never,
      "Elena Rostova, PharmD",
      "Dose too high for renal function",
      "Tobias Fenwick",
    );
    expect(r.status).toBe("REJECTED");
    expect(db.tables.cds_overrides).toHaveLength(1);
    expect(db.tables.cds_overrides[0]).toMatchObject({
      mrn: "MRN-1",
      decision: "Rejected",
      drug_name: "Amoxicillin 500 mg capsule",
      reason: "Dose too high for renal function",
    });
  });
});

describe("the reason of a held order", () => {
  it("is the alert's own words without the audit codes", () => {
    expect(
      heldReason({
        kind: "Drug-Allergy",
        family: "Allergy conflict: Amoxicillin matches Penicillin · Value Sets: 2.16.840",
      }),
    ).toBe("Allergy conflict: Amoxicillin matches Penicillin");
    expect(
      heldReason({ kind: "Drug-Allergy", drug: "Amoxicillin", allergy_name: "Penicillin" }),
    ).toBe("Drug-Allergy: Amoxicillin and the Penicillin allergy");
    expect(heldReason({ kind: "Duplicate therapy" })).toBe("Duplicate therapy");
  });
});
