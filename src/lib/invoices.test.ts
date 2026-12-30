import { describe, expect, it, vi } from "vitest";
import {
  balanceDue,
  chunks,
  formatLengthOfStay,
  invoiceTotals,
  readAllPages,
  withInvoiceChange,
  type InvoiceRow,
} from "@/lib/invoices";

const inv = (id: string, over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id,
  invoice_no: `INV-${id}`,
  mrn: `MRN-${id}`,
  patient_name: null,
  facility_name: "Memorial Hospital",
  status: "issued",
  subtotal: 1,
  tax: 0,
  total: 0.1,
  issued_at: "2026-12-21T00:00:00Z",
  paid_at: null,
  payment_origin: null,
  primary_diagnosis_icd10: null,
  primary_diagnosis_display: null,
  ...over,
});

/** PostgREST with a cap of its own on the rows of one answer. */
const server = (rows: InvoiceRow[], cap: number) =>
  vi.fn(async (from: number, to: number) => ({
    data: rows.slice(from, Math.min(to + 1, from + cap)),
    error: null,
    count: from === 0 ? rows.length : null,
  }));

describe("reading every page", () => {
  const rows = Array.from({ length: 2345 }, (_, i) => inv(String(i)));

  it("returns all rows of a table longer than one answer", async () => {
    const page = server(rows, 1000);
    const { data } = await readAllPages<InvoiceRow>(page);
    expect(data).toHaveLength(2345);
    expect(page).toHaveBeenCalledTimes(3);
    expect(invoiceTotals(data!).billed).toBe(234.5);
  });

  it("goes on when the server gives less than a page asks for", async () => {
    expect((await readAllPages<InvoiceRow>(server(rows, 400))).data).toHaveLength(2345);
  });

  it("asks once for a short or empty table", async () => {
    for (const n of [0, 3, 1000]) {
      const page = server(rows.slice(0, n), 1000);
      expect((await readAllPages<InvoiceRow>(page)).data).toHaveLength(n);
      expect(page).toHaveBeenCalledTimes(1);
    }
  });

  it("gives no rows, rather than some, when a page fails", async () => {
    const good = server(rows, 1000);
    const r = await readAllPages<InvoiceRow>(async (from, to) =>
      from === 0 ? good(from, to) : { data: null, error: { message: "timeout" } },
    );
    expect(r).toEqual({ data: null, error: { message: "timeout" } });
  });

  it("counts a row that moved between pages once", async () => {
    const r = await readAllPages<InvoiceRow>(
      async (from) => ({
        data: from === 0 ? [inv("a"), inv("b")] : [inv("b")],
        error: null,
        count: 3,
      }),
      2,
    );
    expect(r.data?.map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("invoice totals", () => {
  it("add up in cents and by status", () => {
    const rows = [
      inv("1"),
      inv("2", { total: 0.2 }),
      inv("3", { status: "balanced", total: 10 }),
      inv("4", { status: "balanced", total: 5, payment_origin: "auto-pay-timeout" }),
    ];
    expect(invoiceTotals(rows)).toEqual({
      outstanding: 0.3,
      billed: 15.3,
      collected: 15,
      autoPaid: 5,
    });
  });

  it("owe nothing once paid", () => {
    expect(balanceDue({ status: "balanced", total: 1296.75 })).toBe(0);
    expect(balanceDue({ status: "issued", total: 1296.75 })).toBe(1296.75);
  });
});

describe("one realtime change", () => {
  const rows = [inv("1"), inv("2")];
  const change = (eventType: string, row: Partial<InvoiceRow>, old = {}) =>
    withInvoiceChange(rows, { eventType, new: row, old }, "Memorial Hospital").map(
      (r) => `${r.id}:${r.status}`,
    );

  it("changes only its own row, and only for this facility", () => {
    expect(change("UPDATE", { id: "2", status: "balanced" })).toEqual(["1:issued", "2:balanced"]);
    expect(change("INSERT", inv("3"))).toEqual(["3:issued", "1:issued", "2:issued"]);
    expect(change("INSERT", inv("3", { facility_name: "Elsewhere" }))).toHaveLength(2);
    expect(change("DELETE", {}, { id: "1" })).toEqual(["2:issued"]);
    expect(change("UPDATE", {})).toHaveLength(2);
  });
});

describe("length of stay", () => {
  const stay = (hours: number) =>
    formatLengthOfStay(
      "2026-12-20T00:00:00Z",
      new Date(Date.parse("2026-12-20T00:00:00Z") + hours * 3_600_000).toISOString(),
    );
  it("is not rounded up to whole days", () => {
    expect(stay(0.2)).toBe("12 min");
    expect(stay(1.5)).toBe("1 hr 30 min");
    expect(stay(24)).toBe("1 day");
    expect(stay(25)).toBe("1 day 1 hr");
    expect(stay(49.9)).toBe("2 days 1 hr");
    expect(stay(-1)).toBe("—");
    expect(formatLengthOfStay(null, null)).toBe("—");
  });
});

it("chunks a list for a URL filter", () => {
  expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(chunks([])).toEqual([]);
});
