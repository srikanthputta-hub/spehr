import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENTRY_PURPOSE_FIELDS,
  PACKET_PATCH_KEYS,
  PACKET_STATUSES,
  PACKET_TRANSITIONS,
  PacketApiError,
  SETUP_MISSING_REASON,
  TERMINAL_STATUSES,
  attentionReason,
  authored,
  authoredStatusLabel,
  beingVerified,
  buildEntrySteps,
  entrySpecToMarkdown,
  isMigrationMissingError,
  isToAuthor,
  isTransitionAllowed,
  markAuthored,
  needsAttention,
  normalizePacket,
  packetMode,
  ruleCodeSystem,
  ruleOf,
  ruleText,
  sanitizePatch,
  toAuthor,
  transitionBlockers,
  verificationSetupMissing,
  type PacketStatus,
  type VsacPacket,
} from "./vsac-packets";
import { diffCodeSets } from "./vsac-import";
import { ENTRY_RULE_LINES, intensionalRuleLines } from "./vsac-chrome-guide";
import { parseSystemAdminSearch } from "./system-admin-search";

const rpcMock = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpcMock(...a), from: () => ({}) },
}));

function makePacket(over: Partial<VsacPacket> = {}): VsacPacket {
  return normalizePacket({
    id: "11111111-1111-1111-1111-111111111111",
    slug: "anticoagulants",
    status: "ready_to_author",
    priority: "high",
    patient_impact: 12,
    title: "Anticoagulants (ingredient level)",
    consumer: "Safety Rule 2",
    consumer_ref: {
      dependency_names: ["Anticoagulants"],
      dependency_ids: ["dep-1"],
      files: ["safety-alerts-engine.ts"],
    },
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
    verification_status: "passed",
    verified_at: "2026-12-02T00:00:00Z",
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

/** A packet that is fully eligible for To author. */
const eligible = (over: Partial<VsacPacket> = {}) =>
  makePacket({
    clinical_questions: [],
    status: "ready_to_author",
    verification_status: "passed",
    ...over,
  });

describe("buildEntrySteps (generated from the fields, never from entry_checklist)", () => {
  const p = eligible();
  const steps = buildEntrySteps(p);

  it("is pure and ignores the stored entry_checklist", () => {
    expect(steps).toEqual(
      buildEntrySteps(eligible({ entry_checklist: ["something else entirely"] })),
    );
    expect(steps.join("\n")).not.toContain("something else entirely");
    expect(steps.join("\n")).not.toContain("Enter the name");
  });

  it("follows the entry order and ends with save-as-draft then Mark as authored", () => {
    expect(steps[0]).toBe("Open the VSAC Authoring Tool and create a new value set.");
    expect(steps[1]).toBe('Name it exactly "Anticoagulants (ingredient level)".');
    expect(steps[2]).toContain("Clinical Focus");
    expect(steps[3]).toContain("Data Element Scope");
    expect(steps[4]).toContain("Inclusion Criteria");
    expect(steps[5]).toContain("Exclusion Criteria");
    expect(steps[6]).toBe("Set the code system to RxNorm (RxNorm 2026-11-02).");
    expect(steps[7]).toBe(
      "Set the definition type to Extensional: every code is added explicitly.",
    );
    expect(steps[8]).toMatch(/^Add the 2 codes listed under Codes \(1 IN\)\./);
    expect(steps[steps.length - 2]).toBe(
      "Save the value set in VSAC as a draft. Do not submit it or publish it.",
    );
    expect(steps[steps.length - 1]).toBe('Click "Mark as authored" on this page.');
    expect(steps).toHaveLength(11);
  });

  it("refers to the page's own block labels, so they cannot drift", () => {
    for (const [, vsacName, block] of ENTRY_PURPOSE_FIELDS) {
      expect(steps.join("\n")).toContain(
        `Enter the ${vsacName} purpose field exactly as shown under "${block}".`,
      );
    }
  });

  it("changes with the fields", () => {
    const g = buildEntrySteps({
      ...p,
      definition_type: "grouping",
      grouping_oids: ["1.2.3", "4.5"],
      codes: [],
    });
    expect(g.join("\n")).toContain("Grouping and include these value set OIDs: 1.2.3, 4.5.");
    expect(g.join("\n")).not.toContain("Add the");
    const one = buildEntrySteps({ ...p, title: "Renamed", codes: [p.codes[0]] });
    expect(one[1]).toBe('Name it exactly "Renamed".');
    expect(one[8]).toMatch(/^Add the 1 code listed/);
  });

  it("never mentions excluded or unverified codes, reuse, steward, import or binding", () => {
    const text = steps.join("\n").toLowerCase();
    for (const w of [
      "excluded",
      "unverified",
      "reuse",
      "steward",
      "import",
      "bind",
      "clinical question",
    ]) {
      expect(text).not.toContain(w);
    }
  });

  it("tells the agent not to submit or publish and never to verify", () => {
    const text = steps.join("\n");
    expect(text).toContain("Do not submit it or publish it.");
    expect(text.toLowerCase()).not.toMatch(/verif|cross-check|check in vsac/);
  });
});

describe("entrySpecToMarkdown (the plain Markdown view of a To-author page)", () => {
  const md = entrySpecToMarkdown(eligible());

  it("orders sections: name, system+version, definition, purposes, codes, steps", () => {
    const order = [
      "## 1. Value set name",
      "## 2. Code system and version",
      "## 3. Definition type",
      "## 4. Purpose",
      "## 5. Codes",
      "## 6. Steps",
    ];
    const idx = order.map((h) => md.indexOf(h));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it("opens with the four-line rule box", () => {
    expect(md).toContain("> Enter exactly what is listed.");
    expect(md).toContain("> Then click Mark as authored.");
    expect(md.indexOf("> Enter exactly")).toBeLessThan(md.indexOf("## 1."));
  });

  it("lays codes out as a code | display | note table, escaping pipes", () => {
    expect(md).toContain("| Code | Display | Note |");
    expect(md).toContain("| 1364430 | apixaban | TTY IN; level ingredient |");
    expect(md).toContain("| 1599538 | heparin \\| porcine | pipe in display |");
  });

  it("contains NOTHING beyond the entry spec", () => {
    const rich = eligible({
      notes: "SECRET-NOTE",
      consumer: "SECRET-CONSUMER",
      excluded_codes: [{ code: "EXC-1", display: "EXC-DISPLAY", reason: "r" }],
      unverified_codes: [{ code: "UNV-1", display: "UNV-DISPLAY", note: "n" }],
    });
    const m = entrySpecToMarkdown(rich);
    for (const leak of [
      "SECRET-NOTE",
      "SECRET-CONSUMER",
      "EXC-1",
      "EXC-DISPLAY",
      "UNV-1",
      "UNV-DISPLAY",
      "NSAIDs",
      "2.16.840.1.113762.1.4.1200.168",
      "Include reversal agents",
      "Rules for any agent",
    ]) {
      expect(m).not.toContain(leak);
    }
  });

  it("never truncates", () => {
    const long = "x".repeat(2000);
    expect(
      entrySpecToMarkdown(eligible({ codes: [{ code: "1", display: long, validated: true }] })),
    ).toContain(long);
  });

  it("flags a code with validated=false inside the codes table", () => {
    const m = entrySpecToMarkdown(
      eligible({ codes: [{ code: "5", display: "x", validated: false }] }),
    );
    expect(m).toMatch(/\| 5 \| x \| NOT VALIDATED — CHECK IN VSAC/);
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

  it("treats a missing or unrecognised verification_status as NOT verified (null)", () => {
    expect(normalizePacket({ status: "ready_to_author" }).verification_status).toBeNull();
    expect(normalizePacket({ verification_status: "PASSED" }).verification_status).toBeNull();
    expect(normalizePacket({ verification_status: "ok" }).verification_status).toBeNull();
    expect(normalizePacket({ verification_status: "passed" }).verification_status).toBe("passed");
  });

  it("normalises the verification jsonb defensively", () => {
    const p = normalizePacket({
      verification_status: "failed",
      verification: {
        checked_at: "2026-12-03T00:00:00Z",
        failures: ["Code 1 is inactive in RxNorm", 5],
        warnings: ["display differs"],
        checks: [
          { name: "codes_active", ok: false, severity: "error", detail: "1 inactive" },
          "junk",
        ],
        last_error: "503 from RxNav",
      },
      verified_at: "2026-12-03T00:00:00Z",
      authored_at: null,
    });
    expect(p.verification.failures).toEqual(["Code 1 is inactive in RxNorm"]);
    expect(p.verification.warnings).toEqual(["display differs"]);
    expect(p.verification.checks).toHaveLength(1);
    expect(p.verification.checks[0]).toMatchObject({ name: "codes_active", ok: false });
    expect(p.verification.last_error).toBe("503 from RxNav");
    expect(normalizePacket({ verification: "nope" }).verification.failures).toEqual([]);
    expect(p.authored_at).toBeNull();
  });

  it("only treats validated === true as validated", () => {
    expect(normalizePacket({ codes: [{ code: "1", display: "x" }] }).codes[0].validated).toBe(
      false,
    );
  });
});

describe("board selectors", () => {
  const mk = (slug: string, status: PacketStatus, over: Partial<VsacPacket> = {}) =>
    eligible({ slug, id: slug, title: slug, status, ...over });
  const slugs = (l: VsacPacket[]) => l.map((p) => p.slug);

  it("To author requires status ready_to_author AND verification_status passed", () => {
    const all = [
      mk("ok", "ready_to_author", { verification_status: "passed" }),
      mk("pending", "ready_to_author", { verification_status: "pending" }),
      mk("failed", "ready_to_author", { verification_status: "failed" }),
      mk("missing", "ready_to_author", { verification_status: null }),
      mk("draft-passed", "draft", { verification_status: "passed" }),
      mk("needs-passed", "needs_clinical_decision", { verification_status: "passed" }),
      mk("authoring-passed", "authoring_in_vsac", { verification_status: "passed" }),
      mk("published-passed", "published", { verification_status: "passed" }),
      mk("withdrawn-passed", "withdrawn", { verification_status: "passed" }),
    ];
    expect(slugs(toAuthor(all))).toEqual(["ok"]);
  });

  it("every (status x verification) combination except ready+passed is excluded", () => {
    for (const status of PACKET_STATUSES) {
      for (const v of ["pending", "passed", "failed", null] as const) {
        const included = isToAuthor(mk("x", status, { verification_status: v }));
        expect(included).toBe(status === "ready_to_author" && v === "passed");
      }
    }
  });

  it("a packet row without verification_status (migration not applied) is not verified", () => {
    const raw = normalizePacket({ slug: "a", title: "A", status: "ready_to_author", codes: [] });
    expect(isToAuthor(raw)).toBe(false);
    expect(toAuthor([raw])).toEqual([]);
    expect(verificationSetupMissing([raw])).toBe(true);
    expect(needsAttention([raw]).map((p) => p.slug)).toEqual(["a"]);
    expect(attentionReason(raw).headline).toBe(SETUP_MISSING_REASON);
  });

  it("an open clinical question keeps even a passed packet out of To author", () => {
    const open = [
      {
        id: "q",
        question: "?",
        decision: null,
        rationale: null,
        decided_by: null,
        decided_at: null,
      },
    ];
    const p = mk("q", "ready_to_author", { clinical_questions: open });
    expect(isToAuthor(p)).toBe(false);
    expect(attentionReason(p).headline).toMatch(/1 clinical question is undecided/);
    expect(needsAttention([p])).toHaveLength(1);
  });

  it("sorts To author by priority (error first), patient impact desc, then title", () => {
    const list = [
      mk("b-low", "ready_to_author", { priority: "low", patient_impact: 900, title: "b-low" }),
      mk("normal-small", "ready_to_author", {
        priority: "normal",
        patient_impact: 1,
        title: "normal-small",
      }),
      mk("high-small", "ready_to_author", {
        priority: "high",
        patient_impact: 2,
        title: "high-small",
      }),
      mk("high-big", "ready_to_author", {
        priority: "high",
        patient_impact: 50,
        title: "high-big",
      }),
      mk("error-zero", "ready_to_author", {
        priority: "error",
        patient_impact: 0,
        title: "error-zero",
      }),
      mk("tie-b", "ready_to_author", { priority: "normal", patient_impact: 1, title: "Bravo" }),
      mk("tie-a", "ready_to_author", { priority: "normal", patient_impact: 1, title: "Alpha" }),
    ];
    expect(slugs(toAuthor(list))).toEqual([
      "error-zero",
      "high-big",
      "high-small",
      "tie-a",
      "tie-b",
      "normal-small",
      "b-low",
    ]);
  });

  it("does not mutate its input", () => {
    const list = [
      mk("a", "ready_to_author", { priority: "low" }),
      mk("b", "ready_to_author", { priority: "error" }),
    ];
    const copy = [...list];
    toAuthor(list);
    expect(list).toEqual(copy);
  });

  it("Authored lists the five authored statuses, newest first, and nothing else", () => {
    const list = [
      mk("old", "authoring_in_vsac", { authored_at: "2026-12-01T00:00:00Z" }),
      mk("new", "submitted_for_steward", { authored_at: "2026-12-03T00:00:00Z" }),
      mk("mid", "published", { authored_at: "2026-12-02T00:00:00Z" }),
      mk("imp", "imported", { authored_at: "2026-11-30T00:00:00Z" }),
      mk("bnd", "bound", { authored_at: "2026-11-29T00:00:00Z" }),
      mk("ready", "ready_to_author"),
      mk("draft", "draft"),
      mk("rej", "rejected"),
      mk("wd", "withdrawn"),
    ];
    expect(slugs(authored(list))).toEqual(["new", "mid", "old", "imp", "bnd"]);
  });

  it("labels authored statuses plainly", () => {
    expect(authoredStatusLabel("authoring_in_vsac")).toBe("Authored, awaiting publish");
    expect(authoredStatusLabel("submitted_for_steward")).toBe("Authored, awaiting publish");
    expect(authoredStatusLabel("published")).toBe("Published");
    expect(authoredStatusLabel("imported")).toBe("Imported");
    expect(authoredStatusLabel("bound")).toBe("Bound");
  });

  it("splits everything else into being-verified and needs-attention (terminal and authored excluded)", () => {
    const failed = mk("failed", "ready_to_author", {
      verification_status: "failed",
      verification: {
        checked_at: null,
        checks: [],
        failures: ["Code 9 is inactive"],
        warnings: [],
        last_error: null,
      },
    });
    const list = [
      mk("ok", "ready_to_author"),
      mk("pending", "ready_to_author", { verification_status: "pending" }),
      failed,
      mk("draft", "draft", { verification_status: "pending" }),
      mk("ncd", "needs_clinical_decision", { verification_status: "pending" }),
      mk("auth", "authoring_in_vsac"),
      mk("rej", "rejected"),
      mk("wd", "withdrawn"),
    ];
    expect(slugs(beingVerified(list))).toEqual(["pending"]);
    expect(slugs(needsAttention(list)).sort()).toEqual(["draft", "failed", "ncd"]);
    // every non-terminal, non-authored packet lands in exactly one of the three lists
    const seen = [...toAuthor(list), ...beingVerified(list), ...needsAttention(list)];
    expect(new Set(slugs(seen)).size).toBe(seen.length);
    expect(attentionReason(failed)).toEqual({
      headline: "Verification failed.",
      details: ["Code 9 is inactive"],
    });
  });

  it("explains a pending packet that hit a transient error", () => {
    const p = mk("p", "ready_to_author", {
      verification_status: "pending",
      verification: {
        checked_at: null,
        checks: [],
        failures: [],
        warnings: [],
        last_error: "RxNav 503",
      },
    });
    expect(attentionReason(p).details[0]).toContain("RxNav 503");
  });

  it("picks the page by the same gate: only to_author gets the entry spec", () => {
    expect(packetMode(mk("a", "ready_to_author"))).toBe("to_author");
    expect(packetMode(mk("a", "ready_to_author", { verification_status: "failed" }))).toBe(
      "attention",
    );
    expect(packetMode(mk("a", "ready_to_author", { verification_status: null }))).toBe("attention");
    expect(packetMode(mk("a", "draft", { verification_status: "passed" }))).toBe("attention");
    expect(packetMode(mk("a", "published"))).toBe("authored");
    expect(packetMode(mk("a", "withdrawn"))).toBe("closed");
  });

  it("verification setup is missing when any row lacks the column", () => {
    expect(verificationSetupMissing([mk("a", "draft")])).toBe(false);
    expect(
      verificationSetupMissing([mk("a", "draft"), mk("b", "draft", { verification_status: null })]),
    ).toBe(true);
    expect(verificationSetupMissing([])).toBe(false);
  });
});

describe("transitionBlockers and verification", () => {
  it("blocks ready_to_author -> authoring_in_vsac unless verification passed", () => {
    expect(transitionBlockers(eligible(), "authoring_in_vsac")).toEqual([]);
    for (const v of ["pending", "failed"] as const) {
      expect(
        transitionBlockers(eligible({ verification_status: v }), "authoring_in_vsac")[0],
      ).toContain(v);
    }
    expect(
      transitionBlockers(eligible({ verification_status: null }), "authoring_in_vsac")[0],
    ).toMatch(/not set up/);
  });
});

describe("markAuthored", () => {
  beforeEach(() => rpcMock.mockReset());

  it("calls packet_mark_authored with trimmed author, actor and optional note", async () => {
    rpcMock.mockResolvedValue({
      data: { id: "x", slug: "s", status: "authoring_in_vsac", verification_status: "passed" },
      error: null,
    });
    const out = await markAuthored({
      packetId: "abc",
      author: "  Claude in Chrome ",
      actor: "Admin A",
      note: "  done ",
    });
    expect(rpcMock).toHaveBeenCalledWith("packet_mark_authored", {
      p_packet_id: "abc",
      p_author: "Claude in Chrome",
      p_actor: "Admin A",
      p_note: "done",
    });
    expect(out.status).toBe("authoring_in_vsac");
  });

  it("sends a blank note as null", async () => {
    rpcMock.mockResolvedValue({ data: [{ id: "x", status: "authoring_in_vsac" }], error: null });
    await markAuthored({ packetId: "abc", author: "A", actor: "B", note: "   " });
    expect(rpcMock.mock.calls[0][1].p_note).toBeNull();
  });

  it("rejects a blank or over-long author without calling the database", async () => {
    await expect(markAuthored({ packetId: "a", author: "   ", actor: "x" })).rejects.toThrow(
      /who authored/,
    );
    await expect(
      markAuthored({ packetId: "a", author: "y".repeat(201), actor: "x" }),
    ).rejects.toThrow(/too long/);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("surfaces the database's message, and flags a missing function as setup", async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: "packet is not verified" } });
    await expect(markAuthored({ packetId: "a", author: "A", actor: "x" })).rejects.toThrow(
      "packet is not verified",
    );
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.packet_mark_authored",
      },
    });
    const err = await markAuthored({ packetId: "a", author: "A", actor: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(PacketApiError);
    expect(err.migrationMissing).toBe(true);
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
  it("accepts view=attention and forces the autoterm location; a packet link wins", () => {
    expect(parseSystemAdminSearch({ view: "attention" })).toEqual({
      tab: "dictionary",
      subtab: "autoterm",
      view: "attention",
    });
    expect(parseSystemAdminSearch({ view: "attention", packet: "nsaids" })).toEqual({
      tab: "dictionary",
      subtab: "autoterm",
      packet: "nsaids",
    });
    expect(parseSystemAdminSearch({ view: "other" })).toEqual({});
  });
  it("keeps plain tab/subtab params", () => {
    expect(parseSystemAdminSearch({ tab: "dictionary", subtab: "matrix" })).toEqual({
      tab: "dictionary",
      subtab: "matrix",
    });
  });
});

describe("promotion fields on a packet (consumer_ref.promotion / rule / dependency_ids)", () => {
  const RULE = {
    type: "descendant-or-self",
    code: "38341003",
    display: "Hypertension",
    expansion_total: 2105,
  };
  const ruleBase = {
    status: "ready_to_author",
    verification_status: "passed",
    title: "Hypertension",
    code_system: "SNOMED CT",
    code_system_version: "SNOMED CT International 20260701",
    definition_type: "intensional",
    codes: [],
    consumer_ref: { dependency_names: [], dependency_ids: ["d1"], files: [], rule: RULE },
  };
  const rulePacket = (over: Record<string, unknown> = {}) =>
    normalizePacket({ ...makePacket(), ...ruleBase, ...over });

  it("normalizePacket keeps the rule, the promotion and the dependency ids, and drops junk", () => {
    const p = normalizePacket({
      ...makePacket(),
      consumer_ref: {
        dependency_ids: ["d1", 5],
        rule: RULE,
        promotion: { status: "blocked", reason: "why", checked_at: "2026-12-04T00:00:00Z", x: 1 },
      },
    });
    expect(p.consumer_ref.dependency_ids).toEqual(["d1"]);
    expect(p.consumer_ref.rule).toEqual(RULE);
    expect(p.consumer_ref.promotion).toEqual({
      status: "blocked",
      reason: "why",
      checked_at: "2026-12-04T00:00:00Z",
      notes: null,
    });
    const junk = normalizePacket({
      ...makePacket(),
      consumer_ref: { rule: { type: "child-of", code: "1" }, promotion: { status: "weird" } },
    });
    expect(junk.consumer_ref.rule).toBeUndefined();
    expect(junk.consumer_ref.promotion).toBeUndefined();
  });

  it("needs attention shows the blocked reason as 'Waiting for a person: <reason>'", () => {
    const p = normalizePacket({
      ...makePacket(),
      status: "draft",
      clinical_questions: [],
      consumer_ref: {
        promotion: {
          status: "blocked",
          reason:
            "Seed codes are unrelated to the need (azithromycin (2193)); a person must review the request.",
          checked_at: "2026-12-04T00:00:00Z",
        },
      },
    });
    expect(attentionReason(p)).toEqual({
      headline:
        "Waiting for a person: Seed codes are unrelated to the need (azithromycin (2193)); a person must review the request.",
      details: [],
    });
    expect(needsAttention([p])).toEqual([p]);
    // a promoted (not blocked) draft keeps the ordinary wording
    const promoted = normalizePacket({
      ...makePacket(),
      status: "draft",
      clinical_questions: [],
      consumer_ref: { promotion: { status: "promoted", checked_at: "2026-12-04T00:00:00Z" } },
    });
    expect(attentionReason(promoted).headline).toBe("Draft: not yet moved to Ready to author.");
  });

  it("a rule packet carries what VSAC should report: the US Edition total, the difference, and a list", () => {
    const expected = {
      international: {
        edition: "SNOMED CT International 20260701",
        total: 2,
        codes: [
          { code: "235595009", display: "Gastroesophageal reflux disease" },
          { code: "230314007", display: "Sandifer syndrome" },
        ],
      },
      us: {
        edition: "SNOMED CT US Edition 20260901",
        total: 3,
        codes: [
          { code: "235595009", display: "Gastroesophageal reflux disease" },
          { code: "230314007", display: "Sandifer syndrome" },
          {
            code: "15926471000119109",
            display: "Diaphragmatic hernia with gastroesophageal reflux disease",
          },
        ],
      },
      us_only: [
        {
          code: "15926471000119109",
          display: "Diaphragmatic hernia with gastroesophageal reflux disease",
        },
      ],
    };
    const p = rulePacket({
      consumer_ref: { dependency_ids: ["d1"], rule: { ...RULE, expected } },
    });
    expect(p.consumer_ref.rule?.expected).toEqual(expected);
    // the step names the VSAC number, the difference and the stop condition
    const step = buildEntrySteps(p).find((x) => x.includes("Trial Expansion")) ?? "";
    expect(step).toContain("VSAC should report 3 concepts");
    expect(step).toContain("US Edition adds 1: 15926471000119109");
    expect(step).toContain("If the count differs, stop and report it.");
    // printable ASCII only, so the agent can read it into any field
    expect(/^[\x20-\x7e]*$/.test(step)).toBe(true);
    // and the markdown page lists the codes to compare with
    const md = entrySpecToMarkdown(p);
    expect(md).toContain("Expected expansion");
    expect(md).toContain("15926471000119109");
    expect(md).not.toContain("NOT VALIDATED");
  });

  it("a rule packet without a recorded expansion keeps the old wording and no Trial Expansion step", () => {
    const p = rulePacket();
    expect(p.consumer_ref.rule?.expected).toBeUndefined();
    const step = buildEntrySteps(p).find((x) => x.includes("Trial Expansion")) ?? "";
    expect(step).toContain("The rule expanded to 2105 concept(s) when it was checked.");
  });

  it("junk in the expected expansion is dropped, a partial code list is never trusted", () => {
    const p = rulePacket({
      consumer_ref: {
        rule: {
          ...RULE,
          expected: {
            international: { edition: "x", total: 3, codes: [{ code: "1", display: "a" }] },
            us: { edition: "y", total: -1 },
          },
        },
      },
    });
    const e = p.consumer_ref.rule?.expected;
    expect(e?.international.total).toBe(3);
    expect(e?.international.codes).toBeUndefined(); // 1 listed, 3 claimed: not a complete list
    expect(e?.us).toBeNull();
    expect(
      normalizePacket({ ...makePacket(), consumer_ref: { rule: { ...RULE, expected: "nope" } } })
        .consumer_ref.rule?.expected,
    ).toBeUndefined();
  });

  it("ruleOf only applies to an intensional packet", () => {
    expect(ruleOf(rulePacket())).toEqual(RULE);
    expect(ruleOf(rulePacket({ definition_type: "extensional" }))).toBeNull();
    expect(ruleText(RULE)).toBe("descendants (including self) of 38341003 Hypertension");
  });

  it("buildEntrySteps presents an intensional rule: Intensional definition, SNOMEDCT, the rule; no code table", () => {
    const steps = buildEntrySteps(rulePacket());
    const text = steps.join("\n");
    expect(text).toContain("Set the code system to SNOMEDCT (SNOMED CT International 20260701).");
    expect(text).toContain("Set the definition type to Intensional definition.");
    expect(text).toContain(
      "Add this rule: descendants (including self) of 38341003 Hypertension. Enter the rule only. Do not add individual codes.",
    );
    expect(text).not.toMatch(/No codes are listed|Add the \d+ code/);
    expect(steps[0]).toBe("Open the VSAC Authoring Tool and create a new value set.");
    // save as draft, then (when the page records an expansion) check it with Trial Expansion, then mark
    expect(steps.at(-3)).toContain("Save the value set in VSAC as a draft");
    expect(steps.at(-2)).toContain("Trial Expansion");
    expect(steps.at(-1)).toBe('Click "Mark as authored" on this page.');
    // an extensional packet is unchanged
    expect(buildEntrySteps(eligible()).join("\n")).not.toContain("Intensional definition");
  });

  it("a rule over another code system is entered under THAT system, never as SNOMEDCT", () => {
    for (const s of ["SNOMED CT", "SNOMEDCT", "SNOMED CT International", "", null])
      expect(ruleCodeSystem(s)).toBe("SNOMEDCT");
    expect(ruleCodeSystem("ICD-10-CM")).toBe("ICD-10-CM");
    const icd = rulePacket({
      title: "Type 2 diabetes",
      code_system: "ICD-10-CM",
      code_system_version: "UMLS 2026AB (ICD10CM)",
      consumer_ref: {
        dependency_names: [],
        dependency_ids: ["d1"],
        files: [],
        rule: { ...RULE, code: "E11", display: "Type 2 diabetes mellitus", expansion_total: 121 },
      },
    });
    const text = buildEntrySteps(icd).join("\n");
    expect(text).toContain("Set the code system to ICD-10-CM (UMLS 2026AB (ICD10CM)).");
    expect(text).not.toContain("SNOMEDCT");
    const md = entrySpecToMarkdown(icd);
    expect(md).toContain("- Code system: ICD-10-CM");
    expect(md).not.toContain("SNOMEDCT");
  });

  it("entrySpecToMarkdown shows a Rule section and the four-line rule-box wording, no code table", () => {
    const md = entrySpecToMarkdown(rulePacket());
    for (const line of intensionalRuleLines()) expect(md).toContain(`> ${line}`);
    for (const line of ENTRY_RULE_LINES)
      if (!intensionalRuleLines().includes(line)) expect(md).not.toContain(`> ${line}`);
    expect(md).toContain("- Intensional definition");
    expect(md).toContain("## 5. Rule");
    expect(md).toContain("- Code system: SNOMEDCT");
    expect(md).toContain("- Rule: descendants (including self) of 38341003 Hypertension");
    expect(md).toContain("- Concepts in the rule: 2105");
    expect(md).not.toContain("| Code | Display | Note |");
  });
});
