import { createFileRoute } from "@tanstack/react-router";
import { NetworkAnalytics } from "@/components/analytics/NetworkAnalytics";
import { parseNetworkSearch } from "@/lib/network-dashboard-search";
import { titleHead } from "@/lib/page-title";

export const Route = createFileRoute("/analytics")({
  head: titleHead("Network Analytics"),
  validateSearch: parseNetworkSearch,
  component: () => (
    <main className="min-h-screen bg-background">
      <NetworkAnalytics />
    </main>
  ),
});
