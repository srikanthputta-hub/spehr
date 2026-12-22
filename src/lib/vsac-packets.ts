/**
 * VSAC authoring packets (Phase 1 + 1b) — client module.
 *
 * Authority: the Phase 1 contract (data model, status state machine, RPC
 * names/signatures). The database migration is the real enforcer of every rule
 * in here; this module only mirrors the rules so the UI can enable/disable
 * buttons and explain *why*, and so the dashboard can serialize a packet for a
 * browser agent (Claude in Chrome) to read.
 *
 * IMPORTANT — identity: SPEHR has no real authentication. Every `actor` passed
 * to an RPC below is a CLAIMED free-text identity (the device-wide staff name
 * from `useActiveStaff("Admin")`). The "author must differ from steward" rule
 * therefore separates two typed names, not two verified people. Real
 * separation of duties happens in VSAC itself (its own author/steward roles).
 *
 * IMPORTANT — typing: until the generated `src/integrations/supabase/types.ts`
 * knows the new tables/RPCs, the untyped cast below is confined to THIS file.
 * Once the types are generated, delete `rpc`/`table` and use the typed client.
 *
 * IMPORTANT — verification: background verification (Phase 1b) is the ONLY thing that
 * makes a packet eligible to be shown as work. `toAuthor()` below is the single
 * selector for the agent-facing list and it requires status 'ready_to_author' AND
 * verification_status === 'passed'. A row without `verification_status` (migration not
 * applied yet) is NOT verified.
 *
 * IMPORTANT — writes: the ONLY writers in this file are the RPC wrappers.
 * `status` can only be changed by `packetTransition`, and the table is
 * SELECT-only for anon/authenticated. `packetUpdateFields` runtime-filters its
 * patch to the contract whitelist, so it cannot be used to change `status`.
 */
import { supabase } from "@/integrations/supabase/client";
import { isValidVsacOid } from "@/lib/value-set-registry";
import { ENTRY_RULE_LINES, intensionalRuleLines, revisionRuleLines } from "@/lib/vsac-chrome-guide";
// One shared implementation (same pattern as safety-alerts-matching.ts): the engine writes VSAC-safe
// text, and the page re-applies the same function so stray stored text still reads safe to the agent.
import { vsacSafeName, vsacSafeText } from "../../supabase/functions/_shared/vsac-safe-text";
import type { UseSpec } from "../../supabase/functions/_shared/value-set-uses";
import {
  readAuthoredContent,
  type AuthoredContent,
} from "../../supabase/functions/_shared/requirement-content";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const PACKET_STATUSES = [
  "draft",
  "needs_clinical_decision",
  "ready_to_author",
  "authoring_in_vsac",
  "submitted_for_steward",
  "published",
  "imported",
  "bound",
  "rejected",
  "withdrawn",
] as const;
export type PacketStatus = (typeof PACKET_STATUSES)[number];

export const PACKET_PRIORITIES = ["error", "high", "normal", "low"] as const;
export type PacketPriority = (typeof PACKET_PRIORITIES)[number];

