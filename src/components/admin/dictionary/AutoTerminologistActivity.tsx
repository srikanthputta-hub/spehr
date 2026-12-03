import { useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  Bot,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Inbox,
  Archive,
  Copy,
  FileText,
  ChevronDown,
  ChevronUp,
  Send,
  CheckCheck,
  Link2,
  Loader2,
  Activity,
  type LucideIcon,
} from "lucide-react";
import { Trash2 } from "lucide-react";
import { InfoHint } from "@/components/ui/info-hint";
import { toast } from "sonner";
import { useRolePermissions, DISABLED_MESSAGE } from "@/hooks/useRolePermissions";
import {
  buildVsacImportInsert,
  linkPendingDependencies,
  formatDependencyLinkedMessages,
  summarizeLinkedDependenciesForToast,
  isValidVsacOid,
  type VsacExpansionResult,
} from "@/lib/value-set-registry";

type LogRow = {
  id: string;
  run_at: string;
  message: string;
  value_set_id: string | null;
  confidence: number | null;
  action: string | null;
  theme: string | null;
  codes_count: number | null;
};

function formatAgo(ts: string | undefined): string {
  if (!ts) return "never";
  const diffMs = Date.now() - new Date(ts).getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60_000));
  if (mins < 1) return "just now";
  if (mins === 1) return "1 minute ago";
  if (mins < 60) return `${mins} minutes ago`;
  const hrs = Math.floor(mins / 60);
  return hrs === 1 ? "1 hour ago" : `${hrs} hours ago`;
}

type PossibleExistingMatch = {
  value_set_id: string;
  name: string;
  oid: string | null;
  match_reason: string;
} | null;

type ComponentValueSetRef = { value_set_id: string; name: string; oid: string | null };

// Mirrors KnownVsacCandidate in src/lib/value-set-registry.ts — an
// actively-published VSAC ValueSet from a recognized steward that
// findKnownVsacCandidates() (Gap 1) found in VSAC's own catalog.
type KnownVsacCandidate = {
  oid: string;
  name: string;
  title: string | null;
  publisher: string;
};

// `suggested_root_concept` always carries {code, display} (or is null)
// except for a "grouping" recommendation, where it also carries
// `componentValueSets` — the published value sets to compose — a
// documented reuse of this column's jsonb shape (see
// suggestedRootConceptForStorage() in src/lib/value-set-registry.ts).
type SuggestedRootConcept = {
  code?: string;
  display?: string;
  componentValueSets?: ComponentValueSetRef[];
} | null;

type RequestRow = {
  id: string;
  requesting_consumer: string;
  requested_name: string;
  justification: string | null;
  priority: string | null;
  status: string | null;
  quality_gate_notes: string | null;
  requested_at: string;
  resolved_at: string | null;
  seed_codes?: any[] | null;
  vocabulary?: string | null;
  clinical_application?: string | null;
  request_type?: string | null;
  target_value_set_id?: string | null;
  // Set once a request resolves via a VSAC import (importExpansionAndResolve
  // below) — distinguishes "resolved by importing a value set" from "marked
  // resolved by hand" in the Resolved section's compact audit row.
  value_set_id?: string | null;
  recommended_type?: "intensional" | "extensional" | "grouping" | null;
  reasoning?: string | null;
  suggested_root_concept?: SuggestedRootConcept;
  recommended_binding_strength?: "required" | "extensible" | "preferred" | "example" | null;
  possible_existing_match?: PossibleExistingMatch;
  clinical_focus?: string | null;
  data_element_scope?: string | null;
  inclusion_criteria?: string | null;
  exclusion_criteria?: string | null;
  // Gap 1: VSAC-catalog candidates found for this request (external
  // steward-governed value sets — distinct from possible_existing_match,
  // which is about spehr's own locally-published value sets).
  known_vsac_candidates?: KnownVsacCandidate[] | null;
  // Gap 2: the real VSAC OID a human steward has linked once they started
  // authoring the recommended value set in real VSAC, plus when the
  // background cycle last polled it and (once published) a preview of
  // what vsacExpand returned.
  linked_vsac_oid?: string | null;
  last_vsac_check_at?: string | null;
  vsac_expansion_preview?: VsacExpansionResult | null;
  // How many DISTINCT PATIENTS stand behind this gap — recomputed by a DB
  // trigger from terminology_request_evidence (UNIQUE (request_id, mrn)), not
  // a count of how often a sweep re-visited it. Drives the "Needs Your
  // Review" section's impact sort below. Null for rows read before the column
  // existed; treated as 1 everywhere it's used.
  occurrence_count?: number | null;
  // UMLS concepts the demand pass found for the request's clinical keyword.
  // SUGGESTIONS for the steward only — they are never merged into seed_codes
  // (which stay the real, chart-derived codes). `hits` is empty when UMLS
  // answered with nothing; the whole column is null until a search has run.
  umls_candidates?: {
    keyword?: string;
    search_type?: string;
    searched_at?: string;
    hits?: Array<{ code?: string; display?: string; vocabulary?: string }>;
  } | null;
};

// Statuses a suggestion brief can still be actioned from — anything the
// human steward hasn't yet sent to VSAC or resolved.
//  - "awaiting_steward": the demand pass looked at the request, its seed codes
//    passed the quality gate, and it is now waiting for a steward's decision.
//  - "clarification_needed": the gate rejected it (typically no seed codes) so
//    someone has to supply real codes or dismiss it.
//  - "umls-suggested": legacy status from when UMLS hits overwrote seed codes;
//    no new rows get it, but old ones may exist.
const ACTIONABLE_STATUSES = new Set([
  "pending",
  "awaiting_steward",
  "clarification_needed",
  "umls-suggested",
]);

// FHIR ValueSet binding-strength badge colors, roughly by how strict the
// recommendation is: required (strictest) through example (illustrative
// only) — matches the severity-style badge language already used
// elsewhere in this panel (statusBadge above).
function bindingStrengthBadgeClass(strength: string): string {
  switch (strength) {
    case "required":
      return "border-red-200 bg-red-50 text-red-800";
    case "extensible":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "preferred":
      return "border-sky-200 bg-sky-50 text-sky-800";
    default:
      return "border-slate-200 bg-slate-50 text-slate-600"; // example
  }
}

type DeprecationRow = {
  id: string;
  name: string;
  oid: string | null;
  vocabulary: string | null;
  change_history: any[] | null;
  updated_at?: string | null;
};

type ChangeHistoryEntry = { at: string; actor: string; change: string };

// The minimal `custom_value_sets` shape approveDeprecation()/dismissDeprecation()
// below read before writing a new status + change_history entry onto it.
type DeprecationTargetRow = {
  id: string;
  name: string;
  change_history: ChangeHistoryEntry[] | null;
};

type DeprecationTargetUpdate = {
  status: "deprecated" | "published";
  change_history: ChangeHistoryEntry[];
  updated_at: string;
};

function latestChange(history: any[] | null): string | null {
  if (!Array.isArray(history) || history.length === 0) return null;
  // Assume history is chronological; last entry is most recent.
  const last = history[history.length - 1];
  return typeof last?.change === "string" ? last.change : null;
}

function statusBadge(status: string | null): string {
  const s = String(status ?? "pending").toLowerCase();
  if (s === "drafted" || s === "extended") return "text-sky-700 bg-sky-50 border-sky-200";
  if (s === "umls-suggested") return "text-indigo-700 bg-indigo-50 border-indigo-200";
  if (s === "sent_to_vsac") return "text-violet-700 bg-violet-50 border-violet-200";
  if (s === "ready_to_import") return "text-teal-700 bg-teal-50 border-teal-200";
  if (s === "vsac_staged") return "text-cyan-700 bg-cyan-50 border-cyan-200";
  if (s === "published" || s === "resolved")
    return "text-emerald-700 bg-emerald-50 border-emerald-200";
  if (s === "rejected") return "text-red-700 bg-red-50 border-red-200";
  if (s === "awaiting_steward") return "text-orange-700 bg-orange-50 border-orange-200";
  if (s === "clarification_needed") return "text-rose-700 bg-rose-50 border-rose-200";
  if (s === "superseded") return "text-slate-600 bg-slate-50 border-slate-200";
  return "text-amber-700 bg-amber-50 border-amber-200"; // pending
}

// A published value set with no review_due/needs_review column of its own
// yet (checked the live custom_value_sets schema before adding this — see
// the health-summary effect below) counts as "due for review" once it's
// been this many days since publish without a steward revisiting it: a
// reasonable default annual terminology-governance cadence, consistent
// with the kind of review-due flag a parallel effort would likely add.
const STALE_VALUE_SET_DAYS = 365;

// Statuses a human can still paste a VSAC OID into via "Link VSAC OID" —
// once a request is sent to VSAC for authoring but hasn't yet had its OID
// linked for the background publication-detection pass (Gap 2).
// Statuses that are no longer an open gap for the health summary. (`rejected`
// is deliberately not here: it has always counted, as before.)
const CLOSED_GAP_STATUSES = new Set(["resolved", "superseded"]);

const LINKABLE_STATUSES = new Set(["pending", "awaiting_steward", "sent_to_vsac"]);

/**
 * The four lifecycle sections the "Terminology Requests" list is grouped
 * into, most-actionable first: a human just needs to click (ready), a
 * human needs to read a brief and decide (review), a human already acted
 * and VSAC hasn't published yet (awaiting), or it's done (resolved).
 */
type RequestSection = "ready" | "review" | "awaiting" | "resolved";

