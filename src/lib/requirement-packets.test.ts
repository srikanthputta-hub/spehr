/**
 * Requirement packets: the value sets spehr requires become work for the author, ahead of anything the sweep finds.
 */
import { describe, expect, it, vi } from "vitest";
import {
  buildRequirementPacketRow,
  dependenciesNeedingPackets,
  readRequirement,
  runRequirementPacketPass,
} from "../../supabase/functions/_shared/requirement-packets";
import { verifyPacket } from "../../supabase/functions/_shared/vsac-packet-verification";
import { isToAuthor, normalizePacket, packetKind, requirementOf } from "./vsac-packets";
import { makeFakeDb } from "./test-support/fake-supabase";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: () => ({}) },
}));

const dep = (over: Record<string, unknown> = {}) => ({
  id: "11111111-aaaa-bbbb-cccc-000000000001",
  consumer: "Auto Admin — Isolation/Status Flags",
  consumer_file: "src/components/admissions/BedManagementBoard.tsx",
  value_set_name: "Isolation Precaution Diagnoses",
  lookup_mode: "by_name",
  required: true,
  purpose: "bed-board isolation badge",
  value_set_id: null,
  ...over,
});

describe("requirement packet row", () => {
  const row = buildRequirementPacketRow(dep());

  it("names the value set, the consumer and what to do, with VSAC-safe text and no codes", () => {
    expect(row.title).toBe("Isolation Precaution Diagnoses");
    expect(row.slug).toMatch(/^req-isolation-precaution-diagnoses-[a-f0-9]{8}$/);
    expect(row.codes).toEqual([]);
    expect(row.priority).toBe("high");
    expect(row.purpose.clinical_focus).toContain("Isolation Precaution Diagnoses");
    expect(JSON.stringify(row.purpose)).not.toMatch(/[^\x20-\x7e]/);
    expect(row.entry_checklist.join(" ")).toMatch(/Search VSAC/);
    expect(row.consumer_ref.dependency_ids).toEqual([dep().id]);
    expect(readRequirement(row.consumer_ref)).toMatchObject({
      dependency_id: dep().id,
      required: true,
    });
  });

  it("an optional consumer gets normal priority", () => {
    expect(buildRequirementPacketRow(dep({ required: false })).priority).toBe("normal");
  });
});

describe("which waiting consumers need a packet", () => {
  const deps = [
    dep(),
    dep({ id: "2", value_set_name: "Specialist Consult Triggers", required: false }),
    dep({ id: "3", value_set_name: "(dynamic: crosswalk enrichment, no fixed value set)" }),
    dep({ id: "4", value_set_name: "Hypertension" }),
    dep({ id: "5", value_set_name: "Sulfa Allergens" }),
    dep({ id: "6", value_set_name: "Isolation Precaution Diagnoses" }), // same name, second consumer file
  ];

  it("skips placeholders, published sets, handled-elsewhere names and duplicates; required first", () => {
    const out = dependenciesNeedingPackets(
      deps,
      [],
      new Set(["hypertension"]),
      (n) => n === "Sulfa Allergens",
    );
    expect(out.map((d) => d.value_set_name)).toEqual([
      "Isolation Precaution Diagnoses",
      "Specialist Consult Triggers",
    ]);
  });

  it("skips a consumer that already has a live packet, but not a withdrawn one", () => {
    const live = [
      { status: "ready_to_author", title: "x", consumer_ref: { dependency_ids: [deps[0].id] } },
    ];
    expect(dependenciesNeedingPackets([deps[0]], live, new Set()).length).toBe(0);
    const gone = [
      { status: "withdrawn", title: "x", consumer_ref: { dependency_ids: [deps[0].id] } },
    ];
    expect(dependenciesNeedingPackets([deps[0]], gone, new Set()).length).toBe(1);
  });
});

describe("verification of a brief", () => {
  const ctx = (found: string[]) =>
    ({
      lookupDependencies: async () => ({ ok: true as const, found }),
      nowIso: () => "2026-12-08T06:00:00Z",
    }) as never;
  const row = buildRequirementPacketRow(dep());

  it("passes when the consumer still waits and the text is publishable", async () => {
    const out = await verifyPacket(row as never, ctx([dep().id]));
    expect(out.kind).toBe("passed");
  });

  it("fails when the consumer no longer exists", async () => {
    const out = await verifyPacket(row as never, ctx([]));
    expect(out.kind).toBe("failed");
  });
});

describe("the pass", () => {
  it("creates a packet per waiting consumer and moves verified briefs to Ready to author", async () => {
    const db = makeFakeDb({
      value_set_dependencies: [
        dep(),
        dep({ id: "other", value_set_name: "Hypertension", value_set_id: "x" }),
      ],
      vsac_authoring_packets: [],
      custom_value_sets: [],
    });
    const first = await runRequirementPacketPass(db as never);
    expect(first.created).toBe(1);
    expect(db.tables.vsac_authoring_packets).toHaveLength(1);
    // a second cycle creates nothing more
    expect((await runRequirementPacketPass(db as never)).created).toBe(0);
  });
});

describe("the dashboard side", () => {
  const packet = (over: object = {}) =>
    normalizePacket({
      id: "p",
      slug: "req-x",
      source: "auto",
      status: "ready_to_author",
      verification_status: "passed",
      title: "Isolation Precaution Diagnoses",
      consumer_ref: buildRequirementPacketRow(dep()).consumer_ref,
      clinical_questions: [],
      ...over,
    } as never);

  it("a verified requirement brief is work to do, labelled as required by spehr", () => {
    const p = packet();
    expect(requirementOf(p)?.consumer).toContain("Isolation");
    expect(packetKind(p)).toBe("requirement");
    expect(isToAuthor(p)).toBe(true);
  });
});