export const VERIFICATION_STATUSES = ["pending", "passed", "failed"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** Written only by the background engine; the UI never writes it. */
export type PacketVerification = {
  checked_at: string | null;
  checks: Array<{ name: string; ok: boolean; severity: "error" | "warning"; detail: string }>;
  failures: string[];
  warnings: string[];
  last_error: string | null;
};

export type PacketSource = "seed" | "auto" | "manual";
export type DefinitionType = "extensional" | "intensional" | "grouping";

/** Only codes verified active belong here (`validated: false` is a defect to surface). */
export type PacketCode = {
  code: string;
  display: string;
  tty?: string | null;
  level?: string | null;
  note?: string | null;
  validated: boolean;
};
export type ExcludedCode = { code?: string | null; display: string; reason: string };
/** "Check in VSAC" — never mixed into `codes`. */
export type UnverifiedCode = { code?: string | null; display: string; note: string };
export type ReuseCandidate = {
  oid: string;
  name: string;
  steward?: string | null;
  code_system?: string | null;
  expansion_size?: number | null;
  fit: string;
  note: string;
};
export type ClinicalQuestion = {
  id: string;
  question: string;
  options?: string[] | null;
  decision: string | null;
  rationale: string | null;
  decided_by: string | null;
  decided_at: string | null;
};
export type PacketPurpose = {
  clinical_focus?: string | null;
  data_element_scope?: string | null;
  inclusion_criteria?: string | null;
  exclusion_criteria?: string | null;
};
/**
 * Set on a packet that is a NEW VERSION of an existing value set (the Auto Terminologist found the
 * set in the library or in authoring but it lacks codes the chart uses). `add_codes` is what the
 * engine proposed; the codes to enter are the packet's own `codes` once they are verified.
 */
export type PacketRevises = {
  oid: string;
  name: string;
  source: "library" | "packet" | null;
  add_codes: Array<{ code: string; display?: string }>;
};
/**
 * Written by the Auto Terminologist's promotion pass: "descendants and self of ONE SNOMED CT concept".
 * `expansion_total` is how many concepts that rule expanded to when it was checked.
 */
export type PacketRule = {
  type: "descendant-or-self";
  code: string;
  display: string;
  expansion_total: number | null;
  /** What the rule should expand to: as verified (International) and as VSAC reports it (US Edition). */
  expected?: PacketExpectedExpansion;
};
export type PacketExpectedSide = {
  edition: string;
  total: number;
  codes?: Array<{ code: string; display: string }>;
};
export type PacketExpectedExpansion = {
  international: PacketExpectedSide;
  us: PacketExpectedSide | null;
  us_only?: Array<{ code: string; display: string }>;
};
/**
 * Where the promotion pass left a draft: 'promoted' (codes or rule checked against the authority, now
 * waiting for verification) or 'blocked' (a person must act; `reason` says why).
 */
export type PacketPromotion = {
  status: "promoted" | "blocked";
  reason: string | null;
  checked_at: string | null;
  notes: string | null;
};
export type ConsumerRef = {
  dependency_names?: string[];
  dependency_ids?: string[];
  files?: string[];
  revises?: PacketRevises;
  rule?: PacketRule;
  promotion?: PacketPromotion;
  /** A requirement brief: the consumer in spehr that waits for this value set (see `requirementOf`). */
  requirement?: PacketRequirement;
  /** The content the Auto Terminologist authored for a requirement brief (see src/lib/packet-content.ts). */
  authored_content?: AuthoredContent;
  /**
   * What the set will drive once imported (a catalogue order, use-catalogue.ts). "Finish in SPEHR" wires it through
   * packet_link_use; read it with `readUseSpec`, which rejects a malformed one.
   */
  use?: UseSpec;
};

export type VsacPacket = {
  id: string;
  slug: string;
  request_id: string | null;
  source: PacketSource;
  status: PacketStatus;
  priority: PacketPriority;
  patient_impact: number;
  title: string;
  consumer: string | null;
  consumer_ref: ConsumerRef;
  purpose: PacketPurpose;
  code_system: string | null;
  code_system_version: string | null;
  definition_type: DefinitionType;
  grouping_oids: string[];
  codes: PacketCode[];
  excluded_codes: ExcludedCode[];
  unverified_codes: UnverifiedCode[];
  reuse_candidates: ReuseCandidate[];
  clinical_questions: ClinicalQuestion[];
  /** Ordered plain-language steps for the VSAC Authoring Tool. */
  entry_checklist: string[];
  vsac_oid: string | null;
  vsac_version: string | null;
  vsac_steward: string | null;
  authored_by: string | null;
  custom_value_set_id: string | null;
  bound_dependency_ids: string[];
  notes: string | null;
  version: number;
  review_due_at: string | null;
  /**
   * Background verification result. `null` means the column is missing from the row
   * (Phase 1b migration not applied) or holds something unrecognised: treated as NOT verified.
   */
  verification_status: VerificationStatus | null;
  verification: PacketVerification;
  verified_at: string | null;
  authored_at: string | null;
  created_at: string;
  updated_at: string;
};

export type TimelineEvent = {
  key: string;
  at: string;
  kind: "audit" | "decision";
  /** audit operation, or "decision" for terminology_decisions rows */
  operation: string;
  actor: string;
  summary: string;
  detail?: unknown;
};

// ---------------------------------------------------------------------------
// State machine (mirror of packet_transition; the DB is the enforcer)
// ---------------------------------------------------------------------------

export const PACKET_TRANSITIONS: Readonly<Record<PacketStatus, readonly PacketStatus[]>> = {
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
};

export const TERMINAL_STATUSES: readonly PacketStatus[] = ["bound", "rejected", "withdrawn"];

export const STATUS_LABELS: Record<PacketStatus, string> = {
  draft: "Draft",
  needs_clinical_decision: "Needs clinical decision",
  ready_to_author: "Ready to author",
  authoring_in_vsac: "Authoring in VSAC",
  submitted_for_steward: "Submitted for steward",
  published: "Published in VSAC",
  imported: "Imported",
  bound: "Bound",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** Plain-language label for the button that records a move to each status. */
export const TRANSITION_BUTTON_LABELS: Record<PacketStatus, string> = {
  draft: "Move back to Draft",
  needs_clinical_decision: "Move to Needs clinical decision",
  ready_to_author: "Mark Ready to author",
  authoring_in_vsac: "Record: authoring has started in VSAC",
  submitted_for_steward: "Record: submitted for steward review in VSAC",
  published: "Record: steward published it in VSAC",
  imported: "Mark Imported",
  bound: "Mark Bound",
  rejected: "Record: steward rejected it",
  withdrawn: "Withdraw this packet",
};

export function isPacketStatus(v: unknown): v is PacketStatus {
  return typeof v === "string" && (PACKET_STATUSES as readonly string[]).includes(v);
}

export function isTerminalStatus(s: PacketStatus): boolean {
  return TERMINAL_STATUSES.includes(s);
}

export function isTransitionAllowed(from: PacketStatus, to: PacketStatus): boolean {
  return PACKET_TRANSITIONS[from].includes(to);
}

export function isQuestionDecided(q: ClinicalQuestion): boolean {
  return typeof q.decision === "string" && q.decision.trim() !== "";
}

export function undecidedQuestions(p: Pick<VsacPacket, "clinical_questions">): ClinicalQuestion[] {
  return p.clinical_questions.filter((q) => !isQuestionDecided(q));
}

const NO_CONSUMER_RE = /^\s*no consumer:/i;
const SINGLE_OPERATOR_RE = /(^|\n)\s*single operator:\s*\S/i;
/**
 * Test-phase exception: one person may be both author and steward when the packet records why in a line starting
 * "single operator:". The database also requires the system setting `allow_single_operator_publish` to be on.
 */
export function hasSingleOperatorNote(notes: string | null | undefined): boolean {
  return !!notes && SINGLE_OPERATOR_RE.test(notes);
}
export function hasNoConsumerNote(notes: string | null | undefined): boolean {
  return !!notes && NO_CONSUMER_RE.test(notes);
}

/**
 * Why `to` cannot be recorded right now. Empty array = allowed. The first
 * entry is the primary explanation shown next to the disabled button. This
 * mirrors the preconditions in the contract; the DB re-checks all of them.
 */
export function transitionBlockers(
  p: Pick<
    VsacPacket,
    | "status"
    | "clinical_questions"
    | "vsac_oid"
    | "vsac_steward"
    | "authored_by"
    | "custom_value_set_id"
    | "bound_dependency_ids"
    | "notes"
    | "verification_status"
  >,
  to: PacketStatus,
  note?: string | null,
): string[] {
  if (p.status === to) return [`The packet is already ${STATUS_LABELS[to]}.`];
  if (isTerminalStatus(p.status)) {
    return [`${STATUS_LABELS[p.status]} is final: no further status changes are possible.`];
  }
  if (!isTransitionAllowed(p.status, to)) {
    const next = PACKET_TRANSITIONS[p.status].map((s) => STATUS_LABELS[s]).join(", ");
    return [
      `Not an allowed move from ${STATUS_LABELS[p.status]}. From here the only moves are: ${next}.`,
    ];
  }
  const out: string[] = [];
  if (
    to === "ready_to_author" &&
    (p.status === "draft" || p.status === "needs_clinical_decision")
  ) {
    const open = undecidedQuestions(p);
    if (open.length > 0) {
      out.push(
        `${open.length} clinical question${open.length === 1 ? " is" : "s are"} still undecided. Record a decision for each first.`,
      );
    }
  }
  if (to === "authoring_in_vsac" && p.status === "ready_to_author") {
    if (p.verification_status !== "passed") {
      out.push(
        p.verification_status === null
          ? "Background verification is not set up in the database yet."
          : `Background verification has not passed (it is ${p.verification_status}).`,
      );
    }
  }
  if (to === "published") {
    if (!p.vsac_oid) out.push("Record the VSAC OID first (VSAC result section).");
    else if (!isValidVsacOid(p.vsac_oid)) out.push("The recorded VSAC OID is not a valid OID.");
    if (!p.vsac_steward) out.push("Record the VSAC steward first.");
    if (!p.authored_by) out.push("Record who authored it in VSAC first.");
    if (
      p.vsac_steward &&
      p.authored_by &&
      p.vsac_steward.trim().toLowerCase() === p.authored_by.trim().toLowerCase() &&
      !hasSingleOperatorNote(p.notes) &&
      !hasSingleOperatorNote(note)
    ) {
      out.push(
        'The VSAC steward and the author are the same name. VSAC requires a different person to approve. For a single operator in the test phase, put a note starting "single operator:" in the status note.',
      );
    }
  }
  if (to === "imported" && !p.custom_value_set_id) {
    out.push("Import the value set by OID first (Import by OID section).");
  }
  if (to === "bound" && p.bound_dependency_ids.length === 0 && !hasNoConsumerNote(p.notes)) {
    out.push(
      'Bind at least one consumer dependency, or record a note starting "no consumer:" (Binding section).',
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Board selectors (client-side, pure). The dashboard shows exactly two lists:
// "To author" (verified work) and "Authored". Everything else is background.
// ---------------------------------------------------------------------------

/** Statuses that appear in the Authored list: a person or agent has authored it in VSAC. */
export const AUTHORED_STATUSES: readonly PacketStatus[] = [
  "authoring_in_vsac",
  "submitted_for_steward",
  "published",
  "imported",
  "bound",
];

export function isAuthoredStatus(s: PacketStatus): boolean {
  return AUTHORED_STATUSES.includes(s);
}

/** Authored packets with nothing left to author: published in VSAC, imported into spehr, or bound to a consumer. */
export function isFinishedStatus(s: PacketStatus): boolean {
  return s === "published" || s === "imported" || s === "bound";
}

const PRIORITY_RANK: Record<PacketPriority, number> = { error: 0, high: 1, normal: 2, low: 3 };

/** Priority (error first), then patient impact (highest first), then title. */
export function compareToAuthor(a: VsacPacket, b: VsacPacket): number {
  const pr = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
  if (pr !== 0) return pr;
  const imp = (b.patient_impact ?? 0) - (a.patient_impact ?? 0);
  if (imp !== 0) return imp;
  return a.title.localeCompare(b.title, "en");
}

/**
 * THE gate for the agent-facing list. A packet is work to do only when it is
 * ready to author AND background verification passed (and, belt and braces, no
 * clinical question is still open). A packet whose `verification_status` is
 * missing (Phase 1b migration not applied) is NOT verified.
 */
export function isToAuthor(p: VsacPacket): boolean {
  return (
    p.status === "ready_to_author" &&
    p.verification_status === "passed" &&
    undecidedQuestions(p).length === 0 &&
    packetHasUse(p)
  );
}

/**
 * A value set is authored to be used, not to fill the library. A packet has a use when something in spehr is waiting for
 * it (a consumer dependency matched to it, `consumer_ref.dependency_ids`) or when it revises a set that already exists.
 * Mirrored in supabase/functions/_shared/auto-terminologist-cycle.ts (`packetHasUse`), which holds a packet back from
 * Ready to author for the same reason.
 */
export function packetHasUse(p: Pick<VsacPacket, "consumer_ref">): boolean {
  const ref = p.consumer_ref;
  if (!ref) return false;
  if (Array.isArray(ref.dependency_ids) && ref.dependency_ids.length > 0) return true;
  return !!ref.revises;
}

/** Verified and ready, but nothing in spehr is waiting for it: held back until a consumer is declared. */
export function isWaitingForUse(p: VsacPacket): boolean {
  return (
    p.status === "ready_to_author" &&
    p.verification_status === "passed" &&
    undecidedQuestions(p).length === 0 &&
    !packetHasUse(p)
  );
}

/** Verified work to do, sorted by priority (error first), patient impact desc, title. */
export function toAuthor(packets: readonly VsacPacket[]): VsacPacket[] {
  return packets.filter(isToAuthor).sort(compareToAuthor);
}

/** Authored in VSAC (and onward), newest first. */
export function authored(packets: readonly VsacPacket[]): VsacPacket[] {
  const when = (p: VsacPacket) => new Date(p.authored_at ?? p.updated_at).getTime() || 0;
  return packets.filter((p) => isAuthoredStatus(p.status)).sort((a, b) => when(b) - when(a));
}

/** Ready to author and waiting for the engine's verdict (or retrying after a transient error). */
export function isBeingVerified(p: VsacPacket): boolean {
  return p.status === "ready_to_author" && p.verification_status === "pending";
}

export function beingVerified(packets: readonly VsacPacket[]): VsacPacket[] {
  return packets.filter(isBeingVerified);
}

/**
 * Every other non-terminal packet: neither work to do, nor authored, nor just
 * waiting on the engine. Human-only view.
 */
export function needsAttention(packets: readonly VsacPacket[]): VsacPacket[] {
  return packets
    .filter(
      (p) =>
        !isTerminalStatus(p.status) &&
        !isAuthoredStatus(p.status) &&
        !isToAuthor(p) &&
        !isBeingVerified(p),
    )
    .sort(compareToAuthor);
}

/** True when any row lacks `verification_status`: the Phase 1b migration is not applied. */
export function verificationSetupMissing(packets: readonly VsacPacket[]): boolean {
  return packets.some((p) => p.verification_status === null);
}

export const SETUP_MISSING_REASON =
  "Setup not finished: background verification is not available in the database yet.";

export type AttentionReason = { headline: string; details: string[] };

/** Why a packet is in the "needs attention" view, in plain language. */
export function attentionReason(p: VsacPacket): AttentionReason {
  const open = undecidedQuestions(p);
  const promotion = p.consumer_ref?.promotion;
  if (promotion?.status === "blocked") {
    // The Auto Terminologist could not prepare this draft and says why; nothing else can move it.
    return {
      headline: `Waiting for a person: ${promotion.reason?.trim() || "no reason recorded."}`,
      details: open.map((q) => q.question),
    };
  }
  if (open.length > 0) {
    return {
      headline: `${open.length} clinical question${open.length === 1 ? " is" : "s are"} undecided.`,
      details: open.map((q) => q.question),
    };
  }
  if (p.status === "draft") {
    return { headline: "Draft: not yet moved to Ready to author.", details: [] };
  }
  if (p.status === "needs_clinical_decision") {
    return { headline: "All questions are decided. Mark it Ready to author.", details: [] };
  }
  if (p.status === "ready_to_author") {
    if (p.verification_status === null) return { headline: SETUP_MISSING_REASON, details: [] };
    if (p.verification_status === "failed") {
      return {
        headline: "Verification failed.",
        details:
          p.verification.failures.length > 0 ? p.verification.failures : ["No reason recorded."],
      };
    }
    if (isWaitingForUse(p)) {
      return {
        headline: "Held: nothing in spehr will use this value set yet.",
        details: [
          "Value sets are authored to be used, not to fill the library.",
          `Declare the consumer first: add a waiting dependency named "${p.title}" for the feature that will read it. It moves to To author on the next sweep.`,
        ],
      };
    }
    if (p.verification_status === "pending") {
      return {
        headline: "Being verified in the background.",
        details: p.verification.last_error
          ? [`The last check did not finish (${p.verification.last_error}). It retries on its own.`]
          : [],
      };
    }
  }
  return { headline: STATUS_LABELS[p.status], details: [] };
}

export type PacketMode = "to_author" | "authored" | "attention" | "closed";

/**
 * Which page a packet gets. Only "to_author" renders the agent-facing entry spec, and it is
 * decided by the same `isToAuthor` gate as the board list.
 */
export function packetMode(p: VsacPacket): PacketMode {
  if (isToAuthor(p)) return "to_author";
  if (isAuthoredStatus(p.status)) return "authored";
  if (isTerminalStatus(p.status)) return "closed";
  return "attention";
}

/** Plain chip text for the Authored list. */
export function authoredStatusLabel(s: PacketStatus): string {
  switch (s) {
    case "authoring_in_vsac":
    case "submitted_for_steward":
      return "Authored, awaiting publish";
    case "published":
      return "Published";
    case "imported":
      return "Imported";
    case "bound":
      return "Bound";
    default:
      return STATUS_LABELS[s];
  }
}

// ---------------------------------------------------------------------------
// Normalization (rows come back as jsonb; never trust shape)
// ---------------------------------------------------------------------------

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const objArr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    : [];

function checklistItem(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const t = o.text ?? o.step ?? o.label ?? o.instruction;
    return typeof t === "string" ? t : null;
  }
  return null;
}

function normalizeVerification(raw: unknown): PacketVerification {
  const v = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    checked_at: str(v.checked_at),
    checks: objArr(v.checks).map((c) => ({
      name: String(c.name ?? ""),
      ok: c.ok === true,
      severity: c.severity === "warning" ? ("warning" as const) : ("error" as const),
      detail: String(c.detail ?? ""),
    })),
    failures: strArr(v.failures),
    warnings: strArr(v.warnings),
    last_error: str(v.last_error),
  };
}

function normalizeRevises(raw: unknown): { revises?: PacketRevises } {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const oid = (str(r.oid) ?? "").trim();
  if (!oid) return {};
  return {
    revises: {
      oid,
      name: String(r.name ?? ""),
      source: r.source === "library" || r.source === "packet" ? r.source : null,
      add_codes: objArr(r.add_codes)
        .map((c) => {
          const display = str(c.display);
          return { code: String(c.code ?? ""), ...(display ? { display } : {}) };
        })
        .filter((c) => c.code),
    },
  };
}

function normalizeRule(raw: unknown): { rule?: PacketRule } {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const code = (str(r.code) ?? "").trim();
  if (r.type !== "descendant-or-self" || !code) return {};
  const expected = normalizeExpected(r.expected);
  return {
    rule: {
      type: "descendant-or-self",
      code,
      display: (str(r.display) ?? "").trim(),
      expansion_total:
        typeof r.expansion_total === "number" && Number.isFinite(r.expansion_total)
          ? r.expansion_total
          : null,
      ...(expected ? { expected } : {}),
    },
  };
}

function normalizeExpectedSide(raw: unknown): PacketExpectedSide | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const total = r.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;
  const codes = normalizeCodePairs(r.codes);
  return {
    edition: (str(r.edition) ?? "").trim(),
    total,
    ...(codes && codes.length === total ? { codes } : {}),
  };
}

function normalizeCodePairs(raw: unknown): Array<{ code: string; display: string }> | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => ({ code: (str(c.code) ?? "").trim(), display: (str(c.display) ?? "").trim() }))
    .filter((c) => c.code);
}

