import { describe, expect, it } from "vitest";
import { chartMarkers, type MarkerRows } from "./chart-markers";

const NOW = Date.parse("2026-12-21T22:00:00Z");
const row = (name: string, at: string | null, patient_mrn = "M1") => ({ patient_mrn, name, at });
const rows = (results: MarkerRows["results"]): MarkerRows => ({
  results,
  imaging: [],
  notes: [],
  capped: false,
});

describe("chartMarkers", () => {
  it("counts what is reported, names what is new and what is still out", () => {
    const m = chartMarkers(
      rows([
        row("Sodium", "2026-12-20T08:00:00Z"),
        row("Lactate", "2026-12-21T15:00:00Z"),
        row("Potassium", "2026-12-21T21:00:00Z"),
        row("Blood culture", null),
      ]),
      "M1",
      NOW,
    );
    expect(m.results).toEqual({
      total: 3,
      fresh: ["Potassium", "Lactate"],
      pending: ["Blood culture"],
    });
    expect(m.notes).toEqual({ total: 0, fresh: [], pending: [] });
  });
  it("never shows another patient's results", () => {
    const m = chartMarkers(rows([row("Potassium", "2026-12-21T21:00:00Z", "M2")]), "M1", NOW);
    expect(m.results).toEqual({ total: 0, fresh: [], pending: [] });
  });
  it("stops marking a result as new after twelve hours", () => {
    const m = chartMarkers(rows([row("Sodium", "2026-12-21T10:00:00Z")]), "M1", NOW);
    expect(m.results).toMatchObject({ total: 1, fresh: [] });
  });
});
