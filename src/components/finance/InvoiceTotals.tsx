import { formatDateTime, formatMoney } from "@/lib/format";
import { balanceDue, type InvoiceRow } from "@/lib/invoices";

/** Charges, fee, total, payment and what is still due. */
export function InvoiceTotals({ invoice }: { invoice: InvoiceRow }) {
  const paid = invoice.status === "balanced";
  const subtotal = Number(invoice.subtotal);
  const fee = Number(invoice.tax);
  const percent = subtotal > 0 ? ` (${((fee / subtotal) * 100).toFixed(0)}%)` : "";
  const sums: [label: string, amount: number, title?: string][] = [
    ["Charges", subtotal],
    [
      `Facility and administrative fee${percent}`,
      fee,
      "A flat surcharge on every invoice, not a government tax",
    ],
    ["Total", Number(invoice.total)],
  ];
  return (
    <dl className="tabular-nums">
      {sums.map(([label, amount, title]) => (
        <div key={label} className="flex justify-between gap-4 py-0.5" title={title}>
          <dt className="text-ink-2">{label}</dt>
          <dd>{formatMoney(amount)}</dd>
        </div>
      ))}
      {paid && (
        <div className="flex justify-between gap-4 py-0.5">
          <dt className="text-ink-2">
            Paid{invoice.paid_at ? ` ${formatDateTime(invoice.paid_at)}` : ""}
          </dt>
          <dd>{formatMoney(Number(invoice.total))}</dd>
        </div>
      )}
      <div className="flex justify-between gap-4 border-t border-ink py-1 font-semibold">
        <dt>Balance due</dt>
        <dd>{formatMoney(balanceDue(invoice))}</dd>
      </div>
    </dl>
  );
}
