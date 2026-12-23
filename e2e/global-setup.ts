import { createServer } from "node:http";
import { resolve } from "node:path";
import { runnerImport } from "vite";
import { Backend } from "./mock/backend";
import { REPLIES, type RpcReplies } from "./mock/rpc";
import { SERVER_MOCK_PORT } from "./env";

const DASHBOARD = "./src/components/network-dashboard";
const load = async <T>(file: string) =>
  (
    await runnerImport<T>(`${DASHBOARD}/${file}.ts`, {
      resolve: { alias: { "@": resolve("src") } },
    })
  ).module;

/** The dashboard's database functions, with the fixtures its unit tests use. Vite loads them, as they import JSON. */
async function dashboardReplies(): Promise<RpcReplies> {
  const live = await load<typeof import("@/components/network-dashboard/fixtures")>("fixtures");
  const pages =
    await load<typeof import("@/components/network-dashboard/fixtures-p2")>("fixtures-p2");
  const past =
    await load<typeof import("@/components/network-dashboard/fixtures-p3")>("fixtures-p3");
  return {
    ...REPLIES,
    nd_now: () => live.fixtureNow,
    nd_flow_cube: () => live.fixtureFlow,
    nd_census_series: () => live.fixtureCensus,
    nd_completed_per_day: () => live.fixtureCompleted,
    nd_quality_cube: () => pages.fixtureQuality,
    nd_orders_cube: () => pages.fixtureOrders,
    nd_revenue_cube: () => pages.fixtureRevenue,
    nd_terminology: () => pages.fixtureTerminology,
    nd_history: (a) => (a.p_days === 30 ? past.makeHistory(30, 168, 6) : past.fixtureHistory7),
    nd_history_dims: () => past.fixtureDims,
    nd_patients: () => ({ as_of: live.fixtureNow.as_of, total: 0, rows: [] }),
  };
}

/**
 * Server functions (Network Analytics and the admin settings) call Supabase from the app server, where page.route
 * cannot reach. They get the same mock over HTTP.
 */
export default async function globalSetup() {
  const replies = await dashboardReplies();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      // A new one per request: a write from one test must not reach another.
      const reply = new Backend(replies).handle({
        method: req.method ?? "GET",
        url: `http://localhost${req.url}`,
        headers: req.headers as Record<string, string>,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(SERVER_MOCK_PORT, "127.0.0.1", ok);
  });
  return () => new Promise<void>((done) => server.close(() => done()));
}
