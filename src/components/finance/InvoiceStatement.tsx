import { Printer } from "lucide-react";
import { SYNTHETIC_FOOTER, facilityAddress } from "@/components/PrintFrame";
import { PrintTable } from "@/components/print/PrintDocument";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { formatLengthOfStay, paidBy, type InvoiceRow } from "@/lib/invoices";
import { InvoiceTotals } from "./InvoiceTotals";
import {
  chargeCode,
  primaryDiagnosis,
  type BilledPatient,
  type ChargeItemRow,
} from "./invoice-detail";

/** The statement a patient gets: one plain page, shown as it prints. */
export function InvoiceStatement({
  invoice,
  facility,
  patient,
  items,
  onClose,
}: {
  invoice: InvoiceRow;
  facility: string;
  patient: BilledPatient;
  items: ChargeItemRow[];
  onClose: () => void;
}) {
  const facts: [string, string][] = [
    ["Invoice", invoice.invoice_no],
    ["Issued", formatDateTime(invoice.issued_at)],
    ["MRN", invoice.mrn],
    ["Admitted", formatDateTime(patient.admission_time)],
    ["Discharged", formatDateTime(patient.discharge_time)],
    ["Length of stay", formatLengthOfStay(patient.admission_time, patient.discharge_time)],
    ["Primary diagnosis", primaryDiagnosis(invoice)],
    ["Payer", patient.insurance_provider || "Not recorded"],
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl" bodyClassName="block p-0 sm:p-0">
        <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-surface px-4 py-2 pr-12 print:hidden">
          <DialogTitle className="text-base">
            Statement for invoice {invoice.invoice_no}
          </DialogTitle>
          <Button size="sm" className="ml-auto" onClick={() => window.print()}>
            <Printer aria-hidden /> Print
          </Button>
        </div>
        <article data-print-document="" className="bg-surface px-8 py-6 text-sm text-ink print:p-0">
          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 border-b-2 border-ink pb-2">
            <div>
              <p className="text-xl font-bold leading-tight">{facility}</p>
              <p className="text-xs text-ink-2">{facilityAddress(facility)}</p>
            </div>
            <p className="text-base font-semibold">Patient statement</p>
          </header>
          <div className="my-4 grid gap-x-8 gap-y-3 sm:grid-cols-2 print:grid-cols-2">
            <div>
              <p className="text-xs text-ink-2">Bill to</p>
              <p className="font-semibold">{invoice.patient_name ?? "Name not recorded"}</p>
              <p>{patient.address || "Address not recorded"}</p>
            </div>
            <dl className="grid grid-cols-[8rem_1fr] gap-x-2">
              {facts.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-2">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <PrintTable
            caption="Charges"
            head={["Code", "Description", "Quantity", "Rate", "Amount"]}
            rows={items.map((c) => ({
              key: c.id,
              cells: [
                chargeCode(c),
                c.description,
                c.quantity,
                formatMoney(c.unit_price),
                formatMoney(c.amount),
              ],
            }))}
            empty="This invoice has no charge lines."
          />
          <div className="ml-auto max-w-sm" data-keep-together="">
            <InvoiceTotals invoice={invoice} />
            {invoice.status === "balanced" && (
              <p className="text-xs text-ink-2">Paid by: {paidBy(invoice.payment_origin)}</p>
            )}
          </div>
          <footer className="mt-6 border-t border-line pt-2 text-xs text-ink-2">
            <p>All amounts are in US dollars. Printed {formatDate(Date.now())}.</p>
            <p className="mt-1">{SYNTHETIC_FOOTER}</p>
          </footer>
        </article>
      </DialogContent>
    </Dialog>
  );
}
