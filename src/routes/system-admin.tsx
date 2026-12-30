import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AuditLog } from "@/components/admin/audit/AuditLog";
import { FeatureControls } from "@/components/admin/controls/FeatureControls";
import { MedicalDictionary } from "@/components/admin/dictionary/MedicalDictionary";
import { Interoperability } from "@/components/admin/interoperability/Interoperability";
import { UserDirectory } from "@/components/admin/users/UserDirectory";
import { BoardHeader } from "@/components/BoardShell";
import { readAdminUnlocked } from "@/hooks/useAdminUnlock";
import { titleHead } from "@/lib/page-title";
import { parseSystemAdminSearch, type SystemAdminSearch } from "@/lib/system-admin-search";
import { AnalyticsPage } from "./analytics";

export const Route = createFileRoute("/system-admin")({
  head: titleHead("Command Center"),
  // Links such as /system-admin?tab=dictionary&subtab=autoterm&packet=<slug>. Anything not known falls back to the
  // normal page.
  validateSearch: (search: Record<string, unknown>): SystemAdminSearch =>
    parseSystemAdminSearch(search),
  component: SystemAdminPage,
});

/** Administration of the network. The navigation links to each section through `?tab=`; the address is the state. */
function SystemAdminPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  // Read after mount, so the server's (locked) markup matches the first client render.
  const [unlocked, setUnlocked] = useState(false);
  useEffect(() => setUnlocked(readAdminUnlocked()), []);

  return (
    <main className="min-h-screen bg-background">
      {search.tab === "users" && <UserDirectory />}
      {search.tab === "audit" && <AuditLog />}
      {search.tab === "analytics" && (
        <>
          <BoardHeader title="Network Analytics" />
          <AnalyticsPage embedded />
        </>
      )}
      {search.tab === "dictionary" && (
        <MedicalDictionary
          urlSubtab={search.subtab}
          packetSlug={search.packet}
          view={search.view === "attention" ? "attention" : undefined}
          onSubtabChange={(subtab) =>
            void navigate({
              search: subtab === "library" ? { tab: "dictionary" } : { tab: "dictionary", subtab },
              replace: true,
            })
          }
        />
      )}
      {search.tab === "fhir_interop" && <Interoperability />}
      {(!search.tab || search.tab === "feature_controls") && (
        <FeatureControls unlocked={unlocked} onUnlock={() => setUnlocked(true)} />
      )}
    </main>
  );
}
