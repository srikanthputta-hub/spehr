/** What the finance board computes from invoices, apart from the screen so that each rule can be tested. */

export interface InvoiceRow {
  id: string;
  invoice_no: string;
  mrn: string;
  patient_name: string | null;
  facility_name: string | null;
  status: string;
  subtotal: number;
  tax: number;
  total: number;
  issued_at: string;
  paid_at: string | null;
  payment_origin: string | null;
  primary_diagnosis_icd10: string | null;
  primary_diagnosis_display: string | null;
}

export const INVOICE_COLUMNS =
  "id,invoice_no,mrn,patient_name,facility_name,status,subtotal,tax,total,issued_at,paid_at,payment_origin,primary_diagnosis_icd10,primary_diagnosis_display";

/** An invoice without a facility belongs to the first hospital, as it always has on this board. */
export const DEFAULT_FACILITY = "Memorial Hospital";

/** The most rows PostgREST returns for one request, whatever is asked for. */
export const PAGE_ROWS = 1000;

interface Page<T> {
  data: T[] | null;
  error: { message: string } | null;
  count?: number | null;
}

/**
 * Every row of a query, a page at a time. The query must have a fixed order, and its first page must ask for the exact
 * count. A page that fails fails the whole read: totals over part of the rows would look true.
 */
export async function readAllPages<T extends { id: string }>(
  page: (from: number, to: number) => PromiseLike<Page<T>>,
  size = PAGE_ROWS,
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const byId = new Map<string, T>();
  let total = Infinity;
  for (let from = 0; from < total;) {
    const { data, error, count } = await page(from, from + size - 1);
    if (error || !data) return { data: null, error: error ?? { message: "no answer" } };
    if (count != null) total = count;
    // A row that moved to the next page while the pages were read is one row, not two.
    for (const row of data) byId.set(row.id, row);
    if (data.length === 0 || (count == null && total === Infinity && data.length < size)) break;
    from += data.length;
  }
  return { data: [...byId.values()], error: null };
}

/** `items` in groups short enough for an `in.(…)` filter in a URL. */
export function chunks<T>(items: readonly T[], size = 150): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

/** The list after one realtime change, so that a change does not cost another read of every invoice. */
export function withInvoiceChange(
  rows: InvoiceRow[],
  change: { eventType: string; new: Partial<InvoiceRow>; old: Partial<InvoiceRow> },
  facility: string,
): InvoiceRow[] {
  const id = change.new?.id ?? change.old?.id;
  if (!id) return rows;
  const at = rows.findIndex((r) => r.id === id);
  if (change.eventType === "DELETE") return at < 0 ? rows : rows.filter((r) => r.id !== id);
  const next = { ...rows[at], ...change.new } as InvoiceRow;
  if ((next.facility_name ?? DEFAULT_FACILITY) !== facility)
    return at < 0 ? rows : rows.filter((r) => r.id !== id);
  return at < 0 ? [next, ...rows] : rows.map((r, i) => (i === at ? next : r));
}

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const sum = (rows: readonly InvoiceRow[]) => rows.reduce((s, r) => s + cents(r.total), 0) / 100;

export function invoiceTotals(rows: readonly InvoiceRow[]) {
  const balanced = rows.filter((r) => r.status === "balanced");
  return {
    outstanding: sum(rows.filter((r) => r.status === "issued")),
    billed: sum(rows),
    collected: sum(balanced),
    autoPaid: sum(balanced.filter((r) => r.payment_origin === "auto-pay-timeout")),
  };
}

/**
 * How an invoice was settled. "auto-pay-timeout" is a change of status three hours after discharge without an answer: no
 * payment was collected.
 */
export const paidBy = (origin: string | null): string =>
  ({
    "auto-pay-timeout": "Settled by the simulation, no payment on file",
    "patient-portal": "Patient, through the portal",
    staff: "Staff",
  })[origin ?? ""] ?? "Not recorded";

/** What is still to be paid: nothing once the invoice is balanced. */
export const balanceDue = (i: Pick<InvoiceRow, "status" | "total">): number =>
  i.status === "balanced" ? 0 : Number(i.total);

/**
 * How long the stay was, rounded to the minute and never up to a whole day: 25 hours is "1 day 1 hr". For display only;
 * the charge is prorated on the server (lengthOfStayFractionalDays in billing-pricing.ts).
 */
export function formatLengthOfStay(
  admit: string | null,
  discharge: string | null,
  now = Date.now(),
): string {
  if (!admit) return "—";
  const ms = (discharge ? new Date(discharge).getTime() : now) - new Date(admit).getTime();
  if (!isFinite(ms) || ms <= 0) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const part = (n: number, unit: string) => (n > 0 ? `${n} ${unit}` : "");
  return (
    days > 0
      ? [part(days, days === 1 ? "day" : "days"), part(hours, "hr")]
      : [part(hours, "hr"), part(minutes % 60, "min")]
  )
    .filter(Boolean)
    .join(" ");
}
