import { describe, expect, it, vi } from "vitest";
import { runValueSetDormancyPass } from "./auto-terminologist-cycle";

/**
 * runValueSetDormancyPass() proposes retiring published value sets nobody uses:
 * published for at least 7 days, and either no consumer is bound or a bound consumer
 * has never read it (judged once read tracking has been live for 7 days), with no
 * safety alert ever citing it. It files a `request_type: 'deprecate'` request via
 * requestTerminologyUpdate() and never touches custom_value_sets.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

type Opts = {
  deps?: Array<{ value_set_id: string; consumer: string }>;
  reads?: string[];
  alertFamilies?: string[];
  trackingStartedDaysAgo?: number | null;
  kept?: Array<{ target_value_set_id: string; daysAgo: number }>;
  openDeprecateRequests?: Set<string>;
  /** names of value sets with an enabled value_set_uses row */
  uses?: string[];
  /** open retirement proposals already on the board */
  proposals?: Array<{ id: string; target_value_set_id: string }>;
  /** every update made to terminology_requests: { id, patch } */
  updates?: Array<{ id: string; patch: Record<string, unknown> }>;
  insertCalls: Array<Record<string, unknown>>;
};

function makeClient(o: Opts) {
  const open = o.openDeprecateRequests ?? new Set<string>();
  const trackingStarted =
    o.trackingStartedDaysAgo === null
      ? null
      : new Date(Date.now() - (o.trackingStartedDaysAgo ?? 30) * DAY_MS).toISOString();
  return {
    functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
    from: vi.fn((table: string) => {
      if (table === "value_set_dependencies") {
        return {
          select: () => ({ not: () => Promise.resolve({ data: o.deps ?? [], error: null }) }),
        };
      }
      if (table === "value_set_uses") {
        return {
          select: () => ({
            eq: () =>
              Promise.resolve({
                data: (o.uses ?? []).map((value_set_name) => ({ value_set_name })),
                error: null,
              }),
          }),
        };
      }
      if (table === "value_set_reads") {
        return {
          select: () =>
            Promise.resolve({
              data: (o.reads ?? []).map((value_set_id) => ({ value_set_id })),
              error: null,
            }),
        };
      }
      if (table === "clinical_safety_alerts") {
        return {
          select: () => ({
            ilike: () => ({
              limit: () =>
                Promise.resolve({
                  data: (o.alertFamilies ?? []).map((family) => ({ family })),
                  error: null,
                }),
            }),
          }),
        };
      }
      if (table === "system_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: { value_set_read_tracking_started_at: trackingStarted },
                  error: null,
                }),
            }),
          }),
        };
      }
      if (table === "terminology_requests") {
        return {
          update: (patch: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => {
              o.updates?.push({ id, patch });
              return Promise.resolve({ error: null });
            },
          }),
          select: () => ({
            eq: () => ({
              in: () => Promise.resolve({ data: o.proposals ?? [], error: null }),
              eq: (col: string, val: string) => {
                if (col === "status") {
                  return Promise.resolve({
                    data: (o.kept ?? []).map((k) => ({
                      target_value_set_id: k.target_value_set_id,
                      resolved_at: new Date(Date.now() - k.daysAgo * DAY_MS).toISOString(),
                    })),
                    error: null,
                  });
                }
                return {
                  neq: () => ({
                    limit: () => ({
                      maybeSingle: () =>
                        Promise.resolve({
                          data: open.has(val) ? { id: `existing-for-${val}` } : null,
                          error: null,
                        }),
                    }),
                  }),
                };
              },
            }),
          }),
          insert: (payload: Record<string, unknown>) => {
            o.insertCalls.push(payload);
            return Promise.resolve({ error: null });
          },
        };
      }
      throw new Error(`unexpected table in test: ${table}`);
    }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

const vsRow = (id: string, name: string, publishedDaysAgo: number | null) => ({
  id,
  name,
  codes: [],
  published_at:
    publishedDaysAgo === null
      ? null
      : new Date(Date.now() - publishedDaysAgo * DAY_MS).toISOString(),
  change_history: null,
});

