import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/EmptyState";
import { DetailSection } from "@/components/common/WorkQueue";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { valueSetsIn } from "./code-systems";

const LIMIT = 150;
const FIELDS =
  "id, created_at, mrn, alert_type, severity, drug_name, condition_name, reason, physician_name, physician_id, drug_rxnorm, condition_snomed, fired_at, decision, patient_name, facility_name, risk_score";

export type Decision = Pick<
  Tables<"cds_overrides">,
  | "id"
  | "created_at"
  | "mrn"
  | "alert_type"
  | "severity"
  | "drug_name"
  | "condition_name"
  | "reason"
  | "physician_name"
  | "physician_id"
  | "drug_rxnorm"
  | "condition_snomed"
  | "fired_at"
  | "decision"
  | "patient_name"
  | "facility_name"
  | "risk_score"
>;

const COLUMNS: DataTableColumn<Decision>[] = [
  {
    id: "time",
    header: "Time",
    value: (d) => d.created_at,
    text: (d) => formatDateTime(d.created_at),
    cell: (d) => formatCellTime(d.created_at),
    hideable: false,
    className: "whitespace-nowrap",
  },
  {
    id: "decision",
    header: "Decision",
    value: (d) => d.decision ?? "Not recorded",
    className: "whitespace-nowrap font-semibold text-ink",
  },
  {
    id: "drug",
    header: "Drug",
    value: (d) => [d.drug_name, d.condition_name].filter(Boolean).join(" with "),
    className: "min-w-36",
  },
  { id: "kind", header: "Alert", value: (d) => d.alert_type },
  {
    id: "patient",
    header: "Patient",
    value: (d) => d.patient_name ?? "Not recorded",
    className: "whitespace-nowrap",
  },
  { id: "mrn", header: "MRN", value: (d) => d.mrn, className: "whitespace-nowrap" },
  {
    id: "by",
    header: "By",
    value: (d) => d.physician_name ?? "Not recorded",
    className: "whitespace-nowrap",
  },
  {
    id: "reason",
    header: "Reason",
    value: (d) => d.reason,
    cell: (d) => (
      <span title={d.reason ?? undefined} className="block max-w-72 truncate">
        {d.reason ?? "Not recorded"}
      </span>
    ),
  },
];

/** Every alert that was overridden or rejected, by a person or by the simulation. */
export function SafetyDecisions({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (d: Decision) => void;
}) {
  const [rows, setRows] = useState<Decision[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("cds_overrides")
      .select(FIELDS)
      .order("created_at", { ascending: false })
      .limit(LIMIT);
    setError(error ? `Could not load the decisions: ${error.message}` : null);
    if (!error) setRows(data);
  }, []);

  useEffect(() => {
    void load();
    const channel = supabase
      .channel("cds_overrides_feed")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "cds_overrides" },
        () => void load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [load]);

  return (
    <DataTable
      id="safety-decisions"
      label="Decisions on safety alerts"
      columns={COLUMNS}
      rows={rows ?? []}
      rowKey={(d) => d.id}
      loading={!rows}
      error={error}
      onRetry={() => void load()}
      onRowActivate={onSelect}
      selectedKey={selectedId}
      filter="Find patient, drug or reason"
      csvName="safety-decisions"
      scrollClassName="max-h-none"
      toolbar={
        <span className="text-xs text-ink-2">
          {rows?.length === LIMIT ? `Latest ${LIMIT}, all facilities` : "All facilities"}
        </span>
      }
      empty={
        <EmptyState className="border-0" description="No alert has been overridden or rejected." />
      }
    />
  );
}

export function DecisionPane({ decision: d }: { decision: Decision }) {
  const sets = valueSetsIn(d.reason);
  const rows: [string, string | null][] = [
    ["Alert", d.alert_type],
    ["Severity", d.severity],
    ["Risk score", d.risk_score === null ? null : `${d.risk_score} of 100`],
    ["Drug", d.drug_name],
    ["RxNorm", d.drug_rxnorm],
    ["Condition", d.condition_name],
    ["SNOMED CT", d.condition_snomed],
    ["Facility", d.facility_name],
    ["Raised", d.fired_at && formatDateTime(d.fired_at)],
    ["Decided", formatDateTime(d.created_at)],
    ["By", d.physician_name],
  ];
  return (
    <div>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">
          {d.decision ?? "Decision not recorded"}: {d.drug_name ?? "drug not recorded"}
        </h2>
        <p className="text-xs text-ink-2">
          {d.patient_name ?? "Name not recorded"}, {d.mrn}
        </p>
      </div>
      <DetailSection title="Reason">
        <p className="whitespace-pre-wrap break-words">{d.reason || "Not recorded"}</p>
      </DetailSection>
      <DetailSection title="Value sets that matched">
        {sets.length > 0 ? sets.join(", ") : <span className="text-ink-3">Not recorded</span>}
      </DetailSection>
      <DetailSection title="Details">
        <dl className="grid grid-cols-[6rem_1fr] gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-3">{label}</dt>
              <dd className="break-words">{value ?? "Not recorded"}</dd>
            </div>
          ))}
        </dl>
      </DetailSection>
    </div>
  );
}