function normalizeExpected(raw: unknown): PacketExpectedExpansion | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const international = normalizeExpectedSide(r.international);
  if (!international) return null;
  const usOnly = normalizeCodePairs(r.us_only);
  return {
    international,
    us: normalizeExpectedSide(r.us),
    ...(usOnly && usOnly.length > 0 ? { us_only: usOnly } : {}),
  };
}

/**
 * What VSAC should report for a rule packet: the US Edition total when known (VSAC's SNOMEDCT is the US
 * Edition), else the verified International total. Null when the packet records neither.
 */
export function expectedVsacTotal(rule: PacketRule): number | null {
  return rule.expected?.us?.total ?? rule.expected?.international.total ?? rule.expansion_total;
}

/** Plain sentences telling an author what the Trial Expansion should show. Printable ASCII only. */
export function expectedExpansionLines(rule: PacketRule): string[] {
  const e = rule.expected;
  if (!e) {
    return rule.expansion_total !== null
      ? [`The rule expanded to ${rule.expansion_total} concept(s) when it was checked.`]
      : [];
  }
  const lines: string[] = [];
  const vsac = e.us ?? e.international;
  lines.push(
    `VSAC should report ${vsac.total} concept${vsac.total === 1 ? "" : "s"} for this rule (${vsac.edition || "SNOMED CT"}).`,
  );
  if (e.us && e.us.total !== e.international.total) {
    const extra = (e.us_only ?? []).map((c) => vsacSafeText(`${c.code} ${c.display}`.trim()));
    lines.push(
      `The International edition checked by SPEHR has ${e.international.total}; the US Edition adds ${e.us.total - e.international.total}${extra.length > 0 ? `: ${extra.join("; ")}` : ""}. That difference is expected.`,
    );
  }
  return lines;
}