/**
 * Buckets one terminology_requests row into the section it belongs in.
 * Priority, in order: `resolved` always wins (nothing left to do) — and so
 * does `rejected` (the quality gate or the deprecate branch's own
 * auto-reject already disposed of it with no human action possible, e.g.
 * "target is a draft" or "target not found"; it's terminal, just under a
 * different status word than "resolved"); a ready-to-act VSAC signal —
 * either the background poll's staged `ready_to_import` preview, a
 * `vsac_staged` request (the Auto Terminologist already retrieved the set
 * from VSAC and left it as an unpublished draft awaiting the steward), or a
 * Gap-1 known-catalog candidate hit — is the most actionable state and
 * comes next; a human-linked OID still awaiting VSAC's own publish cycle
 * is next; everything else — including a `pending` deprecate request not
 * yet picked up by the demand pass, and a `drafted` one that HAS been
 * picked up and is now waiting on a steward's Approve/Dismiss (see
 * ReviewRow below) — still needs a human look (or just a wait), so it
 * lands in `review`.
 */
function sectionOf(r: RequestRow): RequestSection {
  const status = String(r.status ?? "pending");
  if (status === "resolved" || status === "rejected" || status === "superseded") return "resolved";
  const isDeprecate = r.request_type === "deprecate";
  const hasKnownCandidates =
    !isDeprecate && Array.isArray(r.known_vsac_candidates) && r.known_vsac_candidates.length > 0;
  if (
    !isDeprecate &&
    (status === "ready_to_import" || status === "vsac_staged" || hasKnownCandidates)
  )
    return "ready";
  if (!isDeprecate && r.linked_vsac_oid) return "awaiting";
  return "review";
}

// Rank used to sort "Needs Your Review" by impact: occurrence_count first
// (see RequestRow.occurrence_count doc comment above), priority as the
// tiebreaker — a real terminologist triages the gap hit most often first,
// then the most clinically urgent one among ties, not whichever arrived
// most recently.
const PRIORITY_RANK: Record<string, number> = { urgent: 3, high: 2, normal: 1, low: 0 };

function reviewImpactRank(r: RequestRow): { occurrenceCount: number; priorityRank: number } {
  return {
    occurrenceCount: Number(r.occurrence_count) || 1,
    priorityRank: PRIORITY_RANK[String(r.priority ?? "normal").toLowerCase()] ?? 1,
  };
}

function requestTimeLabel(iso: string): { time: string; ago: string } {
  const time = new Date(iso).toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return { time, ago: formatAgo(iso) };
}

