import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { readPublishableKey, readServerEnv } from "@/integrations/supabase/env.server";
import type {
  CensusSeries,
  CompletedDays,
  FlowCube,
  NowData,
  PatientPage,
} from "@/components/network-dashboard/selectors";
import type {
  OrdersCube,
  QualityCube,
  RevenueCube,
  TerminologyData,
} from "@/components/network-dashboard/insights";
import type { DimHistory, History } from "@/components/network-dashboard/history";

/**
 * Read functions of the network dashboard: one per nd_* database function. Aggregates are kept for 10 seconds per
 * Worker isolate, so several viewers cost little more than one. Only finished results are kept: a Worker may not
 * await a request that another request started.
 */
const CACHE_MS = 10_000;
const cache = new Map<string, { at: number; value: unknown }>();

async function rpc<T>(name: string, args: Record<string, unknown> = {}, cached = true): Promise<T> {
  const key = `${name}:${JSON.stringify(args)}`;
  const hit = cache.get(key);
  if (cached && hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;

  const url = readServerEnv("SUPABASE_URL");
  const publishable = readPublishableKey();
  if (!url || !publishable)
    throw new Error("Missing Supabase environment variables for the server");
  const db = createClient(url, publishable, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  if (cached) cache.set(key, { at: Date.now(), value: data });
  return data as T;
}

export const getNetworkNow = createServerFn({ method: "GET" }).handler(() =>
  rpc<NowData>("nd_now"),
);

/** Always 24 hours: shorter windows and the comparison with the prior 12 hours are worked out in the browser. */
export const getNetworkFlow = createServerFn({ method: "GET" }).handler(() =>
  rpc<FlowCube>("nd_flow_cube", { p_hours: 24 }),
);

export const getNetworkCensus = createServerFn({ method: "GET" }).handler(() =>
  rpc<CensusSeries>("nd_census_series", { p_hours: 28 }),
);

export const getNetworkCompleted = createServerFn({ method: "GET" }).handler(() =>
  rpc<CompletedDays>("nd_completed_per_day", { p_days: 90 }),
);

/* Phase 2 pages. Same 24 hours as the flow cube; shorter windows are cut in the browser. */
export const getNetworkQuality = createServerFn({ method: "GET" }).handler(() =>
  rpc<QualityCube>("nd_quality_cube", { p_hours: 24 }),
);
export const getNetworkOrders = createServerFn({ method: "GET" }).handler(() =>
  rpc<OrdersCube>("nd_orders_cube", { p_hours: 24 }),
);
export const getNetworkRevenue = createServerFn({ method: "GET" }).handler(() =>
  rpc<RevenueCube>("nd_revenue_cube", { p_hours: 24 }),
);
export const getNetworkTerminology = createServerFn({ method: "GET" }).handler(() =>
  rpc<TerminologyData>("nd_terminology"),
);

/* Phase 3: the 7 and 30-day windows, from the snapshot tables. */
const days = (d: number) => (d === 30 ? 30 : 7);
export const getNetworkHistory = createServerFn({ method: "GET" })
  .inputValidator(days)
  .handler(({ data }) => rpc<History>("nd_history", { p_days: data }));
export const getNetworkHistoryDims = createServerFn({ method: "GET" })
  .inputValidator(days)
  .handler(({ data }) => rpc<DimHistory>("nd_history_dims", { p_days: data }));

export type PatientQuery = {
  facilities: string[] | null;
  department: string | null;
  payer: string | null;
  offset: number;
};
export const PATIENT_PAGE_SIZE = 50;

/** Drill-through list: the only call that returns patient identity, so it is never cached. */
export const getNetworkPatients = createServerFn({ method: "GET" })
  .inputValidator((d: PatientQuery) => d)
  .handler(({ data }) =>
    rpc<PatientPage>(
      "nd_patients",
      {
        p_facilities: data.facilities,
        p_department: data.department,
        p_payer: data.payer,
        p_limit: PATIENT_PAGE_SIZE,
        p_offset: data.offset,
      },
      false,
    ),
  );