function normalizePromotion(raw: unknown): { promotion?: PacketPromotion } {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  if (r.status !== "promoted" && r.status !== "blocked") return {};
  return {
    promotion: {
      status: r.status,
      reason: str(r.reason),
      checked_at: str(r.checked_at),
      notes: str(r.notes),
    },
  };
}

/**
 * The "descendants and self of one concept" rule of an INTENSIONAL packet, or null. A rule on a packet
 * of any other definition type is not shown as one: the page then falls back to the code table.
 */
export function ruleOf(p: Pick<VsacPacket, "consumer_ref" | "definition_type">): PacketRule | null {
  return p.definition_type === "intensional" ? (p.consumer_ref?.rule ?? null) : null;
}

/**
 * The code system a rule packet is entered under. A SNOMED CT rule (the only kind that existed) keeps the
 * VSAC tool's own name for it, "SNOMEDCT"; a rule over another system (ICD-10-CM, MedDRA) names that
 * system, so the page never tells a person to enter an ICD-10-CM rule as SNOMEDCT.
 */
export function ruleCodeSystem(system: string | null | undefined): string {
  const s = (system ?? "").trim();
  return !s || /^snomed/i.test(s.replace(/[^a-z0-9]/gi, "")) ? "SNOMEDCT" : s;
}

/** "descendants (including self) of 38341003 Hypertension" */
export function ruleText(rule: Pick<PacketRule, "code" | "display">): string {
  return `descendants (including self) of ${rule.code}${rule.display ? ` ${rule.display}` : ""}`;
}

/** A packet either orders a new value set or is a new version of one that already exists. */
export type PacketKind = "new" | "revision" | "requirement";

/** 'requirement' for a brief that spehr needs, 'revision' when `consumer_ref.revises.oid` is set, else 'new'. */
export function packetKind(p: Pick<VsacPacket, "consumer_ref">): PacketKind {
  if (requirementOf(p)) return "requirement";
  return revisionOf(p) ? "revision" : "new";
}

export type PacketRequirement = {
  dependency_id: string;
  consumer: string;
  consumer_file: string | null;
  lookup_mode: string | null;
  required: boolean;
  purpose: string | null;
};

/**
 * The consumer a requirement packet serves, or null. A requirement packet is a brief for a value set that code in spehr
 * asks for by name: it carries no codes, the author finds or authors the set in VSAC. Mirrors `readRequirement` in
 * supabase/functions/_shared/requirement-packets.ts.
 */
