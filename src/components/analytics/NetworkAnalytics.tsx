import { lazy, Suspense } from "react";
import { ClientOnly } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { PopulationHealth } from "@/components/admin/PopulationHealth";
import { AdmissionsFeed } from "./AdmissionsFeed";
import CohortCountsStrip from "./CohortCountsStrip";

// Lazy: the dashboard brings the chart library, which no other screen of System Administration needs.
const NetworkDashboard = lazy(() => import("@/components/network-dashboard/NetworkDashboard"));

/** The figures of all five hospitals, a cohort query and the latest admissions. */
export function NetworkAnalytics() {
  const loading = (
    <p role="status" className="min-h-screen px-3 py-2 text-sm text-ink-3">
      Loading the network figures…
    </p>
  );
  return (
    <>
      <BoardHeader
        title="Network Analytics"
        subtitle="Admissions, census and load of all five hospitals"
        actions={<CohortCountsStrip />}
      />
      <ClientOnly fallback={loading}>
        <Suspense fallback={loading}>
          <NetworkDashboard />
        </Suspense>
      </ClientOnly>
      <PopulationHealth />
      <AdmissionsFeed />
    </>
  );
}
