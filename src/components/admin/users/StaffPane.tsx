import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect } from "@/components/admin/admin-ui";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { FACILITIES } from "@/lib/facility-context";
import { facilityOptionLabel } from "@/lib/facility-specialties";

export interface StaffMember {
  id: string;
  name: string;
  role: string;
  facility: string | null;
  status: "Active" | "Suspended";
  hourlyRate: number | null;
  assignedPatients: number | null;
  maxCapacity: number | null;
  createdAt: string;
}

const ROLES = [
  "Registered Nurse",
  "Attending Physician",
  "Clinical Pharmacist",
  "Clinical Lab Tech",
  "System Administrator",
  "Corporate Finance & Accounts",
  "Radiologist",
  "Admissions / Reception",
];

/** The person's present value is always offered, so saving never changes a field nobody touched. */
const withCurrent = (options: readonly string[], current: string | null) =>
  !current || options.includes(current) ? options : [current, ...options];

/** One member of staff: role, facility and whether the account works. Nothing is written before Save. */
export function StaffPane({
  staff,
  rows,
  onSaved,
}: {
  staff: StaffMember;
  /** What is known about them and cannot be changed here. */
  rows: [label: string, value: string][];
  onSaved: (next: StaffMember) => void;
}) {
  const [draft, setDraft] = useState(staff);
  const [saving, setSaving] = useState(false);
  const changed =
    draft.role !== staff.role || draft.facility !== staff.facility || draft.status !== staff.status;

  const save = async () => {
    setSaving(true);
    const { error } = await supabase
      .from("hospital_staff")
      .update({ role: draft.role, facility_name: draft.facility, status: draft.status })
      .eq("id", draft.id);
    setSaving(false);
    if (error) {
      toast.error("Could not update staff access", { description: error.message });
      return;
    }
    onSaved(draft);
    toast.success(`Access saved for ${draft.name}`);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{staff.name}</h2>
        <p className="text-xs text-ink-2">
          {staff.role}, {staff.facility ?? "facility not recorded"}
        </p>
      </div>
      <DetailSection title="Access">
        <div className="space-y-2.5 py-1">
          <Field label="Role">
            {(id) => (
              <NativeSelect
                id={id}
                className="h-8 w-full text-sm"
                value={draft.role}
                onChange={(e) => setDraft({ ...draft, role: e.target.value })}
              >
                {withCurrent(ROLES, staff.role).map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Facility">
            {(id) => (
              <NativeSelect
                id={id}
                className="h-8 w-full text-sm"
                value={draft.facility ?? ""}
                onChange={(e) => setDraft({ ...draft, facility: e.target.value || null })}
              >
                {!staff.facility && <option value="">Not recorded</option>}
                {withCurrent(FACILITIES, staff.facility).map((f) => (
                  <option key={f} value={f}>
                    {facilityOptionLabel(f)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Account active">
            {(id) => (
              <Switch
                id={id}
                checked={draft.status === "Active"}
                onCheckedChange={(on) =>
                  setDraft({ ...draft, status: on ? "Active" : "Suspended" })
                }
              />
            )}
          </Field>
        </div>
      </DetailSection>
      <DetailSection title="Employment">
        <dl className="grid grid-cols-[6rem_1fr] gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-3">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </DetailSection>
      <div className="flex gap-2 px-3 py-2">
        <Button type="submit" disabled={!changed || saving}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!changed || saving}
          onClick={() => setDraft(staff)}
        >
          Undo
        </Button>
      </div>
    </form>
  );
}
