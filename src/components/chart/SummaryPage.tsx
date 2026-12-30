import { useState } from "react";
import { ConditionFlagChips } from "@/components/patient/ConditionFlagChips";
import { useChart } from "@/components/chart/chart-context";
import { MarSection } from "@/components/chart/MarGrid";
import { ResultsReview } from "@/components/chart/ResultsReview";
import { AlertsCard, CareGapsCard, TasksCard } from "@/components/chart/SummaryActions";
import {
  ActiveMedsCard,
  ProblemsCard,
  ResultsCard,
  VitalTrendsCard,
} from "@/components/chart/SummaryClinical";
import { VitalsFlowsheet } from "@/components/chart/VitalsFlowsheet";
import { Button } from "@/components/ui/button";

type Report = "overview" | "vitals" | "laboratory" | "medicines";
const REPORTS: { key: Report; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "vitals", label: "Vital signs" },
  { key: "laboratory", label: "Laboratory" },
  { key: "medicines", label: "Medicines" },
];

/** The opening page. The overview says what is wrong, what they take and what needs action; the others are one subject. */
export function SummaryPage() {
  const { patient } = useChart();
  const [report, setReport] = useState<Report>("overview");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div role="group" aria-label="Summary report" className="flex flex-wrap gap-1 print:hidden">
          {REPORTS.map((r) => (
            <Button
              key={r.key}
              size="sm"
              variant={report === r.key ? "default" : "outline"}
              aria-pressed={report === r.key}
              onClick={() => setReport(r.key)}
            >
              {r.label}
            </Button>
          ))}
        </div>
        <ConditionFlagChips mrn={patient.mrn} />
      </div>
      {report === "overview" ? (
        <div className="grid items-start gap-2 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-2">
            <ProblemsCard />
            <ActiveMedsCard />
            <ResultsCard />
          </div>
          <div className="min-w-0 space-y-2">
            <TasksCard />
            <AlertsCard />
            <VitalTrendsCard />
            <CareGapsCard />
          </div>
        </div>
      ) : (
        <div className="border border-b-0 border-line bg-surface">
          {report === "vitals" && <VitalsFlowsheet />}
          {report === "laboratory" && <ResultsReview />}
          {report === "medicines" && <MarSection />}
        </div>
      )}
    </div>
  );
}
