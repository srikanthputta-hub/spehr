import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  getNetworkCensus,
  getNetworkCompleted,
  getNetworkFlow,
  getNetworkNow,
  getNetworkPatients,
  type PatientQuery,
} from "@/lib/network-dashboard.functions";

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

export function useNetworkData(page: "exec" | "flow") {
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
    enabled: page === "exec",
  });
  const completed = useQuery({
    queryKey: ["nd", "completed"],
    queryFn: () => getNetworkCompleted(),
    ...polled(REFRESH.slow),
    enabled: page === "flow",
  });
  return { now, flow, census, completed };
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
