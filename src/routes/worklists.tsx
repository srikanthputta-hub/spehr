import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { CriticalResultsWorklist } from "@/components/worklists/CriticalResultsWorklist";
import { MedicationWorklist, PharmacyWorklist } from "@/components/worklists/MedicationWorklist";
import { LiveSection } from "@/components/worklists/parts";
import { ShiftHandoff } from "@/components/worklists/ShiftHandoff";
import { TaskWorklist } from "@/components/worklists/TaskWorklist";
import { useCurrentTabInView } from "@/hooks/useCurrentTabInView";
import { useLiveRead, useNow, useOpenCriticals } from "@/hooks/useWorklists";
import { DISABLED_MESSAGE, useRolePermissions } from "@/hooks/useRolePermissions";
import { staffForFacility, useFacility } from "@/lib/facility-context";
import { titleHead } from "@/lib/page-title";
import { awaitingCollection, loadUnitData, type UnitData } from "@/lib/worklist-data";
import { buildDoses, buildTasks, criticalCounts } from "@/lib/worklists";
import { cn } from "@/lib/utils";

const TABS = {
  critical: "Critical results",
  medication: "Medication due",
  pharmacy: "Pharmacy",
  tasks: "Tasks",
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

function WorklistsPage() {
  const { facility, activeRole } = useFacility();
  const { tab = "critical", unit } = Route.useSearch();
  const navigate = Route.useNavigate();
  const now = useNow();
  const tabRow = useCurrentTabInView<HTMLElement>(tab);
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

  const units = useMemo(
    () =>
      [...new Set((data.data?.patients ?? []).map((p) => p.assigned_department ?? NO_UNIT))].sort(),
    [data.data],
  );
  const counts = criticals.data && !criticals.error ? criticalCounts(criticals.data, now) : null;

  return (
    <main className="min-h-screen bg-background">
      <div className="border-b border-border print:hidden">
        <BoardHeader
          title="Clinical worklists"
          badge="Worklists"
          subtitle={`Work that is due at ${facility}`}
        />
        <div className="mx-auto flex max-w-[1448px] flex-wrap items-end gap-x-4 gap-y-2 px-4 pt-3 md:px-6">
          <nav
            ref={tabRow}
            aria-label="Worklists"
            className="flex max-w-full gap-1 overflow-x-auto border-border [scrollbar-width:none] max-md:w-full max-md:border-b md:-mb-px"
          >
            {(Object.keys(TABS) as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-current={t === tab ? "page" : undefined}
                onClick={() => void navigate({ search: (s) => ({ ...s, tab: t }) })}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:-outline-offset-2!",
                  t === tab
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {TABS[t]}
                {t === "critical" && !!counts?.open && (
                  <span className="rounded-full bg-critical px-1.5 text-xs font-bold tabular-nums text-white">
                    {counts.open}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <div className="flex w-full items-center gap-3 text-xs text-muted-foreground pb-2 md:ml-auto md:w-auto">
            {tab !== "critical" && (
              <label className="flex min-w-0 items-center gap-1.5 whitespace-nowrap max-md:flex-[2]">
                Unit
                <select
                  value={unit ?? ""}
                  onChange={(e) =>
                    void navigate({ search: (s) => ({ ...s, unit: e.target.value || undefined }) })
                  }
                  className="h-8 min-w-0 rounded-md max-md:flex-1 border border-input bg-background px-2 text-foreground"
                >
                  <option value="">All units</option>
                  {/* A unit from the link stays listed even when its last patient has left. */}
                  {[...new Set([...units, ...(unit ? [unit] : [])])].map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex min-w-0 items-center gap-1.5 whitespace-nowrap max-md:flex-[3]">
              Acting as
              <select
                value={role}
                onChange={(e) => setChosenRole(e.target.value as Role)}
                className="h-8 min-w-0 rounded-md max-md:flex-1 border border-input bg-background px-2 text-foreground"
              >
                {(Object.keys(ROLES) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {staffForFacility(facility, r).name} ({ROLES[r]})
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[1448px] px-4 py-4 md:px-6">
        {tab === "critical" ? (
          <CriticalResultsWorklist facility={facility} actor={actor} now={now} />
        ) : (
          <LiveSection read={data}>
            {(all) => (
              <UnitView
                tab={tab}
                all={all}
                unit={unit}
                facility={facility}
                actor={actor}
                now={now}
                criticals={criticals}
                canGive={
                  role !== "RN"
                    ? "Only a nurse records doses. Change “Acting as” to a nurse."
                    : can("btn_administer_med")
                      ? null
                      : DISABLED_MESSAGE
                }
                onChanged={data.refresh}
              />
            )}
          </LiveSection>
        )}
      </div>
    </main>
  );
}

function UnitView({
  tab,
  all,
  unit,
  facility,
  actor,
  now,
  criticals,
  canGive,
  onChanged,
}: {
  tab: Exclude<Tab, "critical">;
  all: UnitData;
  unit: string | undefined;
  facility: string;
  actor: { name: string; role: Role };
  now: number;
  criticals: ReturnType<typeof useOpenCriticals>;
  canGive: string | null;
  onChanged: () => Promise<void>;
}) {
  const patients = useMemo(
    () => all.patients.filter((p) => !unit || (p.assigned_department ?? NO_UNIT) === unit),
    [all, unit],
  );
  const byMrn = useMemo(() => new Map(patients.map((p) => [p.mrn, p])), [patients]);
  const doses = useMemo(
    () => buildDoses(all.orders, all.alerts, all.given, now).filter((d) => byMrn.has(d.mrn)),
    [all, byMrn, now],
  );
  const tasks = useMemo(
    () =>
      buildTasks({
        patients,
        rules: new Map([...all.extras].map(([mrn, x]) => [mrn, x.tasks])),
        events: all.events,
        specimens: awaitingCollection(all.labs).filter((l) => byMrn.has(l.patient_mrn)),
        rapidResponses: all.rapid.filter((r) => byMrn.has(r.mrn)),
        now,
      }),
    [all, patients, byMrn, now],
  );

  switch (tab) {
    case "medication":
      return (
        <MedicationWorklist
          doses={doses}
          patients={byMrn}
          charted={all.charted}
          actor={actor}
          canGive={canGive}
          now={now}
          onChanged={() => void onChanged()}
        />
      );
    case "pharmacy":
      return <PharmacyWorklist doses={doses} patients={byMrn} now={now} />;
    case "tasks":
      return (
        <TaskWorklist
          tasks={tasks}
          patients={byMrn}
          actor={actor}
          facility={facility}
          now={now}
          onChanged={onChanged}
        />
      );
    case "handoff":
      // Without the critical results a handoff would claim there are none.
      return (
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
      );
  }
}
