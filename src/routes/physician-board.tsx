import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BoardHeader } from "@/components/BoardShell";
import CohortCountsStrip from "@/components/analytics/CohortCountsStrip";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";
import { ListWithDetail } from "@/components/common/WorkQueue";
import { CensusTable } from "@/components/nursing/CensusTable";
import {
  boardPatient,
  fullName,
  usePhysicianCensus,
  type CensusPatient,
} from "@/components/physician/census";
import { NoteDialog } from "@/components/physician/NoteDialog";
import { RoundingPane } from "@/components/physician/RoundingPane";
import { TransferDialog } from "@/components/physician/TransferDialog";
import { CensusFilterBar } from "@/components/shell/CensusFilterBar";
import {
  NO_FILTER,
  departmentOptions,
  isFiltered,
  matchesCensusFilter,
  type CensusFilter,
} from "@/components/shell/census-filters";
import { Input } from "@/components/ui/input";
import { ConfirmDischargeDialog } from "@/components/worklists/ConfirmDischargeDialog";
import { CriticalResultsBadge } from "@/components/worklists/CriticalResultsBadge";
import { useBoardAlerts } from "@/hooks/useBoardAlerts";
import { useChartMarkers } from "@/hooks/useChartMarkers";
import { useVitalsClock } from "@/hooks/useVitals";
import { allergyStatus } from "@/lib/allergies";
import { matchesCensus } from "@/lib/census-search";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { codeStatus } from "@/lib/code-status";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { titleHead } from "@/lib/page-title";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { lastVitals } from "@/lib/vitals";

export const Route = createFileRoute("/physician-board")({
  head: titleHead("Physician Workspace"),
  component: PhysicianBoard,
});

/**
 * The only disposition this page can carry out. A move to another facility is a transfer request, which an
 * administrator approves; a move to another unit or to a nursing facility is not supported, so it is not offered.
 */
const DISPOSITION = "Discharge to Home";

const NOBODY: CensusPatient[] = [];

