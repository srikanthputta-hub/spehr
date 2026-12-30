import { describe, expect, it } from "vitest";
import { approvalDue, codedParts, type CodingAudit } from "./coding-audit";

const row = (over: Partial<CodingAudit> = {}): CodingAudit => ({
  id: "1",
  patient_mrn: "MRN-1",
  raw_text: "Cough",
  extraction_mapping: {
    streams: { a: { status: "coded" }, c: { status: "failed" } },
    validation: { a: "needs_review" },
  },
  standardized_output: {
    stream_a: [
      { snomed_code: "49727002", snomed_display: "Cough", icd10_code: "R05.9", validated: false },
    ],
    stream_e: { heart_rate: "8867-4" },
  },
  confidence_score: 0.9,
  status: "pending",
  created_at: "2026-12-30T10:00:00Z",
  updated_at: null,
  approved_by: null,
  ...over,
});

describe("codedParts", () => {
  it("lists the codes of each part and says which one is in no value set", () => {
    const parts = codedParts(row());
    expect(parts.map((p) => p.key)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(parts[0]).toMatchObject({ status: "Coded", toReview: true });
    expect(parts[0].codes).toEqual([
      { system: "SNOMED CT", code: "49727002", display: "Cough", problem: "Not in a value set" },
      { system: "ICD-10-CM", code: "R05.9", display: "", problem: null },
    ]);
    expect(parts[4].codes[0]).toMatchObject({ system: "LOINC", display: "Heart rate" });
  });

  it("does not take a part that failed, or was not recorded, for one without codes", () => {
    const parts = codedParts(row({ extraction_mapping: null }));
    expect(parts.every((p) => p.status === "Not recorded")).toBe(true);
    expect(codedParts(row())[2].status).toBe("Not coded");
  });
});

describe("approvalDue", () => {
  it("counts from the admission, and gives a row that needs review twice as long", () => {
    const at = (iso: string) => Date.parse(iso);
    expect(approvalDue(row(), undefined)).toBe(at("2026-12-30T10:03:00Z"));
    expect(approvalDue(row({ status: "needs_review" }), "2026-12-30T09:00:00Z")).toBe(
      at("2026-12-30T09:06:00Z"),
    );
  });
});
