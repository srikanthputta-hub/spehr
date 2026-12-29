import { describe, expect, it } from "vitest";
import { chooseBed, type BedOption } from "@/lib/requested-bed";

const bed = (room_number: string, bed_letter: string, status = "Available"): BedOption => ({
  id: `${room_number}${bed_letter}`,
  room_number,
  bed_letter,
  status,
  current_patient_mrn: status === "Occupied" ? "MRN-1" : null,
});
const beds = [
  bed("101", "A", "Occupied"),
  bed("101", "B"),
  bed("102", "A", "Cleaning"),
  bed("112", "A"),
];

describe("the bed asked for on admission", () => {
  it.each(["112-A", "112a", " Room 112 A ", "112"])("uses %s when it is free", (asked) => {
    expect(chooseBed(beds, asked).bed?.id).toBe("112A");
  });

  it("offers the free beds, and never takes another one, when it is not", () => {
    const taken = chooseBed(beds, "101-A");
    expect(taken).toEqual({ problem: "101-A is not free (occupied).", free: ["101-B", "112-A"] });
    expect(chooseBed(beds, "102")).toMatchObject({ problem: "102 has no free bed." });
    expect(chooseBed(beds, "12-A")).toMatchObject({
      problem: "12-A is not a bed at this facility.",
    });
  });
});
