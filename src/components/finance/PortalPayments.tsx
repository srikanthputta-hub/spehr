import { useEffect, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { formatCellTime, formatDateTime, formatMoney } from "@/lib/format";
import { paidBy } from "@/lib/invoices";
import { accountName, type AccountPatients } from "./useInvoices";

export const PAYMENT_LIMIT = 100;

interface Payment {
  id: string;
  invoice_id: string;
  mrn: string;
  amount: number;
  currency: string;
  status: string;
  payment_date: string;
  payment_method: string | null;
  payment_origin: string | null;
  fhir_invoices: { invoice_no: string | null } | null;
}

const columns = (patients: AccountPatients): DataTableColumn<Payment>[] => [
  {
    id: "date",
    header: "Paid",
    value: (p) => p.payment_date,
    text: (p) => formatDateTime(p.payment_date),
    cell: (p) => formatCellTime(p.payment_date),
    className: "whitespace-nowrap",
  },
  {
    id: "invoice",
    header: "Invoice",
    value: (p) => p.fhir_invoices?.invoice_no ?? p.invoice_id.slice(0, 8),
    className: "whitespace-nowrap",
  },
  {
    id: "patient",
    header: "Patient",
    value: (p) => accountName(patients[p.mrn]),
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "mrn", header: "MRN", value: (p) => p.mrn, className: "whitespace-nowrap" },
  {
    id: "amount",
    header: "Amount",
    align: "right",
    value: (p) => Number(p.amount),
    cell: (p) => formatMoney(p.amount, p.currency),
    className: "font-semibold text-ink",
  },
  { id: "method", header: "Method", value: (p) => p.payment_method ?? "Not recorded" },
  { id: "origin", header: "Paid by", value: (p) => paidBy(p.payment_origin) },
  { id: "status", header: "Status", value: (p) => p.status.replace(/^./, (c) => c.toUpperCase()) },
];

/** Payments that came in from the patient portal, and invoices settled on file because no answer came in three hours. */
export function PortalPayments({
  facility,
  patients,
}: {
  facility: string;
  patients: AccountPatients;
}) {
  const [read, setRead] = useState<{
    facility: string;
    rows: Payment[];
    error: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from("fhir_payment_notices")
      .select("*, fhir_invoices!inner(invoice_no, facility_name)")
      .in("payment_origin", ["patient-portal", "auto-pay-timeout"])
      .eq("fhir_invoices.facility_name", facility)
      .order("created_at", { ascending: false })
      .limit(PAYMENT_LIMIT)
      .then(({ data, error }) => {
        if (cancelled) return;
        setRead((old) => ({
          facility,
          // A failed re-read keeps the rows on the screen, under the message.
          rows: error
            ? old?.facility === facility
              ? old.rows
              : []
            : ((data ?? []) as unknown as Payment[]),
          error: error ? `The portal payments could not be read: ${error.message}` : null,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [facility, attempt]);

  useEffect(() => {
    const ch = supabase
      .channel("myspehr-portal-activity")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "fhir_payment_notices" },
        () => setAttempt((n) => n + 1),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
  }, []);

  const current = read?.facility === facility ? read : null;
  return (
    <DataTable
      id="portal-payments"
      label="Portal payments"
      columns={columns(patients)}
      rows={current?.rows ?? []}
      rowKey={(p) => p.id}
      loading={!current}
      error={current?.error}
      onRetry={() => setAttempt((n) => n + 1)}
      filter="Find patient, MRN or invoice"
      csvName="portal-payments"
      toolbar={
        current?.rows.length === PAYMENT_LIMIT && (
          <span className="text-xs text-ink-2">Latest {PAYMENT_LIMIT} only</span>
        )
      }
      empty={
        <EmptyState
          className="border-0"
          title="No portal payments"
          description={`No payment from the patient portal is on file at ${facility}.`}
        />
      }
    />
  );
}
