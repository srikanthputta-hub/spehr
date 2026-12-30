import type { ReactNode } from "react";
import { useMemo } from "react";
import { ChartSearch } from "@/components/patient/ChartSearch";
import { VitalSign } from "@/components/patient/VitalSign";
import { useChart, useChartVitals, type Loaded } from "@/components/chart/chart-context";
import { marSections, medState, parseFrequency } from "@/components/chart/logic/mar";
import { buildAnalytes, isCriticalFlag } from "@/components/chart/logic/results";
import { FLOWSHEET_VITALS } from "@/components/chart/logic/trend";
import { criticalText, warningText } from "@/components/chart/styles";
import { SEARCH_PLACE } from "@/components/chart/tabs";
import { useAllergyStatus } from "@/hooks/useAllergyStatus";
import { codeStatus } from "@/lib/code-status";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatCellTime, formatDate, formatElapsed } from "@/lib/format";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { VITAL_INFO } from "@/lib/vitals";
import { cn } from "@/lib/utils";

const DAY_MS = 24 * 3_600_000;

function Block({ title, to, children }: { title: string; to?: string; children: ReactNode }) {
  const { goTo } = useChart();
  return (
    <section className="border-t border-line px-3 py-2">
      <h2 className="text-2xs font-semibold text-ink-3">
        {to ? (
          <button
            type="button"
            onClick={() => goTo(to)}
            className="cursor-pointer text-teal hover:underline"
          >
            {title}
          </button>
        ) : (
          title
        )}
      </h2>
      {children}
    </section>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="shrink-0 text-ink-2">{label}</dt>
      <dd className="min-w-0 text-right font-semibold">{children}</dd>
    </div>
  );
}

/** A count from rows that may still be loading or may not have been read: never 0 for either. */
function count<T>(data: Loaded<T>, n: (rows: T[]) => ReactNode): ReactNode {
  if (data.rows) return n(data.rows);
  return data.error ? <span className={warningText}>Could not be read</span> : "…";
}

function Identity() {
  const { patient: p } = useChart();
  return (
    <div className="px-3 pb-2 pt-2.5">
      <h1 className="text-lg font-bold leading-tight">
        <span className="sr-only">Patient chart: </span>
        {listName(p)}
      </h1>
      <p className="text-sm">
        <span className="font-semibold">{bannerAgeSex(p.age, p.gender)}</span> · DOB{" "}
        {formatDate(p.dob)}
      </p>
      <p className="text-sm tabular-nums">{p.mrn}</p>
      <p className="mt-1 text-sm">
        <span className="font-semibold">{p.room?.trim() || "No bed"}</span>
        {p.assigned_department && <span className="text-ink-2"> · {p.assigned_department}</span>}
      </p>
      {p.facility_name && <p className="text-xs text-ink-3">{p.facility_name}</p>}
    </div>
  );
}

function Precautions() {
  const { patient: p } = useChart();
  const allergy = useAllergyStatus(p);
  const code = codeStatus(p.code_status);
  return (
    <>
      <Block title="Code status">
        <p
          className={cn(
            "text-sm font-semibold",
            code.alert ? criticalText : code.state === "missing" && warningText,
          )}
        >
          {code.text}
        </p>
      </Block>
      <Block title="Allergies">
        <p
          className={cn(
            "break-words text-sm font-semibold",
            allergy.state === "recorded"
              ? criticalText
              : allergy.state === "unknown" && warningText,
          )}
        >
          {allergy.text}
        </p>
      </Block>
    </>
  );
}

function Stay({ now }: { now: number }) {
  const { patient: p, dischargedAt } = useChart();
  const complaint = presentingComplaint(p.chief_complaint);
  return (
    <Block title="This stay" to="problems">
      <p className="text-sm font-semibold">{p.diagnosis || complaint || "No diagnosis recorded"}</p>
      <p className="text-xs text-ink-2">
        {p.admission_time ? (
          <>
            Admitted {formatCellTime(p.admission_time, now)}
            {dischargedAt === null && ` (${formatElapsed(p.admission_time, now)})`}
          </>
        ) : (
          "Admission time not recorded"
        )}
      </p>
      {dischargedAt !== null && (
        <p className="text-xs text-ink-2">Discharged {formatCellTime(dischargedAt)}</p>
      )}
    </Block>
  );
}

