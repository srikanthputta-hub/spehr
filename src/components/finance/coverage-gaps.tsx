import { useEffect, useMemo, useState } from "react";
import type { DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { chunks, type InvoiceRow } from "@/lib/invoices";
import { accountName, type AccountPatients } from "./useInvoices";

const CHRONIC_RE = /diabet|heart failure|chf|copd|renal|chronic kidney|dialysis/i;

export interface CoverageGap {
  mrn: string;
  name: string;
  diagnosis: string;
  invoiceId: string;
  invoiceNo: string;
}

export const GAP_COLUMNS: DataTableColumn<CoverageGap>[] = [
  {
    id: "invoice",
    header: "Invoice",
    value: (g) => g.invoiceNo,
    className: "whitespace-nowrap",
  },
  {
    id: "patient",
    header: "Patient",
    value: (g) => g.name,
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "mrn", header: "MRN", value: (g) => g.mrn, className: "whitespace-nowrap" },
  { id: "diagnosis", header: "Diagnosis on the chart", value: (g) => g.diagnosis },
  {
    id: "status",
    header: "To review",
    value: () => "Chronic condition has no ICD-10 line on this invoice",
  },
];

/**
 * Discharged patients with a chronic diagnosis whose current invoice has no ICD-10 risk-adjustment line. `gaps` is null
 * until that is known. `failed`: why the invoices or patients could not be read; an empty list would then not mean "no
 * gaps".
 */
export function useCoverageGaps(
  invoices: InvoiceRow[],
  patients: AccountPatients,
  failed: string | null,
): { gaps: CoverageGap[] | null; error: string | null } {
  // Which invoices have the line, and for which list of invoices that was read: it says nothing about another list.
  const [read, setRead] = useState<{ ids: string; covered: Set<string>; error?: string } | null>(
    null,
  );

  // `invoices` is latest discharge first, so the current encounter's invoice is the first one of an MRN: an ICD-10 line
  // on an earlier invoice must not hide a gap on this one.
  const chronic = useMemo(() => {
    const seen = new Set<string>();
    return invoices.flatMap((i): CoverageGap[] => {
      if (seen.has(i.mrn)) return [];
      seen.add(i.mrn);
      const p = patients[i.mrn];
      const diagnosis = p?.diagnosis ?? p?.chief_complaint ?? "";
      if (!CHRONIC_RE.test(diagnosis)) return [];
      return [
        {
          mrn: i.mrn,
          name: accountName(p, i.patient_name),
          diagnosis,
          invoiceId: i.id,
          invoiceNo: i.invoice_no,
        },
      ];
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
      const e = pages.find((p) => p.error)?.error;
      setRead({
        ids,
        covered: new Set(pages.flatMap((p) => (p.data ?? []).map((r) => String(r.invoice_id)))),
        error: e ? `The charge lines could not be read: ${e.message}` : undefined,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [ids]);

  const current = read?.ids === ids ? read : null;
  const error = failed ?? current?.error ?? null;
  return {
    error,
    gaps: error || !current ? null : chronic.filter((c) => !current.covered.has(c.invoiceId)),
  };
}
