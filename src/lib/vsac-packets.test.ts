import { describe, expect, it } from "vitest";
import {
  INBOX_GROUPS,
  PACKET_PATCH_KEYS,
  PACKET_STATUSES,
  PACKET_TRANSITIONS,
  TERMINAL_STATUSES,
  UNVERIFIED_LABEL,
  compareInbox,
  effectiveChecklist,
  groupPacketsForInbox,
  isMigrationMissingError,
  isTransitionAllowed,
  normalizePacket,
  packetToJson,
  packetToMarkdown,
  sanitizePatch,
  transitionBlockers,
  type PacketStatus,
  type VsacPacket,
} from "./vsac-packets";
import { diffCodeSets } from "./vsac-import";
import { parseSystemAdminSearch } from "./system-admin-search";

function makePacket(over: Partial<VsacPacket> = {}): VsacPacket {
  return normalizePacket({
    id: "11111111-1111-1111-1111-111111111111",
    slug: "anticoagulants",
    status: "ready_to_author",
    priority: "high",
    patient_impact: 12,
    title: "Anticoagulants (ingredient level)",
    consumer: "Safety Rule 2",
    consumer_ref: { dependency_names: ["Anticoagulants"], files: ["safety-alerts-engine.ts"] },
    purpose: {
      clinical_focus: "Drugs that thin the blood",
      data_element_scope: "Medication ingredient",
      inclusion_criteria: "Systemic anticoagulants",
      exclusion_criteria: "Topical agents",
    },
    code_system: "RxNorm",
    code_system_version: "RxNorm 2026-11-02",
    definition_type: "extensional",
    codes: [
      { code: "1364430", display: "apixaban", tty: "IN", level: "ingredient", validated: true },
      { code: "1599538", display: "heparin | porcine", note: "pipe in display", validated: true },
    ],
    excluded_codes: [{ code: "161", display: "acetaminophen", reason: "Not an anticoagulant" }],
    unverified_codes: [{ code: "999", display: "mystery drug", note: "could not verify" }],
    reuse_candidates: [
      {
        oid: "2.16.840.1.113762.1.4.1200.168",
        name: "NSAIDs",
        steward: "NLM",
        expansion_size: 40,
        fit: "partial",
        note: "contains acetaminophen",
      },
    ],
    clinical_questions: [
      {
        id: "q1",
        question: "Include reversal agents?",
        options: ["yes", "no"],
        decision: null,
        rationale: null,
        decided_by: null,
        decided_at: null,
      },
      {
        id: "q2",
        question: "Include antiplatelets?",
        decision: "no",
        rationale: "Different class",
        decided_by: "Dr A",
        decided_at: "2026-12-01T10:00:00Z",
      },
    ],
    entry_checklist: ["Enter the name", "Enter the codes"],
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  });
}

describe("PACKET_TRANSITIONS (contract state machine)", () => {
  it("matches the contract exactly", () => {
    expect(PACKET_TRANSITIONS).toEqual({
      draft: ["needs_clinical_decision", "ready_to_author", "withdrawn"],
      needs_clinical_decision: ["ready_to_author", "withdrawn"],
      ready_to_author: ["authoring_in_vsac", "needs_clinical_decision", "withdrawn"],
      authoring_in_vsac: ["submitted_for_steward", "ready_to_author", "withdrawn"],
      submitted_for_steward: ["published", "authoring_in_vsac", "rejected"],
      published: ["imported"],
      imported: ["bound"],
      bound: [],
      rejected: [],
      withdrawn: [],
    });
  });

  it("covers every status and only references real statuses", () => {
    expect(Object.keys(PACKET_TRANSITIONS).sort()).toEqual([...PACKET_STATUSES].sort());
    for (const targets of Object.values(PACKET_TRANSITIONS)) {
      for (const t of targets) expect(PACKET_STATUSES).toContain(t);
    }
  });

  it("terminal statuses have no exits", () => {
    for (const s of TERMINAL_STATUSES) expect(PACKET_TRANSITIONS[s]).toEqual([]);
  });

  it("cannot skip steps (e.g. draft -> published, authoring -> imported)", () => {
    expect(isTransitionAllowed("draft", "published")).toBe(false);
    expect(isTransitionAllowed("ready_to_author", "published")).toBe(false);
    expect(isTransitionAllowed("authoring_in_vsac", "published")).toBe(false);
    expect(isTransitionAllowed("published", "bound")).toBe(false);
    expect(isTransitionAllowed("submitted_for_steward", "imported")).toBe(false);
  });
});