export function requirementOf(p: Pick<VsacPacket, "consumer_ref">): PacketRequirement | null {
  const r = p.consumer_ref?.requirement as unknown as Record<string, unknown> | undefined;
  const id = typeof r?.dependency_id === "string" ? r.dependency_id.trim() : "";
  if (!r || !id) return null;
  return {
    dependency_id: id,
    consumer: typeof r.consumer === "string" ? r.consumer : "",
    consumer_file: typeof r.consumer_file === "string" ? r.consumer_file : null,
    lookup_mode: typeof r.lookup_mode === "string" ? r.lookup_mode : null,
    required: r.required === true,
    purpose: typeof r.purpose === "string" ? r.purpose : null,
  };
}

/** The existing value set a revision packet changes (name falls back to the packet title), or null. */
export function revisionOf(
  p: Pick<VsacPacket, "consumer_ref"> & { title?: string },
): PacketRevises | null {
  const r = p.consumer_ref?.revises;
  const oid = typeof r?.oid === "string" ? r.oid.trim() : "";
  if (!r || !oid) return null;
  return { ...r, oid, name: (r.name ?? "").trim() || (p.title ?? "") };
}

export function normalizePacket(raw: unknown): VsacPacket {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const purpose = (r.purpose && typeof r.purpose === "object" ? r.purpose : {}) as PacketPurpose;
  const ref = (
    r.consumer_ref && typeof r.consumer_ref === "object" ? r.consumer_ref : {}
  ) as Record<string, unknown>;
  return {
    id: String(r.id ?? ""),
    slug: String(r.slug ?? ""),
    request_id: str(r.request_id),
    source: (["seed", "auto", "manual"].includes(String(r.source))
      ? r.source
      : "manual") as PacketSource,
    status: isPacketStatus(r.status) ? r.status : "draft",
    priority: ((PACKET_PRIORITIES as readonly string[]).includes(String(r.priority))
      ? r.priority
      : "normal") as PacketPriority,
    patient_impact: Number(r.patient_impact ?? 0) || 0,
    title: String(r.title ?? ""),
    consumer: str(r.consumer),
    consumer_ref: {
      dependency_names: strArr(ref.dependency_names),
      files: strArr(ref.files),
      ...(strArr(ref.dependency_ids).length > 0
        ? { dependency_ids: strArr(ref.dependency_ids) }
        : {}),
      ...normalizeRevises(ref.revises),
      ...normalizeRule(ref.rule),
      ...normalizePromotion(ref.promotion),
      ...(ref.requirement && typeof ref.requirement === "object"
        ? { requirement: ref.requirement as PacketRequirement }
        : {}),
      ...(readAuthoredContent(ref) ? { authored_content: readAuthoredContent(ref)! } : {}),
      // kept as stored: "Finish in SPEHR" validates it (readUseSpec) and refuses a malformed one rather than drop it
      ...(ref.use && typeof ref.use === "object" ? { use: ref.use as UseSpec } : {}),
    },
    purpose: {
      clinical_focus: str(purpose.clinical_focus),
      data_element_scope: str(purpose.data_element_scope),
      inclusion_criteria: str(purpose.inclusion_criteria),
      exclusion_criteria: str(purpose.exclusion_criteria),
    },
    code_system: str(r.code_system),
    code_system_version: str(r.code_system_version),
    definition_type: (["extensional", "intensional", "grouping"].includes(String(r.definition_type))
      ? r.definition_type
      : "extensional") as DefinitionType,
    grouping_oids: strArr(r.grouping_oids),
    codes: objArr(r.codes).map((c) => ({
      code: String(c.code ?? ""),
      display: String(c.display ?? ""),
      tty: str(c.tty),
      level: str(c.level),
      note: str(c.note),
      validated: c.validated === true,
    })),
    excluded_codes: objArr(r.excluded_codes).map((c) => ({
      code: str(c.code),
      display: String(c.display ?? ""),
      reason: String(c.reason ?? ""),
    })),
    unverified_codes: objArr(r.unverified_codes).map((c) => ({
      code: str(c.code),
      display: String(c.display ?? ""),
      note: String(c.note ?? ""),
    })),
    reuse_candidates: objArr(r.reuse_candidates).map((c) => ({
      oid: String(c.oid ?? ""),
      name: String(c.name ?? ""),
      steward: str(c.steward),
      code_system: str(c.code_system),
      expansion_size: typeof c.expansion_size === "number" ? c.expansion_size : null,
      fit: String(c.fit ?? ""),
      note: String(c.note ?? ""),
    })),
    clinical_questions: objArr(r.clinical_questions).map((q) => ({
      id: String(q.id ?? ""),
      question: String(q.question ?? ""),
      options: Array.isArray(q.options) ? strArr(q.options) : null,
      decision: str(q.decision),
      rationale: str(q.rationale),
      decided_by: str(q.decided_by),
      decided_at: str(q.decided_at),
    })),
    entry_checklist: (Array.isArray(r.entry_checklist) ? r.entry_checklist : [])
      .map(checklistItem)
      .filter((s): s is string => s !== null),
    vsac_oid: str(r.vsac_oid),
    vsac_version: str(r.vsac_version),
    vsac_steward: str(r.vsac_steward),
    authored_by: str(r.authored_by),
    custom_value_set_id: str(r.custom_value_set_id),
    bound_dependency_ids: strArr(r.bound_dependency_ids),
    notes: str(r.notes),
    version: Number(r.version ?? 1) || 1,
    review_due_at: str(r.review_due_at),
    verification_status: (VERIFICATION_STATUSES as readonly string[]).includes(
      String(r.verification_status),
    )
      ? (r.verification_status as VerificationStatus)
      : null,
    verification: normalizeVerification(r.verification),
    verified_at: str(r.verified_at),
    authored_at: str(r.authored_at),
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
  };
}

// ---------------------------------------------------------------------------
// Entry steps: generated from the packet fields at render time. The stored
// `entry_checklist` column is never displayed, so the steps cannot drift from
// the fields they describe.
// ---------------------------------------------------------------------------

/** [field key, VSAC field name, label of the block on the page]. The page renders from this too. */
export const ENTRY_PURPOSE_FIELDS: ReadonlyArray<readonly [keyof PacketPurpose, string, string]> = [
  ["clinical_focus", "Clinical Focus", "Purpose: clinical focus"],
  ["data_element_scope", "Data Element Scope", "Purpose: data element scope"],
  ["inclusion_criteria", "Inclusion Criteria", "Purpose: inclusion criteria"],
  ["exclusion_criteria", "Exclusion Criteria", "Purpose: exclusion criteria"],
];

/**
 * The packet with the text a person or agent will TYPE into VSAC made VSAC-safe: the title and the
 * four purpose fields. A new value set's name is stricter than a purpose field (VSAC rejects
 * `+ * ? : - | ! " ; %` in a name), so it also loses those; the name of an existing value set that a
 * revision opens is a lookup, not something typed, so it only loses characters VSAC rejects.
 * The stored title is never changed.
 */
