import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/common/InlineError";
import { CardSkeleton } from "@/components/common/LoadingSkeleton";
import {
  CHART_DOCUMENTS,
  MarPrint,
  ResultsPrint,
  type ChartDocument,
} from "@/components/print/chart-documents";
import { PrintDocument } from "@/components/print/PrintDocument";
import { loadChartedAllergies } from "@/hooks/useAllergyStatus";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTime } from "@/lib/format";
import { titleHead } from "@/lib/page-title";
import { readFailed } from "@/lib/read-error";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/print/$mrn")({
  head: titleHead("Print"),
  validateSearch: (search: Record<string, unknown>): { doc: ChartDocument } => ({
    doc: search.doc === "results" ? "results" : "mar",
  }),
  component: PrintPage,
});

/** Everything the document shows. A failed read throws: a printed record must never be silently incomplete. */
async function loadDocument(mrn: string, doc: ChartDocument) {
  const read = async <T,>(q: PromiseLike<{ data: T; error: { message: string } | null }>) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };
  const [p, charted, meds, labs, imaging] = await Promise.all([
    read(
      supabase
        .from("patients")
        .select(
          "mrn, first_name, last_name, name, dob, age, gender, room, facility_name, admission_time, discharge_time, allergies, environmental_allergies",
        )
        .eq("mrn", mrn)
        .maybeSingle(),
    ),
    loadChartedAllergies(mrn),
    doc === "mar"
      ? read(
          supabase
            .from("medication_orders")
            // "*": stopped_at exists only once its migration is applied.
            .select("*")
            .or(`patient_mrn.eq.${mrn},mrn.eq.${mrn}`)
            .order("created_at"),
        )
      : null,
    doc === "results"
      ? read(
          supabase
            .from("lab_orders")
            .select(
              "id, test_type, loinc_code, loinc_display, status, result_value, requested_by, resulted_at, created_at",
            )
            .eq("patient_mrn", mrn)
            .order("created_at"),
        )
      : null,
    doc === "results"
      ? read(
          supabase
            .from("radiology_orders")
            .select(
              "id, exam_type, modality, status, impression, report_text, resulted_at, ordered_at",
            )
            .eq("patient_mrn", mrn)
            .order("ordered_at"),
        )
      : null,
  ]);
  if (!p) return null;
  const name = `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.name || "Unknown";
  return {
    patient: { ...p, name, charted_allergies: charted },
    meds,
    labs,
    imaging,
    readAt: new Date().toISOString(),
  };
}

function PrintPage() {
  const { mrn } = Route.useParams();
  const { doc } = Route.useSearch();
  const router = useRouter();
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ["print", mrn, doc],
    queryFn: () => loadDocument(mrn, doc),
    retry: 1,
    staleTime: 0,
  });
  return (
    <main className="min-h-screen bg-background px-3 py-4 print:bg-white print:p-0">
      <div className="mx-auto max-w-[210mm]">
        <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
          <Button size="sm" variant="ghost" onClick={() => router.history.back()}>
            <ArrowLeft aria-hidden /> Back
          </Button>
          <nav
            aria-label="Document"
            className="order-last flex w-full gap-1 sm:order-none sm:w-auto"
          >
            {(Object.keys(CHART_DOCUMENTS) as ChartDocument[]).map((d) => (
              <Link
                key={d}
                to="/print/$mrn"
                params={{ mrn }}
                search={{ doc: d }}
                replace
                aria-current={d === doc ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-10 items-center rounded-md sm:min-h-8 px-3 text-xs font-medium",
                  d === doc ? "bg-navy text-white" : "text-ink-2 hover:bg-accent",
                )}
              >
                {CHART_DOCUMENTS[d]}
              </Link>
            ))}
          </nav>
          <Button size="sm" className="ml-auto" disabled={!data} onClick={() => window.print()}>
            <Printer aria-hidden /> Print
          </Button>
        </div>
        <div className="rounded-lg border border-line bg-surface p-5 sm:p-8 print:rounded-none print:border-0 print:p-0">
          {isPending ? (
            <CardSkeleton lines={8} className="border-0 p-0" />
          ) : error ? (
            <InlineError
              message={`${readFailed("This patient's record", error)} There is nothing to print.`}
              onRetry={() => void refetch()}
            />
          ) : !data ? (
            <p>No patient has the record number {mrn}.</p>
          ) : (
            <PrintDocument title={CHART_DOCUMENTS[doc]} patient={data.patient}>
              {doc === "mar" ? (
                <MarPrint orders={data.meds ?? []} />
              ) : (
                <ResultsPrint
                  labs={data.labs ?? []}
                  imaging={data.imaging ?? []}
                  patient={data.patient}
                />
              )}
              <p className="mt-4 text-xs text-ink-3">
                Read from the chart {formatDateTime(data.readAt)}. Later changes are not included.
              </p>
            </PrintDocument>
          )}
        </div>
      </div>
    </main>
  );
}