export function AutoTerminologistActivity() {
  const { gate: stewardGate, can: stewardCan } = useRolePermissions();
  const stewardAllowed = stewardCan("dictionary.steward_approve");
  const [latest, setLatest] = useState<LogRow | null>(null);
  const [nowTick, setNowTick] = useState(0);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  // L18: the "Open Gaps by Age" health summary used to derive its counts
  // from `requests` above, which is capped at the 50 most-recently-
  // requested rows for display. With more than 50 open requests (138 in
  // production at last check: 137 pending + 1 sent_to_vsac), that cap
  // silently dropped the OLDEST ones from the health summary — exactly
  // the "over 7 days"/urgent gaps the summary exists to surface — making
  // a real, sizeable backlog look small or absent. This is a separate,
  // uncapped, 3-column fetch just for the health summary's counts.
  const [openGapRows, setOpenGapRows] = useState<
    Array<{ id: string; status: string | null; requested_at: string; priority: string | null }>
  >([]);
  const [requestQuery, setRequestQuery] = useState("");
  const [consumerFilter, setConsumerFilter] = useState<string>("All");
  const [deprecations, setDeprecations] = useState<DeprecationRow[]>([]);
  // Terminology health summary — see loadHealth() below for what each of
  // these three signals means and where it comes from.
  const [dormantConsumerRules, setDormantConsumerRules] = useState<
    Array<{ consumer: string; count: number }>
  >([]);
  const [staleValueSetCount, setStaleValueSetCount] = useState<number | null>(null);
  const [targetNames, setTargetNames] = useState<Record<string, string>>({});
  const [expandedBriefId, setExpandedBriefId] = useState<string | null>(null);
  const [actioningId, setActioningId] = useState<string | null>(null);
  // Draft OID text per request row for the "Link VSAC OID" inline form.
  const [linkOidDraft, setLinkOidDraft] = useState<Record<string, string>>({});
  const [importingId, setImportingId] = useState<string | null>(null);
  // Collapse state for the 4 lifecycle sections below — Resolved starts
  // collapsed (it's an audit trail, not something that needs attention);
  // the other 3 start open since they're where action happens.
  const [collapsedSections, setCollapsedSections] = useState<Record<RequestSection, boolean>>({
    ready: false,
    review: false,
    awaiting: false,
    resolved: true,
  });
  const toggleSection = (key: RequestSection) =>
    setCollapsedSections((s) => ({ ...s, [key]: !s[key] }));

  /**
   * Terminology requests never auto-create a `custom_value_sets` row with a
   * fabricated OID anymore — that was exactly the "spehr invents its own
   * value sets" pattern this view used to encourage via "Import from UMLS".
   * The only actions left here are read-only (view the suggestion brief) or
   * a plain status update: "Mark as Sent to VSAC" records that the human
   * steward has taken the brief's recommendation to NLM VSAC and authored
   * the real value set there. The loop closes in the Value Set Library's
   * existing "Import from VSAC" dialog (paste the real OID VSAC assigned),
   * or by manually marking the request Resolved once that import lands.
   */
  const markSentToVsac = async (r: RequestRow) => {
    setActioningId(r.id);
    try {
      const now = new Date().toISOString();
      const { error } = await supabase
        .from("terminology_requests")
        .update({
          status: "sent_to_vsac",
          updated_at: now,
          quality_gate_notes: `Suggestion brief sent to VSAC for authoring by a human steward.`,
        })
        .eq("id", r.id);
      if (error) throw error;
      setRequests((rs) => rs.map((x) => (x.id === r.id ? { ...x, status: "sent_to_vsac" } : x)));
      toast.success(`Marked "${r.requested_name}" as sent to VSAC`);
    } catch (e) {
      toast.error(`Failed to update request: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setActioningId(null);
    }
  };

  const markResolved = async (r: RequestRow) => {
    if (
      !confirm(
        `Mark "${r.requested_name}" resolved? Only do this once the matching value set has been imported from VSAC into the Value Set Library.`,
      )
    )
      return;
    setActioningId(r.id);
    try {
      const now = new Date().toISOString();
      const { error } = await supabase
        .from("terminology_requests")
        .update({ status: "resolved", resolved_at: now, updated_at: now })
        .eq("id", r.id);
      if (error) throw error;
      setRequests((rs) =>
        rs.map((x) => (x.id === r.id ? { ...x, status: "resolved", resolved_at: now } : x)),
      );
      toast.success(`Marked "${r.requested_name}" resolved`);
    } catch (e) {
      toast.error(`Failed to update request: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setActioningId(null);
    }
  };

  /**
   * Closes the loop for a `request_type: 'deprecate'` request once the
   * demand pass has flagged its target `"deprecation-suggested"` (status
   * `"drafted"` — see processPendingTerminologyRequests in
   * auto-terminologist-cycle.ts). This is the ONE place anything flips a
   * `custom_value_sets` row to `"deprecated"` — the automated dormancy
   * sweep and the manual "Deprecate" button in ValueSetLibrary.tsx both
   * only ever FILE a request (via requestTerminologyUpdate), never mutate
   * status directly; approving or dismissing it here is the human action
   * that actually happens, mirroring how "Approve & Publish" is the one
   * place a create-type recommendation's draft gets promoted.
   */
  const approveDeprecation = async (r: RequestRow) => {
    const targetId = r.target_value_set_id;
    if (!targetId) return;
    const label = targetNames[targetId] ?? r.requested_name;
    if (
      !confirm(
        `Deprecate "${label}"? It will be marked inactive — existing references remain but new bindings should not use it.`,
      )
    )
      return;
    setActioningId(r.id);
    try {
      const { data, error: targetErr } = await supabase
        .from("custom_value_sets")
        .select("id, name, change_history")
        .eq("id", targetId)
        .maybeSingle();
      if (targetErr) throw targetErr;
      if (!data) throw new Error("Target value set not found");
      const target = data as DeprecationTargetRow;
      const now = new Date().toISOString();
      const history = Array.isArray(target.change_history) ? target.change_history : [];
      const { error: vsErr } = await supabase
        .from("custom_value_sets")
        .update({
          status: "deprecated",
          change_history: [
            ...history,
            {
              at: now,
              actor: "S.P.E.H.R. Terminology Services",
              change: `Deprecation approved — requested by ${r.requesting_consumer}.`,
            },
          ],
          updated_at: now,
        } as DeprecationTargetUpdate)
        .eq("id", targetId);
      if (vsErr) throw vsErr;
      const { error: reqErr } = await supabase
        .from("terminology_requests")
        .update({
          status: "resolved",
          resolved_at: now,
          updated_at: now,
          quality_gate_notes: null,
        })
        .eq("id", r.id);
      if (reqErr) throw reqErr;
      setRequests((rs) =>
        rs.map((x) =>
          x.id === r.id
            ? { ...x, status: "resolved", resolved_at: now, quality_gate_notes: null }
            : x,
        ),
      );
      toast.success(`Deprecated "${target.name ?? label}"`);
    } catch (e) {
      toast.error(`Failed to approve deprecation: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setActioningId(null);
    }
  };

  /**
   * Dismisses a flagged deprecation suggestion without deprecating
   * anything: resolves the request and returns the target to
   * `"published"`. Always restores to `"published"` specifically —
   * every real path that can reach `"deprecation-suggested"` (the
   * dormancy sweep, and the manual "Deprecate" button, which is only
   * ever shown for a published row) only ever targets a currently-
   * published value set, so there's no other prior status to restore.
   */
  const dismissDeprecation = async (r: RequestRow) => {
    const targetId = r.target_value_set_id;
    if (!targetId) return;
    setActioningId(r.id);
    try {
      const { data, error: targetErr } = await supabase
        .from("custom_value_sets")
        .select("id, name, change_history")
        .eq("id", targetId)
        .maybeSingle();
      if (targetErr) throw targetErr;
      const target = data as DeprecationTargetRow | null;
      const now = new Date().toISOString();
      const history = target && Array.isArray(target.change_history) ? target.change_history : [];
      if (target) {
        const { error: vsErr } = await supabase
          .from("custom_value_sets")
          .update({
            status: "published",
            change_history: [
              ...history,
              {
                at: now,
                actor: "S.P.E.H.R. Terminology Services",
                change: "Deprecation suggestion dismissed — kept published.",
              },
            ],
            updated_at: now,
          } as DeprecationTargetUpdate)
          .eq("id", targetId);
        if (vsErr) throw vsErr;
      }
      const dismissNote = "Dismissed by steward — value set kept published.";
      const { error: reqErr } = await supabase
        .from("terminology_requests")
        .update({
          status: "resolved",
          resolved_at: now,
          updated_at: now,
          quality_gate_notes: dismissNote,
        })
        .eq("id", r.id);
      if (reqErr) throw reqErr;
      setRequests((rs) =>
        rs.map((x) =>
          x.id === r.id
            ? { ...x, status: "resolved", resolved_at: now, quality_gate_notes: dismissNote }
            : x,
        ),
      );
      toast.success(
        `Dismissed deprecation suggestion for "${target?.name ?? r.requested_name}" — kept published`,
      );
    } catch (e) {
      toast.error(`Failed to dismiss: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setActioningId(null);
    }
  };

  /**
   * Gap 2: records the real VSAC OID a human steward has started authoring
   * this request's recommended value set under. Clears last_vsac_check_at
   * so the background cycle (useAutoTerminologist.ts) checks it on its
   * very next pass instead of waiting out the ~daily cadence.
   */
  const linkVsacOid = async (r: RequestRow, oidRaw: string) => {
    const oid = oidRaw.trim();
    if (!oid) return;
    // H16: this used to accept any non-empty string (e.g. "not-a-valid-
    // oid"), write it straight to `linked_vsac_oid`, and move the request
    // into the "awaiting" bucket — dropping it out of the review queue's
    // count with nothing actually linked, no indication anything was
    // wrong, and no real OID the next background cycle could ever expand.
    // Reject anything that isn't a real dot-separated numeric OID before
    // writing it anywhere.
    if (!isValidVsacOid(oid)) {
      toast.error(
        `"${oid}" doesn't look like a VSAC OID — expected dot-separated numbers, e.g. 2.16.840.1.113883.3.464.1003.103.12.1001`,
      );
      return;
    }
    setActioningId(r.id);
    try {
      const now = new Date().toISOString();
      const { error } = await supabase
        .from("terminology_requests")
        .update({ linked_vsac_oid: oid, last_vsac_check_at: null, updated_at: now })
        .eq("id", r.id);
      if (error) throw error;
      setRequests((rs) =>
        rs.map((x) =>
          x.id === r.id ? { ...x, linked_vsac_oid: oid, last_vsac_check_at: null } : x,
        ),
      );
      setLinkOidDraft((d) => {
        const next = { ...d };
        delete next[r.id];
        return next;
      });
      toast.success(
        `Linked VSAC OID for "${r.requested_name}" — will be checked on the next cycle`,
      );
    } catch (e) {
      toast.error(`Failed to link OID: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setActioningId(null);
    }
  };

  /**
   * Shared tail of both "Import Now" flows below: inserts a
   * custom_value_sets draft from a VSAC expansion (via the shared
   * buildVsacImportInsert() helper — same shape ValueSetLibrary.tsx's
   * "Import from VSAC" dialog uses) and resolves the terminology_requests
   * row that triggered it. Always an explicit human click — see
   * architecture invariant F: nothing in the background cycle ever calls
   * this on its own.
   */
  const importExpansionAndResolve = async (
    r: RequestRow,
    expansion: VsacExpansionResult,
    nameHint: string,
  ) => {
    // H16: same silent-no-op risk as ValueSetLibrary.tsx's manual "Import
    // from VSAC" dialog — these one-click imports shared the exact same
    // `buildVsacImportInsert()` path with no check for a local value set
    // already existing under this OID. Surface it with a clear, actionable
    // message (caught by this function's callers' existing try/catch,
    // which already renders `Import failed: ${message}`) instead of either
    // creating a confusing duplicate or leaving the request stuck with no
    // explanation.
    const { data: existingForOid } = await supabase
      .from("custom_value_sets")
      .select("id, name, status")
      .eq("oid", expansion.oid)
      .limit(1);
    const existing = existingForOid?.[0] as
      { id: string; name: string; status: string } | undefined;
    if (existing) {
      throw new Error(
        `A value set already exists for this OID — "${existing.name}" (${existing.status}). View, re-sync, or import it as a new version from Value Set Library instead of creating a duplicate.`,
      );
    }
    const insert = buildVsacImportInsert(expansion, nameHint);
    const insertQuery = supabase.from("custom_value_sets");
    const { data, error: insErr } = await insertQuery
      // `system` can legitimately be null (no codes yet) even though the
      // generated Insert type marks it required — same cast
      // ValueSetLibrary.tsx's "Import from VSAC" dialog needs for this.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .insert(insert as any)
      .select("id")
      .single();
    if (insErr) throw insErr;
    const valueSetId = String(data?.id ?? "") || null;
    const now = new Date().toISOString();
    const { error: updErr } = await supabase
      .from("terminology_requests")
      .update({
        status: "resolved",
        value_set_id: valueSetId,
        resolved_at: now,
        updated_at: now,
      })
      .eq("id", r.id);
    if (updErr) throw updErr;
    setRequests((rs) =>
      rs.map((x) => (x.id === r.id ? { ...x, status: "resolved", resolved_at: now } : x)),
    );

    // Close the loop: wire up any value_set_dependencies row that was
    // waiting on exactly this value set's name (see linkPendingDependencies
    // in src/lib/value-set-registry.ts) — shared tail for both one-click
    // "Import Now" flows below, so this covers each of them.
    const linked = valueSetId ? await linkPendingDependencies(insert.name, valueSetId) : [];
    // `buildVsacImportInsert` always returns "draft" today — this check is
    // defensive/future-proof so the confirmation never overclaims "active"
    // if that ever changes, rather than hardcoding false.
    const isPublished = (insert.status as string) === "published";
    if (linked.length > 0) {
      for (const msg of formatDependencyLinkedMessages(insert.name, linked, isPublished)) {
        // Mirrors useAutoTerminologist.ts's own logActivity/logToBus
        // pattern (auto_terminologist_log + the shared terminology_activity_log
        // bus) — that hook isn't imported from here, so this writes the same
        // two rows directly rather than duplicating its background-cycle code.
        try {
          await supabase.from("auto_terminologist_log").insert({
            message: msg,
            value_set_id: valueSetId,
            action: "dependency_linked",
          });
        } catch (e) {
          console.warn("[auto-term] dependency-linked log failed", e);
        }
        try {
          await supabase.from("terminology_activity_log").insert({
            feature: "library",
            actor: "Auto Terminologist",
            action: "dependency_linked",
            message: msg,
            ref_id: valueSetId,
          });
        } catch (e) {
          console.warn("[auto-term] dependency-linked bus log failed", e);
        }
      }
    }

    toast.success(
      `Imported "${insert.name}" (${insert.codes.length} codes) from VSAC as draft — request resolved${summarizeLinkedDependenciesForToast(linked, isPublished)}`,
    );
  };

  /** Capability E: one-click import for a `ready_to_import` row's
   * background-detected VSAC expansion preview. */
  const importReadyToImport = async (r: RequestRow) => {
    const preview = r.vsac_expansion_preview;
    if (!preview) return;
    setImportingId(r.id);
    try {
      await importExpansionAndResolve(
        r,
        preview,
        preview.title || preview.name || r.requested_name,
      );
    } catch (e) {
      toast.error(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingId(null);
    }
  };

  /**
   * Capability B/C: one-click import straight from a Gap-1
   * knownVsacCandidates hit — an already-published, steward-governed value
   * set doesn't need the "wait for a human to author it" step, so this
   * fetches the real expansion by OID and imports it immediately rather
   * than requiring "Link VSAC OID" first.
   */
  const importKnownVsacCandidate = async (r: RequestRow, c: KnownVsacCandidate) => {
    setImportingId(r.id);
    try {
      // `data` comes back implicitly typed `any` from functions.invoke, same
      // as ValueSetLibrary.tsx's handleVsacFetch — no extra cast needed.
      const { data, error } = await supabase.functions.invoke("umls-proxy", {
        body: { action: "vsacExpand", params: { oid: c.oid } },
      });
      if (error) throw new Error(error.message ?? "Failed to reach VSAC");
      if (data?.error) throw new Error(String(data.error));
      const expansion: VsacExpansionResult = {
        oid: data.oid,
        name: data.name ?? null,
        title: data.title ?? null,
        total: Number(data.total ?? 0),
        type: (data.type === "grouping" || data.type === "intensional"
          ? data.type
          : "extensional") as "grouping" | "intensional" | "extensional",
        codes: Array.isArray(data.codes) ? data.codes : [],
        publisher: data.publisher ?? null,
      };
      await importExpansionAndResolve(r, expansion, c.title || c.name);
    } catch (e) {
      toast.error(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingId(null);
    }
  };

  const deleteRequest = async (r: RequestRow) => {
    if (!confirm(`Delete terminology request "${r.requested_name}"?`)) return;
    const prev = requests;
    setRequests((rs) => rs.filter((x) => x.id !== r.id));
    const { error } = await supabase.from("terminology_requests").delete().eq("id", r.id);
    if (error) {
      console.warn("[terminology_requests] delete failed", error);
      setRequests(prev);
      toast.error("Delete failed", { description: error.message });
    }
  };

  const lastRunAt = useMemo(() => latest?.run_at, [latest]);

  const filteredRequests = useMemo(() => {
    const q = requestQuery.trim().toLowerCase();
    return requests.filter((r) => {
      if (consumerFilter !== "All" && r.requesting_consumer !== consumerFilter) return false;
      if (!q) return true;
      return (
        (r.requesting_consumer ?? "").toLowerCase().includes(q) ||
        (r.requested_name ?? "").toLowerCase().includes(q) ||
        (r.justification ?? "").toLowerCase().includes(q) ||
        (r.status ?? "").toLowerCase().includes(q)
      );
    });
  }, [requests, requestQuery, consumerFilter]);

  // Group the (consumer + search) filtered requests into the 4 lifecycle
  // sections rendered below — filter first, then bucket, so the existing
  // consumer/search filters keep working across all 4 sections.
  const sectionedRequests = useMemo(() => {
    const buckets: Record<RequestSection, RequestRow[]> = {
      ready: [],
      review: [],
      awaiting: [],
      resolved: [],
    };
    for (const r of filteredRequests) buckets[sectionOf(r)].push(r);
    // "Needs Your Review" is triaged by impact, not arrival order: highest
    // occurrence_count (how many times this exact gap has actually been
    // hit) first, then priority as a tiebreaker. The other 3 sections keep
    // their original requested_at-desc order — "Ready to Import" is "click
    // to resolve" regardless of impact, "Awaiting" and "Resolved" are
    // status-driven, not triage queues. Array.sort is stable, so rows tied
    // on both keys keep their requested_at-desc order.
    buckets.review.sort((a, b) => {
      const ra = reviewImpactRank(a);
      const rb = reviewImpactRank(b);
      if (rb.occurrenceCount !== ra.occurrenceCount) return rb.occurrenceCount - ra.occurrenceCount;
      return rb.priorityRank - ra.priorityRank;
    });
    return buckets;
  }, [filteredRequests]);

  const consumerOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of requests) if (r.requesting_consumer) set.add(r.requesting_consumer);
    return ["All", ...Array.from(set).sort()];
  }, [requests]);

  // Terminology health summary, part 1: open (not-yet-resolved) gaps
  // bucketed by age, plus the subset carrying an elevated priority — real
  // signals of how much is piling up and how urgent it is, derived from
  // the same `requests` state the 4 lifecycle sections already render
  // from (not a separate query). Deliberately a plain per-render
  // computation, not a useMemo keyed on `requests` alone — same reasoning
  // as the per-row "ago" labels below: the component already re-renders
  // every 30s via the nowTick clock, and recomputing from Date.now() on
  // each of those renders is what lets "open < 24h" roll into "open 1–7
  // days" as time passes, without needing a fresh fetch.
  const openGapHealth = (() => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const buckets = { under24h: 0, oneTo7Days: 0, over7Days: 0 };
    const byPriority: Record<string, number> = {};
    const now = Date.now();
    for (const r of openGapRows) {
      if (CLOSED_GAP_STATUSES.has(String(r.status ?? "pending"))) continue;
      const ageMs = now - new Date(r.requested_at).getTime();
      if (ageMs < DAY_MS) buckets.under24h++;
      else if (ageMs <= 7 * DAY_MS) buckets.oneTo7Days++;
      else buckets.over7Days++;
      const p = String(r.priority ?? "normal").toLowerCase();
      byPriority[p] = (byPriority[p] ?? 0) + 1;
    }
    return {
      buckets,
      byPriority,
      total: buckets.under24h + buckets.oneTo7Days + buckets.over7Days,
    };
  })();

  // Recompute "X minutes ago" every 30s
  useEffect(() => {
    const id = setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  void nowTick;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const latestRes = await supabase
        .from("auto_terminologist_log" as any)
        .select("id, run_at, message, value_set_id, confidence, action, theme, codes_count")
        .order("run_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!cancelled) {
        setLatest(((latestRes as any).data as any) ?? null);
      }
    };
    load();
    const loadRequests = async () => {
      const { data } = await supabase
        .from("terminology_requests" as any)
        .select(
          "id, requesting_consumer, requested_name, justification, priority, status, quality_gate_notes, requested_at, resolved_at, seed_codes, vocabulary, clinical_application, request_type, target_value_set_id, value_set_id, recommended_type, reasoning, suggested_root_concept, recommended_binding_strength, possible_existing_match, clinical_focus, data_element_scope, inclusion_criteria, exclusion_criteria, known_vsac_candidates, linked_vsac_oid, last_vsac_check_at, vsac_expansion_preview, occurrence_count, umls_candidates",
        )
        // `superseded` rows were closed by the Phase 0 migration (the old
        // sweep's mis-keyed requests); they would otherwise fill the
        // 50-row window with closed noise.
        .neq("status", "superseded")
        .order("requested_at", { ascending: false })
        .limit(50);
      if (!cancelled) setRequests(((data as any) ?? []) as RequestRow[]);
    };
    loadRequests();
    // L18: uncapped (just 3 narrow columns, so a few hundred rows is
    // cheap) — see openGapRows' declaration above for why this can't
    // reuse the display-limited `requests` fetch above.
    const loadOpenGapRows = async () => {
      const { data } = await supabase
        .from("terminology_requests")
        .select("id, status, requested_at, priority")
        .not("status", "in", "(resolved,superseded)")
        .limit(1000);
      if (!cancelled) setOpenGapRows(data ?? []);
    };
    loadOpenGapRows();
    const loadDeprecations = async () => {
      const { data } = await supabase
        .from("custom_value_sets")
        .select("id, name, oid, vocabulary, change_history, updated_at")
        .eq("status", "deprecation-suggested")
        .order("updated_at", { ascending: false })
        .limit(50);
      if (!cancelled) setDeprecations(((data as any) ?? []) as DeprecationRow[]);
    };
    loadDeprecations();
    const ch = supabase
      .channel("auto-term-activity")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "auto_terminologist_log" },
        (payload) => {
          const row = payload.new as any as LogRow;
          setLatest(row);
        },
      )
      .subscribe();
    const reqCh = supabase
      .channel("auto-term-requests")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "terminology_requests" },
        (payload) => {
          const row = payload.new as any as RequestRow;
          setRequests((r) => [row, ...r.filter((x) => x.id !== row.id)].slice(0, 50));
          // L18: keep the uncapped open-gap health counts (see openGapRows
          // above) live too, not just the 50-row display list.
          if (!CLOSED_GAP_STATUSES.has(String(row.status ?? "pending"))) {
            setOpenGapRows((r) => [
              ...r.filter((x) => x.id !== row.id),
              {
                id: row.id,
                status: row.status,
                requested_at: row.requested_at,
                priority: row.priority,
              },
            ]);
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "terminology_requests" },
        (payload) => {
          const row = payload.new as any as RequestRow;
          setRequests((r) => r.map((x) => (x.id === row.id ? row : x)));
          setOpenGapRows((r) => {
            const withoutThis = r.filter((x) => x.id !== row.id);
            if (CLOSED_GAP_STATUSES.has(String(row.status ?? "pending"))) return withoutThis;
            return [
              ...withoutThis,
              {
                id: row.id,
                status: row.status,
                requested_at: row.requested_at,
                priority: row.priority,
              },
            ];
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "terminology_requests" },
        (payload) => {
          const oldRow = payload.old as any as { id?: string };
          if (oldRow?.id) setRequests((r) => r.filter((x) => x.id !== oldRow.id));
          if (oldRow?.id) setOpenGapRows((r) => r.filter((x) => x.id !== oldRow.id));
        },
      )
      .subscribe();
    const depCh = supabase
      .channel("auto-term-deprecations")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "custom_value_sets" },
        (payload) => {
          const row = payload.new as any as DeprecationRow & { status?: string };
          const oldRow = payload.old as any as { id?: string; status?: string };
          if (row?.status === "deprecation-suggested") {
            setDeprecations((r) => [row, ...r.filter((x) => x.id !== row.id)].slice(0, 50));
          } else if (oldRow?.id && oldRow?.status === "deprecation-suggested") {
            setDeprecations((r) => r.filter((x) => x.id !== oldRow.id));
          }
        },
      )
      .subscribe();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
      supabase.removeChannel(reqCh);
      supabase.removeChannel(depCh);
      clearInterval(id);
    };
  }, []);

  // Terminology health summary, part 2: dormant consumer-rule count and
  // stale-value-set count. Both are read-only against tables this panel
  // doesn't otherwise own (value_set_dependencies, custom_value_sets) —
  // never written here.
  useEffect(() => {
    let cancelled = false;
    const loadHealth = async () => {
      // Dormant consumer rules: value_set_dependencies rows a consumer
      // registered but that still resolve to no published value set
      // (value_set_id IS NULL) — exactly how much of each consumer's
      // clinical automation (e.g. the Safety Alerts Engine's rule set) is
      // still blocked on a human authoring the real VSAC value set.
      const { data: dormantRows } = await supabase
        .from("value_set_dependencies")
        .select("consumer")
        .is("value_set_id", null);
      if (!cancelled) {
        const counts = new Map<string, number>();
        for (const row of (dormantRows ?? []) as Array<{ consumer: string | null }>) {
          const key = row.consumer || "Unlabeled consumer";
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        setDormantConsumerRules(
          Array.from(counts.entries())
            .map(([consumer, count]) => ({ consumer, count }))
            .sort((a, b) => b.count - a.count),
        );
      }

      // Stale value sets: custom_value_sets has no review_due/needs_review
      // column (checked the live schema before writing this — a parallel
      // effort may add one later), so staleness is computed inline from
      // published_at age instead: a published value set that hasn't been
      // revisited in over a year is overdue for a steward to re-review it
      // against current VSAC/UMLS content. A null published_at can't be
      // aged, so those rows are left out rather than guessed at.
      const staleCutoffIso = new Date(
        Date.now() - STALE_VALUE_SET_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString();
      const { count: staleCount } = await supabase
        .from("custom_value_sets")
        .select("id", { count: "exact", head: true })
        .eq("status", "published")
        .not("published_at", "is", null)
        .lt("published_at", staleCutoffIso);
      if (!cancelled) setStaleValueSetCount(staleCount ?? 0);
    };
    loadHealth();
    const id = setInterval(loadHealth, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // Resolve target_value_set_id -> name for any deprecation-request rows in view.
  useEffect(() => {
    const ids = Array.from(
      new Set(
        requests
          .filter((r) => r.request_type === "deprecate" && r.target_value_set_id)
          .map((r) => r.target_value_set_id!)
          .filter((id) => !(id in targetNames)),
      ),
    );
    if (ids.length === 0) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("custom_value_sets").select("id, name").in("id", ids);
      if (cancelled || !data) return;
      setTargetNames((prev) => {
        const next = { ...prev };
        for (const row of data as any[]) next[row.id] = row.name;
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [requests, targetNames]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#0c2340]">
            <Bot className="h-5 w-5" />
            <h3 className="text-lg font-semibold">Auto Terminologist · Activity</h3>
            <InfoHint
              className="ml-1.5"
              text="Purely demand-driven agent — it only acts on governed change requests filed in terminology_requests by other SPEHR consumers, never scans patient data opportunistically. Before drafting anything new it runs a quality gate and checks the existing Value Set Library for an exact or near-duplicate match (merging into the existing entry when appropriate). It can also action deprecation-suggestion requests, flagging an existing published value set for a steward to retire. It never submits for review or publishes on its own — promoting a draft or deprecating a value set always requires a human action in the Value Set Library. Current requesting consumers: Auto Doc (clinical/CDS coverage gaps found per admission), Auto Admin (billing + population-health coverage gaps), and Safety Alerts Engine (medication/allergy safety value sets — by far the highest-volume consumer today)."
            />
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Loop active · 10 min cadence
        </span>
      </div>

      {latest && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
          <span className="font-semibold text-slate-800">Last cycle:</span>{" "}
          {new Date(latest.run_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (
          {formatAgo(lastRunAt)}) — {latest.message}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
        <span className="font-semibold uppercase tracking-wider text-slate-500">Consumers:</span>
        <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5">
          <span className="font-semibold text-slate-700">Auto Doc</span>
          <span className="ml-1 text-slate-500">→ clinical gaps</span>
        </span>
        <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5">
          <span className="font-semibold text-slate-700">Auto Admin</span>
          <span className="ml-1 text-slate-500">
            → billing / population health (+ IT hand-off on infra failure)
          </span>
        </span>
        <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5">
          <span className="font-semibold text-slate-700">Safety Alerts Engine</span>
          <span className="ml-1 text-slate-500">→ medication/allergy safety</span>
        </span>
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50/60 px-4 py-3">
        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
          <Activity className="h-3.5 w-3.5" />
          Terminology Health
          <InfoHint
            className="ml-0.5"
            text="Read-only signals, computed from terminology_requests, value_set_dependencies and custom_value_sets — nothing on this panel ever writes to those tables. Open-gap age/priority is already-filed demand still waiting on a steward; dormant consumer rules are registered dependencies (value_set_dependencies) with no published value set behind them yet — exactly how much of each consumer's clinical automation is blocked on authoring. Stale value sets are flagged by published_at age since custom_value_sets doesn't carry its own review-due column yet."
          />
        </div>
        <div className="grid gap-3 text-[11px] sm:grid-cols-3">
          <div className="flex items-start gap-2">
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <div>
              <div className="font-semibold text-slate-700">Open Gaps by Age</div>
              <div className="mt-0.5 text-slate-600">
                <span className="font-semibold text-emerald-700">
                  {openGapHealth.buckets.under24h}
                </span>{" "}
                open &lt; 24h
                {" · "}
                <span className="font-semibold text-amber-700">
                  {openGapHealth.buckets.oneTo7Days}
                </span>{" "}
                open 1–7 days
                {" · "}
                <span className="font-semibold text-red-700">
                  {openGapHealth.buckets.over7Days}
                </span>{" "}
                open &gt; 7 days
              </div>
              {(openGapHealth.byPriority.urgent || openGapHealth.byPriority.high) && (
                <div className="mt-0.5 text-slate-500">
                  {["urgent", "high"]
                    .filter((p) => openGapHealth.byPriority[p])
                    .map((p) => `${openGapHealth.byPriority[p]} ${p} priority`)
                    .join(" · ")}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Archive className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <div>
              <div className="font-semibold text-slate-700">Dormant Consumer Rules</div>
              {dormantConsumerRules.length === 0 ? (
                <div className="mt-0.5 text-slate-400">
                  None — every registered rule resolves to a published value set.
                </div>
              ) : (
                <div className="mt-0.5 space-y-0.5 text-slate-600">
                  {dormantConsumerRules.map((d) => (
                    <div key={d.consumer}>
                      <span className="font-semibold text-slate-700">{d.consumer}</span>: {d.count}{" "}
                      rule{d.count === 1 ? "" : "s"} still blocked
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <div>
              <div className="font-semibold text-slate-700">Stale Value Sets</div>
              <div className="mt-0.5 text-slate-600">
                {staleValueSetCount == null ? (
                  <span className="text-slate-400">loading…</span>
                ) : staleValueSetCount === 0 ? (
                  <span className="text-slate-400">
                    None published over {STALE_VALUE_SET_DAYS} days ago.
                  </span>
                ) : (
                  <>
                    <span className="font-semibold text-amber-700">{staleValueSetCount}</span>{" "}
                    published over {STALE_VALUE_SET_DAYS} days ago — due for review
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
          <Inbox className="h-3.5 w-3.5" />
          Terminology Requests
        </div>
        <input
          type="text"
          placeholder="Search requests…"
          value={requestQuery}
          onChange={(e) => setRequestQuery(e.target.value)}
          className="h-7 w-56 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {consumerOptions.map((c) => {
          const active = consumerFilter === c;
          return (
            <button
              key={c}
              type="button"
              onClick={() => setConsumerFilter(c)}
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                active
                  ? "border-[#0c2340] bg-[#0c2340] text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              {c}
            </button>
          );
        })}
      </div>
      {filteredRequests.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50/40 px-4 py-6 text-sm text-slate-500">
          {requests.length === 0
            ? "No terminology requests submitted yet."
            : "No matches for your search."}
        </div>
      ) : (
        <div className="space-y-3">
          <RequestSectionBlock
            title="Ready to Import"
            icon={CheckCheck}
            rows={sectionedRequests.ready}
            collapsed={collapsedSections.ready}
            onToggle={() => toggleSection("ready")}
            emptyText="None right now — nothing is just a click away."
            renderRow={(r) => (
              <ReadyToImportRow
                key={r.id}
                r={r}
                stewardGate={stewardGate}
                stewardAllowed={stewardAllowed}
                importingId={importingId}
                importReadyToImport={importReadyToImport}
                importKnownVsacCandidate={importKnownVsacCandidate}
                onDelete={deleteRequest}
              />
            )}
          />

          <RequestSectionBlock
            title="Needs Your Review"
            icon={FileText}
            rows={sectionedRequests.review}
            collapsed={collapsedSections.review}
            onToggle={() => toggleSection("review")}
            emptyText="None right now — nothing is waiting on a decision."
            renderRow={(r) => (
              <ReviewRow
                key={r.id}
                r={r}
                isExpanded={expandedBriefId === r.id}
                onToggleBrief={() => setExpandedBriefId(expandedBriefId === r.id ? null : r.id)}
                actioningId={actioningId}
                markSentToVsac={markSentToVsac}
                markResolved={markResolved}
                linkVsacOid={linkVsacOid}
                linkOidDraftValue={linkOidDraft[r.id] ?? ""}
                setLinkOidDraft={(value) => setLinkOidDraft((d) => ({ ...d, [r.id]: value }))}
                targetName={
                  r.request_type === "deprecate" && r.target_value_set_id
                    ? (targetNames[r.target_value_set_id] ?? null)
                    : null
                }
                stewardGate={stewardGate}
                stewardAllowed={stewardAllowed}
                approveDeprecation={approveDeprecation}
                dismissDeprecation={dismissDeprecation}
                onDelete={deleteRequest}
              />
            )}
          />

          <RequestSectionBlock
            title="Awaiting VSAC Publication"
            icon={Clock}
            rows={sectionedRequests.awaiting}
            collapsed={collapsedSections.awaiting}
            onToggle={() => toggleSection("awaiting")}
            emptyText="None right now — nothing is waiting on VSAC to publish."
            renderRow={(r) => <AwaitingRow key={r.id} r={r} onDelete={deleteRequest} />}
          />

          <RequestSectionBlock
            title="Resolved"
            icon={CheckCircle2}
            rows={sectionedRequests.resolved}
            collapsed={collapsedSections.resolved}
            onToggle={() => toggleSection("resolved")}
            emptyText="Nothing resolved yet."
            compact
            renderRow={(r) => (
              <ResolvedRow
                key={r.id}
                r={r}
                targetName={
                  r.request_type === "deprecate" && r.target_value_set_id
                    ? (targetNames[r.target_value_set_id] ?? null)
                    : null
                }
                onDelete={deleteRequest}
              />
            )}
          />
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
          <Archive className="h-3.5 w-3.5" />
          Deprecation Suggestions
        </div>
        <span className="text-[11px] text-slate-500">{deprecations.length} pending</span>
      </div>
      <div className="scroll-feed rounded-lg border border-slate-200 divide-y divide-slate-100 bg-slate-50/40">
        {deprecations.length === 0 ? (
          <div className="px-4 py-6 text-sm text-slate-500">
            No value sets currently flagged for deprecation.
          </div>
        ) : (
          deprecations.map((d) => {
            const change = latestChange(d.change_history);
            return (
              <div key={d.id} className="flex items-start gap-3 px-4 py-3">
                <span className="mt-0.5 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  <Archive className="h-3 w-3" />
                  deprecation-suggested
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-slate-800 leading-snug">{d.name}</p>
                  <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3">
                    {d.vocabulary && <span>{d.vocabulary}</span>}
                    {d.oid && <span className="font-mono text-slate-600">OID {d.oid}</span>}
                  </div>
                  {change && <p className="mt-1 text-xs text-slate-600 leading-snug">{change}</p>}
                </div>
                {d.oid && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(d.oid!);
                        toast.success("OID copied — paste into the Value Set Library to open");
                      } catch {
                        toast.error("Copy failed");
                      }
                    }}
                    className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    title="Copy OID to jump to this value set in the Library"
                  >
                    <Copy className="h-3 w-3" />
                    Copy OID
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Terminology Requests — per-section row components                 */
/*  Split out of the single flat-list render above so each of the 4    */
/*  lifecycle sections (see sectionOf() / RequestSection above) can     */
/*  show only what's relevant to that section's state, instead of every */
/*  row carrying every PR #56-#61 callout regardless of relevance.      */
/* ------------------------------------------------------------------ */

function DeleteRequestButton({
  r,
  onDelete,
}: {
  r: RequestRow;
  onDelete: (r: RequestRow) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => void onDelete(r)}
      className="ml-1 inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
      aria-label="Delete request"
      title="Delete request"
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}

/**
 * One of the 4 lifecycle sections under "Terminology Requests": a
 * collapsible header with a count, and (when open) either the rows
 * themselves or a one-line "none right now" message. `compact` drops the
 * divided-card background for sections (Resolved) whose rows are already
 * a tight audit list rather than full cards.
 */
function RequestSectionBlock<T>({
  title,
  icon: Icon,
  rows,
  collapsed,
  onToggle,
  emptyText,
  renderRow,
  compact,
}: {
  title: string;
  icon: LucideIcon;
  rows: T[];
  collapsed: boolean;
  onToggle: () => void;
  emptyText: string;
  renderRow: (row: T) => ReactNode;
  compact?: boolean;
}) {
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 py-1 text-left"
      >
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5" />
          {title}
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-slate-200 px-1 text-[10px] font-semibold text-slate-700">
            {rows.length}
          </span>
        </span>
        {collapsed ? (
          <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
        ) : (
          <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
        )}
      </button>
      {!collapsed &&
        (rows.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50/40 px-4 py-2.5 text-[11px] text-slate-400">
            {emptyText}
          </div>
        ) : (
          <div
            className={
              compact
                ? "rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white"
                : "scroll-feed rounded-lg border border-slate-200 divide-y divide-slate-100 bg-slate-50/40"
            }
          >
            {rows.map(renderRow)}
          </div>
        ))}
    </div>
  );
}

/**
 * What the Auto Terminologist staged for a `vsac_staged` request: the real
 * VSAC value set, retrieved over the authenticated API and left as an
 * UNPUBLISHED draft. Read-only on purpose — the steward's only action is to
 * review and publish the draft in the Value Set Library; the next cycle then
 * resolves this request on its own.
 *
 * Provenance is read lazily from the draft row (not added to the list query
 * above) so this panel keeps working on a database that hasn't had the
 * `provenance` column migration applied yet — a `vsac_staged` row can only
 * exist once it has been.
 */
/** The slice of `custom_value_sets.provenance` this card displays. */
type StagedProvenance = {
  vsac_version?: string | null;
  vsac_publisher?: string | null;
  codes_retrieved?: number | null;
  retrieved_at?: string | null;
  match?: { seed_matched?: number; seed_total?: number; coverage?: number };
};

type StagedDraftInfo = {
  name: string;
  status: string;
  oid: string | null;
  provenance: StagedProvenance | null;
};

function VsacStagedCard({ r }: { r: RequestRow }) {
  const [info, setInfo] = useState<StagedDraftInfo | null | "missing">(null);

  useEffect(() => {
    let cancelled = false;
    if (!r.value_set_id) {
      setInfo("missing");
      return;
    }
    void (async () => {
      const { data, error } = await supabase
        .from("custom_value_sets")
        .select("name, status, oid, provenance")
        .eq("id", r.value_set_id as string)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        setInfo("missing");
        return;
      }
      setInfo({
        name: String(data.name ?? ""),
        status: String(data.status ?? "draft"),
        oid: data.oid ?? null,
        provenance:
          data.provenance && typeof data.provenance === "object" && !Array.isArray(data.provenance)
            ? (data.provenance as StagedProvenance)
            : null,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [r.value_set_id]);

  const prov = info && info !== "missing" ? info.provenance : null;
  const match = prov?.match;
  const retrievedAt = typeof prov?.retrieved_at === "string" ? prov.retrieved_at : null;

  return (
    <div className="ml-1 rounded-md border border-cyan-300 bg-cyan-50 px-3 py-2 text-[11px] text-cyan-900 space-y-1">
      <div className="flex items-center gap-1.5 font-semibold">
        <CheckCircle2 className="h-3 w-3" />
        Retrieved from VSAC — staged as an unpublished draft
      </div>
      {info === null && <div className="text-cyan-700">Loading provenance…</div>}
      {info === "missing" && (
        <div className="text-amber-700">
          The staged draft could not be found — it may have been deleted. The next cycle will
          re-open this request.
        </div>
      )}
      {info && info !== "missing" && (
        <>
          <div>
            <span className="font-semibold">{info.name}</span>
            {" · "}
            <span className="capitalize">{info.status}</span>
            {info.oid && (
              <>
                {" · OID "}
                <span className="font-mono">{info.oid}</span>
              </>
            )}
          </div>
          {prov && (
            <div className="text-cyan-800">
              VSAC version {prov.vsac_version ?? "not reported"}
              {prov.vsac_publisher ? ` · ${prov.vsac_publisher}` : ""}
              {" · "}
              {prov.codes_retrieved ?? "?"} codes
              {retrievedAt ? ` · retrieved ${new Date(retrievedAt).toLocaleString()}` : ""}
              {match && typeof match.seed_matched === "number"
                ? ` · contains ${match.seed_matched}/${match.seed_total} of the codes that triggered this request`
                : ""}
            </div>
          )}
          <div className="text-cyan-800">
            Nothing is live yet. Open <span className="font-semibold">Value Set Library</span>,
            review this draft, and publish it — this request then resolves automatically.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * "Ready to Import" card — status === "ready_to_import" with a staged
 * preview, and/or a non-empty known_vsac_candidates hit (Gap 1). The point
 * of this section is "click to resolve this," so it skips the Brief
 * entirely and the per-row status chip the flat list used to carry —
 * being in this section already says everything that chip said.
 */
function ReadyToImportRow({
  r,
  stewardGate,
  stewardAllowed,
  importingId,
  importReadyToImport,
  importKnownVsacCandidate,
  onDelete,
}: {
  r: RequestRow;
  stewardGate: ReturnType<typeof useRolePermissions>["gate"];
  stewardAllowed: boolean;
  importingId: string | null;
  importReadyToImport: (r: RequestRow) => void;
  importKnownVsacCandidate: (r: RequestRow, c: KnownVsacCandidate) => void;
  onDelete: (r: RequestRow) => void;
}) {
  const { time, ago } = requestTimeLabel(r.requested_at);
  const hasPreview = r.status === "ready_to_import" && !!r.vsac_expansion_preview;
  const isStaged = r.status === "vsac_staged";
  // A staged request already has its value set in the library (as an
  // unpublished draft) — offering to import the catalog candidates again would
  // only collide with it on OID, so the candidate list is hidden.
  const candidates =
    !isStaged && Array.isArray(r.known_vsac_candidates) ? r.known_vsac_candidates : [];

  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700">
          {r.requesting_consumer}
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-slate-800 leading-snug">{r.requested_name}</p>
          <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3">
            <span>{time}</span>
            <span>({ago})</span>
          </div>
        </div>
        <DeleteRequestButton r={r} onDelete={onDelete} />
      </div>

      {isStaged && <VsacStagedCard r={r} />}

      {hasPreview && r.vsac_expansion_preview && (
        <div className="ml-1 rounded-md border border-teal-300 bg-teal-50 px-3 py-2 text-[11px] text-teal-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCheck className="h-3 w-3" />
                Published in VSAC — Import Now
              </div>
              <div className="mt-0.5 text-teal-800">
                {r.vsac_expansion_preview.title || r.vsac_expansion_preview.name || "Untitled"}
                {" · "}
                {r.vsac_expansion_preview.total ?? r.vsac_expansion_preview.codes.length} codes
                {" · "}
                <span className="capitalize">{r.vsac_expansion_preview.type}</span>
                {" · OID "}
                <span className="font-mono">{r.vsac_expansion_preview.oid}</span>
              </div>
            </div>
            <button
              type="button"
              {...stewardGate("dictionary.steward_approve", () => void importReadyToImport(r))}
              disabled={!stewardAllowed || importingId === r.id}
              className="shrink-0 inline-flex h-7 items-center gap-1 rounded-md border border-teal-400 bg-teal-600 px-2.5 text-[11px] font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
              title={stewardAllowed ? "Import this value set now" : DISABLED_MESSAGE}
            >
              {importingId === r.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                "Import Now"
              )}
            </button>
          </div>
          {!stewardAllowed && (
            <div className="mt-1 text-[10px] text-amber-700">{DISABLED_MESSAGE}</div>
          )}
        </div>
      )}

      {candidates.length > 0 && (
        <div className="ml-1 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900 space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold">
            <CheckCircle2 className="h-3 w-3" />
            Found in VSAC — Consider Importing
          </div>
          {candidates.map((c) => (
            <div
              key={c.oid}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-200 bg-white px-2 py-1"
            >
              <div className="min-w-0 text-emerald-900">
                <span className="font-semibold">{c.name}</span>{" "}
                <span className="text-emerald-700">· {c.publisher}</span>{" "}
                <span className="font-mono text-[10px] text-emerald-700">OID {c.oid}</span>
              </div>
              <button
                type="button"
                {...stewardGate(
                  "dictionary.steward_approve",
                  () => void importKnownVsacCandidate(r, c),
                )}
                disabled={!stewardAllowed || importingId === r.id}
                className="shrink-0 inline-flex h-6 items-center gap-1 rounded-md border border-emerald-300 bg-emerald-600 px-2 text-[10px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                title={stewardAllowed ? "Import this VSAC value set now" : DISABLED_MESSAGE}
              >
                {importingId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Import Now"}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * "Needs Your Review" card — pending/sent_to_vsac rows that aren't
 * ready-to-act and aren't deprecation requests' lean-only path. Shows a
 * one-line reasoning summary by default; the full Brief (binding
 * strength, VSAC Purpose fields, grouping component list, possible
 * existing match, candidate codes) stays behind the Brief toggle so the
 * card itself stays lean when collapsed. Deprecation requests never carry
 * a brief of their own, so they render a lean variant with just the
 * target + notes.
 */
function ReviewRow({
  r,
  isExpanded,
  onToggleBrief,
  actioningId,
  markSentToVsac,
  markResolved,
  linkVsacOid,
  linkOidDraftValue,
  setLinkOidDraft,
  targetName,
  stewardGate,
  stewardAllowed,
  approveDeprecation,
  dismissDeprecation,
  onDelete,
}: {
  r: RequestRow;
  isExpanded: boolean;
  onToggleBrief: () => void;
  actioningId: string | null;
  markSentToVsac: (r: RequestRow) => void;
  markResolved: (r: RequestRow) => void;
  linkVsacOid: (r: RequestRow, oid: string) => void;
  linkOidDraftValue: string;
  setLinkOidDraft: (value: string) => void;
  targetName: string | null;
  stewardGate: ReturnType<typeof useRolePermissions>["gate"];
  stewardAllowed: boolean;
  approveDeprecation: (r: RequestRow) => void;
  dismissDeprecation: (r: RequestRow) => void;
  onDelete: (r: RequestRow) => void;
}) {
  const { time, ago } = requestTimeLabel(r.requested_at);
  const isDeprecate = r.request_type === "deprecate";
  const actionable = !isDeprecate && ACTIONABLE_STATUSES.has(String(r.status ?? "pending"));
  // "drafted" is the status the demand pass sets once it has flagged the
  // target value set "deprecation-suggested" (see
  // processPendingTerminologyRequests) — that's the point a steward can
  // actually decide, not "pending" (still waiting on the next cycle to
  // pick it up).
  const deprecateReadyForDecision = isDeprecate && r.status === "drafted";
  const seedCodes: Array<{ code?: string; display?: string; vocabulary?: string }> = Array.isArray(
    r.seed_codes,
  )
    ? r.seed_codes
    : [];

  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700">
          {r.requesting_consumer}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {isDeprecate ? (
              <>
                <span className="inline-flex items-center rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                  Deprecation Request
                </span>
                <p className="text-sm font-medium text-slate-800 leading-snug">
                  {targetName
                    ? `Target: ${targetName}`
                    : `Deprecation target label: ${r.requested_name}`}
                </p>
              </>
            ) : (
              <p className="text-sm font-medium text-slate-800 leading-snug">{r.requested_name}</p>
            )}
            <span
              className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadge(r.status)}`}
            >
              {r.status ?? "pending"}
            </span>
            {r.priority && r.priority !== "normal" && (
              <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                priority: {r.priority}
              </span>
            )}
            {!isDeprecate && Number(r.occurrence_count) > 1 && (
              <span
                className="inline-flex items-center rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700"
                title="How many distinct patients stand behind this gap (same requesting consumer + requested name). Repeat sweep visits for the same patient count once. This section is sorted by this, highest first."
              >
                {r.occurrence_count} patients
              </span>
            )}
          </div>
          {!isDeprecate && !isExpanded && (
            <p className="mt-1 text-[11px] text-slate-600 leading-snug line-clamp-1">
              {r.reasoning ??
                "Awaiting Auto Terminologist analysis — check back after the next cycle."}
            </p>
          )}
          {isDeprecate && r.status === "pending" && (
            <p className="mt-1 text-[11px] text-slate-500 leading-snug">
              Filed — the next cycle will flag the target value set "deprecation-suggested" for your
              decision.
            </p>
          )}
          {deprecateReadyForDecision && (
            <p className="mt-1 text-[11px] text-amber-700 leading-snug">
              Target flagged "deprecation-suggested" — Approve to retire it, or Dismiss to keep it
              published.
            </p>
          )}
          {r.justification && (
            <p className="mt-1 text-xs text-slate-600 leading-snug">{r.justification}</p>
          )}
          {r.quality_gate_notes && (
            <p className="mt-1 text-[11px] text-amber-700 leading-snug">
              Gate: {r.quality_gate_notes}
            </p>
          )}
          <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3">
            <span>{time}</span>
            <span>({ago})</span>
          </div>
        </div>
        {!isDeprecate && (
          <button
            type="button"
            onClick={onToggleBrief}
            className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
            title="View suggestion brief"
          >
            <FileText className="h-3 w-3" />
            Brief
            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        )}
        {actionable && r.status !== "sent_to_vsac" && (
          <button
            type="button"
            disabled={actioningId === r.id}
            onClick={() => void markSentToVsac(r)}
            className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-60"
            title="Record that this brief's recommendation has been taken to NLM VSAC for authoring"
          >
            <Send className="h-3 w-3" />
            Mark as Sent to VSAC
          </button>
        )}
        {r.status === "sent_to_vsac" && (
          <button
            type="button"
            disabled={actioningId === r.id}
            onClick={() => void markResolved(r)}
            className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
            title="Mark resolved once the matching value set has been imported from VSAC"
          >
            <CheckCheck className="h-3 w-3" />
            Mark Resolved
          </button>
        )}
        {deprecateReadyForDecision && (
          <>
            <button
              type="button"
              {...stewardGate("dictionary.steward_approve", () => void dismissDeprecation(r))}
              disabled={!stewardAllowed || actioningId === r.id}
              className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"
              title={stewardAllowed ? "Keep this value set published" : DISABLED_MESSAGE}
            >
              Dismiss
            </button>
            <button
              type="button"
              {...stewardGate("dictionary.steward_approve", () => void approveDeprecation(r))}
              disabled={!stewardAllowed || actioningId === r.id}
              className="ml-1 inline-flex h-7 items-center gap-1 rounded-md border border-rose-300 bg-rose-600 px-2 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              title={stewardAllowed ? "Deprecate this value set" : DISABLED_MESSAGE}
            >
              <Archive className="h-3 w-3" />
              Approve Deprecation
            </button>
          </>
        )}
        <DeleteRequestButton r={r} onDelete={onDelete} />
      </div>

      {/* Linked-OID rows live in the "Awaiting VSAC Publication" section —
          this one only ever needs the input to create that link. */}
      {!isDeprecate &&
        !r.linked_vsac_oid &&
        LINKABLE_STATUSES.has(String(r.status ?? "pending")) && (
          <div className="ml-1 flex flex-wrap items-center gap-1.5">
            <Link2 className="h-3 w-3 text-slate-400" />
            <input
              type="text"
              // L13: the full sentence ("Paste real VSAC OID once
              // authoring has started…") doesn't fit this input at its
              // width/font size and rendered visibly truncated
              // mid-word ("...has sta") with no ellipsis, since browsers
              // don't apply text-overflow to native placeholder text.
              // Shortened it to something that reliably fits at w-72, and
              // moved the full guidance + a real OID example into the
              // tooltip, which doesn't have that constraint.
              placeholder="Paste the real VSAC OID…"
              title="Paste the real VSAC OID once authoring has started in VSAC, e.g. 2.16.840.1.113883.3.464.1003.103.12.1001"
              value={linkOidDraftValue}
              onChange={(e) => setLinkOidDraft(e.target.value)}
              className="h-7 w-72 rounded-md border border-slate-200 bg-white px-2 font-mono text-[11px] text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
            <button
              type="button"
              disabled={!linkOidDraftValue.trim() || actioningId === r.id}
              onClick={() => void linkVsacOid(r, linkOidDraftValue)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              title="Link this OID so the background cycle checks it for publication"
            >
              Link VSAC OID
            </button>
          </div>
        )}

      {!isDeprecate && isExpanded && (
        <div className="ml-1 rounded-md border border-slate-200 bg-white px-3 py-2.5 text-[11px] text-slate-700 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Suggestion Brief · for a human to review and author in VSAC
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            <div>
              <span className="font-semibold text-slate-500">Suggested Name</span>
              <div className="text-slate-800">{r.requested_name}</div>
            </div>
            <div>
              <span className="font-semibold text-slate-500">Source Vocabulary</span>
              <div className="text-slate-800">{r.vocabulary ?? "—"}</div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Clinical Purpose</span>
              <div className="text-slate-800">
                Filed by <span className="font-medium">{r.requesting_consumer}</span>
                {r.justification ? `: ${r.justification}` : " — no justification given."}
              </div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Recommended Definition Type</span>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                {r.recommended_type ? (
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold capitalize ${
                      r.recommended_type === "intensional"
                        ? "border-violet-200 bg-violet-50 text-violet-800"
                        : r.recommended_type === "grouping"
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : "border-sky-200 bg-sky-50 text-sky-800"
                    }`}
                  >
                    {r.recommended_type}
                  </span>
                ) : (
                  <span className="text-slate-400">Not yet determined</span>
                )}
                {r.recommended_binding_strength && (
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold capitalize ${bindingStrengthBadgeClass(r.recommended_binding_strength)}`}
                    title="FHIR ValueSet binding strength — advisory, a human steward decides the real value in VSAC"
                  >
                    binding: {r.recommended_binding_strength}
                  </span>
                )}
              </div>
              {r.reasoning && <div className="mt-1 text-slate-600 leading-snug">{r.reasoning}</div>}
            </div>

            {r.possible_existing_match && (
              <div className="sm:col-span-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-amber-800">
                  <AlertTriangle className="h-3 w-3" />
                  Possible existing coverage
                </div>
                <div className="mt-0.5 text-amber-700 leading-snug">
                  {r.possible_existing_match.match_reason}
                  {r.possible_existing_match.oid && (
                    <span className="font-mono"> (OID {r.possible_existing_match.oid})</span>
                  )}
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">
                {r.recommended_type === "intensional" || r.recommended_type === "grouping"
                  ? "Suggested Root Concept"
                  : "Candidate Codes"}
              </span>
              {(r.recommended_type === "intensional" || r.recommended_type === "grouping") &&
              r.suggested_root_concept?.code ? (
                <div className="mt-0.5 font-mono text-[10px] text-slate-700">
                  {r.suggested_root_concept.code} —{" "}
                  <span className="font-sans">{r.suggested_root_concept.display}</span>
                </div>
              ) : seedCodes.length > 0 ? (
                <ul className="mt-0.5 space-y-0.5">
                  {seedCodes.slice(0, 10).map((c, i) => (
                    <li key={i} className="font-mono text-[10px] text-slate-700">
                      {c.code ?? "—"}{" "}
                      <span className="font-sans text-slate-600">{c.display ?? ""}</span>
                    </li>
                  ))}
                  {seedCodes.length > 10 && (
                    <li className="text-slate-400">+ {seedCodes.length - 10} more</li>
                  )}
                </ul>
              ) : (
                <div className="mt-0.5 text-slate-400">No candidate codes staged yet</div>
              )}
            </div>

            {r.umls_candidates && (
              <div className="sm:col-span-2">
                <span className="font-semibold text-slate-500">
                  UMLS Suggestions
                  {r.umls_candidates.keyword ? ` for "${r.umls_candidates.keyword}"` : ""}
                </span>
                {Array.isArray(r.umls_candidates.hits) && r.umls_candidates.hits.length > 0 ? (
                  <>
                    <ul className="mt-0.5 space-y-0.5">
                      {r.umls_candidates.hits.slice(0, 8).map((c, i) => (
                        <li key={i} className="font-mono text-[10px] text-slate-700">
                          {c.code ?? "—"}{" "}
                          <span className="font-sans text-slate-600">{c.display ?? ""}</span>
                        </li>
                      ))}
                      {r.umls_candidates.hits.length > 8 && (
                        <li className="text-slate-400">
                          + {r.umls_candidates.hits.length - 8} more
                        </li>
                      )}
                    </ul>
                    <div className="mt-0.5 text-[10px] text-slate-400">
                      Suggestions only — not part of the candidate codes above.
                    </div>
                  </>
                ) : (
                  <div className="mt-0.5 text-slate-400">UMLS returned no matching concepts</div>
                )}
              </div>
            )}

            {r.recommended_type === "grouping" &&
              Array.isArray(r.suggested_root_concept?.componentValueSets) &&
              r.suggested_root_concept!.componentValueSets!.length > 0 && (
                <div className="sm:col-span-2">
                  <span className="font-semibold text-slate-500">
                    Compose From Published Value Sets
                  </span>
                  <ul className="mt-0.5 space-y-0.5">
                    {r.suggested_root_concept!.componentValueSets!.map((cvs) => (
                      <li key={cvs.value_set_id} className="text-slate-700">
                        {cvs.name}
                        {cvs.oid && (
                          <span className="ml-1 font-mono text-[10px] text-slate-500">
                            OID {cvs.oid}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Intended Consumer</span>
              <div className="text-slate-800">
                {r.requesting_consumer}
                {r.clinical_application ? ` · ${r.clinical_application}` : ""}
              </div>
            </div>

            <div className="sm:col-span-2 border-t border-slate-100 pt-2 mt-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                VSAC Purpose (draft — paste into VSAC's Metadata tab)
              </div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Clinical Focus</span>
              <div className="text-slate-800 leading-snug">{r.clinical_focus || "—"}</div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Data Element Scope</span>
              <div className="text-slate-800">{r.data_element_scope || "—"}</div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Inclusion Criteria</span>
              <div className="text-slate-800 leading-snug">
                {r.inclusion_criteria ||
                  (r.recommended_type === "grouping"
                    ? "(blank — inherited from component value sets)"
                    : "—")}
              </div>
            </div>
            <div className="sm:col-span-2">
              <span className="font-semibold text-slate-500">Exclusion Criteria</span>
              <div className="text-slate-800 leading-snug">
                {r.exclusion_criteria ||
                  (r.recommended_type === "grouping"
                    ? "(blank — inherited from component value sets)"
                    : "—")}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * "Awaiting VSAC Publication" row — a human already linked a real VSAC
 * OID (via "Link VSAC OID" in the Needs Your Review section) and it just
 * hasn't published yet. The brief already did its job getting here, so
 * this is only the OID + last-checked signal that it's being polled, not
 * stalled — no brief re-display needed.
 */
function AwaitingRow({ r, onDelete }: { r: RequestRow; onDelete: (r: RequestRow) => void }) {
  const { time, ago } = requestTimeLabel(r.requested_at);
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <span className="mt-0.5 inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700">
        {r.requesting_consumer}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-slate-800 leading-snug">{r.requested_name}</p>
        <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3">
          <span>{time}</span>
          <span>({ago})</span>
        </div>
        <div className="mt-1 text-[11px] text-slate-500">
          Linked VSAC OID <span className="font-mono text-slate-700">{r.linked_vsac_oid}</span>
          {" · "}
          {r.last_vsac_check_at
            ? `last checked ${formatAgo(r.last_vsac_check_at)}`
            : "not yet checked"}
        </div>
      </div>
      <DeleteRequestButton r={r} onDelete={onDelete} />
    </div>
  );
}

/**
 * "Resolved" row — a compact audit-list entry (name, how it resolved,
 * when), not a full card: the brief, the VSAC signals and the action
 * buttons all did their job already.
 */
function ResolvedRow({
  r,
  targetName,
  onDelete,
}: {
  r: RequestRow;
  targetName: string | null;
  onDelete: (r: RequestRow) => void;
}) {
  const isDeprecate = r.request_type === "deprecate";
  const isRejected = r.status === "rejected";
  const isSuperseded = r.status === "superseded";
  const label = isDeprecate
    ? targetName
      ? `Target: ${targetName}`
      : r.requested_name
    : r.requested_name;
  // Deprecate-type resolutions are told apart by quality_gate_notes rather
  // than value_set_id: that column is set as soon as the demand pass flags
  // the target "deprecation-suggested" (see processPendingTerminologyRequests
  // in auto-terminologist-cycle.ts) and stays set whether a steward later
  // Approves or Dismisses it, so it can't tell those two outcomes apart on
  // its own. approveDeprecation() below clears quality_gate_notes;
  // dismissDeprecation() sets it to a human-readable "dismissed" note.
  const how = isSuperseded
    ? r.quality_gate_notes || "superseded by Phase 0 clean-up"
    : isRejected
      ? r.quality_gate_notes || "rejected"
      : isDeprecate
        ? r.quality_gate_notes || "deprecated"
        : r.value_set_id
          ? "imported"
          : "marked resolved";
  return (
    <div className="flex items-center gap-3 px-4 py-2 text-xs">
      <span
        className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
          isSuperseded
            ? "border-slate-200 bg-slate-50 text-slate-600"
            : isRejected
              ? "border-red-200 bg-red-50 text-red-700"
              : "border-emerald-200 bg-emerald-50 text-emerald-700"
        }`}
      >
        <CheckCircle2 className="h-3 w-3" />
        {isSuperseded ? "superseded" : isRejected ? "rejected" : "resolved"}
      </span>
      <span className="flex-1 min-w-0 truncate text-slate-700">{label}</span>
      <span className="shrink-0 truncate max-w-[40%] text-slate-400" title={how}>
        {how} · {r.resolved_at ? formatAgo(r.resolved_at) : "—"}
      </span>
      <DeleteRequestButton r={r} onDelete={onDelete} />
    </div>
  );
}
