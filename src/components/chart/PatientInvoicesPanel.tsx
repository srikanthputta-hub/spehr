import { useEffect, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/common/InlineError";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { StatusBadge } from "@/components/common/StatusBadge";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney } from "@/lib/format";
import { readFailed } from "@/lib/read-error";
import { EmptyLine } from "@/components/chart/DataGate";
import { sentence } from "@/components/chart/patient-fields";
import { tdClass, thClass } from "@/components/chart/styles";
import { cn } from "@/lib/utils";

export function PatientInvoicesPanel({ mrn }: { mrn: string }) {
  const [rows, setRows] = useState<
    Array<{
      id: string;
      invoice_no: string;
      status: string;
      total: number | string | null;
      currency: string | null;
      issued_at: string | null;
      paid_at: string | null;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("fhir_invoices")
      .select("id,invoice_no,status,total,currency,issued_at,paid_at")
      .eq("mrn", mrn)
      .order("issued_at", { ascending: false });
    setError(error && readFailed("The invoices", error));
    // After a failed read the rows already here stay, with the message above them.
    if (data) setRows(data);
    setLoading(false);
  };
  useEffect(() => {
    setRows([]);
    void load();
  }, [mrn]);

  const pay = async (invId: string, amount: number, currency: string) => {
    setPayingId(invId);
    try {
      const nowIso = new Date().toISOString();
      const { error: pnErr } = await supabase.from("fhir_payment_notices").insert({
        invoice_id: invId,
        mrn,
        amount,
        currency: currency || "USD",
        status: "active",
        payment_date: nowIso,
        payment_method: "MySPEHR patient portal",
        payload: {
          resourceType: "PaymentNotice",
          status: "active",
          request: { reference: `Invoice/${invId}` },
          amount: { value: amount, currency: currency || "USD" },
          paymentStatus: {
            coding: [
              {
                system: "http://terminology.hl7.org/CodeSystem/paymentstatus",
                code: "paid",
              },
            ],
          },
          created: nowIso,
        },
      });
      if (pnErr) throw pnErr;
      const { error: upErr } = await supabase
        .from("fhir_invoices")
        .update({ status: "balanced", paid_at: nowIso })
        .eq("id", invId);
      if (upErr) throw upErr;
      toast.success("Payment recorded");
      // Paid even if the list cannot be read again, so it is never offered for payment twice.
      setRows((all) =>
        all.map((r) => (r.id === invId ? { ...r, status: "balanced", paid_at: nowIso } : r)),
      );
      await load();
    } catch (e) {
      toast.error(`Payment failed: ${(e as { message?: string } | null)?.message ?? String(e)}`);
    } finally {
      setPayingId(null);
    }
  };

  if (loading)
    return (
      <div className="px-3 py-2">
        <TableSkeleton rows={3} columns={4} />
      </div>
    );
  const failed = error && (
    <div className="p-2">
      <InlineError
        message={error + (rows.length > 0 ? " What is shown may be out of date." : "")}
        onRetry={() => void load()}
      />
    </div>
  );
  if (failed && rows.length === 0) return failed;
  if (rows.length === 0)
    return <EmptyLine>No invoices have been generated for this patient yet.</EmptyLine>;
  return (
    <>
      {failed}
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <th className={thClass}>Invoice #</th>
              <th className={thClass}>Status</th>
              <th className={cn(thClass, "text-right")}>Total</th>
              <th className={cn(thClass, "text-right")}>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const amount = Number(r.total ?? 0);
              const currency = r.currency ?? "USD";
              return (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className={cn(tdClass, "align-middle font-mono md:whitespace-nowrap")}>
                    {r.invoice_no}
                  </td>
                  <td className={cn(tdClass, "align-middle")}>
                    <StatusBadge
                      status={r.status === "balanced" ? "success" : "warning"}
                      label={sentence(r.status) || "—"}
                    />
                  </td>
                  <td className={cn(tdClass, "text-right align-middle font-mono tabular-nums")}>
                    {formatMoney(amount, currency)}
                  </td>
                  <td className={cn(tdClass, "text-right align-middle")}>
                    {r.status === "balanced" ? (
                      <span className="font-semibold text-success">Paid</span>
                    ) : (
                      <button
                        type="button"
                        disabled={payingId === r.id}
                        onClick={() => pay(r.id, amount, currency)}
                        className="h-8 whitespace-nowrap rounded-md bg-emerald-700 px-2 md:px-3 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {payingId === r.id ? "Paying…" : "Pay Invoice"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
