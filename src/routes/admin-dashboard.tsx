import { createFileRoute } from "@tanstack/react-router";
import { BoardHeader } from "@/components/BoardShell";
import { WorkQueue } from "@/components/common/WorkQueue";
import { CensusLog } from "@/components/site-manager/CensusLog";
import { HouseOverview } from "@/components/site-manager/HouseOverview";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/admin-dashboard")({
  head: titleHead("Site Manager"),
  // ?view=census is the census log; anything else the overview.
  validateSearch: (search: Record<string, unknown>): { view?: "census" } =>
    search.view === "census" ? { view: "census" } : {},
  component: SiteOperations,
});

function SiteOperations() {
  const admin = useActiveStaff("Admin");
  const { facility } = useFacility();
  const { view } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <main className="min-h-screen bg-background">
      <BoardHeader title="Site Operations" subtitle={`On duty: ${admin.name}`} />
      <WorkQueue
        label="Site operations"
        tabs={[
          { id: "house", label: "House overview" },
          { id: "census", label: "Census log" },
        ]}
        detailLabel="Details"
        tab={view ?? "house"}
        onTab={(id) => void navigate({ search: id === "census" ? { view: "census" } : {} })}
      >
        {view === "census" ? (
          <CensusLog facility={facility} />
        ) : (
          <HouseOverview facility={facility} admin={admin.name} />
        )}
      </WorkQueue>
    </main>
  );
}
