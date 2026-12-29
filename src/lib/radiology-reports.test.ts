import { describe, expect, it } from "vitest";
import { CLINICAL_SCENARIOS, templateForComplaint } from "@/lib/clinical-scenarios";
import { composeReport, pickOutcome, reportSigner } from "@/lib/radiology-reports";

const imaging = CLINICAL_SCENARIOS.flatMap((s) =>
  (templateForComplaint(s.complaints[0])?.imaging ?? []).map((img) => ({ s, img })),
);

describe("radiology reports", () => {
  it("is stable for a patient and study", () => {
    const { img } = imaging[0];
    expect(pickOutcome(img, "MRN-1")).toBe(pickOutcome(img, "MRN-1"));
  });

  it("follows the stated likelihoods across patients", () => {
    const { s, img } = imaging.find((x) => x.s.key === "pe")!;
    const n = 4000;
    const counts = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const o = pickOutcome(img, `MRN-${i}`);
      counts.set(o.impression, (counts.get(o.impression) ?? 0) + 1);
    }
    for (const o of s.imaging[0].outcomes) {
      const share = (counts.get(o.impression) ?? 0) / n;
      expect(Math.abs(share - o.p), o.impression).toBeLessThan(0.04);
    }
  });

  it("writes the sections a radiologist dictates, and no placeholder wording", () => {
    for (const { s, img } of imaging) {
      const r = composeReport({
        img,
        seed: "MRN-7|" + img.examType,
        indication: s.condition,
        orderingPhysician: "Dr. A. Example",
      });
      for (const h of [
        "EXAM:",
        "CLINICAL INDICATION:",
        "COMPARISON:",
        "TECHNIQUE:",
        "FINDINGS:",
        "IMPRESSION:",
      ]) {
        expect(r.report, `${s.key} ${img.examType}`).toContain(h);
      }
      expect(r.report).not.toMatch(/automated|preliminary|ghost|auto doc|demo/i);
      expect(r.report).not.toContain("Standard protocol");
      expect(r.impression.length).toBeGreaterThan(5);
    }
  });

  it("reports a critical result with the person it was called to", () => {
    const { s, img } = imaging.find((x) => x.s.key === "pe")!;
    let found = false;
    for (let i = 0; i < 200 && !found; i++) {
      const r = composeReport({
        img,
        seed: `MRN-${i}|${img.examType}`,
        indication: s.condition,
        orderingPhysician: "Dr. Q. Test",
      });
      if (r.critical) {
        found = true;
        expect(r.report).toContain("CRITICAL RESULT: communicated directly to Dr. Q. Test");
      } else {
        expect(r.report).not.toContain("CRITICAL RESULT");
      }
    }
    expect(found).toBe(true);
  });

  it("gives a study outside any scenario its exam's normal read", () => {
    const r = composeReport({
      img: { examType: "Chest X-ray" },
      seed: "MRN-9",
      indication: "Cough",
      orderingPhysician: "Dr. X",
    });
    expect(r.impression).toBe("No acute cardiopulmonary abnormality.");
    expect(r.critical).toBe(false);
  });
});

describe("who read a study", () => {
  it("is the person who signed the report, or nobody", () => {
    expect(
      reportSigner(
        "IMPRESSION: Normal.\nElectronically signed by Dr. Ana Ruiz, MD, Radiology · 21 Dec",
      ),
    ).toBe("Dr. Ana Ruiz, MD");
    expect(reportSigner("IMPRESSION: Normal.")).toBeNull();
    expect(reportSigner(null)).toBeNull();
  });
});
