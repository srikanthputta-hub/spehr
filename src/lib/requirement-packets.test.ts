/**
 * Requirement packets: the value sets spehr requires become work for the author, ahead of anything the sweep finds.
 */
import { describe, expect, it, vi } from "vitest";
import {
  BRIEF_VERSION,
  buildRequirementPacketRow,
  dependenciesNeedingPackets,
  readRequirement,
  runRequirementPacketPass,
  vsacReuseCandidates,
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
    expect(row.entry_checklist.join(" ")).toMatch(/our own definition/);
    expect(row.entry_checklist.join(" ")).not.toMatch(/import (it|that)|record its OID/i);
    expect(JSON.stringify(row.purpose)).not.toMatch(/Reuse an existing/);
    expect(row.consumer_ref.requirement.brief_v).toBe(BRIEF_VERSION);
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

describe("one pipeline: the pass files requests, adopts existing ones and asks VSAC first", () => {
  const vsacHit = (title: string, oid = "2.16.840.1.113762.1.4.1078.1244") => ({
    oid,
    name: title,
    title,
    publisher: "AHA",
    status: "active",
    version: "20260101",
  });
  const gateway = (hits: ReturnType<typeof vsacHit>[]) =>
    ({ search: async () => hits, retrieve: async () => ({}), stats: () => ({}) }) as never;

  it("files a request and a brief for a waiting consumer, once", async () => {
    const db = makeFakeDb({
      value_set_dependencies: [
        dep(),
        dep({ id: "other", value_set_name: "Hypertension", value_set_id: "x" }),
      ],
      vsac_authoring_packets: [],
      terminology_requests: [],
      custom_value_sets: [],
    });
    const first = await runRequirementPacketPass(db as never);
    expect(first).toMatchObject({ created: 1, requestsCreated: 1 });
    const [req] = db.tables.terminology_requests;
    expect(req).toMatchObject({
      requested_name: "Isolation Precaution Diagnoses",
      status: "awaiting_steward",
      priority: "high",
    });
    expect(req.justification).toMatch(/^Required by spehr:/);
    const [pk] = db.tables.vsac_authoring_packets;
    expect(pk.request_id).toBe(req.id);
    // a second cycle creates nothing more
    expect(await runRequirementPacketPass(db as never)).toMatchObject({
      created: 0,
      requestsCreated: 0,
    });
  });

  it("adopts an open request for the same name instead of filing a second one", async () => {
    const db = makeFakeDb({
      value_set_dependencies: [
        dep({
          value_set_name: "Cephalosporin Allergens",
          consumer: "Safety Alerts Engine · Drug-Allergy",
        }),
      ],
      vsac_authoring_packets: [],
      terminology_requests: [
        {
          id: "r-old",
          requesting_consumer: "Safety Alerts Engine · Drug-Allergy",
          requested_name: "Cephalosporin Allergens",
          request_type: "create",
          status: "clarification_needed",
          priority: "normal",
          umls_candidates: null,
        },
      ],
      custom_value_sets: [],
    });
    const out = await runRequirementPacketPass(db as never);
    expect(out.requestsCreated).toBe(0);
    expect(db.tables.terminology_requests).toHaveLength(1);
    expect(db.tables.terminology_requests[0]).toMatchObject({
      status: "awaiting_steward",
      priority: "high",
    });
    expect(db.tables.terminology_requests[0].umls_candidates).toBeTruthy();
    expect(db.tables.vsac_authoring_packets[0].request_id).toBe("r-old");
  });

  it("links a brief made before requests were part of this to its request", async () => {
    const brief = {
      id: "pk1",
      slug: "req-x",
      status: "ready_to_author",
      verification_status: "passed",
      title: "Isolation Precaution Diagnoses",
      request_id: null,
      consumer_ref: buildRequirementPacketRow(dep()).consumer_ref,
      reuse_candidates: [],
    };
    const db = makeFakeDb({
      value_set_dependencies: [dep()],
      vsac_authoring_packets: [brief],
      terminology_requests: [],
      custom_value_sets: [],
    });
    const out = await runRequirementPacketPass(db as never);
    expect(out).toMatchObject({ adopted: 1, requestsCreated: 1, created: 0 });
    expect(db.tables.vsac_authoring_packets[0].request_id).toBe(
      db.tables.terminology_requests[0].id,
    );
  });

  it("checks VSAC before anything is authored and records what it already has", async () => {
    const db = makeFakeDb({
      value_set_dependencies: [dep({ value_set_name: "CT Abdomen and Pelvis" })],
      vsac_authoring_packets: [],
      terminology_requests: [],
      custom_value_sets: [],
    });
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    (db as unknown as { rpc: unknown }).rpc = rpc;
    const out = await runRequirementPacketPass(db as never, {
      vsac: gateway([vsacHit("CT Abdomen and Pelvis"), vsacHit("Unrelated knee study", "1.2.3")]),
    });
    expect(out).toMatchObject({ vsacChecked: 1, vsacFound: 1 });
    const patch = (
      rpc.mock.calls as unknown as Array<
        [string, { p_patch: { reuse_candidates: Array<{ oid: string }> } }]
      >
    )[0][1].p_patch;
    expect(patch.reuse_candidates.map((c) => c.oid)).toEqual(["2.16.840.1.113762.1.4.1078.1244"]);
  });

  it("does not search VSAC again within a week", async () => {
    const row = buildRequirementPacketRow(dep());
    row.consumer_ref.requirement.vsac_checked_at = new Date().toISOString();
    row.consumer_ref.requirement.vsac_check_v = 3;
    const db = makeFakeDb({
      value_set_dependencies: [dep()],
      vsac_authoring_packets: [
        {
          id: "pk1",
          status: "draft",
          verification_status: "pending",
          request_id: "r1",
          reuse_candidates: [],
          ...row,
        },
      ],
      terminology_requests: [
        {
          id: "r1",
          requested_name: row.title,
          request_type: "create",
          status: "awaiting_steward",
          priority: "high",
          umls_candidates: {},
        },
      ],
      custom_value_sets: [],
    });
    const search = vi.fn(async () => []);
    const out = await runRequirementPacketPass(db as never, { vsac: { search } as never });
    expect(out.vsacChecked).toBe(0);
    expect(search).not.toHaveBeenCalled();
  });
});

describe("older briefs are rewritten, not left telling the author to import", () => {
  it("rewrites the purpose and checklist of a brief written with the old wording, and asks for re-verification", async () => {
    const old = buildRequirementPacketRow(dep());
    old.consumer_ref.requirement.brief_v = undefined;
    old.entry_checklist = [
      "Search VSAC for a published value set that already is X. If one fits, do not author a new one: record its OID.",
    ];
    const db = makeFakeDb({
      value_set_dependencies: [dep()],
      vsac_authoring_packets: [
        {
          id: "pk1",
          status: "ready_to_author",
          verification_status: "passed",
          request_id: "r1",
          reuse_candidates: [],
          ...old,
        },
      ],
      terminology_requests: [
        {
          id: "r1",
          requested_name: old.title,
          request_type: "create",
          status: "awaiting_steward",
          priority: "high",
          umls_candidates: {},
        },
      ],
      custom_value_sets: [],
    });
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    (db as unknown as { rpc: unknown }).rpc = rpc;
    await runRequirementPacketPass(db as never);
    const call = (
      rpc.mock.calls as unknown as Array<
        [
          string,
          {
            p_patch: {
              entry_checklist: string[];
              consumer_ref: { requirement: { brief_v: number } };
            };
          },
        ]
      >
    ).find((c) => c[0] === "packet_update_fields");
    expect(call?.[1].p_patch.entry_checklist.join(" ")).toMatch(/our own definition/);
    expect(call?.[1].p_patch.consumer_ref.requirement.brief_v).toBe(BRIEF_VERSION);
  });
});

describe("what VSAC already has", () => {
  it("calls only an exact title a candidate; a longer title is only a possible match, listed after", () => {
    const found = vsacReuseCandidates("Ischemic Stroke", [
      {
        oid: "2.16.840.1.113762.1.4.1300.1-20260715",
        name: "x",
        title: "Acute Ischemic Stroke Maintenance Medications",
        publisher: "Sim",
        status: "active",
      },
      {
        oid: "2.16.840.1.113883.3.117.1.7.1.247-20210220",
        name: "x",
        title: "Ischemic Stroke",
        publisher: "Joint Commission",
        status: "active",
      },
    ]);
    expect(found.map((c) => [c.oid, c.fit])).toEqual([
      ["2.16.840.1.113883.3.117.1.7.1.247", "candidate"],
      ["2.16.840.1.113762.1.4.1300.1", "check_in_vsac"],
    ]);
  });

  it("strips the version VSAC appends to a catalog OID", () => {
    const found = vsacReuseCandidates("CAP Pneumonia Diagnostic", [
      {
        oid: "2.16.840.1.113762.1.4.1264.24-20241214",
        name: "CAP Pneumonia Diagnostic",
        title: "CAP Pneumonia Diagnostic",
        publisher: "University of Utah, Division of Epidemiology",
        status: "active",
      },
    ]);
    expect(found.map((c) => c.oid)).toEqual(["2.16.840.1.113762.1.4.1264.24"]);
    expect(found[0].fit).toBe("candidate");
  });

  it("keeps only active published sets whose title carries the requested name", () => {
    const found = vsacReuseCandidates("CT Abdomen and Pelvis", [
      {
        oid: "2.16.1",
        name: "CT Abdomen and Pelvis",
        title: "CT Abdomen and Pelvis",
        publisher: "CMS",
        status: "active",
      },
      {
        oid: "2.16.2",
        name: "Retired CT",
        title: "CT Abdomen and Pelvis",
        publisher: "CMS",
        status: "retired",
      },
      { oid: "2.16.3", name: "Knee", title: "Knee MRI", publisher: "X", status: "active" },
      {
        oid: "bad oid",
        name: "CT Abdomen and Pelvis",
        title: "CT Abdomen and Pelvis",
        publisher: "X",
        status: "active",
      },
    ]);
    expect(found.map((c) => c.oid)).toEqual(["2.16.1"]);
    expect(found[0].fit).toBe("candidate");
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
