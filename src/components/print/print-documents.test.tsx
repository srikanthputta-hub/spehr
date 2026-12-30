import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarPrint, ResultsPrint, type LabOrder, type MarOrder } from "./chart-documents";
import { PrintDocument, type PrintPatient } from "./PrintDocument";

const patient: PrintPatient = {
  mrn: "MRN-1",
  name: "Aoife Byrne",
  dob: "1959-01-14",
  age: 67,
  gender: "Female",
  facility_name: "Memorial Hospital",
  allergies: null,
  charted_allergies: [],
};
const order = (o: Partial<MarOrder>): MarOrder => ({
  id: "1",
  medication_name: "Metformin",
  drug_name: null,
  medication: null,
  dose: null,
  route: null,
  frequency: null,
  status: "Administered",
  administered_at: null,
  administered_by: null,
  verified_by: null,
  created_at: "2026-12-22T10:00:00Z",
  ...o,
});
const lab = (o: Partial<LabOrder>): LabOrder => ({
  id: "1",
  test_type: "CBC Pack",
  loinc_code: null,
  loinc_display: null,
  status: "Reported",
  result_value: "WBC: 7.2 k/uL",
  requested_by: "Dr. Patel",
  resulted_at: "2026-12-22T10:00:00Z",
  created_at: "2026-12-22T09:00:00Z",
  ...o,
});

describe("printed documents", () => {
  it("repeat the identifiers in the table header and mark the data as synthetic", () => {
    const html = renderToStaticMarkup(
      <PrintDocument title="Results Report" patient={patient}>
        body
      </PrintDocument>,
    );
    const header = html.slice(html.indexOf("<thead"), html.indexOf("</thead>"));
    for (const text of ["Memorial Hospital", "Aoife Byrne", "MRN-1", "14 Jan 1959", "67 F"])
      expect(header).toContain(text);
    // Nothing recorded is not the same as no allergies.
    expect(header).toContain("Not recorded");
    expect(html).toContain("SYNTHETIC DATA");
  });

  it("does not list an order as given, or invent a time or a nurse", () => {
    const html = renderToStaticMarkup(
      <MarPrint
        orders={[
          order({}),
          order({ id: "2", medication_name: "Heparin", status: "HELD_SAFETY_REVIEW" }),
        ]}
        repeats={[]}
      />,
    );
    const at = html.indexOf("Orders not given");
    const [given, notGiven] = [html.slice(0, at), html.slice(at)];
    expect(given).toContain("Metformin");
    expect(given).toContain("Time not recorded");
    expect(given).not.toContain("Heparin");
    expect(notGiven).toContain("Held for safety review");
  });

  it("lists every dose of an order, and home medications apart from the orders", () => {
    const html = renderToStaticMarkup(
      <MarPrint
        orders={[
          order({ administered_at: "2026-12-22T11:00:00Z", administered_by: "A. Nurse" }),
          order({ id: "2", medication_name: "Allopurinol", status: "HOME_MEDICATION" }),
        ]}
        repeats={[
          {
            id: "r1",
            medication_order_id: "1",
            given_at: "2026-12-22T23:00:00Z",
            given_by: "B. Nurse",
          },
        ]}
      />,
    );
    const at = html.indexOf("Orders not given");
    expect(html.slice(0, at)).toMatch(/11:00 UTC.*A\. Nurse.*23:00 UTC.*B\. Nurse/s);
    expect(html.slice(0, at)).not.toContain("Allopurinol");
    expect(html.slice(at)).toMatch(/No other medication order.*Home medications.*Allopurinol/s);
  });

  it("prints a result with its flag and range, and a report of several values as written", () => {
    const html = renderToStaticMarkup(
      <ResultsPrint
        patient={patient}
        imaging={[]}
        labs={[
          lab({
            test_type: "Potassium",
            result_value: "Potassium: 5.9 mmol/L [HIGH]  (Reference 3.5–5.1 mmol/L)",
          }),
          lab({ id: "2", result_value: "WBC: 7.2 k/uL, HGB: 9.1 g/dL [L]" }),
        ]}
      />,
    );
    expect(html).toMatch(/5\.9 mmol\/L.*>H<.*3\.5–5\.1 mmol\/L/s);
    expect(html).toContain("WBC: 7.2 k/uL, HGB: 9.1 g/dL [L]");
  });

  it("leaves out unreleased results and says how many", () => {
    const html = renderToStaticMarkup(
      <ResultsPrint
        patient={patient}
        imaging={[]}
        labs={[lab({}), lab({ id: "2", status: "Processing", result_value: "WBC: 99" })]}
      />,
    );
    expect(html).toContain("WBC: 7.2");
    expect(html).not.toContain("WBC: 99");
    expect(html).toContain("1 order is still waiting");
  });
});
