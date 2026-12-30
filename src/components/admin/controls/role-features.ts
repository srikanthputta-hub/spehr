/**
 * Clinical roles by the `target_role` the database keeps and each board asks `useRolePermissions` for. Three old rows
 * with the role "Lab" and no facility are never read by any board, so that role is not listed here.
 */
export const ROLE_LABELS: Record<string, string> = {
  RN: "Registered nurse",
  MD: "Physician",
  PharmD: "Pharmacist",
  Finance: "Finance",
  Admin: "Site manager",
  CLT: "Laboratory technician",
  RT: "Respiratory therapist",
};

export interface Feature {
  key: string;
  name: string;
}

/** What each role may do before anybody decides otherwise. A row in the database wins over a default. */
export const DEFAULT_ROLE_FEATURES: Record<string, Feature[]> = {
  RN: [
    { key: "vitals_entry", name: "Vitals entry" },
    { key: "medication_admin_confirm", name: "Medication administration confirmation" },
    { key: "lab_result_view", name: "Lab result viewing" },
  ],
  MD: [
    { key: "cpoe_ordering", name: "CPOE ordering" },
    { key: "cds_hooks", name: "CDS Hooks alerts" },
    { key: "semantic_autocomplete", name: "Semantic autocomplete" },
  ],
  PharmD: [
    { key: "med_order_approval", name: "Medication order approval" },
    { key: "drug_safety_override", name: "Drug safety override" },
  ],
  CLT: [
    { key: "lab_result_entry", name: "Lab result entry" },
    { key: "specimen_collection", name: "Specimen collection check-in" },
  ],
  RT: [
    { key: "vent_management", name: "Ventilator management" },
    { key: "respiratory_treatment_log", name: "Respiratory treatment log" },
  ],
  Finance: [
    { key: "billing_view", name: "Billing & charges view" },
    { key: "invoice_export", name: "Invoice export" },
  ],
  Admin: [
    { key: "bed_management", name: "Bed management board" },
    { key: "discharge_authorization", name: "Discharge authorization" },
    { key: "dictionary.steward_approve", name: "Steward — approve/publish value sets" },
  ],
};

/** A saved permission: one feature for one role at the facility being configured. */
export interface Permission {
  id: string;
  target_role: string;
  feature_key: string;
  feature_name: string;
  is_active: boolean | null;
}

/** One line of the permissions table: a saved permission, or a default nobody has saved yet. */
export interface PermissionRow {
  id: string;
  role: string;
  key: string;
  name: string;
  active: boolean;
  saved: Permission | null;
}

/** Saved permissions first, then the defaults that no saved row replaces. */
export function permissionRows(saved: Permission[]): PermissionRow[] {
  const known = new Set(saved.map((p) => `${p.target_role}:${p.feature_key}`));
  return [
    ...saved.map((p) => ({
      id: p.id,
      role: p.target_role,
      key: p.feature_key,
      name: p.feature_name,
      active: !!p.is_active,
      saved: p,
    })),
    ...Object.entries(DEFAULT_ROLE_FEATURES).flatMap(([role, features]) =>
      features
        .filter((f) => !known.has(`${role}:${f.key}`))
        .map((f) => ({ id: `${role}:${f.key}`, role, ...f, active: true, saved: null })),
    ),
  ];
}
