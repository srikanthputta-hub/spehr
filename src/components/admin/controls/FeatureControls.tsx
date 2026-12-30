import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AdminPasscodeGate } from "@/components/admin/AdminGate";
import { FacilitySelect } from "@/components/admin/admin-ui";
import { BoardHeader } from "@/components/BoardShell";
import { EmptyState } from "@/components/common/EmptyState";
import { WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Switch } from "@/components/ui/switch";
import { useIsItAdmin } from "@/hooks/useAdminUnlock";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { useActiveStaff } from "@/lib/facility-context";
import { AssignPermissionDialog } from "./AssignPermissionDialog";
import { NetworkSettings } from "./NetworkSettings";
import { ROLE_LABELS, permissionRows, type Permission, type PermissionRow } from "./role-features";

/**
 * The switches of the whole network, and what each role may do at one facility. Behind the IT admin passcode: nothing
 * is read or shown until this browser tab is unlocked.
 */
export function FeatureControls({
  unlocked,
  onUnlock,
}: {
  unlocked: boolean;
  onUnlock: () => void;
}) {
  const isAdmin = useIsItAdmin();
  if (unlocked || isAdmin) return <Controls />;
  return (
    <>
      <BoardHeader title="Command Center" subtitle="Feature controls" />
      <AdminPasscodeGate
        description="These controls act on the whole network: automation, vitals simulation, discharging every patient, and what each role may do. Enter the IT admin passcode to continue."
        onUnlock={onUnlock}
      />
    </>
  );
}

const roleLabel = (role: string) => ROLE_LABELS[role] ?? role;

function Controls() {
  // The person the changes are recorded under: whoever is the active Admin on this device. There is no sign-in.
  const admin = useActiveStaff("Admin");
  const [facility, setFacility] = useState("Memorial Hospital");
  // Null until they have been read for this facility.
  const [perms, setPerms] = useState<Permission[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [role, setRole] = useState("all");
  const [assigning, setAssigning] = useState(false);

  const current = useRef(facility);
  current.current = facility;

  const load = useCallback(async () => {
    const { data, error } = await fetchWithTimeout<{
      data: Permission[] | null;
      error: { message: string } | null;
    }>(
      async () =>
        await supabase
          .from("role_permissions")
          .select("id, target_role, feature_key, feature_name, is_active")
          .eq("facility_name", facility)
          .order("target_role")
          .order("feature_key"),
      { data: null, error: DATABASE_TIMEOUT },
    );
    if (current.current !== facility) return;
    setError(error ? `Could not load the permissions: ${error.message}` : null);
    if (!error) setPerms(data ?? []);
  }, [facility]);

  useEffect(() => {
    setPerms(null);
    setError(null);
    void load();
  }, [load]);

  const change = useCallback(
    async (row: PermissionRow, next: boolean) => {
      setSaving(row.id);
      if (row.saved) {
        const set = (active: boolean) =>
          setPerms(
            (rows) => rows?.map((r) => (r.id === row.id ? { ...r, is_active: active } : r)) ?? null,
          );
        set(next);
        const { error } = await supabase
          .from("role_permissions")
          .update({ is_active: next, author_id: admin.name })
          .eq("feature_key", row.key)
          .eq("target_role", row.role)
          .eq("facility_name", facility);
        setSaving(null);
        if (error) {
          set(!next);
          toast.error("Could not change the permission", { description: error.message });
          return;
        }
      } else {
        const { error } = await supabase.from("role_permissions").insert({
          target_role: row.role,
          feature_key: row.key,
          feature_name: row.name,
          facility_name: facility,
          is_active: next,
          author_id: admin.name,
          created_by_type: "human",
        });
        setSaving(null);
        if (error) {
          toast.error("Could not save permission", { description: error.message });
          return;
        }
        void load();
      }
      toast.success(`${row.name} is ${next ? "on" : "off"} for ${roleLabel(row.role)}`, {
        description: facility,
      });
    },
    [admin.name, facility, load],
  );

  // Without the saved rows a default could contradict one of them, so nothing is listed until they are read.
  const rows = useMemo(() => (perms ? permissionRows(perms) : []), [perms]);
  const shown = role === "all" ? rows : rows.filter((r) => r.role === role);
  const roles = [...new Set([...Object.keys(ROLE_LABELS), ...rows.map((r) => r.role)])];

  const columns = useMemo(
    (): DataTableColumn<PermissionRow>[] => [
      {
        id: "feature",
        header: "Feature",
        value: (r) => r.name,
        hideable: false,
        className: "font-semibold text-ink",
      },
      {
        id: "role",
        header: "Role",
        value: (r) => roleLabel(r.role),
        className: "whitespace-nowrap",
      },
      { id: "key", header: "Key", value: (r) => r.key },
      {
        id: "state",
        header: "State",
        value: (r) => `${r.active ? "On" : "Off"}${r.saved ? "" : ", default"}`,
        className: "whitespace-nowrap",
      },
      {
        id: "change",
        header: "Allowed",
        align: "right",
        cell: (r) => (
          <Switch
            className="align-middle"
            aria-label={`${r.name} for ${roleLabel(r.role)}`}
            checked={r.active}
            disabled={saving === r.id}
            onCheckedChange={(v) => void change(r, v)}
          />
        ),
      },
    ],
    [change, saving],
  );

  return (
    <>
      <BoardHeader title="Command Center" subtitle="Feature controls" />
      <NetworkSettings adminName={admin.name} />
      <h2 className="border-b border-line bg-surface-2 px-3 py-1 text-xs font-semibold text-ink-2">
        What each role may do
      </h2>
      <WorkQueue
        label="Roles"
        tabs={[
          { id: "all", label: "All roles", count: !perms ? null : rows.length },
          ...roles.map((r) => ({
            id: r,
            label: roleLabel(r),
            count: !perms ? null : rows.filter((p) => p.role === r).length,
          })),
        ]}
        tab={role}
        onTab={setRole}
        detailLabel="Permission"
      >
        <DataTable
          id="role-permissions"
          label="Role permissions"
          columns={columns}
          rows={shown}
          rowKey={(r) => r.id}
          loading={!perms}
          error={error}
          onRetry={() => void load()}
          filter="Find feature or key"
          csvName="role-permissions"
          scrollClassName="max-h-none"
          toolbar={
            <>
              <FacilitySelect value={facility} onChange={setFacility} />
              <Button
                size="sm"
                variant="outline"
                disabled={!perms}
                onClick={() => setAssigning(true)}
              >
                Assign permission
              </Button>
            </>
          }
          empty={
            <EmptyState className="border-0" description="This role has no permissions here." />
          }
        />
      </WorkQueue>
      {assigning && perms && (
        <AssignPermissionDialog
          facility={facility}
          perms={perms}
          adminName={admin.name}
          onClose={() => setAssigning(false)}
          onAssigned={() => {
            setAssigning(false);
            void load();
          }}
        />
      )}
    </>
  );
}