/** The physician's patients as a rounding list, with the selected one summarised and ordered for beside it. */
function PhysicianBoard() {
  const { facility } = useFacility();
  const md = useActiveStaff("MD");
  const now = useVitalsClock();
  const census = usePhysicianCensus(facility);
  const patients = census.data?.patients ?? NOBODY;
  const [selectedMrn, setSelectedMrn] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"note" | "transfer" | "discharge" | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CensusFilter>(NO_FILTER);

  const alerts = useBoardAlerts(facility, patients, now);
  const markers = useChartMarkers(
    patients.map((p) => p.mrn),
    now,
  );

  // Search and filters narrow the list only: the patient being ordered for stays selected when filtered out of view.
  const listed = patients.filter(
    (p) =>
      matchesCensus([listName(p), p.mrn, p.room, p.chief_complaint, p.diagnosis], query) &&
      matchesCensusFilter(
        {
          department: p.assigned_department,
          acuity: alerts.severityOf(boardPatient(p)),
          safetyAlert: alerts.safetyMrns.has(p.mrn),
          unreadLabs: p.unread_labs_alert,
          admittedAt: p.admission_time,
          codeStatus: p.code_status,
        },
        filter,
        now,
      ),
  );
  const narrowed = query.trim() !== "" || isFiltered(filter);
  const selected = patients.find((p) => p.mrn === selectedMrn) ?? null;

  // The patient left the census: orders must never move on to somebody else, so nobody is selected.
  useEffect(() => {
    if (census.data && selectedMrn && !selected) {
      setSelectedMrn(null);
      setDialog(null);
    }
  }, [census.data, selectedMrn, selected]);

  const allergiesOf = (p: CensusPatient) =>
    allergyStatus(p, census.data?.charted?.filter((c) => c.mrn === p.mrn) ?? null);

  const discharge = async (p: CensusPatient) => {
    const result = await dischargePatientViaWorker({ mrn: p.mrn }).catch((e) => ({
      ok: false,
      reason: e instanceof Error ? e.message : undefined,
    }));
    setDialog(null);
    if (!result.ok) {
      toast.error(`${fullName(p)} was not discharged`, {
        description: result.reason ?? "The discharge service returned an error.",
      });
      return;
    }
    setSelectedMrn(null);
    toast.success("Patient discharged", { description: `${fullName(p)}, ${DISPOSITION}` });
    await census.refresh();
  };

  const who = selected && { mrn: selected.mrn, name: fullName(selected) };
  const problems = [
    census.error &&
      census.data &&
      "The patient list could not be read again and may be out of date.",
    alerts.problem,
    markers.problem,
  ].filter(Boolean);

  return (
    <main className="min-h-screen bg-background">
      <BoardHeader
        title="Physician Workspace"
        subtitle={`${md.name} · ${md.ward}${census.data ? ` · ${patients.length} patients` : ""}`}
        actions={
          <>
            {!selected && (
              <span className="text-xs text-ink-3 max-lg:hidden">
                Select a patient for the summary and orders. The name opens the chart.
              </span>
            )}
            <CohortCountsStrip facilityName={facility} variant="pill" />
          </>
        }
      />
      <CriticalResultsBadge facility={facility} />
      {problems.length > 0 && (
        <div className="border-b border-line bg-surface px-3 py-1">
          <InlineError message={problems.join(" ")} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1">
        <Input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search my patients"
          aria-label="Search patients by name, MRN, room, chief complaint or diagnosis"
          className="h-7 w-full text-xs sm:w-56"
        />
        <CensusFilterBar
          value={filter}
          onChange={setFilter}
          departments={departmentOptions(
            patients.map((p) => ({ department: p.assigned_department })),
            filter.department,
          )}
          shown={listed.length}
          total={patients.length}
        />
      </div>
      <ListWithDetail
        size="work"
        detailLabel={selected ? `${listName(selected)}, ${selected.mrn}` : "Patient"}
        onCloseDetail={() => setSelectedMrn(null)}
        detail={
          selected && (
            <RoundingPane
              // Another patient is another pane: nothing typed for one is left standing for the next.
              key={selected.mrn}
              patient={selected}
              allergies={allergiesOf(selected)}
              reading={lastVitals(selected, now)}
              now={now}
              facility={facility}
              physician={md.name}
              onNote={() => setDialog("note")}
              onTransfer={() => setDialog("transfer")}
              onDischarge={() => setDialog("discharge")}
            />
          )
        }
      >
        <div className="overflow-x-auto">
          <CensusTable
            label="My patients"
            alertsComplete={alerts.complete}
            now={now}
            vitals={!selected}
            selectedMrn={selectedMrn}
            onSelect={setSelectedMrn}
            rows={listed.map((p) => {
              const complaint = presentingComplaint(p.chief_complaint);
              const diagnosis = p.diagnosis || complaint || "—";
              return {
                mrn: p.mrn,
                name: listName(p, p.mrn),
                ageSex: bannerAgeSex(p.age, p.gender),
                bed: p.room,
                code: codeStatus(p.code_status),
                allergies: allergiesOf(p),
                diagnosis,
                complaint: complaint && complaint !== diagnosis ? complaint : null,
                admittedAt: p.admission_time,
                reading: lastVitals(p, now),
                alerts: [
                  ...(alerts.safetyMrns.has(p.mrn)
                    ? [{ label: "Medication alert", severity: "critical" as const }]
                    : []),
                  ...alerts.alertsFor(boardPatient(p)),
                ],
                markers: markers.markersOf(p.mrn),
                criticals: alerts.criticalsOf(p.mrn),
              };
            })}
            empty={
              !census.data ? (
                census.error ? (
                  <InlineError
                    message={`Unable to load patients: ${census.error}`}
                    onRetry={() => void census.refresh()}
                  />
                ) : (
                  <TableSkeleton rows={12} columns={9} />
                )
              ) : listed.length === 0 ? (
                <EmptyState
                  title={narrowed ? "No matches" : "No patients"}
                  description={
                    narrowed
                      ? "No patient matches the search and filters."
                      : `Nobody is admitted to ${facility} right now. Patients appear here as they are admitted.`
                  }
                  action={
                    narrowed
                      ? {
                          label: "Clear search and filters",
                          onClick: () => {
                            setQuery("");
                            setFilter(NO_FILTER);
                          },
                        }
                      : undefined
                  }
                />
              ) : undefined
            }
          />
        </div>
      </ListWithDetail>

      {who && dialog === "note" && (
        <NoteDialog patient={who} author={md} onClose={() => setDialog(null)} />
      )}
      {who && dialog === "transfer" && (
        <TransferDialog patient={who} physician={md} onClose={() => setDialog(null)} />
      )}
      {selected && who && dialog === "discharge" && (
        <ConfirmDischargeDialog
          patient={{ ...who, room: selected.room }}
          role="MD"
          disposition={DISPOSITION}
          onCancel={() => setDialog(null)}
          onAuthorized={() => discharge(selected)}
        />
      )}
    </main>
  );
}
