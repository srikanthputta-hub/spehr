import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DataGate } from "@/components/chart/DataGate";
import { tdClass, thClass } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Invoice {
  id: string;
  invoice_no: string;
  status: string;
  total: number | string | null;
  currency: string | null;
  issued_at: string | null;
  paid_at: string | null;
}

/** "balanced" is the stored word for paid; any other status is shown as it is stored. */
const statusWord = (s: string | null) =>
  s === "balanced" ? "Paid" : s ? s.charAt(0).toUpperCase() + s.slice(1) : "Not recorded";

export function PatientInvoicesPanel({ mrn }: { mrn: string }) {
  const [rows, setRows] = useState<Invoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);

  const load = async () => {
    const { data, error: failed } = await supabase
      .from("fhir_invoices")
      .select("id,invoice_no,status,total,currency,issued_at,paid_at")
      .eq("mrn", mrn)
      .order("issued_at", { ascending: false });
    setError(failed?.message ?? null);
    if (!failed) setRows(data ?? []);
  };
  useEffect(() => {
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
      await load();
    } catch (e) {
      toast.error(`Payment failed: ${(e as { message?: string } | null)?.message ?? String(e)}`);
    } finally {
      setPayingId(null);
    }
  };

  return (
    <Section id="invoices" title="Invoices">
      <DataGate
        data={{ rows, error, reload: () => void load() }}
        what="Invoices"
        empty="No invoices have been generated for this patient yet."
      >
        {(invoices) => (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[520px]" aria-label="Invoices">
              <thead>
                <tr>
                  <th className={thClass}>Invoice</th>
                  <th className={thClass}>Issued</th>
                  <th className={thClass}>Status</th>
                  <th className={cn(thClass, "text-right")}>Total</th>
                  <th className={thClass}>Payment</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((r) => {
                  const amount = Number(r.total ?? 0);
                  const currency = r.currency ?? "USD";
                  return (
                    <tr key={r.id}>
                      <th scope="row" className={cn(tdClass, "text-left font-semibold")}>
                        {r.invoice_no}
                      </th>
                      <td className={cn(tdClass, "tabular-nums")}>
                        {formatDate(r.issued_at, { empty: "Not recorded" })}
                      </td>
                      <td className={tdClass}>{statusWord(r.status)}</td>
                      <td className={cn(tdClass, "text-right tabular-nums")}>
                        {r.total === null ? "Not recorded" : formatMoney(amount, currency)}
                      </td>
                      <td className={tdClass}>
                        {r.status === "balanced" ? (
                          formatDate(r.paid_at, { empty: "Date not recorded" })
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6"
                            disabled={payingId === r.id}
                            onClick={() => pay(r.id, amount, currency)}
                          >
                            {payingId === r.id ? "Recording…" : "Record payment"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DataGate>
    </Section>
  );
}
