import { useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect } from "@/components/admin/admin-ui";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_ROLE_FEATURES, ROLE_LABELS, type Feature, type Permission } from "./role-features";

/** A feature that is not in the list yet. Keys are open-ended: each board names the ones it asks for. */
const CUSTOM = "__custom__";

function knownFeatures(perms: Permission[]): Feature[] {
  const byKey = new Map(perms.map((p) => [p.feature_key, p.feature_name]));
  for (const f of Object.values(DEFAULT_ROLE_FEATURES).flat())
    if (!byKey.has(f.key)) byKey.set(f.key, f.name);
  return [...byKey]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Gives one feature to one role at one facility, as a new saved permission. */
export function AssignPermissionDialog({
  facility,
  perms,
  adminName,
  onClose,
  onAssigned,
}: {
  facility: string;
  perms: Permission[];
  adminName: string;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const [role, setRole] = useState(Object.keys(ROLE_LABELS)[0]);
  const [choice, setChoice] = useState(CUSTOM);
  const [customKey, setCustomKey] = useState("");
  const [customName, setCustomName] = useState("");
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const features = knownFeatures(perms);
  const custom = choice === CUSTOM;
  const key = custom ? customKey.trim() : choice;
  const name = custom
    ? customName.trim()
    : (features.find((f) => f.key === choice)?.name ?? choice);

  const assign = async () => {
    if (!key || !name) {
      toast.error("Feature key and name are required");
      return;
    }
    if (perms.some((p) => p.target_role === role && p.feature_key === key)) {
      toast.error("That permission already exists", {
        description: `${ROLE_LABELS[role]} already has "${key}" at ${facility}. Change it in the list instead.`,
      });
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("role_permissions").insert({
      target_role: role,
      feature_key: key,
      feature_name: name,
      facility_name: facility,
      is_active: active,
      author_id: adminName,
      created_by_type: "human",
    });
    setSaving(false);
    if (error) {
      toast.error("Could not assign permission", { description: error.message });
      return;
    }
    toast.success(`${name} assigned to ${ROLE_LABELS[role]}`, {
      description: `${active ? "On" : "Off"} at ${facility}`,
    });
    onAssigned();
  };

  return (
    <ModalDialog
      title="Assign permission"
      description={`Gives a feature to a role at ${facility} only.`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void assign();
      }}
      bodyClassName="space-y-3"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Assigning…" : "Assign permission"}
          </Button>
        </>
      }
    >
      <Field label="Role">
        {(id) => (
          <NativeSelect
            id={id}
            className="h-8 w-full text-sm"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            {Object.entries(ROLE_LABELS).map(([r, label]) => (
              <option key={r} value={r}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      <Field label="Feature">
        {(id) => (
          <NativeSelect
            id={id}
            className="h-8 w-full text-sm"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value={CUSTOM}>Another feature (type its key)</option>
            {features.map((f) => (
              <option key={f.key} value={f.key}>
                {f.name} ({f.key})
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {custom && (
        <>
          <Field
            label="Feature key"
            hint="The key a screen asks for before it shows a button. It has no effect if no screen uses it."
          >
            {(id) => (
              <Input
                id={id}
                value={customKey}
                onChange={(e) => setCustomKey(e.target.value)}
                placeholder="btn_order_imaging"
              />
            )}
          </Field>
          <Field label="Name">
            {(id) => (
              <Input
                id={id}
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Order imaging study"
              />
            )}
          </Field>
        </>
      )}
      <Field label="Allowed from the start">
        {(id) => <Switch id={id} checked={active} onCheckedChange={setActive} />}
      </Field>
    </ModalDialog>
  );
}
