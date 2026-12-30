import { useEffect, useRef } from "react";
import { AdministrativeView } from "@/components/chart/AdministrativeView";
import { AdmissionCaseHistory } from "@/components/chart/AdmissionCaseHistory";
import { useChart } from "@/components/chart/chart-context";
import { ChartTimeline } from "@/components/chart/ChartTimeline";
import { DischargeLauncher } from "@/components/chart/DischargeLauncher";
import { EncounterView } from "@/components/chart/EncounterView";
import { HealthMgmtView } from "@/components/chart/HealthMgmtView";
import { HistoryProblemsView } from "@/components/chart/HistoryProblemsView";
import { HomeMedications } from "@/components/chart/HomeMedications";
import { MarSection } from "@/components/chart/MarGrid";
import { NotesView } from "@/components/chart/NotesView";
import { NurseView } from "@/components/chart/NurseView";
import { OrderList } from "@/components/chart/OrderList";
import { DietActivity } from "@/components/chart/OtherClinical";
import { PatientInvoicesPanel } from "@/components/chart/PatientInvoicesPanel";
import { ResultsTab } from "@/components/chart/ResultsTab";
import { SummaryPage } from "@/components/chart/SummaryPage";
import type { ChartTab } from "@/components/chart/tabs";
import { cn } from "@/lib/utils";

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
    // Results show one section at a time, so there is nothing to scroll to.
    if (!section || tab === "results") {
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
    <div
      ref={top}
      className={cn(
        tab !== "summary" &&
          "min-h-[calc(100vh-14rem)] border border-line bg-surface text-ink print:min-h-0",
      )}
      data-testid={`chart-tab-${tab}`}
    >
      {tab === "summary" && <SummaryPage />}
      {tab === "results" && <ResultsTab section={section} visit={visit} />}
      {tab === "medications" && (
        <>
          <MarSection visit={visit} />
          <HomeMedications />
        </>
      )}
      {tab === "orders" && (
        <>
          <OrderList />
          <DietActivity />
          <DischargeLauncher />
        </>
      )}
      {tab === "notes" && (
        <>
          <NotesView />
          <NurseView patient={patient} />
        </>
      )}
      {tab === "history" && (
        <>
          <HistoryProblemsView patient={patient} />
          <HealthMgmtView patient={patient} />
          <AdmissionCaseHistory patient={patient} />
          <ChartTimeline />
        </>
      )}
      {tab === "administrative" && (
        <>
          <AdministrativeView patient={patient} />
          <EncounterView />
          <PatientInvoicesPanel mrn={patient.mrn} />
        </>
      )}
    </div>
  );
}