export function withVsacSafeText<T extends Pick<VsacPacket, "title" | "purpose" | "consumer_ref">>(
  p: T,
): T {
  const safe = (v: string | null | undefined) => (typeof v === "string" ? vsacSafeText(v) : v);
  return {
    ...p,
    title: revisionOf(p) ? vsacSafeText(p.title) : vsacSafeName(p.title),
    purpose: {
      ...p.purpose,
      clinical_focus: safe(p.purpose?.clinical_focus),
      data_element_scope: safe(p.purpose?.data_element_scope),
      inclusion_criteria: safe(p.purpose?.inclusion_criteria),
      exclusion_criteria: safe(p.purpose?.exclusion_criteria),
    },
  };
}

/**
 * Numbered steps for entering this value set in the VSAC Authoring Tool. Pure.
 * Deliberately limited to what is needed to ENTER the set: no reuse check, no
 * excluded or unverified codes, no steward or import steps.
 */
export function buildEntrySteps(
  p: Pick<
    VsacPacket,
    | "title"
    | "purpose"
    | "code_system"
    | "code_system_version"
    | "definition_type"
    | "grouping_oids"
    | "codes"
    | "consumer_ref"
  >,
): string[] {
  p = withVsacSafeText(p);
  const steps: string[] = [];
  const system = (p.code_system ?? "").trim();
  const version = (p.code_system_version ?? "").trim();
  const rule = ruleOf(p);

  const rev = revisionOf(p);
  if (rev) {
    // A NEW VERSION of a value set that already exists: nothing is created, codes are only added.
    steps.push(
      `Open the VSAC Authoring Tool and open the EXISTING value set "${rev.name}" (OID ${rev.oid}): Authoring tab > My Value Set Definitions.`,
    );
    steps.push(
      `Create a NEW VERSION of it, or edit its draft. Never create a second value set named "${rev.name}".`,
    );
    steps.push("Keep every code that is already in the value set. Do not remove or change any.");
    steps.push(
      p.codes.length > 0
        ? `Add exactly the ${p.codes.length} code${p.codes.length === 1 ? "" : "s"} listed under Codes to add. Copy each code and display exactly as shown. Add no other code.`
        : "No codes are listed under Codes to add. Do not change the value set.",
    );
    steps.push("Save the new version in VSAC as a draft. Do not submit it or publish it.");
    steps.push('Click "Mark as authored" on this page.');
    return steps;
  }

  steps.push("Open the VSAC Authoring Tool and create a new value set.");
  steps.push(`Name it exactly "${p.title}".`);
  for (const [key, label, block] of ENTRY_PURPOSE_FIELDS) {
    const v = (p.purpose[key] ?? "").trim();
    steps.push(
      v
        ? `Enter the ${label} purpose field exactly as shown under "${block}".`
        : `The ${label} purpose field is empty on this page. Leave it blank.`,
    );
  }
  if (rule && !rev) {
    // "descendants and self of one SNOMED CT concept": the VSAC tool's own name for the code system.
    steps.push(
      `Set the code system to ${ruleCodeSystem(system)}${version ? ` (${version})` : ""}.`,
    );
    steps.push("Set the definition type to Intensional definition.");
    steps.push(
      `Add this rule: ${ruleText(rule)}. Enter the rule only. Do not add individual codes.`,
    );
    steps.push("Save the value set in VSAC as a draft. Do not submit it or publish it.");
    const exp = expectedExpansionLines(rule);
    if (exp.length > 0) {
      steps.push(
        `On the Definition tab run Trial Expansion (it saves nothing) and compare it with this page. ${exp.join(" ")} If the count differs, stop and report it.`,
      );
    }
    steps.push('Click "Mark as authored" on this page.');
    return steps;
  }
  steps.push(
    system
      ? `Set the code system to ${system}${version ? ` (${version})` : ""}.`
      : "No code system is listed on this page. Leave it unset.",
  );
  if (p.definition_type === "grouping") {
    steps.push(
      `Set the definition type to Grouping and include these value set OIDs: ${
        p.grouping_oids.length > 0 ? p.grouping_oids.join(", ") : "(none listed)"
      }.`,
    );
  } else if (p.definition_type === "intensional") {
    steps.push("Set the definition type to Intensional.");
  } else {
    steps.push("Set the definition type to Extensional: every code is added explicitly.");
  }
  if (p.definition_type !== "grouping") {
    if (p.codes.length > 0) {
      const tty = new Map<string, number>();
      for (const c of p.codes) if (c.tty) tty.set(c.tty, (tty.get(c.tty) ?? 0) + 1);
      const ttyNote =
        tty.size > 0 ? ` (${[...tty.entries()].map(([k, n]) => `${n} ${k}`).join(", ")})` : "";
      steps.push(
        `Add the ${p.codes.length} code${p.codes.length === 1 ? "" : "s"} listed under Codes${ttyNote}. Copy each code and display exactly as shown. Do not add, remove or change any code.`,
      );
    } else {
      steps.push("No codes are listed on this page. Do not add any.");
    }
  }
  steps.push("Save the value set in VSAC as a draft. Do not submit it or publish it.");
  steps.push('Click "Mark as authored" on this page.');
  return steps;
}

// ---------------------------------------------------------------------------
// Serializers (what a browser agent reads)
// ---------------------------------------------------------------------------

const mdCell = (v: unknown): string => {
  const s = v == null || v === "" ? "" : String(v);
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
};
const orNone = (v: string | null | undefined): string => (v && v.trim() ? v.trim() : "_(not set)_");

export function codeNote(c: PacketCode): string {
  const bits: string[] = [];
  if (!c.validated) bits.push("NOT VALIDATED — CHECK IN VSAC, do not enter blindly");
  if (c.tty) bits.push(`TTY ${c.tty}`);
  if (c.level) bits.push(`level ${c.level}`);
  if (c.note) bits.push(c.note);
  return bits.join("; ");
}

export const UNVERIFIED_LABEL = "CHECK IN VSAC — do not enter blindly";

export function codesToMarkdownTable(codes: PacketCode[]): string {
  if (codes.length === 0) return "_(none)_";
  const rows = codes.map(
    (c) => `| ${mdCell(c.code)} | ${mdCell(c.display)} | ${mdCell(codeNote(c))} |`,
  );
  return ["| Code | Display | Note |", "| --- | --- | --- |", ...rows].join("\n");
}

/**
 * The to-author packet as one Markdown document: ONLY what is needed to enter
 * the value set, in the order the page shows it. Never includes excluded or
 * unverified codes, reuse candidates, questions, notes or metadata.
 */
