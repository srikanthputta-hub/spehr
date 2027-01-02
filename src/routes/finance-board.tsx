import { createFileRoute } from "@tanstack/react-router";
import { formatDateTime, formatMoney } from "@/lib/format";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BoardHeader } from "@/components/BoardShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { InfoHint } from "@/components/ui/info-hint";
import { Loader2, Receipt, Printer, Search, FileText, CheckCircle2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useFacility, useActiveStaff } from "@/lib/facility-context";
import { useServerFn } from "@tanstack/react-start";
import { backfillInvoices, generateInvoiceForMrn } from "@/lib/auto-doc.functions";
import { DATABASE_TIMEOUT, DEFAULT_FETCH_TIMEOUT_MS, fetchWithTimeout } from "@/lib/async-timeout";
import { MyspehrPortalActivity } from "@/components/finance/MyspehrPortalActivity";
import { StatusBadge } from "@/components/common/StatusBadge";
import { KpiTile } from "@/components/common/KpiTile";
import { EmptyState } from "@/components/common/EmptyState";
import { LoadingValue } from "@/components/common/LoadingSkeleton";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { snomedByCpt, type ImagingOrder } from "@/lib/imaging-codes";
import { titleHead } from "@/lib/page-title";
import { readFailed } from "@/lib/read-error";
import { InlineError } from "@/components/common/InlineError";
import {
  DEFAULT_FACILITY,
  INVOICE_COLUMNS,
  balanceDue,
  chunks,
  formatLengthOfStay,
  invoiceTotals,
  readAllPages,
  withInvoiceChange,
  type InvoiceRow,
} from "@/lib/invoices";

export const Route = createFileRoute("/finance-board")({
  head: titleHead("Finance"),
  component: FinanceBoard,
});

interface PatientTimes {
  admission_time: string | null;
  discharge_time: string | null;
  name: string | null;
  diagnosis: string | null;
  chief_complaint: string | null;
}

interface ChargeItemRow {
  id: string;
  invoice_id: string;
  charge_code: string;
  code_system: string;
  description: string;
  category: string;
  quantity: number;
  unit_price: number;
  amount: number;
  service_date: string | null;
}

interface PatientLite {
  mrn: string;
  name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  chief_complaint: string | null;
  diagnosis: string | null;
  admission_time: string | null;
  discharge_time: string | null;
}