describe("runValueSetDormancyPass", () => {
  it("proposes retiring a set with no consumer once it is 7 days old", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({ insertCalls });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "Chest pain", 8)]);
    expect(result.dormancyFlagged).toBe(1);
    expect(insertCalls[0]).toMatchObject({
      request_type: "deprecate",
      target_value_set_id: "vs-1",
      status: "pending",
      requesting_consumer: "Auto Terminologist · Dormancy Sweep",
    });
    expect(String(insertCalls[0].justification)).toContain("No part of the system is bound to it");
  });

  it("does not propose a set younger than 7 days", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({ insertCalls });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "New set", 3)]);
    expect(result.dormancyFlagged).toBe(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("proposes a bound set that has never been read, once tracking has been live 7 days", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({
      deps: [{ value_set_id: "vs-1", consumer: "Patient Condition Flags" }],
      trackingStartedDaysAgo: 10,
      insertCalls,
    });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "COPD", 20)]);
    expect(result.dormancyFlagged).toBe(1);
    expect(String(insertCalls[0].justification)).toContain(
      "bound to Patient Condition Flags, but none of them has ever read it",
    );
  });

  it("does not judge a bound set before read tracking has been live 7 days", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({
      deps: [{ value_set_id: "vs-1", consumer: "Patient Condition Flags" }],
      trackingStartedDaysAgo: 2,
      insertCalls,
    });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "COPD", 20)]);
    expect(result.dormancyFlagged).toBe(0);
  });

  it("leaves a set alone once it has been read", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({
      deps: [{ value_set_id: "vs-1", consumer: "Patient Condition Flags" }],
      reads: ["vs-1"],
      insertCalls,
    });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "COPD", 20)]);
    expect(result.dormancyFlagged).toBe(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("leaves a set alone when a safety alert cited it by name", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({
      alertFamilies: ["Allergy Conflict · Value Sets: Penicillin Class Drugs [rule1]"],
      insertCalls,
    });
    const result = await runValueSetDormancyPass(client, [
      vsRow("vs-1", "Penicillin Class Drugs", 20),
    ]);
    expect(result.dormancyFlagged).toBe(0);
  });

  it("leaves a set alone when it has an enabled use row (a chip, an alert, a care gap...)", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({ uses: ["Fall"], insertCalls });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "Fall", 20)]);
    expect(result.dormancyFlagged).toBe(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("leaves a set bound to the Safety Alerts Engine alone: it is read on an event and keeps no read record", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({
      deps: [{ value_set_id: "vs-1", consumer: "Safety Alerts Engine · Drug-Allergy" }],
      trackingStartedDaysAgo: 30,
      insertCalls,
    });
    const result = await runValueSetDormancyPass(client, [
      vsRow("vs-1", "Penicillin Class Drugs", 20),
    ]);
    expect(result.dormancyFlagged).toBe(0);
    expect(insertCalls).toHaveLength(0);
  });

  it("closes an open proposal for a set that has since come into use, and leaves the others open", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const client = makeClient({
      uses: ["Confusional state"],
      proposals: [
        { id: "req-used", target_value_set_id: "vs-1" },
        { id: "req-unused", target_value_set_id: "vs-2" },
      ],
      updates,
      insertCalls,
    });
    await runValueSetDormancyPass(client, [
      vsRow("vs-1", "Confusional state", 20),
      vsRow("vs-2", "Backache", 20),
    ]);
    expect(updates.map((u) => u.id)).toEqual(["req-used"]);
    expect(updates[0].patch).toMatchObject({ status: "kept" });
    expect(String(updates[0].patch.quality_gate_notes)).toContain("now in use");
  });

  it("leaves a set alone for 30 days after a steward chose Keep, then proposes again", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const recent = makeClient({ kept: [{ target_value_set_id: "vs-1", daysAgo: 5 }], insertCalls });
    expect(
      (await runValueSetDormancyPass(recent, [vsRow("vs-1", "Fever", 40)])).dormancyFlagged,
    ).toBe(0);
    const old = makeClient({ kept: [{ target_value_set_id: "vs-1", daysAgo: 45 }], insertCalls });
    expect((await runValueSetDormancyPass(old, [vsRow("vs-1", "Fever", 90)])).dormancyFlagged).toBe(
      1,
    );
  });

  it("skips a set with no published_at", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({ insertCalls });
    const result = await runValueSetDormancyPass(client, [vsRow("vs-1", "Weird", null)]);
    expect(result.dormancyFlagged).toBe(0);
  });

  it("does not file a second request while one is already open", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const client = makeClient({ openDeprecateRequests: new Set(["vs-1"]), insertCalls });
    await runValueSetDormancyPass(client, [vsRow("vs-1", "Chest pain", 20)]);
    expect(insertCalls).toHaveLength(0);
  });
});
