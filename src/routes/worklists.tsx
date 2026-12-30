import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { WorkQueue } from "@/components/common/WorkQueue";
import { CriticalResultsWorklist } from "@/components/worklists/CriticalResultsWorklist";
import {
  MedicationWorklist,
  PharmacyWorklist,
  pharmacyRows,
} from "@/components/worklists/MedicationWorklist";
import { LiveSection } from "@/components/worklists/parts";
import { ShiftHandoff } from "@/components/worklists/ShiftHandoff";
import { ShiftView } from "@/components/worklists/ShiftView";
import { TaskWorklist } from "@/components/worklists/TaskWorklist";
import { useLiveRead, useNow, useOpenCriticals } from "@/hooks/useWorklists";
import { DISABLED_MESSAGE, useRolePermissions } from "@/hooks/useRolePermissions";
import { staffForFacility, useFacility } from "@/lib/facility-context";
import { titleHead } from "@/lib/page-title";
import { awaitingCollection, loadUnitData, type UnitData } from "@/lib/worklist-data";
import { buildDoses, buildTasks, criticalCounts } from "@/lib/worklists";

const TABS = {
  critical: "Critical results",
  medication: "Medication due",
  shift: "Shift",
  tasks: "Tasks",
  pharmacy: "Pharmacy",
  handoff: "Shift handoff",
} as const;
type Tab = keyof typeof TABS;

const ROLES = { RN: "Nurse", MD: "Physician", PharmD: "Pharmacist" } as const;
type Role = keyof typeof ROLES;

const NO_UNIT = "No unit assigned";

export const Route = createFileRoute("/worklists")({
  head: titleHead("Worklists"),
  validateSearch: (s: Record<string, unknown>): { tab?: Tab; unit?: string } => ({
    tab: typeof s.tab === "string" && s.tab in TABS ? (s.tab as Tab) : undefined,
    unit: typeof s.unit === "string" && s.unit ? s.unit : undefined,
  }),
  component: WorklistsPage,
});

/** The patients, doses and tasks of one unit, from one read of the facility. */
function unitWork(all: UnitData, unit: string | undefined, now: number) {
  const patients = all.patients
    .filter((p) => !unit || (p.assigned_department ?? NO_UNIT) === unit)
    .sort((a, b) => (a.room ?? "").localeCompare(b.room ?? "", undefined, { numeric: true }));
  const byMrn = new Map(patients.map((p) => [p.mrn, p]));
  return {
    all,
    patients,
    byMrn,
    doses: buildDoses(all.orders, all.alerts, all.given, now).filter((d) => byMrn.has(d.mrn)),
    tasks: buildTasks({
      patients,
      rules: new Map([...all.extras].map(([mrn, x]) => [mrn, x.tasks])),
      events: all.events,
      specimens: awaitingCollection(all.labs).filter((l) => byMrn.has(l.patient_mrn)),
      rapidResponses: all.rapid.filter((r) => byMrn.has(r.mrn)),
      now,
    }),
  };
}

const selectCls = "h-7 max-w-60 rounded-md border border-input bg-surface px-2 text-xs text-ink";

