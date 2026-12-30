import { useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { SummaryLine } from "@/components/common/SummaryLine";
import { PAGE_LIST, WorkQueue } from "@/components/common/WorkQueue";
import { GAP_COLUMNS, useCoverageGaps } from "@/components/finance/coverage-gaps";
import { InvoicePane } from "@/components/finance/InvoicePane";
import { primaryDiagnosis } from "@/components/finance/invoice-detail";
import { PortalPayments } from "@/components/finance/PortalPayments";
import { accountName, useInvoices, type AccountPatients } from "@/components/finance/useInvoices";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { backfillInvoices, generateInvoiceForMrn } from "@/lib/auto-doc.functions";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { formatCellTime, formatDateTime, formatElapsed, formatMoney } from "@/lib/format";
import {
  balanceDue,
  formatLengthOfStay,
  invoiceTotals,
  paidBy,
  type InvoiceRow,
} from "@/lib/invoices";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/finance-board")({
  head: titleHead("Finance"),
  component: FinanceBoard,
});

type Tab = "unpaid" | "paid" | "coding" | "payments";
type Column = DataTableColumn<InvoiceRow>;

function invoiceColumns(tab: Tab, patients: AccountPatients, now: number): Column[] {
  const paid = tab === "paid";
  const time = (
    id: string,
    header: string,
    at: (i: InvoiceRow) => string | null | undefined,
  ): Column => ({
    id,
    header,
    value: at,
    text: (i) => formatDateTime(at(i)),
    cell: (i) => formatCellTime(at(i), now),
    className: "whitespace-nowrap",
  });
  const stay = (i: InvoiceRow) => patients[i.mrn];
  return [
    {
      id: "invoice",
      header: "Invoice",
      value: (i) => i.invoice_no,
      hideable: false,
      className: "whitespace-nowrap",
    },
    {
      id: "patient",
      header: "Patient",
      value: (i) => accountName(stay(i), i.patient_name),
      hideable: false,
      className: "whitespace-nowrap font-semibold text-ink",
    },
    { id: "mrn", header: "MRN", value: (i) => i.mrn, className: "whitespace-nowrap" },
    time("discharged", "Discharged", (i) => stay(i)?.discharge_time),
    {
      id: "amount",
      header: "Amount",
      align: "right",
      value: (i) => Number(i.total),
      text: (i) => formatMoney(i.total),
      cell: (i) => formatMoney(i.total),
    },
    {
      id: "balance",
      header: "Balance",
      align: "right",
      value: balanceDue,
      text: (i) => formatMoney(balanceDue(i)),
      cell: (i) => formatMoney(balanceDue(i)),
      className: "font-semibold text-ink",
    },
    {
      id: "status",
      header: "Status",
      value: (i) => (i.status === "balanced" ? "Paid" : "Awaiting payment"),
      className: "whitespace-nowrap",
    },
    ...(paid
      ? [
          time("paid", "Paid", (i) => i.paid_at),
          { id: "by", header: "Paid by", value: (i: InvoiceRow) => paidBy(i.payment_origin) },
        ]
      : [
          {
            id: "age",
            header: "Age",
            align: "right" as const,
            value: (i: InvoiceRow) => now - Date.parse(i.issued_at),
            text: (i: InvoiceRow) => formatElapsed(i.issued_at, now),
            cell: (i: InvoiceRow) => formatElapsed(i.issued_at, now),
            className: "whitespace-nowrap",
          },
        ]),
    {
      id: "payer",
      header: "Payer",
      value: (i) => stay(i)?.insurance_provider || "Not recorded",
      className: "whitespace-nowrap",
    },
    {
      id: "stay",
      header: "Stay",
      value: (i) => {
        const p = stay(i);
        return p?.admission_time && p.discharge_time
          ? Date.parse(p.discharge_time) - Date.parse(p.admission_time)
          : null;
      },
      text: (i) =>
        formatLengthOfStay(stay(i)?.admission_time ?? null, stay(i)?.discharge_time ?? null),
      cell: (i) =>
        formatLengthOfStay(stay(i)?.admission_time ?? null, stay(i)?.discharge_time ?? null),
      className: "whitespace-nowrap",
    },
    time("issued", "Issued", (i) => i.issued_at),
    {
      id: "diagnosis",
      header: "Primary ICD-10",
      value: primaryDiagnosis,
      className: "whitespace-nowrap",
    },
  ];
}

