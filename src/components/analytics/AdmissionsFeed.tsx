import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { EmptyState } from "@/components/common/EmptyState";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { formatCellTime, formatDateTime } from "@/lib/format";

const POLL_INTERVAL_MS = 30_000;
const FEED_ROWS = 150;

type Patient = {
  id: string;
  mrn: string | null;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  status: string | null;
  facility_name: string | null;
  chief_complaint: string | null;
  admission_time: string | null;
};

const fullName = (p: Patient) =>
  p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "Name not recorded";

const COLUMNS: DataTableColumn<Patient>[] = [
  {
    id: "admitted",
    header: "Admitted",
    value: (p) => p.admission_time,
    text: (p) => formatDateTime(p.admission_time),
    cell: (p) => formatCellTime(p.admission_time),
    className: "whitespace-nowrap",
  },
  {
    id: "mrn",
    header: "MRN",
    value: (p) => p.mrn ?? "Not recorded",
    cell: (p) =>
      p.mrn ? (
        <Link to="/patient/$mrn" params={{ mrn: p.mrn }} className="text-teal hover:underline">
          {p.mrn}
        </Link>
      ) : (
        "Not recorded"
      ),
    className: "whitespace-nowrap",
  },
  {
    id: "patient",
    header: "Patient",
    value: fullName,
    className: "font-semibold text-ink",
  },
  {
    id: "complaint",
    header: "Reason for admission",
    value: (p) => p.chief_complaint ?? "Not recorded",
    className: "min-w-56",
  },
  { id: "facility", header: "Facility", value: (p) => p.facility_name ?? "Not recorded" },
  { id: "status", header: "Status", value: (p) => p.status ?? "Not recorded" },
];

/** The newest admissions of the network, read again every 30 seconds. */
export function AdmissionsFeed() {
  const [patients, setPatients] = useState<Patient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readAt, setReadAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await fetchWithTimeout<{
      data: Patient[] | null;
      error: { message: string } | null;
    }>(
      async () => {
        const res = await supabase
          .from("patients")
          .select(
            "id, mrn, name, first_name, last_name, status, facility_name, chief_complaint, admission_time",
          )
          .order("admission_time", { ascending: false })
          .limit(FEED_ROWS);
        return { data: res.data, error: res.error };
      },
      { data: null, error: DATABASE_TIMEOUT },
    );
    setError(error ? `Could not read the admissions: ${error.message}` : null);
    if (!data) return;
    setPatients(data);
    setReadAt(new Date().toISOString());
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => clearInterval(t);
  }, [load]);
  useVisibilityRefetch(load);

  return (
    <section aria-labelledby="admissions-feed" className="border-t border-line-strong bg-surface">
      <div className="flex flex-wrap items-baseline gap-x-2 border-b border-line bg-surface-3 px-3 py-1">
        <h2 id="admissions-feed" className="text-sm font-semibold text-ink">
          Latest admissions
        </h2>
        <span className="text-xs text-ink-3">
          The newest {FEED_ROWS} of the network
          {readAt && `, read at ${formatCellTime(readAt)}`}
        </span>
      </div>
      <DataTable
        id="network-admissions"
        label="Latest admissions"
        columns={COLUMNS}
        rows={patients ?? []}
        rowKey={(p) => p.id}
        loading={!patients && !error}
        error={error}
        onRetry={() => void load()}
        filter="Find patient, MRN, reason or facility"
        csvName="network-admissions"
        empty={<EmptyState description="No admission is recorded." className="border-0" />}
        scrollClassName="max-h-[30rem]"
      />
    </section>
  );
}