describe("transitionBlockers", () => {
  it("allows a clean move with no blockers", () => {
    expect(
      transitionBlockers(makePacket({ status: "ready_to_author" }), "authoring_in_vsac"),
    ).toEqual([]);
  });

  it("explains a move that the state machine does not allow", () => {
    const b = transitionBlockers(makePacket({ status: "draft" }), "published");
    expect(b).toHaveLength(1);
    expect(b[0]).toMatch(/Not an allowed move from Draft/);
  });

  it("final statuses cannot move at all", () => {
    for (const s of TERMINAL_STATUSES) {
      const b = transitionBlockers(makePacket({ status: s }), "draft");
      expect(b[0]).toMatch(/final/);
    }
  });

  it("blocks ready_to_author while clinical questions are undecided", () => {
    const p = makePacket({ status: "needs_clinical_decision" });
    const b = transitionBlockers(p, "ready_to_author");
    expect(b.join(" ")).toMatch(/1 clinical question is still undecided/);
    const decided = makePacket({
      status: "needs_clinical_decision",
      clinical_questions: p.clinical_questions.map((q) => ({
        ...q,
        decision: q.decision ?? "yes",
      })),
    });
    expect(transitionBlockers(decided, "ready_to_author")).toEqual([]);
  });

  it("does not block moving back to ready_to_author from authoring because of questions", () => {
    expect(
      transitionBlockers(makePacket({ status: "authoring_in_vsac" }), "ready_to_author"),
    ).toEqual([]);
  });

  it("published needs oid, steward, author, and a different steward and author", () => {
    const base = { status: "submitted_for_steward" as PacketStatus };
    expect(transitionBlockers(makePacket(base), "published").length).toBe(3);
    expect(
      transitionBlockers(
        makePacket({ ...base, vsac_oid: "2.16.1.2", vsac_steward: "Pat", authored_by: "pat " }),
        "published",
      ).join(" "),
    ).toMatch(/same name/);
    expect(
      transitionBlockers(
        makePacket({ ...base, vsac_oid: "2.16.1.2", vsac_steward: "Pat", authored_by: "Sam" }),
        "published",
      ),
    ).toEqual([]);
  });

  it("published rejects a malformed OID", () => {
    const b = transitionBlockers(
      makePacket({
        status: "submitted_for_steward",
        vsac_oid: "abc",
        vsac_steward: "P",
        authored_by: "S",
      }),
      "published",
    );
    expect(b.join(" ")).toMatch(/not a valid OID/);
  });

  it("imported needs custom_value_set_id", () => {
    expect(transitionBlockers(makePacket({ status: "published" }), "imported").join(" ")).toMatch(
      /Import/,
    );
    expect(
      transitionBlockers(makePacket({ status: "published", custom_value_set_id: "x" }), "imported"),
    ).toEqual([]);
  });

  it('bound needs bound ids or a "no consumer:" note', () => {
    expect(transitionBlockers(makePacket({ status: "imported" }), "bound").length).toBe(1);
    expect(
      transitionBlockers(makePacket({ status: "imported", bound_dependency_ids: ["a"] }), "bound"),
    ).toEqual([]);
    expect(
      transitionBlockers(
        makePacket({ status: "imported", notes: "No consumer: lab set" }),
        "bound",
      ),
    ).toEqual([]);
    expect(
      transitionBlockers(makePacket({ status: "imported", notes: "some other note" }), "bound")
        .length,
    ).toBe(1);
  });
});