export function entrySpecToMarkdown(p: VsacPacket): string {
  p = withVsacSafeText(p);
  const out: string[] = [];
  const rev = revisionOf(p);
  if (rev) {
    out.push(`# VSAC value set to revise: ${rev.name}`);
    out.push("");
    for (const line of revisionRuleLines(rev)) out.push(`> ${line}`);
    out.push("");
    out.push("## 1. Existing value set (open it; do not create another)");
    out.push(rev.name);
    out.push(`- OID: ${rev.oid}`);
    out.push("");
    out.push("## 2. Code system and version");
    out.push(`- Code system: ${orNone(p.code_system)}`);
    out.push(`- Version: ${orNone(p.code_system_version)}`);
    out.push("");
    out.push(`## 3. Codes to add (${p.codes.length})`);
    out.push(codesToMarkdownTable(p.codes));
    out.push("");
    out.push("## 4. Steps");
    buildEntrySteps(p).forEach((s, i) => out.push(`${i + 1}. ${s}`));
    out.push("");
    return out.join("\n");
  }
  const rule = ruleOf(p);
  out.push(`# VSAC value set to enter: ${p.title}`);
  out.push("");
  for (const line of rule ? intensionalRuleLines() : ENTRY_RULE_LINES) out.push(`> ${line}`);
  out.push("");
  out.push("## 1. Value set name");
  out.push(p.title);
  out.push("");
  out.push("## 2. Code system and version");
  out.push(`- Code system: ${orNone(p.code_system)}`);
  out.push(`- Version: ${orNone(p.code_system_version)}`);
  out.push("");
  out.push("## 3. Definition type");
  out.push(`- ${rule ? "Intensional definition" : p.definition_type}`);
  if (p.definition_type === "grouping") {
    out.push(
      `- Member value sets (OIDs): ${p.grouping_oids.length > 0 ? p.grouping_oids.join(", ") : "_(none listed)_"}`,
    );
  }
  out.push("");
  out.push("## 4. Purpose (the four VSAC purpose fields)");
  out.push("### Clinical focus");
  out.push(orNone(p.purpose.clinical_focus));
  out.push("### Data element scope");
  out.push(orNone(p.purpose.data_element_scope));
  out.push("### Inclusion criteria");
  out.push(orNone(p.purpose.inclusion_criteria));
  out.push("### Exclusion criteria");
  out.push(orNone(p.purpose.exclusion_criteria));
  out.push("");
  if (rule) {
    out.push("## 5. Rule");
    out.push(`- Code system: ${ruleCodeSystem(p.code_system)}`);
    out.push(`- Rule: ${ruleText(rule)}`);
    if (rule.expansion_total !== null) out.push(`- Concepts in the rule: ${rule.expansion_total}`);
    for (const line of expectedExpansionLines(rule)) out.push(`- Expected: ${line}`);
    const list = rule.expected?.us?.codes ?? rule.expected?.international.codes;
    if (list && list.length > 0) {
      out.push("");
      out.push("### Expected expansion (what Trial Expansion should list)");
      out.push(
        codesToMarkdownTable(
          list.map((c) => ({ code: c.code, display: vsacSafeText(c.display), validated: true })),
        ),
      );
    }
  } else {
    out.push(`## 5. Codes (${p.codes.length})`);
    out.push(codesToMarkdownTable(p.codes));
  }
  out.push("");
  out.push("## 6. Steps");
  buildEntrySteps(p).forEach((s, i) => out.push(`${i + 1}. ${s}`));
  out.push("");
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Supabase access (the one contained untyped cast)
// ---------------------------------------------------------------------------

type SbError = { message: string; code?: string; details?: string; hint?: string };
type SbResult = PromiseLike<{ data: unknown; error: SbError | null }>;

// Resolved lazily: the shared `supabase` client throws on first property access when
// its env vars are missing (e.g. unit tests), so nothing here touches it at import time.
const rpc = (fn: string, args: Record<string, unknown>): SbResult =>
  (
    supabase.rpc.bind(supabase) as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => SbResult
  )(fn, args);
// Loose query builder: .select().eq().order() chains, awaited for { data, error }.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const table = (name: string) => (supabase as any).from(name) as any;

export class PacketApiError extends Error {
  /** true when the tables/RPCs from the Phase 1 migration are not in the database yet */
  readonly migrationMissing: boolean;
  constructor(message: string, migrationMissing = false) {
    super(message);
    this.name = "PacketApiError";
    this.migrationMissing = migrationMissing;
  }
}

/**
 * PostgREST / Postgres signals for "that table or function does not exist":
 * PGRST205 (table not in schema cache), PGRST202 (function not found),
 * 42P01 (undefined_table), 42883 (undefined_function).
 */
export function isMigrationMissingError(e: Partial<SbError> | null | undefined): boolean {
  if (!e) return false;
  if (e.code && ["PGRST205", "PGRST202", "42P01", "42883"].includes(e.code)) return true;
  const m = (e.message ?? "").toLowerCase();
  return (
    m.includes("schema cache") ||
    (m.includes("does not exist") && (m.includes("relation") || m.includes("function")))
  );
}

function toApiError(e: SbError): PacketApiError {
  return new PacketApiError(e.message, isMigrationMissingError(e));
}

export async function listPackets(): Promise<VsacPacket[]> {
  const { data, error } = await table("vsac_authoring_packets")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) throw toApiError(error);
  return (Array.isArray(data) ? data : []).map(normalizePacket);
}

/**
 * True when the Phase 1b columns exist. `select *` cannot tell us on an empty table, so
 * the board asks for the column by name: PostgREST answers 42703 when it is missing.
 */
export async function verificationColumnsExist(): Promise<boolean> {
  const { error } = await table("vsac_authoring_packets").select("verification_status").limit(1);
  if (!error) return true;
  if (error.code === "42703" || isMigrationMissingError(error)) return false;
  throw toApiError(error);
}

export async function getPacketBySlug(slug: string): Promise<VsacPacket | null> {
  const { data, error } = await table("vsac_authoring_packets")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw toApiError(error);
  return data ? normalizePacket(data) : null;
}

