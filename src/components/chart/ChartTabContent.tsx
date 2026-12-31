import { FlaskConical, Pill, Scan } from "lucide-react";
import { ActivityView } from "@/components/chart/ActivityView";
import { AdministrativeView } from "@/components/chart/AdministrativeView";
import { useChart } from "@/components/chart/chart-context";
import { FlowsheetsView } from "@/components/chart/FlowsheetsView";
import { HealthMgmtView } from "@/components/chart/HealthMgmtView";
import { HistoryProblemsView } from "@/components/chart/HistoryProblemsView";
import { LabsView } from "@/components/chart/LabsView";
import { MarView } from "@/components/chart/MarView";
import { NotesView } from "@/components/chart/NotesView";
import { NurseView } from "@/components/chart/NurseView";
import { OtherClinicalView } from "@/components/chart/OtherClinical";
import { RadiologyView } from "@/components/chart/RadiologyView";
import { widgetBox } from "@/components/chart/styles";
import { SummaryView } from "@/components/chart/SummaryView";
import type { ChartTab } from "@/components/chart/tabs";
import { Card } from "@/components/chart/WidgetHeader";

/** The open tab. */
export function ChartTabContent({ tab }: { tab: ChartTab }) {
  const { patient } = useChart();
  switch (tab) {
    case "summary":
      return <SummaryView />;
    case "diagnostics":
      return (
        <div className="space-y-3">
          <Card title="Laboratory Results" icon={<FlaskConical className="h-3.5 w-3.5" />}>
            <LabsView />
          </Card>
          <Card title="Radiographs" icon={<Scan className="h-3.5 w-3.5" />}>
            <RadiologyView />
          </Card>
        </div>
      );
    case "medications":
      return (
        <Card title="Medication Administration Record" icon={<Pill className="h-3.5 w-3.5" />}>
          <MarView />
        </Card>
      );
    case "providernotes":
      return (
        <div className={widgetBox + " p-3"}>
          <NotesView mrn={patient.mrn} patient={patient} />
        </div>
      );
    case "activity":
      return <ActivityView />;
    case "flowsheets":
      return <FlowsheetsView />;
    case "nurse":
      return <NurseView patient={patient} />;
    case "history":
      return <HistoryProblemsView patient={patient} />;
    case "administrative":
      return <AdministrativeView patient={patient} />;
    case "otherclinical":
      return <OtherClinicalView />;
    case "healthmgmt":
      return <HealthMgmtView patient={patient} />;
  }
}
