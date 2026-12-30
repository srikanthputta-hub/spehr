/** The departments of a facility as the site manager reads them: who is there, who leaves, and the nurses it takes. */

/** Patients one nurse looks after; the staffing table uses the same limit. */
export const PATIENTS_PER_NURSE = 5;

export interface HousePatient {
  mrn: string | null;
  assigned_department: string | null;
  target_discharge_at: string | null;
}

export interface DepartmentRow {
  department: string;
  patients: number;
  /** Null when it is not known who needs isolation. */
  isolation: number | null;
  /** Planned to leave before the end of the UTC day, those already late included. */
  leaving: number;
  /** Transfers to another facility that wait for approval. Null when they could not be read. */
  transfers: number | null;
  nurses: number;
}

export const NO_DEPARTMENT = "Not assigned";

/** One row per department with an admitted patient, the fullest first, patients without a department last. */
export function departmentRows(
  admitted: readonly HousePatient[],
  precautions: Record<string, string> | null,
  transferMrns: ReadonlySet<string> | null,
  now: Date,
): DepartmentRow[] {
  const endOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const groups = new Map<string, HousePatient[]>();
  for (const p of admitted) {
    const name = p.assigned_department?.trim() || NO_DEPARTMENT;
    groups.set(name, [...(groups.get(name) ?? []), p]);
  }
  return [...groups]
    .map(([department, list]) => ({
      department,
      patients: list.length,
      isolation: precautions && list.filter((p) => p.mrn && precautions[p.mrn]).length,
      leaving: list.filter((p) => Date.parse(p.target_discharge_at ?? "") < endOfDay).length,
      transfers: transferMrns && list.filter((p) => p.mrn && transferMrns.has(p.mrn)).length,
      nurses: Math.ceil(list.length / PATIENTS_PER_NURSE),
    }))
    .sort(
      (a, b) =>
        Number(a.department === NO_DEPARTMENT) - Number(b.department === NO_DEPARTMENT) ||
        b.patients - a.patients ||
        a.department.localeCompare(b.department),
    );
}

const sum = (rows: readonly DepartmentRow[], of: (r: DepartmentRow) => number | null) =>
  rows.reduce<number | null>((t, r) => {
    const n = of(r);
    return t === null || n === null ? null : t + n;
  }, 0);

/** The whole house. Nurses are added up by department: nobody covers half of one and half of another. */
export const houseTotal = (rows: readonly DepartmentRow[]): DepartmentRow => ({
  department: "All departments",
  patients: sum(rows, (r) => r.patients) ?? 0,
  isolation: sum(rows, (r) => r.isolation),
  leaving: sum(rows, (r) => r.leaving) ?? 0,
  transfers: sum(rows, (r) => r.transfers),
  nurses: sum(rows, (r) => r.nurses) ?? 0,
});