function Vitals() {
  const { now, latest } = useChartVitals();
  return (
    <Block title="Vital signs" to="vitals">
      <p className="text-xs text-ink-3">
        {latest ? formatCellTime(latest.at, now) : "No reading yet"}
      </p>
      {latest && (
        <dl className="text-sm">
          {FLOWSHEET_VITALS.map((k) => (
            <Line key={k} label={VITAL_INFO[k].label}>
              <VitalSign reading={latest} vital={k} />
            </Line>
          ))}
        </dl>
      )}
    </Block>
  );
}

function NewResults({ now }: { now: number }) {
  const { labs, results, imaging, patient } = useChart();
  const latest = useMemo(
    () =>
      buildAnalytes(results ?? [], patient.gender)
        .map((a) => a.latest)
        .filter((r) => r.at && now - Date.parse(r.at) <= DAY_MS),
    [results, patient.gender, now],
  );
  const critical = latest.filter((r) => isCriticalFlag(r.flag)).length;
  const abnormal = latest.filter((r) => r.flag).length - critical;
  const reported = (at: string | null) => !!at && now - Date.parse(at) <= DAY_MS;
  return (
    <Block title="Results, last 24 h" to="results">
      <dl className="text-sm">
        <Line label="Laboratory">{count({ ...labs, rows: results }, () => latest.length)}</Line>
        {critical > 0 && (
          <Line label="Critical">
            <span className={criticalText}>{critical}</span>
          </Line>
        )}
        {abnormal > 0 && (
          <Line label="Out of range">
            <span className={warningText}>{abnormal}</span>
          </Line>
        )}
        <Line label="Imaging">
          {count(imaging, (rows) => rows.filter((r) => reported(r.resulted_at)).length)}
        </Line>
      </dl>
    </Block>
  );
}

function Medicines() {
  const { meds } = useChart();
  const kinds = (rows: NonNullable<typeof meds.rows>) => {
    const { current } = marSections(rows);
    const active = current.filter((m) => medState(m.status) === "active");
    const prn = active.filter((m) => parseFrequency(m.frequency).kind === "prn").length;
    return {
      scheduled: active.length - prn,
      prn,
      held: current.filter((m) => medState(m.status) === "held").length,
      awaiting: current.filter((m) => medState(m.status) === "awaiting").length,
    };
  };
  const n = meds.rows && kinds(meds.rows);
  return (
    <Block title="Medicines" to="mar">
      <dl className="text-sm">
        <Line label="Scheduled">{count(meds, () => n?.scheduled)}</Line>
        {!!n?.prn && <Line label="As needed">{n.prn}</Line>}
        {!!n?.awaiting && <Line label="Not yet given">{n.awaiting}</Line>}
        {!!n?.held && (
          <Line label="Held">
            <span className={criticalText}>{n.held}</span>
          </Line>
        )}
      </dl>
    </Block>
  );
}

function CareGaps() {
  const { careGaps } = useChart();
  const open = careGaps?.filter((g) => g.status === "open").length;
  if (!open) return null;
  return (
    <Block title="Care gaps" to="health-management">
      <p className="text-sm font-semibold">{open} open</p>
    </Block>
  );
}

/**
 * Who this chart belongs to and how they are doing, beside every tab of it. From 1024 px; below that and on paper the
 * patient banner takes its place. Each heading opens the part of the chart it summarises.
 */
export function PatientColumn() {
  const { patient, goTo } = useChart();
  const { now } = useChartVitals();
  return (
    <section
      aria-label="Patient banner"
      data-testid="patient-column"
      className="sticky top-[var(--sim-strip-h)] z-30 flex h-[calc(100vh-var(--sim-strip-h))] w-60 shrink-0 flex-col border-r border-line-strong bg-surface-2 max-lg:hidden print:hidden"
    >
      <div className="border-b border-line p-2">
        <ChartSearch mrn={patient.mrn} patient={patient} onOpen={(t) => goTo(SEARCH_PLACE[t])} />
      </div>
      <div
        role="group"
        aria-label="Patient summary"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <Identity />
        <Precautions />
        <Stay now={now} />
        <Vitals />
        <NewResults now={now} />
        <Medicines />
        <CareGaps />
      </div>
    </section>
  );
}