function WorklistsPage() {
  const { facility, activeRole } = useFacility();
  const { tab = "critical", unit } = Route.useSearch();
  const navigate = Route.useNavigate();
  const now = useNow();
  const [chosenRole, setChosenRole] = useState<Role | null>(null);
  const role: Role = chosenRole ?? (activeRole in ROLES ? (activeRole as Role) : "RN");
  const actor = { name: staffForFacility(facility, role).name, role };
  const { can } = useRolePermissions("RN");

  const criticals = useOpenCriticals(facility);
  const data = useLiveRead(`unit:${facility}`, () => loadUnitData(facility), [
    "medication_orders",
    "clinical_safety_alerts",
    "clinical_task_events",
    "lab_orders",
    "patients",
  ]);
  const work = useMemo(
    () => (data.data ? unitWork(data.data, unit, now) : null),
    [data.data, unit, now],
  );
  const units = useMemo(
    () =>
      [...new Set((data.data?.patients ?? []).map((p) => p.assigned_department ?? NO_UNIT))].sort(),
    [data.data],
  );
  // A count that could not be refreshed is not known.
  const known = work && !data.error ? work : null;
  const count: Partial<Record<Tab, number | null>> = {
    critical: criticals.data && !criticals.error ? criticalCounts(criticals.data, now).open : null,
    medication: known && known.doses.filter((d) => d.group === "due").length,
    tasks: known && known.tasks.filter((t) => !t.done).length,
    pharmacy: known && pharmacyRows(known.doses).length,
  };
  const late = known && {
    medication: known.doses.filter((d) => d.group === "due" && d.dueAt !== null && now > d.dueAt)
      .length,
    tasks: known.tasks.filter((t) => !t.done && t.dueAt !== null && now > t.dueAt).length,
  };
  const lateHere = tab === "medication" || tab === "tasks" ? late?.[tab] : 0;

  const view = () => {
    if (tab === "critical")
      return (
        <CriticalResultsWorklist facility={facility} open={criticals} actor={actor} now={now} />
      );
    return (
      <LiveSection read={{ ...data, data: work }}>
        {({ all, patients, byMrn, doses, tasks }) =>
          tab === "medication" ? (
            <MedicationWorklist
              doses={doses}
              patients={byMrn}
              charted={all.charted}
              actor={actor}
              canGive={
                role !== "RN"
                  ? "Only a nurse records doses. Change “Recorded as” to a nurse."
                  : can("btn_administer_med")
                    ? null
                    : DISABLED_MESSAGE
              }
              now={now}
              onChanged={() => void data.refresh()}
            />
          ) : tab === "shift" ? (
            <ShiftView patients={patients} unit={all} doses={doses} tasks={tasks} now={now} />
          ) : tab === "tasks" ? (
            <TaskWorklist
              tasks={tasks}
              patients={byMrn}
              actor={actor}
              facility={facility}
              now={now}
              onChanged={data.refresh}
            />
          ) : tab === "pharmacy" ? (
            <PharmacyWorklist doses={doses} patients={byMrn} now={now} />
          ) : (
            // Without the critical results a handoff would claim there are none.
            <LiveSection read={criticals}>
              {(open) => (
                <ShiftHandoff
                  patients={patients}
                  unit={all}
                  criticals={open}
                  doses={doses}
                  tasks={tasks}
                  now={now}
                  unitLabel={`${unit ?? "All units"}, ${facility}`}
                  preparedBy={actor.name}
                />
              )}
            </LiveSection>
          )
        }
      </LiveSection>
    );
  };

  return (
    <main className="min-h-screen bg-background">
      <div className="print:hidden">
        <BoardHeader title="Clinical worklists" subtitle={facility} />
      </div>
      <WorkQueue
        label="Worklists"
        tabs={(Object.keys(TABS) as Tab[]).map((id) => ({
          id,
          label: TABS[id],
          count: count[id],
        }))}
        tab={tab}
        onTab={(id) => void navigate({ search: (s) => ({ ...s, tab: id as Tab }) })}
        detailLabel=""
        note={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-0.5 text-ink-2">
            {!!lateHere && <span className="font-semibold text-critical">{lateHere} overdue</span>}
            {tab !== "critical" && (
              <label className="flex items-center gap-1.5">
                Unit
                <select
                  value={unit ?? ""}
                  onChange={(e) =>
                    void navigate({ search: (s) => ({ ...s, unit: e.target.value || undefined }) })
                  }
                  className={selectCls}
                >
                  <option value="">All units</option>
                  {/* A unit from the link stays listed even when its last patient has left. */}
                  {[...new Set([...units, ...(unit ? [unit] : [])])].map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-1.5">
              Recorded as
              <select
                value={role}
                onChange={(e) => setChosenRole(e.target.value as Role)}
                className={selectCls}
              >
                {(Object.keys(ROLES) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {staffForFacility(facility, r).name} ({ROLES[r]})
                  </option>
                ))}
              </select>
            </label>
          </div>
        }
      >
        {view()}
      </WorkQueue>
    </main>
  );
}
