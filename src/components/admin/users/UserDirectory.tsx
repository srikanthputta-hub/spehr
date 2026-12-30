import { useCallback, useEffect, useState } from "react";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { WorkQueue } from "@/components/common/WorkQueue";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, formatMoney } from "@/lib/format";
import { StaffPane, type StaffMember } from "./StaffPane";

/**
 * No screen assigns patients to a member of staff yet, so both numbers are empty on every row. That is said as "Not
 * tracked", because a dash would read as a missing value for this one person.
 */
const patients = (s: StaffMember) =>
  s.maxCapacity ? `${s.assignedPatients ?? 0} of ${s.maxCapacity}` : "Not tracked";

const rate = (s: StaffMember) =>
  s.hourlyRate === null ? "Not recorded" : `${formatMoney(s.hourlyRate)} an hour`;

const COLUMNS: DataTableColumn<StaffMember>[] = [
  {
    id: "name",
    header: "Name",
    value: (s) => s.name,
    hideable: false,
    className: "whitespace-nowrap font-semibold text-ink",
  },
  { id: "role", header: "Role", value: (s) => s.role },
  { id: "facility", header: "Facility", value: (s) => s.facility ?? "Not recorded" },
  {
    id: "status",
    header: "Account",
    value: (s) => s.status,
    cell: (s) =>
      s.status === "Active" ? "Active" : <StatusBadge status="warning" label="Suspended" />,
  },
  { id: "patients", header: "Patients", value: patients },
  {
    id: "rate",
    header: "Pay rate",
    align: "right",
    value: (s) => s.hourlyRate,
    text: rate,
    cell: rate,
    className: "whitespace-nowrap",
  },
  {
    id: "joined",
    header: "Added",
    value: (s) => s.createdAt,
    text: (s) => formatDate(s.createdAt),
    cell: (s) => formatDate(s.createdAt),
    className: "whitespace-nowrap",
  },
];

type Tab = "all" | StaffMember["status"];

/** Everyone who works in the network. A row opens the person's role, facility and account beside the list. */
export function UserDirectory() {
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("hospital_staff")
      .select(
        "id, name, role, facility_name, status, hourly_rate, assigned_patients, max_capacity, created_at",
      )
      .order("name");
    setError(error ? `Could not load the staff directory: ${error.message}` : null);
    if (error) return;
    setStaff(
      data.map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        facility: r.facility_name,
        status: r.status === "Suspended" ? "Suspended" : "Active",
        hourlyRate: r.hourly_rate,
        assignedPatients: r.assigned_patients,
        maxCapacity: r.max_capacity,
        createdAt: r.created_at,
      })),
    );
  }, []);

  useEffect(() => void load(), [load]);

  const count = (status: StaffMember["status"]) =>
    staff && staff.filter((s) => s.status === status).length;
  const shown = (staff ?? []).filter((s) => tab === "all" || s.status === tab);
  const selected = staff?.find((s) => s.id === selectedId);

  return (
    <>
      <BoardHeader title="Users" subtitle="Staff of every facility" />
      <WorkQueue
        label="Accounts"
        tabs={[
          { id: "all", label: "All", count: staff && staff.length },
          { id: "Active", label: "Active", count: count("Active") },
          { id: "Suspended", label: "Suspended", count: count("Suspended") },
        ]}
        tab={tab}
        onTab={(id) => setTab(id as Tab)}
        detailLabel={selected ? `Access of ${selected.name}` : "Access"}
        onCloseDetail={() => setSelectedId(null)}
        detail={
          selected && (
            <StaffPane
              key={selected.id}
              staff={selected}
              rows={[
                ["Patients", patients(selected)],
                ["Pay rate", rate(selected)],
                ["Added", formatDate(selected.createdAt)],
              ]}
              onSaved={(next) =>
                setStaff((rows) => rows?.map((r) => (r.id === next.id ? next : r)) ?? null)
              }
            />
          )
        }
      >
        <DataTable
          id="users"
          label="Staff directory"
          columns={COLUMNS}
          rows={shown}
          rowKey={(s) => s.id}
          loading={!staff}
          error={error}
          onRetry={() => void load()}
          onRowActivate={(s) => setSelectedId(s.id)}
          selectedKey={selectedId}
          filter="Find name, role or facility"
          csvName="staff-directory"
          scrollClassName="max-h-none"
          empty={
            <EmptyState
              className="border-0"
              description={
                tab === "all" ? "No staff are recorded." : `No ${tab.toLowerCase()} accounts.`
              }
            />
          }
        />
      </WorkQueue>
    </>
  );
}