describe("packetToMarkdown", () => {
  const md = packetToMarkdown(makePacket());

  it("orders sections the way VSAC asks", () => {
    const order = [
      "## 1. Value set name",
      "## 2. Purpose",
      "## 3. Code system and version",
      "## 4. Definition type",
      "## 5. Codes to enter",
      "## 6. Excluded codes",
      "## 7. Unverified codes",
      "## 8. Reuse candidates",
      "## 9. Clinical questions",
      "## 10. VSAC entry checklist",
      "## 11. Result recorded after VSAC",
    ];
    const idx = order.map((h) => md.indexOf(h));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it("contains all four purpose fields", () => {
    expect(md).toContain("### Clinical focus\nDrugs that thin the blood");
    expect(md).toContain("### Data element scope\nMedication ingredient");
    expect(md).toContain("### Inclusion criteria\nSystemic anticoagulants");
    expect(md).toContain("### Exclusion criteria\nTopical agents");
  });

  it("lays the code list out as a code | display | note table, escaping pipes", () => {
    expect(md).toContain("| Code | Display | Note |");
    expect(md).toContain("| 1364430 | apixaban | TTY IN; level ingredient |");
    expect(md).toContain("| 1599538 | heparin \\| porcine | pipe in display |");
  });

  it("lists excluded codes with reasons", () => {
    expect(md).toContain("| 161 | acetaminophen | Not an anticoagulant |");
  });

  it("labels unverified codes and keeps them out of the codes table", () => {
    expect(md).toContain(`| 999 | mystery drug | could not verify | ${UNVERIFIED_LABEL} |`);
    const codesSection = md.slice(md.indexOf("## 5."), md.indexOf("## 6."));
    expect(codesSection).not.toContain("999");
  });

  it("flags a code with validated=false inside the codes table", () => {
    const m = packetToMarkdown(
      makePacket({ codes: [{ code: "5", display: "x", validated: false }] }),
    );
    expect(m).toMatch(/\| 5 \| x \| NOT VALIDATED — CHECK IN VSAC/);
  });

  it("includes reuse candidates and clinical questions with decisions and OPEN markers", () => {
    expect(md).toContain("2.16.840.1.113762.1.4.1200.168");
    expect(md).toContain("DECISION: **OPEN — stop and ask the human. Do not guess.**");
    expect(md).toContain("DECISION: no");
    expect(md).toContain("Rationale: Different class");
  });

  it("numbers the entry checklist and never truncates", () => {
    expect(md).toContain("1. Enter the name\n2. Enter the codes");
    const long = "x".repeat(2000);
    expect(
      packetToMarkdown(makePacket({ codes: [{ code: "1", display: long, validated: true }] })),
    ).toContain(long);
  });

  it("falls back to a generated checklist when none is stored", () => {
    const p = makePacket({ entry_checklist: [] });
    const { steps, generated } = effectiveChecklist(p);
    expect(generated).toBe(true);
    expect(steps.join("\n")).toMatch(/Leave the Unverified codes out/);
    expect(packetToMarkdown(p)).toContain("Do NOT enter any code in the Excluded codes table.");
  });

  it("states the agent safety rules at the top", () => {
    expect(md.indexOf("Rules for any agent")).toBeLessThan(md.indexOf("## 1."));
  });
});

describe("packetToJson", () => {
  it("is valid JSON carrying every authoring field in a stable order", () => {
    const j = JSON.parse(packetToJson(makePacket()));
    expect(j.schema).toBe("spehr.vsac_authoring_packet.v1");
    expect(Object.keys(j).slice(0, 4)).toEqual(["schema", "slug", "title", "status"]);
    expect(j.purpose.inclusion_criteria).toBe("Systemic anticoagulants");
    expect(j.codes).toHaveLength(2);
    expect(j.unverified_codes[0].code).toBe("999");
    expect(j.clinical_questions[1].decision).toBe("no");
    expect(j.entry_checklist).toEqual(["Enter the name", "Enter the codes"]);
  });
});

describe("normalizePacket", () => {
  it("survives an empty or malformed row", () => {
    const p = normalizePacket({ status: "nonsense", codes: "nope", purpose: null });
    expect(p.status).toBe("draft");
    expect(p.codes).toEqual([]);
    expect(p.purpose.clinical_focus).toBeNull();
    expect(p.priority).toBe("normal");
    expect(normalizePacket(null).clinical_questions).toEqual([]);
  });

  it("accepts checklist items given as objects", () => {
    const p = normalizePacket({ entry_checklist: ["a", { text: "b" }, { step: "c" }, 5] });
    expect(p.entry_checklist).toEqual(["a", "b", "c"]);
  });

  it("only treats validated === true as validated", () => {
    expect(normalizePacket({ codes: [{ code: "1", display: "x" }] }).codes[0].validated).toBe(
      false,
    );
  });
});

describe("Steward Inbox grouping and sorting", () => {
  const now = new Date("2026-12-03T00:00:00Z").getTime();
  const mk = (slug: string, status: PacketStatus, over: Partial<VsacPacket> = {}) =>
    makePacket({ slug, id: slug, status, ...over });

  it("puts each status in its group and drops closed packets", () => {
    const { groups, closedCount } = groupPacketsForInbox(
      [
        mk("a", "needs_clinical_decision"),
        mk("b", "ready_to_author"),
        mk("c", "authoring_in_vsac"),
        mk("d", "submitted_for_steward"),
        mk("e", "published"),
        mk("f", "imported"),
        mk("g", "bound", { review_due_at: "2026-12-01T00:00:00Z" }),
        mk("h", "bound", { review_due_at: "2027-12-01T00:00:00Z" }),
        mk("i", "rejected"),
        mk("j", "withdrawn"),
        mk("k", "draft"),
      ],
      now,
    );
    const by = Object.fromEntries(groups.map((g) => [g.id, g.packets.map((p) => p.slug)]));
    expect(by.needs_decision).toEqual(["a"]);
    expect(by.ready).toEqual(["b"]);
    expect(by.in_vsac.sort()).toEqual(["c", "d"]);
    expect(by.published).toEqual(["e"]);
    expect(by.imported).toEqual(["f"]);
    expect(by.review_due).toEqual(["g"]);
    expect(by.draft).toEqual(["k"]);
    expect(closedCount).toBe(3); // h (bound, not due), i, j
  });

  it("lists the groups in the required order", () => {
    expect(INBOX_GROUPS.map((g) => g.id).slice(0, 6)).toEqual([
      "needs_decision",
      "ready",
      "in_vsac",
      "published",
      "imported",
      "review_due",
    ]);
  });

  it("sorts by priority (error first), then patient impact, then age", () => {
    const list = [
      mk("low-big", "ready_to_author", { priority: "low", patient_impact: 900 }),
      mk("normal-small", "ready_to_author", { priority: "normal", patient_impact: 1 }),
      mk("high-small", "ready_to_author", { priority: "high", patient_impact: 2 }),
      mk("high-big", "ready_to_author", { priority: "high", patient_impact: 50 }),
      mk("error-zero", "ready_to_author", { priority: "error", patient_impact: 0 }),
    ];
    expect([...list].sort(compareInbox).map((p) => p.slug)).toEqual([
      "error-zero",
      "high-big",
      "high-small",
      "normal-small",
      "low-big",
    ]);
    const { groups } = groupPacketsForInbox(list, now);
    expect(groups.find((g) => g.id === "ready")!.packets.map((p) => p.slug)[0]).toBe("error-zero");
  });
});

describe("packetUpdateFields whitelist", () => {
  it("never lets status (or any non-whitelisted key) ride along", () => {
    const out = sanitizePatch({
      title: "x",
      status: "bound",
      vsac_oid: "1.2.3",
      custom_value_set_id: "abc",
      bound_dependency_ids: ["a"],
      notes: "n",
    });
    expect(Object.keys(out).sort()).toEqual(["notes", "title"]);
    expect(PACKET_PATCH_KEYS).not.toContain("status");
  });
});

describe("isMigrationMissingError", () => {
  it("recognises missing tables and functions", () => {
    expect(isMigrationMissingError({ code: "PGRST205", message: "x" })).toBe(true);
    expect(isMigrationMissingError({ code: "PGRST202", message: "x" })).toBe(true);
    expect(isMigrationMissingError({ code: "42P01", message: "x" })).toBe(true);
    expect(isMigrationMissingError({ code: "42883", message: "x" })).toBe(true);
    expect(
      isMigrationMissingError({
        message: "Could not find the table 'public.vsac_authoring_packets' in the schema cache",
      }),
    ).toBe(true);
  });
  it("does not treat ordinary RPC rejections as a missing migration", () => {
    expect(
      isMigrationMissingError({ code: "P0001", message: "Invalid transition draft -> bound" }),
    ).toBe(false);
    expect(isMigrationMissingError(null)).toBe(false);
  });
});

describe("diffCodeSets", () => {
  it("reports codes only on one side", () => {
    expect(diffCodeSets([{ code: "1" }, { code: "2" }], [{ code: "2" }, { code: "3" }])).toEqual({
      onlyInPacket: ["1"],
      onlyInVsac: ["3"],
      shared: 1,
    });
  });
});

describe("parseSystemAdminSearch", () => {
  it("falls back to nothing when params are absent or junk", () => {
    expect(parseSystemAdminSearch({})).toEqual({});
    expect(parseSystemAdminSearch({ tab: "nope", subtab: 5, packet: "Bad Slug!" })).toEqual({});
  });
  it("accepts a deep link and forces the dictionary > autoterm location", () => {
    expect(parseSystemAdminSearch({ packet: "nsaids" })).toEqual({
      tab: "dictionary",
      subtab: "autoterm",
      packet: "nsaids",
    });
  });
  it("keeps plain tab/subtab params", () => {
    expect(parseSystemAdminSearch({ tab: "dictionary", subtab: "matrix" })).toEqual({
      tab: "dictionary",
      subtab: "matrix",
    });
  });
});