/** audit_events + terminology_decisions for one packet, newest first. */
export async function listPacketEvents(
  p: Pick<VsacPacket, "id" | "slug">,
): Promise<TimelineEvent[]> {
  const [audit, decisions] = await Promise.all([
    table("audit_events")
      .select("id, operation, actor, notes, detail, at")
      .eq("data_context", `vsac_packet:${p.slug}`)
      .order("at", { ascending: false })
      .limit(200),
    table("terminology_decisions")
      .select("id, decision, reason_code, rationale, decided_by, second_reviewer, decided_at")
      .eq("packet_id", p.id)
      .order("decided_at", { ascending: false })
      .limit(200),
  ]);
  if (audit.error) throw toApiError(audit.error);
  if (decisions.error) throw toApiError(decisions.error);
  const events: TimelineEvent[] = [];
  for (const r of (audit.data ?? []) as Array<Record<string, unknown>>) {
    events.push({
      key: `a:${String(r.id)}`,
      at: String(r.at ?? ""),
      kind: "audit",
      operation: String(r.operation ?? ""),
      actor: String(r.actor ?? ""),
      summary: typeof r.notes === "string" && r.notes ? r.notes : "",
      detail: r.detail,
    });
  }
  for (const r of (decisions.data ?? []) as Array<Record<string, unknown>>) {
    events.push({
      key: `d:${String(r.id)}`,
      at: String(r.decided_at ?? ""),
      kind: "decision",
      operation: "decision",
      actor: String(r.decided_by ?? ""),
      summary: `${String(r.decision ?? "")} — ${String(r.rationale ?? "")}`,
      detail: { reason_code: r.reason_code ?? null, second_reviewer: r.second_reviewer ?? null },
    });
  }
  return events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

export type BindableDependency = {
  id: string;
  consumer: string;
  purpose: string;
  lookup_mode: string;
  value_set_name: string;
  value_set_id: string | null;
  /** true when the dependency's value_set_name is listed in packet.consumer_ref.dependency_names */
  named_by_packet: boolean;
};

/**
 * `value_set_dependencies` rows the human can pick from when binding. Read-only:
 * the binding itself is written by `packet_link_binding`, never from the client.
 */
export async function listBindableDependencies(
  p: Pick<VsacPacket, "consumer_ref" | "bound_dependency_ids" | "custom_value_set_id">,
): Promise<BindableDependency[]> {
  const { data, error } = await table("value_set_dependencies")
    .select("id, consumer, purpose, lookup_mode, value_set_name, value_set_id")
    .order("consumer", { ascending: true })
    .order("purpose", { ascending: true })
    .limit(500);
  if (error) throw toApiError(error);
  const named = new Set((p.consumer_ref.dependency_names ?? []).map((n) => n.trim().toLowerCase()));
  const bound = new Set(p.bound_dependency_ids);
  const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    consumer: String(r.consumer ?? ""),
    purpose: String(r.purpose ?? ""),
    lookup_mode: String(r.lookup_mode ?? ""),
    value_set_name: String(r.value_set_name ?? ""),
    value_set_id: typeof r.value_set_id === "string" ? r.value_set_id : null,
    named_by_packet: named.has(
      String(r.value_set_name ?? "")
        .trim()
        .toLowerCase(),
    ),
  }));
  // Keep rows the packet names, rows already bound by it, and rows not yet bound to anything.
  return rows.filter(
    (r) =>
      r.named_by_packet ||
      bound.has(r.id) ||
      r.value_set_id === null ||
      r.value_set_id === p.custom_value_set_id,
  );
}

async function callPacketRpc(fn: string, args: Record<string, unknown>): Promise<VsacPacket> {
  const { data, error } = await rpc(fn, args);
  if (error) throw toApiError(error);
  // The contract says each RPC returns the updated packet row (PostgREST may wrap a
  // single composite row in an array).
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") {
    throw new PacketApiError(`${fn} returned no packet row`);
  }
  return normalizePacket(row);
}

/** The only path that changes `status`. The DB re-validates the move and its preconditions. */
export function packetTransition(args: {
  packetId: string;
  to: PacketStatus;
  actor: string;
  note?: string | null;
}): Promise<VsacPacket> {
  return callPacketRpc("packet_transition", {
    p_packet_id: args.packetId,
    p_to: args.to,
    p_actor: args.actor,
    p_note: args.note ?? null,
  });
}

/** Whitelist from the contract. `status` is deliberately absent. */
export const PACKET_PATCH_KEYS = [
  "title",
  "consumer",
  "consumer_ref",
  "purpose",
  "code_system",
  "code_system_version",
  "definition_type",
  "grouping_oids",
  "codes",
  "excluded_codes",
  "unverified_codes",
  "reuse_candidates",
  "entry_checklist",
  "notes",
  "priority",
] as const;
export type PacketPatchKey = (typeof PACKET_PATCH_KEYS)[number];
export type PacketPatch = Partial<Pick<VsacPacket, PacketPatchKey>>;

/** Strips any key outside the contract whitelist (defence in depth: `status` can never ride along). */
export function sanitizePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of PACKET_PATCH_KEYS) if (k in patch) out[k] = patch[k];
  return out;
}

export function packetUpdateFields(args: {
  packetId: string;
  patch: PacketPatch;
  actor: string;
}): Promise<VsacPacket> {
  return callPacketRpc("packet_update_fields", {
    p_packet_id: args.packetId,
    p_patch: sanitizePatch(args.patch as Record<string, unknown>),
    p_actor: args.actor,
  });
}

export function packetRecordDecision(args: {
  packetId: string;
  questionId: string;
  decision: string;
  rationale: string;
  actor: string;
}): Promise<VsacPacket> {
  return callPacketRpc("packet_record_decision", {
    p_packet_id: args.packetId,
    p_question_id: args.questionId,
    p_decision: args.decision,
    p_rationale: args.rationale,
    p_actor: args.actor,
  });
}

export function packetRecordVsacResult(args: {
  packetId: string;
  oid: string;
  /** blank means "not known yet" and is sent as null */
  version: string | null;
  steward: string | null;
  author: string | null;
  actor: string;
}): Promise<VsacPacket> {
  if (!isValidVsacOid(args.oid.trim())) {
    return Promise.reject(
      new PacketApiError(`"${args.oid}" is not a valid OID (dot-separated numbers).`),
    );
  }
  return callPacketRpc("packet_record_vsac_result", {
    p_packet_id: args.packetId,
    p_oid: args.oid.trim(),
    p_version: args.version?.trim() || null,
    p_steward: args.steward?.trim() || null,
    p_author: args.author?.trim() || null,
    p_actor: args.actor,
  });
}

export function packetLinkImport(args: {
  packetId: string;
  valueSetId: string;
  actor: string;
}): Promise<VsacPacket> {
  return callPacketRpc("packet_link_import", {
    p_packet_id: args.packetId,
    p_value_set_id: args.valueSetId,
    p_actor: args.actor,
  });
}

export function packetLinkBinding(args: {
  packetId: string;
  dependencyIds: string[];
  actor: string;
  note?: string | null;
}): Promise<VsacPacket> {
  return callPacketRpc("packet_link_binding", {
    p_packet_id: args.packetId,
    p_dependency_ids: args.dependencyIds,
    p_actor: args.actor,
    p_note: args.note ?? null,
  });
}

/**
 * Phase 1b: "Mark as authored". The database re-checks that the packet is ready to
 * author, verified, and has every clinical question decided, then moves it to
 * authoring_in_vsac. `author` is a claimed free-text name, like every actor here.
 */
export function markAuthored(args: {
  packetId: string;
  author: string;
  actor: string;
  note?: string | null;
}): Promise<VsacPacket> {
  const author = args.author.trim();
  if (!author) return Promise.reject(new PacketApiError("Enter who authored it."));
  if (author.length > 200) {
    return Promise.reject(new PacketApiError("The author name is too long (200 characters max)."));
  }
  return callPacketRpc("packet_mark_authored", {
    p_packet_id: args.packetId,
    p_author: author,
    p_actor: args.actor,
    p_note: args.note?.trim() || null,
  });
}
