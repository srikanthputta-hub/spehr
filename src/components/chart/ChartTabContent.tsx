import { useEffect, useRef } from "react";
import { AdministrativeView } from "@/components/chart/AdministrativeView";
import { AdmissionCaseHistory } from "@/components/chart/AdmissionCaseHistory";
import { useChart } from "@/components/chart/chart-context";
import { ChartTimeline } from "@/components/chart/ChartTimeline";
import { DischargeLauncher } from "@/components/chart/DischargeLauncher";
import { EncounterView } from "@/components/chart/EncounterView";
import { HealthMgmtView } from "@/components/chart/HealthMgmtView";
import { HistoryProblemsView } from "@/components/chart/HistoryProblemsView";
import { MarSection } from "@/components/chart/MarGrid";
import { NotesView } from "@/components/chart/NotesView";
import { NurseView } from "@/components/chart/NurseView";
import { OrderList } from "@/components/chart/OrderList";
import { OrdersLauncher } from "@/components/chart/OrdersLauncher";
import { DietActivity, MicrobiologyList } from "@/components/chart/OtherClinical";
import { PatientInvoicesPanel } from "@/components/chart/PatientInvoicesPanel";
import { RadiologyView } from "@/components/chart/RadiologyView";
import { ResultsReview } from "@/components/chart/ResultsReview";
import { anchorOffset } from "@/components/chart/styles";
import { SummaryPage } from "@/components/chart/SummaryPage";
import type { ChartTab } from "@/components/chart/tabs";
import { VitalsFlowsheet } from "@/components/chart/VitalsFlowsheet";
import { Card } from "@/components/chart/WidgetHeader";

const HOLD_MS = 5_000;

/** The open tab. Every section id here is listed in tabs.ts. */
export function ChartTabContent({
  tab,
  section,
  visit,
}: {
  tab: ChartTab;
  section: string | null;
  /** Changes on every request to open a place, including the one already open. */
  visit: number;
}) {
  const { patient } = useChart();
  const top = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  useEffect(() => {
    const opening = first.current;
    first.current = false;
    const page = top.current?.closest("main");
    if (!section) {
      if (!opening) page?.scrollIntoView();
      return;
    }
    const place = () => document.getElementById(section)?.scrollIntoView();
    place();
    if (!page) return;
    // Rows and banners above the section are still loading and push it down: hold it in place until the person moves.
    const hold = new ResizeObserver(place);
    hold.observe(page);
    const moves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const release = () => {
      hold.disconnect();
      clearTimeout(timer);
      moves.forEach((m) => window.removeEventListener(m, release));
    };
    const timer = setTimeout(release, HOLD_MS);
    moves.forEach((m) => window.addEventListener(m, release, { passive: true }));
    return release;
  }, [tab, section, visit]);

  return (
    <div ref={top} className="space-y-3" data-testid={`chart-tab-${tab}`}>
      {tab === "summary" && <SummaryPage />}
      {tab === "results" && (
        <>
          <ResultsReview />
          <Card id="imaging" title="Imaging">
            <RadiologyView />
          </Card>
          <Card id="microbiology" title="Microbiology">
            <MicrobiologyList />
          </Card>
          <VitalsFlowsheet />
        </>
      )}
      {tab === "medications" && <MarSection />}
      {tab === "orders" && (
        <>
          <Card id="place-orders" title="Place orders">
            <OrdersLauncher />
          </Card>
          <Card id="order-list" title="Order list">
            <OrderList />
          </Card>
          <Card id="diet-activity" title="Diet and activity">
            <DietActivity />
          </Card>
          <Card id="discharge" title="Discharge">
            <DischargeLauncher />
          </Card>
        </>
      )}
      {tab === "notes" && (
        <>
          <Card id="provider-notes" title="Provider notes">
            <div className="p-3">
              <NotesView mrn={patient.mrn} patient={patient} />
            </div>
          </Card>
          <div id="nursing" className={anchorOffset}>
            <NurseView patient={patient} />
          </div>
        </>
      )}
      {tab === "history" && (
        <>
          <ChartTimeline />
          <div id="problems" className={anchorOffset}>
            <HistoryProblemsView patient={patient} />
          </div>
          <div id="health-management" className={anchorOffset}>
            <HealthMgmtView patient={patient} />
          </div>
          <div id="case-history" className={anchorOffset}>
            <AdmissionCaseHistory patient={patient} />
          </div>
        </>
      )}
      {tab === "administrative" && (
        <>
          <div id="demographics" className={anchorOffset}>
            <AdministrativeView patient={patient} />
          </div>
          <EncounterView />
          <Card id="invoices" title="Invoices and payment (MySPEHR)">
            <PatientInvoicesPanel mrn={patient.mrn} />
          </Card>
        </>
      )}
    </div>
  );
}
