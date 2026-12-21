import { describe, expect, it } from "vitest";
import {
  composeCharges,
  deriveContrastFromText,
  resolveImagingContrast,
  summarizeCharges,
  type BuildChargesInput,
} from "./billing-pricing";

// Live member list of "SPEHR CT Abdomen and Pelvis" (bound to the consumer
// "Auto Admin — Invoice Imaging Charges" as "CT Abdomen and Pelvis"),
// read with a SELECT on 2026-12-21.
const CT_AP_SET = {
  name: "CT Abdomen and Pelvis",
  codes: [
    {
      code: "74176",
      system: "CPT",
      display: "Computed tomography, abdomen and pelvis; without contrast material",
    },
    {
      code: "74177",
      system: "CPT",
      display: "Computed tomography, abdomen and pelvis; with contrast material(s)",
    },
    {
      code: "74178",
      system: "CPT",
      display:
        "Computed tomography, abdomen and pelvis; without contrast material in one or both body regions, followed by contrast material(s) and further sections in one or both body regions",
    },
  ],
};

// Technique line every live CT A/P report carries.
const LIVE_REPORT =
  "EXAM: CT Abdomen/Pelvis\nCLINICAL INDICATION: Acute Appendicitis\nCOMPARISON: None available.\nTECHNIQUE: Helical CT of the abdomen and pelvis with intravenous and oral contrast, portal venous phase.\n\nIMPRESSION:\nAcute uncomplicated appendicitis.";

const base = {
  admissionTime: "2026-01-01T00:00:00Z",
  dischargeTime: "2026-01-02T00:00:00Z",
  room: "204",
  meds: [],
  labs: [],
} satisfies Omit<BuildChargesInput, "imagingOrders" | "radiologyValueSets">;

type Order = NonNullable<BuildChargesInput["imagingOrders"]>[number];
const ctAP = (extra: Partial<Order> = {}): Order => ({
  snomed: "169071000",
  exam_type: "CT Abdomen/Pelvis",
  modality: "CT",
  body_part: "Abdomen/Pelvis",
  ...extra,
});

function imagingLine(order: Order, governed: boolean) {
  const charges = composeCharges({
    ...base,
    imagingOrders: [order],
    radiologyValueSets: governed ? [CT_AP_SET] : undefined,
  });
  return charges.find((c) => c.category === "advanced_imaging" || c.category === "imaging");
}

describe("deriveContrastFromText", () => {
  it("reads the live report technique as contrast", () => {
    expect(deriveContrastFromText(LIVE_REPORT)).toBe(true);
  });
  it.each([
    ["CT abdomen and pelvis with contrast", true],
    ["IV contrast administered", true],
    ["contrast-enhanced CT", true],
    ["CT abdomen without contrast", false],
    ["Non-contrast CT abdomen", false],
    ["No intravenous contrast was given", false],
    ["Without intravenous contrast", false],
    ["with oral contrast only", null],
    ["CT Abdomen/Pelvis", null],
    ["", null],
  ])("%s -> %s", (text, expected) => {
    expect(deriveContrastFromText(text)).toBe(expected);
  });
  it("ignores null/undefined parts", () => {
    expect(deriveContrastFromText(null, undefined)).toBeNull();
  });
});

describe("resolveImagingContrast", () => {
  it("prefers the recorded flag over the text", () => {
    expect(resolveImagingContrast({ contrast: false, report_text: LIVE_REPORT })).toBe(false);
    expect(resolveImagingContrast({ contrast: true, report_text: "without contrast" })).toBe(true);
  });
  it("derives from the text when the flag is NULL, defaulting to false", () => {
    expect(resolveImagingContrast({ contrast: null, report_text: LIVE_REPORT })).toBe(true);
    expect(resolveImagingContrast({ contrast: null, exam_type: "CT Abdomen/Pelvis" })).toBe(false);
  });
});

describe("CT abdomen/pelvis CPT by contrast", () => {
  for (const governed of [true, false]) {
    const path = governed ? "governed value set" : "static fallback";
    it(`${path}: contrast true -> 74177 at $640`, () => {
      const line = imagingLine(ctAP({ contrast: true }), governed);
      expect(line?.code).toBe("74177");
      expect(line?.unitPrice).toBe(640);
      expect(line?.amount).toBe(640);
      expect(line?.description).toMatch(/with contrast material/);
      expect(line?.description).not.toMatch(/without/);
    });
    it(`${path}: contrast false -> 74176 at $640`, () => {
      const line = imagingLine(ctAP({ contrast: false, report_text: LIVE_REPORT }), governed);
      expect(line?.code).toBe("74176");
      expect(line?.unitPrice).toBe(640);
      expect(line?.description).toMatch(/without contrast/);
    });
    it(`${path}: contrast NULL derives from the report (live text -> 74177)`, () => {
      expect(imagingLine(ctAP({ contrast: null, report_text: LIVE_REPORT }), governed)?.code).toBe(
        "74177",
      );
    });
    it(`${path}: contrast NULL and no text says contrast -> 74176 (unchanged)`, () => {
      expect(imagingLine(ctAP({ contrast: null }), governed)?.code).toBe("74176");
      expect(imagingLine(ctAP(), governed)?.code).toBe("74176");
    });
  }

  it("governed and static paths pick the same CPT for every contrast state", () => {
    for (const o of [
      ctAP({ contrast: true }),
      ctAP({ contrast: false }),
      ctAP({ report_text: LIVE_REPORT }),
      ctAP(),
    ]) {
      expect(imagingLine(o, true)?.code).toBe(imagingLine(o, false)?.code);
      expect(imagingLine(o, true)?.unitPrice).toBe(imagingLine(o, false)?.unitPrice);
    }
  });

  it("never picks the without-then-with code 74178", () => {
    for (const c of [true, false, null])
      expect(imagingLine(ctAP({ contrast: c }), true)?.code).not.toBe("74178");
  });

  it("exam-name-only orders (no SNOMED) follow the flag too", () => {
    const noSnomed = { snomed: null, exam_type: "CT Abd/Pelvis", modality: "CT" };
    expect(imagingLine({ ...noSnomed, contrast: true }, false)?.code).toBe("74177");
    expect(imagingLine({ ...noSnomed, report_text: LIVE_REPORT }, false)?.code).toBe("74177");
    expect(imagingLine({ ...noSnomed }, false)?.code).toBe("74176");
  });

  it("invoice total for a contrast CT line equals the old 74176 total", () => {
    const before = summarizeCharges(
      composeCharges({
        ...base,
        imagingOrders: [ctAP({ contrast: false })],
        radiologyValueSets: [CT_AP_SET],
      }),
    );
    const after = summarizeCharges(
      composeCharges({
        ...base,
        imagingOrders: [ctAP({ contrast: true })],
        radiologyValueSets: [CT_AP_SET],
      }),
    );
    expect(after.total).toBe(before.total);
    expect(after.subtotal).toBe(before.subtotal);
  });

  it("does not change other exams, even with a contrast flag or contrast text", () => {
    const head = imagingLine(
      { snomed: "169069000", exam_type: "CT Head", contrast: true, report_text: "with contrast" },
      true,
    );
    expect(head?.code).toBe("70450");
    expect(head?.unitPrice).toBe(480);
    const chest = imagingLine({ snomed: null, exam_type: "CT Chest", contrast: true }, false);
    expect(chest?.code).toBe("71250");
    expect(chest?.unitPrice).toBe(520);
    const cxr = imagingLine({ snomed: "399208008", exam_type: "Chest X-ray" }, true);
    expect(cxr?.code).toBe("71046");
    expect(cxr?.unitPrice).toBe(220);
  });
});