function FinanceBoard() {
  const { facility } = useFacility();
  const officer = useActiveStaff("Finance");
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [patientTimes, setPatientTimes] = useState<Record<string, PatientTimes>>({});
  const [loading, setLoading] = useState(true);
  const [patientsError, setPatientsError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<InvoiceRow | null>(null);
  const [syncing, setSyncing] = useState(false);
  const backfill = useServerFn(backfillInvoices);
  const regenerate = useServerFn(generateInvoiceForMrn);

  // Which read is the latest, so that an answer for another facility, or an older one, is not shown.
  const readRef = useRef(0);
  // Changes that arrive while a read is on its way, to put back on top of what it returns.
  const changesRef = useRef<Parameters<typeof withInvoiceChange>[1][]>([]);

  /** Admission, discharge and diagnosis of these patients, added to the ones already read. */
  const readPatients = async (mrns: string[]) => {
    const pages = await Promise.all(
      chunks([...new Set(mrns.filter(Boolean))]).map((some) =>
        supabase
          .from("patients")
          .select("mrn,name,admission_time,discharge_time,diagnosis,chief_complaint")
          .in("mrn", some),
      ),
    );
    const read: Record<string, PatientTimes> = {};
    const failed = pages.find((p) => p.error)?.error;
    setPatientsError(failed ? readFailed("The patients", failed) : null);
    for (const { data } of pages) {
      for (const { mrn, ...p } of data ?? []) read[String(mrn)] = p;
    }
    setPatientTimes((old) => ({ ...old, ...read }));
  };

  /**
   * Every invoice of this facility. The first read of a fresh tab also waits for the client's own connection, so it
   * gets more time, and one more try when it times out or finds nothing: a facility without any invoice is rare.
   */
  const refresh = async (opts?: { first?: boolean; longTimeout?: boolean }) => {
    const mine = ++readRef.current;
    changesRef.current = [];
    const read = () =>
      fetchWithTimeout(
        () =>
          readAllPages<InvoiceRow>((from, to) => {
            const q = supabase
              .from("fhir_invoices")
              .select(INVOICE_COLUMNS, from === 0 ? { count: "exact" } : undefined);
            return (
              facility === DEFAULT_FACILITY
                ? q.or(`facility_name.eq."${facility}",facility_name.is.null`)
                : q.eq("facility_name", facility)
            )
              .order("issued_at", { ascending: false })
              .order("id")
              .range(from, to);
          }),
        { data: null, error: DATABASE_TIMEOUT },
        opts?.first || opts?.longTimeout ? 12_000 : DEFAULT_FETCH_TIMEOUT_MS,
      );
    if (opts?.first) setLoading(true);
    let { data, error } = await read();
    if (opts?.first && !data?.length && mine === readRef.current) {
      await new Promise((ok) => setTimeout(ok, 1200));
      if (mine === readRef.current) ({ data, error } = await read());
    }
    if (mine !== readRef.current) return;
    setLoadError(error ? readFailed("The invoices", error) : null);
    if (!error) {
      await readPatients((data ?? []).map((r) => r.mrn));
      if (mine !== readRef.current) return;
      setInvoices(
        changesRef.current.reduce((rows, c) => withInvoiceChange(rows, c, facility), data ?? []),
      );
    }
    setLoading(false);
  };

  useEffect(() => {
    setInvoices([]);
    setSelected(null);
    setLoadError(null);
    void refresh({ first: true });
    // A change brings the changed row with it: put that row in the list, and do not read every invoice again.
    const channel = supabase
      .channel("finance-invoices")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "fhir_invoices" },
        (change) => {
          const row = change.new as Partial<InvoiceRow>;
          const c = { eventType: change.eventType, new: row, old: change.old };
          changesRef.current.push(c);
          setInvoices((rows) => withInvoiceChange(rows, c, facility));
          if (
            change.eventType === "INSERT" &&
            row.mrn &&
            (row.facility_name ?? DEFAULT_FACILITY) === facility
          )
            void readPatients([row.mrn]);
        },
      )
      .subscribe();
    return () => {
      readRef.current++;
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facility]);

  // Latest discharge first; a patient without one goes last, and equal ones by issue time.
  const facilityInvoices = useMemo(() => {
    const at = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);
    return [...invoices].sort(
      (a, b) =>
        at(patientTimes[b.mrn]?.discharge_time) - at(patientTimes[a.mrn]?.discharge_time) ||
        at(b.issued_at) - at(a.issued_at),
    );
  }, [invoices, patientTimes]);

  const issued = useMemo(
    () => facilityInvoices.filter((i) => i.status === "issued"),
    [facilityInvoices],
  );
  const balanced = useMemo(
    () => facilityInvoices.filter((i) => i.status === "balanced"),
    [facilityInvoices],
  );

  const [tab, setTab] = useState<"active" | "settled">("active");
  const filtered = useMemo(() => {
    // Keep Active tab in lockstep with the "Issued Invoices · Awaiting
    // Payment" KPI (status === "issued"). Prior filter used status !==
    // "balanced" which double-counted draft/cancelled invoices.
    const base = tab === "settled" ? balanced : issued;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (i) =>
        i.mrn.toLowerCase().includes(q) ||
        (i.patient_name ?? "").toLowerCase().includes(q) ||
        i.invoice_no.toLowerCase().includes(q) ||
        (i.primary_diagnosis_icd10 ?? "").toLowerCase() === q,
    );
  }, [issued, balanced, search, tab]);

  // Auto-paid invoices are a status change after three hours, with no payment on file, so the board says how much of
  // "Collected" they are.
  const {
    billed: totalRevenue,
    collected,
    autoPaid: autoPaidCollected,
  } = useMemo(() => invoiceTotals(facilityInvoices), [facilityInvoices]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await backfill();
      toast.success(`Sync complete · ${res?.generated ?? 0} invoice(s) generated`);
      await refresh();
    } catch (e) {
      toast.error(`Sync failed: ${(e as Error).message}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleRegen = async (mrn: string) => {
    try {
      await regenerate({ data: { mrn } });
      toast.success("Invoice regenerated from latest clinical course");
      await refresh();
    } catch (e) {
      toast.error(`Regenerate failed: ${(e as Error).message}`);
    }
  };

  const invoiceColumns: DataTableColumn<InvoiceRow>[] = [
    {
      id: "invoice",
      header: "Invoice #",
      value: (i) => i.invoice_no,
      className: "whitespace-nowrap font-mono text-xs",
    },
    {
      id: "mrn",
      header: "MRN",
      value: (i) => i.mrn,
      className: "whitespace-nowrap font-mono text-xs",
    },
    {
      id: "patient",
      header: "Patient",
      value: (i) => i.patient_name,
      className: "whitespace-nowrap font-medium text-ink",
    },
    {
      id: "diagnosis",
      header: "Primary diagnosis",
      value: (i) => i.primary_diagnosis_icd10,
      text: (i) =>
        [i.primary_diagnosis_icd10, i.primary_diagnosis_display].filter(Boolean).join(" ") ||
        "Not coded",
      cell: (i) => <PrimaryDiagnosis invoice={i} />,
      className: "text-xs",
    },
    ...(
      [
        ["issued", "Issued", (i) => i.issued_at],
        ["admitted", "Admitted", (i) => patientTimes[i.mrn]?.admission_time ?? null],
        ["discharged", "Discharged", (i) => patientTimes[i.mrn]?.discharge_time ?? null],
      ] as [string, string, (i: InvoiceRow) => string | null][]
    ).map(([id, header, at]) => ({
      id,
      header,
      value: at,
      text: (i: InvoiceRow) => formatDateTime(at(i)),
      // Wraps between the date and the time, so that the total and the buttons stay on the screen.
      cell: (i: InvoiceRow) =>
        formatDateTime(at(i))
          .split(/(?<=,) /)
          .map((part, n) => (
            <Fragment key={n}>
              {n > 0 && " "}
              <span className="whitespace-nowrap">{part}</span>
            </Fragment>
          )),
      className: "text-xs tabular-nums",
    })),
    {
      id: "status",
      header: "Status",
      value: (i) => (i.status === "balanced" ? "Paid" : "Issued"),
      cell: (i) => <InvoiceStatus invoice={i} />,
    },
    {
      id: "total",
      header: "Total",
      align: "right",
      value: (i) => Number(i.total),
      cell: (i) => formatMoney(Number(i.total)),
      className: "font-semibold tabular-nums text-ink",
    },
    {
      id: "action",
      header: "Action",
      align: "right",
      cell: (i) => (
        <div className="inline-flex gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="w-8 px-0"
            onClick={() => handleRegen(i.mrn)}
            title="Re-run charge capture for this encounter"
            aria-label={`Re-run charge capture for invoice ${i.invoice_no}`}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" onClick={() => setSelected(i)} className="gap-1.5">
            <Receipt className="h-3.5 w-3.5" />
            View Invoice
          </Button>
        </div>
      ),
    },
  ];
  const unknown = { loading, failed: !!loadError && invoices.length === 0 };
  const retry = () => {
    setLoading(invoices.length === 0);
    void refresh({ longTimeout: true });
  };

  return (
    <main className="min-h-screen bg-slate-50">
      <BoardHeader
        title={`Finance & Accounts: ${officer.name} | ${officer.facility}`}
        badge="Finance · Revenue Cycle"
        subtitle={`${officer.ward} · FHIR R4 Invoice & ChargeItem · Charge capture`}
      />

      {/* KPI strip */}
      <section className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4 md:px-6">
        <KpiTile
          value={<LoadingValue {...unknown}>{issued.length}</LoadingValue>}
          label="Issued Invoices · Awaiting Payment"
        />
        <KpiTile
          value={<LoadingValue {...unknown}>{balanced.length}</LoadingValue>}
          label="Balanced (Paid) Invoices"
        />
        <div className="relative">
          {/*
            pr-10 reserves a gutter the full height of the tile for the
            absolutely-positioned InfoHint icon (top-4 right-4, ~18px +
            offset). Without it, the headline value has no right padding
            of its own, so a large dollar figure (7+ digits) can run its
            text under the icon instead of wrapping clear of it.
          */}
          <KpiTile
            value={<LoadingValue {...unknown}>{formatMoney(totalRevenue)}</LoadingValue>}
            label="Total Billed Revenue"
            className="pr-10"
          />
          <InfoHint
            className="absolute top-4 right-4"
            text="Sum of ALL invoices at this facility regardless of status (issued + balanced) — not just money actually collected. The gap between Total Billed and Collected is the outstanding accounts receivable."
          />
        </div>
        <div className="relative">
          <KpiTile
            value={<LoadingValue {...unknown}>{formatMoney(collected)}</LoadingValue>}
            label="Collected (Paid)"
            className="pr-10"
          />
          <InfoHint
            className="absolute top-4 right-4"
            text="Sum of only FHIR Invoices with status = balanced at this facility — money actually collected, either paid by the patient via the MySPEHR portal, or settled on file after a 3-hour no-response timeout (no payment method is captured for those; they are settled by status)."
          />
          {autoPaidCollected > 0 && (
            <div
              className="mt-1 px-4 text-[11px] font-medium text-amber-700"
              title="These invoices have no real payment method on file anywhere — auto-pay-on-timeout only flips the invoice's status to balanced, it never collects anything"
            >
              ⚠ {formatMoney(autoPaidCollected)} of this is simulated auto-pay — no real payment on
              file
              {autoPaidCollected === collected ? " (all of it)" : ""}
            </div>
          )}
        </div>
      </section>

      <section className="px-4 pb-4 md:px-6">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Receipt className="h-4 w-4 text-emerald-700" />
                {tab === "settled" ? "Settled · Paid Ledger" : "Active · Bill Generation Queue"}
                <InfoHint
                  className="ml-1"
                  text="Active shows invoices issued at discharge (FHIR Invoice + ChargeItem); Settled is the historical ledger of invoices that have been paid — either by the patient through MySPEHR, or auto-paid on file after a 3-hour no-response timeout (both post a FHIR PaymentNotice) — an invoice moves from Active to Settled automatically the moment it's paid."
                />
              </h2>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-slate-200 overflow-hidden text-xs font-semibold">
                <button
                  type="button"
                  aria-pressed={tab === "active"}
                  onClick={() => setTab("active")}
                  className={`px-3 h-9 ${tab === "active" ? "bg-teal-fill text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  Active · <LoadingValue {...unknown}>{issued.length}</LoadingValue>
                </button>
                <button
                  type="button"
                  aria-pressed={tab === "settled"}
                  onClick={() => setTab("settled")}
                  className={`px-3 h-9 border-l border-slate-200 ${tab === "settled" ? "bg-teal-fill text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  Settled · <LoadingValue {...unknown}>{balanced.length}</LoadingValue>
                </button>
              </div>
              <div className="relative w-full sm:w-auto">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  placeholder="Search MRN / name / invoice # / ICD-10…"
                  aria-label="Search invoices by MRN, name, invoice number or ICD-10 code"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-8 sm:w-80 md:text-[max(0.8125rem,11px)]"
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleSync}
                disabled={syncing}
                className="h-9 gap-1.5"
              >
                {syncing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Sync from Auto Doc
              </Button>
            </div>
          </div>

          <DataTable
            // A new list starts on its first page.
            key={tab}
            id="invoices"
            label={tab === "settled" ? "Settled invoices" : "Active invoices"}
            columns={invoiceColumns}
            rows={filtered}
            rowKey={(i) => i.id}
            loading={loading}
            error={
              loadError &&
              loadError + (invoices.length > 0 ? " What is shown may be out of date." : "")
            }
            onRetry={retry}
            pageSize={50}
            scrollClassName="max-h-[640px]"
            className="[&_:is(th,td):first-child]:pl-5 [&_:is(th,td):last-child]:pr-5 [&_table]:min-w-[1120px]"
            empty={
              <EmptyState
                className="border-0"
                icon={Receipt}
                description={
                  search.trim()
                    ? `No invoice in this list matches “${search.trim()}”.`
                    : "No invoices in this facility yet. They appear automatically once a FHIR Invoice is generated for a discharged encounter."
                }
              />
            }
          />
        </div>
      </section>

      <RiskAdjustmentGaps
        invoices={facilityInvoices}
        patients={patientTimes}
        failed={loadError ?? patientsError}
        reading={loading}
        onRetry={retry}
      />

      <section className="px-4 pb-4 md:px-6">
        <MyspehrPortalActivity facility={facility} />
      </section>

      {selected && (
        <BillModal invoice={selected} facility={facility} onClose={() => setSelected(null)} />
      )}
    </main>
  );
}

const CHRONIC_RE = /diabet|heart failure|chf|copd|renal|chronic kidney|dialysis/i;

interface CoverageGap {
  mrn: string;
  name: string;
  diagnosis: string;
}

const GAP_COLUMNS: DataTableColumn<CoverageGap>[] = [
  {
    id: "mrn",
    header: "MRN",
    value: (g) => g.mrn,
    className: "whitespace-nowrap font-mono text-xs",
  },
  { id: "patient", header: "Patient", value: (g) => g.name, className: "font-medium text-ink" },
  { id: "diagnosis", header: "Diagnosis", value: (g) => g.diagnosis },
  {
    id: "status",
    header: "Status",
    align: "right",
    value: () => "Not Captured",
    cell: () => <StatusBadge status="critical" label="Not Captured" />,
  },
];

function RiskAdjustmentGaps({
  invoices,
  patients,
  failed,
  reading,
  onRetry,
}: {
  invoices: InvoiceRow[];
  patients: Record<string, PatientTimes>;
  /** Why the invoices or patients could not be read: then an empty list would not mean "no gaps". */
  failed: string | null;
  /** The invoices are still being read. */
  reading: boolean;
  /** Reads the invoices and their patients again. */
  onRetry: () => void;
}) {
  const [covered, setCovered] = useState<ReadonlySet<string> | null>(null);
  const [chargesError, setChargesError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const error = failed ?? chargesError;

  // The current encounter's invoice of each patient with a chronic diagnosis. `invoices` is latest discharge first, so
  // that is the first one of an MRN: an ICD-10 line on an earlier invoice must not hide a gap on this one.
  const chronic = useMemo(() => {
    const seen = new Set<string>();
    return invoices.flatMap((i): (CoverageGap & { invoiceId: string })[] => {
      if (seen.has(i.mrn)) return [];
      seen.add(i.mrn);
      const p = patients[i.mrn];
      const diagnosis = p?.diagnosis ?? p?.chief_complaint ?? "";
      if (!CHRONIC_RE.test(diagnosis)) return [];
      return [{ mrn: i.mrn, name: p?.name ?? "—", diagnosis, invoiceId: i.id }];
    });
  }, [invoices, patients]);
  const ids = chronic
    .map((c) => c.invoiceId)
    .sort()
    .join(",");

  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      chunks(ids ? ids.split(",") : [], 100).map((some) =>
        supabase
          .from("fhir_charge_items")
          .select("invoice_id")
          .eq("code_system", "ICD-10")
          .in("invoice_id", some),
      ),
    ).then((pages) => {
      if (cancelled) return;
      const failed = pages.find((p) => p.error)?.error;
      setChargesError(failed ? readFailed("The charge lines", failed) : null);
      if (!failed)
        setCovered(new Set(pages.flatMap((p) => (p.data ?? []).map((r) => String(r.invoice_id)))));
    });
    return () => {
      cancelled = true;
    };
  }, [ids, attempt]);

  const loading = reading || (!covered && !error);
  const gaps = error ? [] : chronic.filter((c) => covered && !covered.has(c.invoiceId));

  return (
    <section className="px-4 pb-4 md:px-6">
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <FileText className="h-4 w-4 text-amber-700" />
            Risk Adjustment Coverage Gaps
            <InfoHint
              className="ml-1"
              text="Discharged patients with a chronic diagnosis whose invoice has no ICD-10 risk-adjustment line, because no published Billing value set covers that code yet. Separately, when a patient's invoice is generated, any of their recorded ICD-10 diagnosis codes not covered by a published Billing value set files a change request with Auto Terminologist — but that only fires for patients with a recorded ICD-10 code, so it is not guaranteed for every gap listed here."
            />
          </h2>
        </div>
        <DataTable
          id="coverage-gaps"
          label="Risk adjustment coverage gaps"
          className="[&_:is(th,td):first-child]:pl-5 [&_:is(th,td):last-child]:pr-5 [&_table]:min-w-[560px]"
          columns={GAP_COLUMNS}
          rows={gaps}
          rowKey={(g) => g.mrn}
          severity={() => "critical"}
          loading={loading}
          error={error}
          onRetry={() => (failed ? onRetry() : setAttempt((n) => n + 1))}
          empty={
            // L18: this check is narrow and correct for what it actually
            // measures (discharged, chronic-diagnosis patients at this
            // facility whose CURRENT invoice has no ICD-10 risk-adjustment
            // line) — it was never wrong about that. The wording was: "No
            // coverage gaps" reads as a system-wide, unqualified claim, and
            // the Auto Terminologist review queue can simultaneously have a
            // real, large backlog of open terminology gaps for entirely
            // different consumers (Safety Alerts, HRRP, Drug-Allergy pairs,
            // ...) that this panel never touches. Scope the message
            // explicitly so it can't be read as "the system has no open
            // terminology work" when it's really "this one invoice-level
            // check passed."
            <EmptyState
              className="border-0"
              description="No risk-adjustment coverage gaps on currently-displayed invoices in this facility. This checks only ICD-10-vs-published-Billing-value-set coverage on these invoices — it is not a count of all open Auto Terminologist requests system-wide (see Medical Dictionary → Auto Terminologist Activity for those)."
            />
          }
        />
      </div>
    </section>
  );
}

/**
 * The ICD-10 code the invoice is filed under (fhir_invoices.primary_diagnosis_icd10), the field Analytics counts. It is
 * not a charge line: ICD-10 lines among the charges are risk-adjustment fees only.
 */
function PrimaryDiagnosis({ invoice }: { invoice: InvoiceRow }) {
  if (!invoice.primary_diagnosis_icd10) return <>Not coded</>;
  return (
    <>
      <span className="font-mono font-semibold">{invoice.primary_diagnosis_icd10}</span>{" "}
      {invoice.primary_diagnosis_display}
    </>
  );
}

function InvoiceStatus({ invoice }: { invoice: InvoiceRow }) {
  if (invoice.status !== "balanced") return <StatusBadge status="warning" label="Issued" />;
  return (
    <div className="inline-flex flex-wrap items-center gap-1">
      <StatusBadge status="success" label="Paid" icon={<CheckCircle2 className="h-3 w-3" />} />
      {invoice.payment_origin === "auto-pay-timeout" ? (
        <StatusBadge
          status="warning"
          label="Auto-paid"
          title="Settled on file — no portal payment within 3h of discharge, so the invoice was settled automatically; no payment method was captured."
        />
      ) : invoice.payment_origin === "patient-portal" ? (
        <StatusBadge status="info" label="Portal" />
      ) : invoice.payment_origin === "staff" ? (
        <StatusBadge status="neutral" label="Staff" />
      ) : null}
    </div>
  );
}

function PatientFieldSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="mt-1.5 space-y-1.5" aria-label="Loading patient details">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-2.5 animate-pulse rounded bg-slate-200"
          style={{ width: `${70 - i * 8}%` }}
        />
      ))}
    </div>
  );
}

function BillModal({
  invoice,
  facility,
  onClose,
}: {
  invoice: InvoiceRow;
  facility: string;
  onClose: () => void;
}) {
  const [items, setItems] = useState<ChargeItemRow[]>([]);
  const [imagingSnomed, setImagingSnomed] = useState<Map<string, string[]>>(new Map());
  const [patient, setPatient] = useState<PatientLite | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<{ charges?: string; patient?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const paid = invoice.status === "balanced";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const [ciRes, pRes, radRes] = await fetchWithTimeout(async () => {
        const [chargeRes, patientRes, imagingRes] = await Promise.all([
          supabase
            .from("fhir_charge_items")
            .select(
              "id,invoice_id,charge_code,code_system,description,category,quantity,unit_price,amount,service_date",
            )
            .eq("invoice_id", invoice.id)
            .order("created_at", { ascending: true }),
          supabase
            .from("patients")
            .select(
              "mrn,name,age,gender,room,chief_complaint,diagnosis,admission_time,discharge_time",
            )
            .eq("mrn", invoice.mrn)
            .maybeSingle(),
          supabase
            .from("radiology_orders")
            .select("snomed_code,exam_type,contrast,report_text,impression")
            .eq("patient_mrn", invoice.mrn),
        ]);
        return [
          { data: chargeRes.data, error: chargeRes.error },
          { data: patientRes.data, error: patientRes.error },
          { data: imagingRes.data, error: imagingRes.error },
        ];
      }, [
        { data: null, error: DATABASE_TIMEOUT },
        { data: null, error: DATABASE_TIMEOUT },
        { data: null, error: DATABASE_TIMEOUT },
      ]);
      if (cancelled) return;
      setFailed({ charges: ciRes.error?.message, patient: pRes.error?.message });
      setItems((ciRes.data ?? []) as ChargeItemRow[]);
      setImagingSnomed(snomedByCpt((radRes.data ?? []) as ImagingOrder[]));
      setPatient((pRes.data ?? null) as PatientLite | null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [invoice.id, invoice.mrn, attempt]);

  const subtotal = Number(invoice.subtotal);
  const tax = Number(invoice.tax);
  const total = Number(invoice.total);
  const invoiceNo = invoice.invoice_no;
  const losDisplay = patient
    ? formatLengthOfStay(patient.admission_time, patient.discharge_time)
    : "—";

  const handlePrint = () => window.print();

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl" bodyClassName="block p-0 sm:p-0">
        <DialogTitle className="sr-only">Hospital Invoice {invoiceNo}</DialogTitle>

        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white/95 backdrop-blur px-4 py-3 pr-12 sm:px-6 sm:pr-12 print:hidden">
          <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">
            FHIR Invoice · {invoiceNo}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={handlePrint} className="gap-1.5">
              <Printer className="h-3.5 w-3.5" /> Print Invoice
            </Button>
          </div>
        </div>

        <div className="px-4 py-6 font-sans sm:px-10 sm:py-8 text-slate-800 print:px-12 print:py-10">
          {/* Letterhead */}
          <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-5 mb-6 print:break-inside-avoid">
            <div>
              <h2 className="font-serif text-2xl font-bold sm:text-3xl tracking-tight text-slate-900">
                {facility}
              </h2>
              <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-600 sm:tracking-[0.3em]">
                Hospital Invoice · Corporate Finance & Accounts
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                S Group Private Network · TIN 84-2299104
              </p>
            </div>
            <div className="text-xs sm:text-right">
              <div className="font-bold text-slate-900">Invoice #</div>
              <div className="font-mono">{invoiceNo}</div>
              <div className="mt-2 font-bold text-slate-900">Issued</div>
              <div className="font-mono">{formatDateTime(invoice.issued_at)}</div>
              {paid && (
                <div className="mt-3">
                  <StatusBadge
                    status="success"
                    label="Paid in Full"
                    icon={<CheckCircle2 className="h-3 w-3" />}
                  />
                </div>
              )}
            </div>
          </div>

          {/*
            L17: everything below that depends on `patient` used to render
            with `patient` still null for the first ~5s (the same
            cold-client-connection pattern as H15, here on the dialog's own
            fetch) — not blank, but confidently WRONG: "Room: —",
            "Length of Stay: 1 day(s)" (now "—", see formatLengthOfStay)
            for a patient who may have had a 10+ day stay. A skeleton that
            visibly says "loading" is honest; a dash that looks like a
            real, already-loaded value is not. Gate every patient-derived
            field on `loading` instead of letting optional-chaining
            fallbacks stand in for real data.
          */}
          {/* Bill To */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
            <div className="rounded-md border border-slate-200 bg-slate-50/60 p-4 text-sm">
              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2">
                Bill To · Patient
              </div>
              <div className="font-semibold text-slate-900">{invoice.patient_name ?? "—"}</div>
              <div className="text-xs text-slate-600 mt-1">
                MRN: <span className="font-mono">{invoice.mrn}</span>
              </div>
              {loading ? (
                <PatientFieldSkeleton />
              ) : (
                <>
                  <div className="mt-1 text-xs text-slate-600">
                    {patient?.age ? `${patient.age} yrs · ` : ""}
                    {patient?.gender ?? ""}
                  </div>
                  <div className="text-xs text-slate-600 mt-1">Room: {patient?.room ?? "—"}</div>
                </>
              )}
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/60 p-4 text-sm">
              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2">
                Encounter
              </div>
              {loading ? (
                <PatientFieldSkeleton rows={5} />
              ) : (
                <>
                  <div className="text-xs">
                    <span className="text-slate-500">Chief Complaint: </span>
                    <span className="text-slate-900 font-medium">
                      {patient?.chief_complaint ?? "—"}
                    </span>
                  </div>
                  <div className="text-xs mt-1">
                    <span className="text-slate-500">Diagnosis: </span>
                    <span className="text-slate-900">{patient?.diagnosis ?? "—"}</span>
                  </div>
                  <div className="text-xs mt-1">
                    <span className="text-slate-500">Primary diagnosis (ICD-10): </span>
                    <span className="text-slate-900">
                      <PrimaryDiagnosis invoice={invoice} />
                    </span>
                  </div>
                  <div className="text-xs mt-1">
                    <span className="text-slate-500">Admitted: </span>
                    <span className="text-slate-900">
                      {formatDateTime(patient?.admission_time ?? null)}
                    </span>
                  </div>
                  <div className="text-xs mt-1">
                    <span className="text-slate-500">Discharged: </span>
                    <span className="text-slate-900">
                      {formatDateTime(patient?.discharge_time ?? null)}
                    </span>
                  </div>
                  <div className="text-xs mt-1">
                    <span className="text-slate-500">Length of Stay: </span>
                    <strong>{losDisplay}</strong>
                  </div>
                </>
              )}
            </div>
          </section>

          {!loading && failed.patient && (
            <div className="mb-6">
              <InlineError
                message={readFailed("The patient and encounter details", failed.patient)}
                onRetry={() => setAttempt((n) => n + 1)}
              />
            </div>
          )}

          {loading ? (
            <div className="grid place-items-center h-32 text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <>
              {/* Line items */}
              <section className="mb-6">
                <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 flex items-center gap-1.5">
                  <FileText className="h-3 w-3" /> Itemized Charges · FHIR ChargeItems
                  {failed.charges ? "" : ` (${items.length})`}
                </div>
                <p className="mb-2 text-[11px] text-slate-500">
                  The primary diagnosis above is on the invoice itself. An ICD-10 line appears below
                  only as a risk-adjustment fee.
                </p>
                {failed.charges ? (
                  <InlineError
                    message={`${readFailed("The charge lines", failed.charges)} This bill is not complete.`}
                    onRetry={() => setAttempt((n) => n + 1)}
                  />
                ) : (
                  <div className="overflow-x-auto rounded-md border border-slate-200 print:overflow-visible">
                    <table className="w-full min-w-[480px] text-sm print:min-w-0">
                      <thead className="bg-slate-100 text-[10px] uppercase tracking-widest text-slate-600">
                        <tr>
                          <th className="text-left px-3 py-2 w-28">Code</th>
                          <th className="text-left px-3 py-2">Description</th>
                          <th className="text-right px-3 py-2 w-16">Qty</th>
                          <th className="text-right px-3 py-2 w-24">Rate</th>
                          <th className="text-right px-3 py-2 w-28">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {items.map((it) => (
                          <tr key={it.id}>
                            <td className="px-3 py-2 font-mono text-xs text-slate-500">
                              {it.code_system !== "internal" ? `${it.code_system}:` : ""}
                              {it.charge_code}
                            </td>
                            <td className="px-3 py-2">
                              {it.description}
                              {it.code_system === "CPT" && imagingSnomed.has(it.charge_code) && (
                                <div className="text-[11px] text-slate-500">
                                  Ordered as SNOMED{" "}
                                  <span className="font-mono">
                                    {imagingSnomed.get(it.charge_code)!.join(", ")}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono">{it.quantity}</td>
                            <td className="px-3 py-2 text-right font-mono">
                              {formatMoney(Number(it.unit_price))}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold">
                              {formatMoney(Number(it.amount))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Totals */}
              <section className="flex justify-end print:break-inside-avoid">
                <div className="w-full md:w-80 text-sm">
                  <div className="flex justify-between py-1.5 border-b border-slate-200">
                    <span className="text-slate-600">Subtotal</span>
                    <span className="font-mono">{formatMoney(subtotal)}</span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-200">
                    {/*
                      L17: "GST" (Goods and Services Tax) isn't a US tax
                      term — this is a flat facility surcharge applied to
                      every invoice at this US-facility hospital, not a
                      government sales/goods tax, so labeling it "Tax /
                      GST" was simply the wrong term, not a sign the
                      underlying charge itself needs to change. Renamed to
                      what it actually is; the FHIR Invoice resource's
                      underlying priceComponent.type stays "tax" (a fixed,
                      correct enum value from the FHIR spec) — only this
                      user-facing label changes.
                    */}
                    <span
                      className="text-slate-600"
                      title="A flat facility & administrative surcharge applied to every invoice — not a government sales or goods/services tax"
                    >
                      Facility & Administrative Fee
                      {subtotal > 0 && ` (${((tax / subtotal) * 100).toFixed(0)}%)`}
                    </span>
                    <span className="font-mono">{formatMoney(tax)}</span>
                  </div>
                  {paid && (
                    <>
                      <div className="flex justify-between py-1.5 border-b border-slate-200">
                        <span className="text-slate-600">Total</span>
                        <span className="font-mono">{formatMoney(total)}</span>
                      </div>
                      <div className="flex justify-between py-1.5 border-b border-slate-200">
                        <span className="text-slate-600">
                          Paid{invoice.paid_at ? ` ${formatDateTime(invoice.paid_at)}` : ""}
                        </span>
                        <span className="font-mono">{formatMoney(total)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between py-2 mt-1 bg-slate-900 text-white px-3 rounded-md print:rounded-none print:border-t-2 print:border-slate-900 print:text-slate-900">
                    <span className="font-bold">{paid ? "BALANCE DUE" : "TOTAL DUE"}</span>
                    <span className="font-mono font-bold">{formatMoney(balanceDue(invoice))}</span>
                  </div>
                </div>
              </section>

              {/* Footer */}
              <section className="mt-8 pt-4 border-t border-slate-200 text-[11px] text-slate-500 leading-relaxed">
                <p>
                  This invoice is auto-generated by the {facility} Corporate Finance & Accounts
                  department upon patient discharge by the Auto Doc pricing engine. Each line item
                  is stored as a FHIR <code>ChargeItem</code> resource linked to this FHIR{" "}
                  <code>Invoice</code> ({invoiceNo}) for MRN {invoice.mrn}. All amounts in USD.
                </p>
                <p className="mt-3">
                  {/* No column holds who processed an invoice, and the officer on duty now is not that person. */}
                  Processed by: <strong className="text-slate-700">Not recorded</strong> · Corporate
                  Finance & Accounts · {facility}
                </p>
              </section>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
