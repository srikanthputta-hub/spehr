import { useEffect, useState } from "react";
import { formatDateTime, formatMoney } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";
import { Wallet, RefreshCw, Smartphone } from "lucide-react";
import { InlineError } from "@/components/common/InlineError";
import { StatusBadge } from "@/components/common/StatusBadge";
import { InfoHint } from "@/components/ui/info-hint";
import { readFailed } from "@/lib/read-error";

/**
 * MySPEHR Portal Activity feed. Renders the most recent PaymentNotice rows
 * that were pushed IN to spehr by the patient portal via the
 * fhir-inbound-webhook. Mirrors the style of CdsOverridesFeed: quiet list,
 * colored decision-style badge, expandable rows for the raw detail.
 * Facility-scoped so it matches the finance board's filter.
 */

type Payment = {
  id: string;
  fhir_id: string | null;
  invoice_id: string;
  mrn: string;
  amount: number;
  currency: string;
  status: string;
  payment_date: string;
  payment_method: string | null;
  payment_origin: string | null;
  created_at: string;
  invoice_no?: string | null;
};

export function MyspehrPortalActivity({ facility }: { facility: string }) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // The payments of another facility are not this one's.
  useEffect(() => setPayments([]), [facility]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      // The facility is a filter of the query: the latest 15 of every hospital held few or none of this one's.
      let q = supabase
        .from("fhir_payment_notices")
        .select("*, fhir_invoices!inner(invoice_no, facility_name)")
        .in("payment_origin", ["patient-portal", "auto-pay-timeout"]);
      if (facility && facility !== "all") q = q.eq("fhir_invoices.facility_name", facility);
      const pRes = await q.order("created_at", { ascending: false }).limit(15);
      if (cancelled) return;
      setLoading(false);
      setError(pRes.error ? readFailed("The portal activity", pRes.error) : null);
      if (pRes.error) return;
      type PaymentJoinRow = Payment & {
        fhir_invoices?: { invoice_no?: string | null; facility_name?: string | null } | null;
      };
      const pRows = ((pRes.data ?? []) as unknown as PaymentJoinRow[]).map((r) => ({
        ...r,
        invoice_no: r?.fhir_invoices?.invoice_no ?? null,
      }));
      setPayments(pRows);
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [facility, nonce]);

  useEffect(() => {
    const ch = supabase
      .channel("myspehr-portal-activity")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "fhir_payment_notices" },
        () => setNonce((n) => n + 1),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
  }, []);

  const isEmpty = !loading && payments.length === 0;

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-indigo-700" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              MySPEHR Portal Activity
              <InfoHint
                className="ml-1"
                text="Invoice payments from the MySPEHR portal — either paid by the patient through the portal, or auto-paid on file after a 3-hour no-response timeout. Delivered here in real time via FHIR Subscription/DB update."
              />
            </h2>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setNonce((n) => n + 1)}
          disabled={loading}
          className="-mr-2 inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-60"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {!loading && error && (
        <div className="px-5 py-4">
          <InlineError
            message={`${error}${isEmpty ? "" : " What is shown may be out of date."}`}
            onRetry={() => setNonce((n) => n + 1)}
          />
        </div>
      )}
      {loading ? (
        <div className="px-5 py-8 text-center text-xs text-slate-500">Loading…</div>
      ) : isEmpty && error ? null : isEmpty ? (
        <div className="px-5 py-8 text-center text-xs text-slate-500">
          No portal activity yet. Once a MySPEHR patient pays an invoice, it lands here in real
          time.
        </div>
      ) : (
        <div className="px-5 py-4">
          <ActivityColumn
            title="Payments from MySPEHR"
            icon={<Wallet className="h-3.5 w-3.5 text-amber-700" />}
            empty="No portal payments yet."
          >
            {payments.map((p) => (
              <li
                key={p.id}
                className="rounded-md border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900 truncate">
                    {p.invoice_no ?? p.invoice_id.slice(0, 8)}
                    <span className="ml-2 font-normal text-slate-500">{p.mrn}</span>
                  </div>
                  <StatusBadge
                    status={p.status.toLowerCase() === "paid" ? "success" : "neutral"}
                    label={p.status.charAt(0).toUpperCase() + p.status.slice(1)}
                  />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-slate-700">
                  <span>
                    {formatMoney(p.amount, p.currency)}
                    {p.payment_method ? ` · ${p.payment_method}` : ""}
                  </span>
                  {p.payment_origin === "auto-pay-timeout" ? (
                    <StatusBadge status="warning" label="Auto-paid · 3h timeout" />
                  ) : p.payment_origin === "patient-portal" ? (
                    <StatusBadge status="info" label="Paid by patient (portal)" />
                  ) : null}
                </div>
                <div className="mt-0.5 text-slate-500">{formatDateTime(p.payment_date)}</div>
              </li>
            ))}
          </ActivityColumn>
        </div>
      )}
    </div>
  );
}

function ActivityColumn({
  title,
  icon,
  empty,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  empty: string;
  children: React.ReactNode;
}) {
  const arr = Array.isArray(children) ? children : [children];
  const filtered = arr.filter(Boolean);
  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {icon} {title}
      </div>
      {filtered.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">
          {empty}
        </div>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">{filtered}</ul>
      )}
    </div>
  );
}
