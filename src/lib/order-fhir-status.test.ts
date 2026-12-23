/** M13 of docs/review/order-safety-review.md: what partner systems are told about a cancelled or held order. */
import { describe, expect, it } from "vitest";
import {
  cancelledLast,
  labObservationStatus,
  medicationRequestStatus,
  serviceRequestStatus,
} from "../../supabase/functions/_shared/order-fhir-status";
import { buildRadiologyServiceRequest } from "./fhir-bundle";

describe("order status in FHIR", () => {
  it("revokes a cancelled order, result or not", () => {
    for (const s of ["Cancelled", "canceled", "Discontinued"]) {
      expect(serviceRequestStatus(s, false)).toBe("revoked");
      expect(serviceRequestStatus(s, true)).toBe("revoked");
      expect(labObservationStatus(s, false)).toBe("cancelled");
    }
    expect(serviceRequestStatus("Ordered", false)).toBe("active");
    expect(serviceRequestStatus("Reported", true)).toBe("completed");
    expect(labObservationStatus("Processing", false)).toBe("registered");
    expect(
      buildRadiologyServiceRequest("P", {
        patient_mrn: "P",
        exam_type: "CT Head",
        status: "Cancelled",
      }).status,
    ).toBe("revoked");
  });

  it("does not call a held medication active", () => {
    expect(medicationRequestStatus("HELD_SAFETY_REVIEW")).toBe("on-hold");
    expect(medicationRequestStatus("PENDING_VERIFICATION")).toBe("draft");
    expect(medicationRequestStatus("REJECTED_SAFETY_ALERT")).toBe("stopped");
    expect(medicationRequestStatus("Administered")).toBe("completed");
    expect(medicationRequestStatus("Cancelled")).toBe("cancelled");
    expect(medicationRequestStatus("Dispensed")).toBe("active");
  });

  it("sends the order that stands when a repeat of it was cancelled", () => {
    const rows = [
      { id: 1, status: "Cancelled" },
      { id: 2, status: "Reported" },
      { id: 3, status: null },
    ];
    expect(cancelledLast(rows).map((r) => r.id)).toEqual([2, 3, 1]);
  });
});