function FinanceBoard() {
  const { facility } = useFacility();
  const officer = useActiveStaff("Finance");
  const { invoices, patients, loading, error, patientsError, refresh } = useInvoices(facility);
  const coverage = useCoverageGaps(invoices, patients, error ?? patientsError);
  const [tab, setTab] = useState<Tab>("unpaid");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const backfill = useServerFn(backfillInvoices);
  const regenerate = useServerFn(generateInvoiceForMrn);

  useEffect(() => setSelectedId(null), [facility]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const lists = useMemo(
    () => ({
      // The one that waits longest first. An invoice in any other state (draft, cancelled) is in neither list.
      unpaid: invoices
        .filter((i) => i.status === "issued")
        .sort((a, b) => a.issued_at.localeCompare(b.issued_at)),
      paid: invoices
        .filter((i) => i.status === "balanced")
        .sort((a, b) => (b.paid_at ?? "").localeCompare(a.paid_at ?? "")),
    }),
    [invoices],
  );
  const totals = useMemo(() => invoiceTotals(invoices), [invoices]);
  const selected = invoices.find((i) => i.id === selectedId) ?? null;
  const failed = !!error && invoices.length === 0;
  const known = !loading && !failed;
  const money = (n: number) => (known ? formatMoney(n) : failed ? "not read" : null);

  const createMissing = async () => {
    setCreating(true);
    try {
      const made = (await backfill())?.generated ?? 0;
      toast.success(made === 1 ? "1 invoice created" : `${made} invoices created`);
      await refresh();
    } catch (e) {
      toast.error(`The missing invoices could not be created: ${(e as Error).message}`);
    } finally {
      setCreating(false);
    }
  };

  const recapture = async (mrn: string) => {
    try {
      await regenerate({ data: { mrn } });
      toast.success("Charges captured again from the chart");
      await refresh();
    } catch (e) {
      toast.error(`Charge capture failed: ${(e as Error).message}`);
    }
  };

  const listTab = tab === "paid" ? "paid" : "unpaid";
  return (
    <main className="min-h-screen bg-background">
      <BoardHeader
        title="Finance & Accounts"
        subtitle={`On duty: ${officer.name}`}
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() => void createMissing()}
            disabled={creating}
            title="Creates an invoice for every discharged patient who has none"
          >
            <RefreshCw aria-hidden /> {creating ? "Creating…" : "Create missing invoices"}
          </Button>
        }
      />
      <SummaryLine
        label="Accounts at this facility"
        figures={[
          { label: "Outstanding", value: money(totals.outstanding) },
          {
            label: "Collected",
            value: money(totals.collected),
            note:
              known &&
              totals.autoPaid > 0 &&
              `(${formatMoney(totals.autoPaid)} settled by the simulation, no payment on file)`,
          },
          { label: "Billed", value: money(totals.billed) },
        ]}
      />
      <WorkQueue
        label="Accounts"
        tabs={[
          { id: "unpaid", label: "Awaiting payment", count: known ? lists.unpaid.length : null },
          { id: "paid", label: "Paid", count: known ? lists.paid.length : null },
          {
            id: "coding",
            label: "Coding review",
            count: known ? (coverage.gaps?.length ?? null) : null,
          },
          { id: "payments", label: "Portal payments" },
        ]}
        tab={tab}
        onTab={(id) => {
          setTab(id as Tab);
          setSelectedId(null);
        }}
        note={
          tab === "unpaid" &&
          known &&
          lists.unpaid.length > 0 &&
          `Oldest ${formatElapsed(lists.unpaid[0].issued_at, now)}`
        }
        detailLabel={selected ? `Invoice ${selected.invoice_no}` : "Invoice"}
        detail={
          selected && (
            <InvoicePane
              key={selected.id}
              invoice={selected}
              facility={facility}
              now={now}
              onRecapture={() => recapture(selected.mrn)}
            />
          )
        }
        onCloseDetail={() => setSelectedId(null)}
      >
        {tab === "payments" ? (
          <PortalPayments facility={facility} patients={patients} />
        ) : tab === "coding" ? (
          <>
            <p className="border-b border-line bg-surface px-3 py-1.5 text-xs text-ink-2">
              Patients with diabetes, heart failure, COPD or kidney disease on the chart whose
              latest invoice has no ICD-10 risk-adjustment line, because no published billing value
              set covers the condition. Only the invoices of {facility} are checked.
            </p>
            <DataTable
              id="coverage-gaps"
              label="Invoices for coding review"
              columns={GAP_COLUMNS}
              rows={coverage.gaps ?? []}
              rowKey={(g) => g.invoiceId}
              loading={loading || (!coverage.gaps && !coverage.error)}
              error={coverage.error}
              onRetry={() => void refresh({ longTimeout: true })}
              filter="Find patient, MRN or diagnosis"
              csvName="coding-review"
              onRowActivate={(g) => setSelectedId(g.invoiceId)}
              selectedKey={selectedId}
              scrollClassName={PAGE_LIST}
              empty={
                <EmptyState
                  className="border-0"
                  title="Nothing to review"
                  description="Every chronic condition checked here has its ICD-10 line on the latest invoice."
                />
              }
            />
          </>
        ) : (
          <DataTable
            // A new list starts on its first page.
            key={listTab}
            id={`invoices-${listTab}`}
            label={listTab === "paid" ? "Paid invoices" : "Invoices awaiting payment"}
            columns={invoiceColumns(tab, patients, now)}
            rows={lists[listTab]}
            rowKey={(i) => i.id}
            loading={loading}
            error={error}
            onRetry={() => void refresh({ longTimeout: true })}
            pageSize={50}
            filter="Find patient, MRN, invoice or code"
            csvName={`invoices-${listTab}`}
            onRowActivate={(i) => setSelectedId(i.id)}
            selectedKey={selectedId}
            scrollClassName={PAGE_LIST}
            empty={
              <EmptyState
                className="border-0"
                title={listTab === "paid" ? "No paid invoices" : "No invoices awaiting payment"}
                description={`An invoice is made when a patient is discharged from ${facility}.`}
              />
            }
          />
        )}
      </WorkQueue>
    </main>
  );
}
