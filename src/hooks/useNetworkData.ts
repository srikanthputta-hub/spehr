import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  getNetworkCensus,
  getNetworkCompleted,
  getNetworkFlow,
  getNetworkNow,
  getNetworkOrders,
  getNetworkPatients,
  getNetworkQuality,
  getNetworkRevenue,
  getNetworkTerminology,
  type PatientQuery,
} from "@/lib/network-dashboard.functions";
import type { DashboardPage } from "@/lib/network-dashboard-search";

/**
 * Refresh classes. A refresh keeps the old data on screen until the new arrives, and a failed one keeps the last
 * good data. Polling stops in a hidden tab and catches up when the tab is shown again.
 */
export const REFRESH = { state: 15_000, flow: 60_000, slow: 300_000 } as const;

const polled = (ms: number) =>
  ({
    refetchInterval: ms,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: ms / 2,
    gcTime: 10 * 60_000,
    retry: 1,
  }) as const;

export function useNetworkData(page: DashboardPage) {
  const now = useQuery({
    queryKey: ["nd", "now"],
    queryFn: () => getNetworkNow(),
    ...polled(REFRESH.state),
  });
  const flow = useQuery({
    queryKey: ["nd", "flow"],
    queryFn: () => getNetworkFlow(),
    ...polled(REFRESH.flow),
  });
  const census = useQuery({
    queryKey: ["nd", "census"],
    queryFn: () => getNetworkCensus(),
    ...polled(REFRESH.flow),
    enabled: page === "exec" || page === "compare",
  });
  const completed = useQuery({
    queryKey: ["nd", "completed"],
    queryFn: () => getNetworkCompleted(),
    ...polled(REFRESH.slow),
    enabled: page === "flow",
  });
  const quality = useQuery({
    queryKey: ["nd", "quality"],
    queryFn: () => getNetworkQuality(),
    ...polled(REFRESH.flow),
    enabled: page === "quality",
  });
  const orders = useQuery({
    queryKey: ["nd", "orders"],
    queryFn: () => getNetworkOrders(),
    ...polled(REFRESH.flow),
    enabled: page === "orders",
  });
  const revenue = useQuery({
    queryKey: ["nd", "revenue"],
    queryFn: () => getNetworkRevenue(),
    ...polled(REFRESH.flow),
    enabled: page === "revenue",
  });
  const terms = useQuery({
    queryKey: ["nd", "terms"],
    queryFn: () => getNetworkTerminology(),
    ...polled(REFRESH.slow),
    enabled: page === "terms",
  });
  return { now, flow, census, completed, quality, orders, revenue, terms };
}

/** `query` null = the drawer is closed. */
export function useNetworkPatients(query: PatientQuery | null) {
  return useQuery({
    queryKey: ["nd", "patients", query],
    queryFn: () => getNetworkPatients({ data: query! }),
    enabled: query !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    gcTime: 60_000,
    retry: 1,
  });
}
