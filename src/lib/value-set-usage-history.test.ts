import { describe, expect, it } from "vitest";
import {
  alertHeadline,
  buildUsageEvents,
  valueSetsInAlert,
  whereUsed,
  type UsageAlertRow,
  type UsageDependencyRow,
  type UsageSetRow,
} from "@/lib/value-set-usage-history";

const sets: UsageSetRow[] = [
  {
    id: "s1",
    name: "High Acuity ED Presentations",
    oid: "2.16.1",
    status: "published",
    change_history: [
      {
        at: "2026-12-01T10:00:00Z",
        actor: "S.P.E.H.R. Terminology Services",
        change: "Status: draft → published",
      },
    ],
  },
  { id: "s2", name: "Anticoagulants", oid: "2.16.2", status: "published", change_history: [] },
  { id: "s3", name: "Unused Set", oid: null, status: "published", change_history: [] },
  { id: "s4", name: "A Draft", oid: null, status: "draft", change_history: [] },
];

const deps: UsageDependencyRow[] = [
  {
    id: "d1",
    consumer: "Safety Alerts Engine",
    consumer_file: "src/lib/safety-alerts-engine.ts",
    purpose: "rule3-high-acuity",
    lookup_mode: "by_name",
    value_set_name: "High-Acuity ED Presentations",
    value_set_id: "s1",
    updated_at: "2026-12-08T09:00:00Z",
    created_at: "2026-11-01T00:00:00Z",
    custom_value_sets: { id: "s1", name: "High Acuity ED Presentations" },
  },
  {
    id: "d2",
    consumer: "Auto Doc",
    consumer_file: null,
    purpose: "waiting",
    lookup_mode: null,
    value_set_name: "Not Yet Authored",
    value_set_id: null,
    updated_at: null,
    created_at: "2026-11-01T00:00:00Z",
    custom_value_sets: null,
  },
];

const alerts: UsageAlertRow[] = [
  {
    id: "a1",
    created_at: "2026-12-08T11:00:00Z",
    mrn: "MRN-1",
    kind: "Clinical-Acuity",
    rule_id: "rule3-high-acuity",
    family:
      "🔴 High-Acuity Presentation — immediate physician review required · Value Sets: High-Acuity ED Presentations [rule3-high-acuity:394659003] (Acute coronary syndrome)",
  },
  {
    id: "a2",
    created_at: "2026-12-08T12:00:00Z",
    mrn: "MRN-2",
    kind: "Drug",
    rule_id: "rule2-anticoag-bleed",
    family: "Bleed risk · Value Sets: Anticoagulants, NSAIDs [rule2-anticoag-bleed:1] (x)",
  },
  {
    id: "a3",
    created_at: "2026-12-08T12:30:00Z",
    mrn: "MRN-3",
    kind: "Drug",
    rule_id: "other",
    family: "No value sets here [x:1] (y)",
  },
];

describe("alert text", () => {
  it("reads the value sets an alert cites", () => {
    expect(valueSetsInAlert(alerts[0].family)).toEqual(["High-Acuity ED Presentations"]);
    expect(valueSetsInAlert(alerts[1].family)).toEqual(["Anticoagulants", "NSAIDs"]);
    expect(valueSetsInAlert(alerts[2].family)).toEqual([]);
    expect(valueSetsInAlert(null)).toEqual([]);
  });

  it("keeps the message and drops the suffixes", () => {
    expect(alertHeadline(alerts[0].family)).toBe(
      "🔴 High-Acuity Presentation — immediate physician review required",
    );
  });
});

describe("usage log", () => {
  const events = buildUsageEvents({ sets, deps, alerts });

  it("has runtime uses, bindings and lifecycle entries, newest first", () => {
    expect(events.map((e) => e.kind)).toEqual(["used", "used", "used", "bound", "lifecycle"]);
    const times = events.map((e) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("names the library set even when the rule called it something else", () => {
    const used = events.find((e) => e.kind === "used" && e.mrn === "MRN-1")!;
    expect(used.setName).toBe("High Acuity ED Presentations");
    expect(used.where).toBe("Safety Alerts Engine · High-acuity presentation");
  });

  it("does not log a consumer that is still waiting as a binding", () => {
    expect(events.filter((e) => e.kind === "bound")).toHaveLength(1);
  });
});

describe("where used", () => {
  const events = buildUsageEvents({ sets, deps, alerts });
  const rows = whereUsed({ sets, events, deps });

  it("lists every published set once, sets nothing reads first, drafts left out", () => {
    expect(rows.map((r) => r.setName)).toEqual([
      "Anticoagulants",
      "Unused Set",
      "High Acuity ED Presentations",
    ]);
  });

  it("counts the runtime uses and the last time", () => {
    const high = rows.find((r) => r.setName === "High Acuity ED Presentations")!;
    expect(high.runtimeUses).toBe(1);
    expect(high.lastUsed).toBe("2026-12-08T11:00:00Z");
    expect(high.consumers).toEqual([
      { where: "Safety Alerts Engine · src/lib/safety-alerts-engine.ts", how: "rule3-high-acuity" },
    ]);
    expect(rows.find((r) => r.setName === "Anticoagulants")!.consumers).toEqual([]);
  });
});
