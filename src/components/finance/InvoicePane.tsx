import { useEffect, useState } from "react";
import { InlineError } from "@/components/common/InlineError";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatElapsed, formatMoney } from "@/lib/format";
import { formatLengthOfStay, paidBy, type InvoiceRow } from "@/lib/invoices";
import { bannerAgeSex } from "@/lib/patient-banner";
import { InvoiceStatement } from "./InvoiceStatement";
import { InvoiceTotals } from "./InvoiceTotals";
import { chargeCode, loadInvoice, primaryDiagnosis, type InvoiceDetail } from "./invoice-detail";
import { accountName } from "./useInvoices";

/** One invoice beside the list: whose it is, the stay it bills, its charge lines, and the statement to print. */
export function InvoicePane({
  invoice,
  facility,
  now,
  onRecapture,
}: {
  invoice: InvoiceRow;
  facility: string;
  now: number;
  /** Runs charge capture again for this patient. */
  onRecapture: () => Promise<void>;
}) {
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [working, setWorking] = useState(false);
  const [statement, setStatement] = useState(false);
  const paid = invoice.status === "balanced";
  const { id, mrn, total } = invoice;

  // The charge lines change when the invoice is captured again, and its total with them.
  useEffect(() => {
    let current = true;
    setDetail(null);
    void loadInvoice(id, mrn).then((d) => current && setDetail(d));
    return () => {
      current = false;
    };
  }, [id, mrn, total, attempt]);

  const retry = () => setAttempt((n) => n + 1);
  const p = detail?.patient ?? null;
  const name = accountName(p ?? undefined, invoice.patient_name);
  const complete = !!detail && !detail.itemsError && !detail.patientError;
  const field = (value: string | null | undefined) =>
    !detail ? "Loading…" : detail.patientError ? "Not read" : value || "Not recorded";

  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">Invoice {invoice.invoice_no}</h2>
        <p className="text-sm text-ink">
          {paid
            ? `Paid${invoice.paid_at ? ` ${formatDateTime(invoice.paid_at)}` : ""}`
            : `Awaiting payment for ${formatElapsed(invoice.issued_at, now)}`}
        </p>
        {paid && <p className="text-xs text-ink-2">{paidBy(invoice.payment_origin)}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => setStatement(true)}
            disabled={!complete}
            title={
              detail && !complete
                ? "The statement needs the patient and every charge line"
                : undefined
            }
          >
            Print statement
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={working}
            title="Makes this invoice again from the chart"
            onClick={() => {
              setWorking(true);
              void onRecapture().finally(() => {
                setWorking(false);
                retry();
              });
            }}
          >
            {working ? "Capturing charges…" : "Re-run charge capture"}
          </Button>
        </div>
      </div>

      {detail?.patientError && (
        <div className="p-3">
          <InlineError
            message={`The patient and encounter could not be read: ${detail.patientError}`}
            onRetry={retry}
          />
        </div>
      )}

      <DetailSection title="Patient">
        <p>
          <span className="font-semibold">{name}</span>
          <span className="text-ink-2">
            {p && ` ${bannerAgeSex(p.age, p.gender)} ·`} {invoice.mrn}
          </span>
        </p>
        <Fields
          rows={[
            ["Payer", field(p?.insurance_provider)],
            ["Policy number", field(p?.insurance_policy_number)],
          ]}
        />
      </DetailSection>

      <DetailSection title="Encounter">
        <Fields
          rows={[
            ["Admitted", field(p?.admission_time && formatDateTime(p.admission_time))],
            ["Discharged", field(p?.discharge_time && formatDateTime(p.discharge_time))],
            [
              "Length of stay",
              field(p?.admission_time && formatLengthOfStay(p.admission_time, p.discharge_time)),
            ],
            ["Bed", field(p?.room)],
            ["Reason for visit", field(p?.chief_complaint)],
            ["Diagnosis", field(p?.diagnosis)],
            ["Primary ICD-10", primaryDiagnosis(invoice)],
          ]}
        />
      </DetailSection>

      <DetailSection
        title={detail && !detail.itemsError ? `Charges (${detail.items.length})` : "Charges"}
      >
        {!detail ? (
          "Loading…"
        ) : detail.itemsError ? (
          <InlineError
            message={`The charge lines could not be read, so this invoice is not complete: ${detail.itemsError}`}
            onRetry={retry}
          />
        ) : detail.items.length === 0 ? (
          "This invoice has no charge lines."
        ) : (
          <table aria-label="Charges" className="w-full tabular-nums">
            <thead>
              <tr className="text-left text-xs text-ink-2">
                <th className="py-0.5 pr-2 font-semibold">Charge</th>
                <th className="py-0.5 pr-2 text-right font-semibold">Quantity and rate</th>
                <th className="py-0.5 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {detail.items.map((c) => (
                <tr key={c.id} className="border-t border-line align-top">
                  <td className="py-1 pr-2">
                    {c.description}
                    <span className="block text-xs text-ink-2">
                      {chargeCode(c)}
                      {c.code_system === "CPT" &&
                        detail.snomed.has(c.charge_code) &&
                        `, ordered as SNOMED ${detail.snomed.get(c.charge_code)!.join(", ")}`}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-1 pr-2 text-right text-ink-2">
                    {c.quantity} × {formatMoney(c.unit_price)}
                  </td>
                  <td className="py-1 text-right font-semibold">{formatMoney(c.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DetailSection>

      <DetailSection title="Balance">
        <InvoiceTotals invoice={invoice} />
        {/* No column holds who processed an invoice, and the person on duty now is not that person. */}
        <p className="mt-1 text-xs text-ink-2">Processed by: Not recorded</p>
      </DetailSection>

      {statement && detail && p && (
        <InvoiceStatement
          invoice={invoice}
          facility={facility}
          patient={p}
          name={name}
          items={detail.items}
          onClose={() => setStatement(false)}
        />
      )}
    </>
  );
}

function Fields({ rows }: { rows: [label: string, value: string][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-0.5">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-2">{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
