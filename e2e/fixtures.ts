import { test as base, expect, type Page } from "@playwright/test";
import { Backend, type MockReply } from "./mock/backend";
import { APP_URL, NOW, SUPABASE_HOST } from "./env";

type Fixtures = {
  /** This test's own Supabase: change `tables` before visiting a page, read `writes` after. */
  backend: Backend;
  /** Console errors, uncaught exceptions and rejections so far. A test fails when any are left at its end. */
  problems: string[];
};

/** RxTerms and LOINC autocomplete at the National Library of Medicine: [total, codes, extra fields, rows]. */
function clinicalTables(url: string): unknown {
  if (url.includes("loinc_items"))
    return [1, ["2345-7"], null, [["2345-7", "Glucose [Mass/volume]"]]];
  const drugs = { amoxicillin: "Amoxicillin (Oral Pill)", ampicillin: "Ampicillin (Oral Pill)" };
  const typed = new URL(url).searchParams.get("terms")?.toLowerCase() ?? "";
  const hits = Object.entries(drugs).filter(([name]) => name.startsWith(typed));
  const names = hits.map(([, display]) => display);
  return [
    names.length,
    names,
    { STRENGTHS_AND_FORMS: names.map(() => ["250 mg Tab", "500 mg Tab"]) },
    names.map((n) => [n]),
  ];
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  backend: async ({}, provide) => provide(new Backend()),

  problems: [
    async ({ page, backend }, provide) => {
      const problems: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error") problems.push(`console.error: ${m.text()} (${m.location().url})`);
      });
      // Unhandled promise rejections arrive here too.
      page.on("pageerror", (e) => problems.push(`uncaught: ${e.stack ?? e.message}`));
      await provide(problems);
      expect(problems, "console errors, uncaught exceptions and rejections").toEqual([]);
      expect(backend.unknown, "requests that nothing mocks").toEqual([]);
    },
    { auto: true },
  ],

  page: async ({ page, backend }, provide) => {
    await page.clock.install({ time: NOW });

    const fulfil = (r: MockReply) => ({ status: r.status, headers: r.headers, body: r.body });
    // Last registered wins: first the net that catches everything, then what is known.
    await page.route(
      (url) => url.origin !== APP_URL,
      (route) => {
        backend.unknown.push(`${route.request().method()} ${route.request().url()}`);
        return route.abort();
      },
    );
    await page.route("https://clinicaltables.nlm.nih.gov/**", (route) =>
      route.fulfill({
        json: clinicalTables(route.request().url()),
        headers: { "access-control-allow-origin": "*" },
      }),
    );
    await page.route(`http://${SUPABASE_HOST}/**`, async (route) => {
      const req = route.request();
      await backend.released(req.url());
      await route.fulfill(
        fulfil(
          backend.handle({
            method: req.method(),
            url: req.url(),
            headers: req.headers(),
            body: req.postData(),
          }),
        ),
      );
    });
    // Realtime: every subscription succeeds and nothing is ever pushed.
    await page.routeWebSocket(new RegExp(SUPABASE_HOST), (ws) => {
      ws.onMessage((raw) => ws.send(realtimeReply(String(raw))));
    });
    await provide(page);
  },
});

/** Phoenix frames come as [join_ref, ref, topic, event, payload] or as an object with the same fields. */
function realtimeReply(raw: string): string {
  const m = JSON.parse(raw);
  const sent = Array.isArray(m) ? m[4] : m.payload;
  const changes = sent?.config?.postgres_changes ?? [];
  const payload = {
    status: "ok",
    response: { postgres_changes: changes.map((c: object, i: number) => ({ id: i + 1, ...c })) },
  };
  return JSON.stringify(
    Array.isArray(m)
      ? [m[0], m[1], m[2], "phx_reply", payload]
      : { ...m, event: "phx_reply", payload },
  );
}

export { expect };
export type { Page };
