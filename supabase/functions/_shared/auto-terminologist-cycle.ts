/**
 * Auto Terminologist — autonomous clinical terminologist agent.
 * SHARED cycle implementation.
 * --------------------------------------------------------------
 * This is the real implementation of the 10-minute Auto Terminologist
 * cycle. It used to live entirely inside `src/hooks/useAutoTerminologist.ts`
 * as a `setInterval` closure, which meant the cycle only ran while a human
 * had a browser tab open — it went silent for ~28.7h once nobody did
 * (confirmed via `auto_terminologist_log`'s heartbeat gap, 2026-11-16
 * 14:28 -> 2026-11-17 19:11, the exact moment a tab was reopened). The
 * "Loop active - 10 min cadence" badge in the UI was therefore misleading.
 *
 * This module takes NO framework or hardcoded-client dependency — every
 * function takes its Supabase client explicitly — so it's callable from
 * BOTH:
 *   - `src/hooks/useAutoTerminologist.ts` (via the thin re-export
 *     `src/lib/auto-terminologist-cycle.ts`), which keeps its
 *     `setInterval` trigger purely as a convenience for immediate feedback
 *     when a tab happens to be open.
 *   - The `auto-terminologist-cycle` edge function (imports this file
 *     directly, no re-export needed since it's already Deno-native),
 *     invoked every 10 minutes by `pg_cron` regardless of whether any
 *     browser tab is open. THIS is what actually fixes the reliability
 *     gap — the cycle now runs server-side on a fixed schedule.
 *
 * Both callers race for the SAME `auto_terminologist` DB-backed lease
 * (`claim_automation_lease` / `heartbeat_automation_lease`,
 * `supabase/migrations/20260918215359_automation_leases.sql`, confirmed
 * applied live) so an open tab and the cron-triggered edge function can
 * never double-run a cycle — whichever claims the lease for a given
 * ~10-minute window runs it; the other is a no-op.
 *
 * What the cycle does:
 *   0. NEW — VSAC discovery & retrieval (server-side only; needs the
 *      injected `VsacGateway`, which only the edge function supplies — the
 *      browser hook passes none and this step reports itself skipped). For
 *      each pending request whose real seed codes no published value set
 *      covers, looks in NLM VSAC for an existing governed value set that
 *      contains them and stages the best match, with full provenance, as an
 *      inert DRAFT. Runs BEFORE step 1 so "reuse before you create" wins:
 *      a request satisfied here never reaches UMLS-first or self-authoring.
 *      See `vsac-discovery.ts` / `vsac-client.ts`.
 *   1. Scans `terminology_requests` filed by consumer engines (Safety
 *      Alerts, Billing, Auto Doc, Auto Terminologist's own proactive sweep,
 *      etc.) — VSAC-style demand mode. A `create` request that passes the
 *      quality gate is parked as `awaiting_steward` (never re-scanned, never
 *      skipped silently); one that fails it (e.g. no seed codes) becomes
 *      `clarification_needed`. UMLS suggestions are written to the separate
 *      `umls_candidates` column — `seed_codes` is NEVER overwritten. Flags
 *      `deprecate` requests for human review.
 *   2. Drug-Allergy pair auto-link pass.
 *   3. Polls human-linked VSAC OIDs for publication (detection only).
 *   4. NEW — Proactive sweep: for currently-admitted patients, checks
 *      STANDING conditions / medication_orders / allergies against the
 *      published value-set library the same way Safety Alerts Engine's
 *      Rule 1 does (reuses `classTokens` / `substanceMatchesClass` /
 *      `extensionalContains` from `safety-alerts-matching.ts`), filing a
 *      governed `terminology_requests` row for any coverage gap found.
 *      This catches gaps in data that predates any trigger event — the
 *      event-driven engines only ever see *new* orders/conditions.
 *   5. NEW — Value-set staleness: flags published `custom_value_sets`
 *      rows that haven't been published or re-synced from VSAC in over
 *      a year (VSAC's own review cycle) as due for a human review (never
 *      auto-re-syncs). Persists `review_due_at` and logs once per due date.
 *   6. NEW — Value-set dormancy: the real producer behind the "N
 *      deprecation(s) suggested" UI counter. Files a governed
 *      `request_type: 'deprecate'` row (via the same requestTerminologyUpdate()
 *      every other producer uses) for a published value set with zero
 *      registered `value_set_dependencies` consumers, sustained over the
 *      6-month dormancy grace (its own constant) — never deprecates
 *      anything itself; step 1's demand pass is what flags the target
 *      "deprecation-suggested" once filed, and only a human steward's
 *      explicit Approve (AutoTerminologistActivity.tsx) ever retires it.
 *
 *   7. NEW — Packet promotion (edge function only; Phase 1c): turns an auto-drafted
 *      authoring packet into one that can pass background verification, and
 *      moves it to Ready to author once it has. See `runPacketPromotionPass`.
 *
 * THE PUBLISH GATE (changed 2026-11-27 — read before editing anything here):
 * the engine NEVER submits a value set for review and NEVER publishes. The
 * one `custom_value_sets` row it may now CREATE is the VSAC discovery pass's
 * inert `draft` (stamped `provenance.staged_by = 'auto-terminologist'`);
 * before this change every `custom_value_sets` creation needed a human click.
 * A draft is read by no clinical consumer (all filter `status = 'published'`);
 * a steward reviews and publishes it in the Value Set Library, and a DB
 * trigger refuses this engine's service-role credential from moving an
 * auto-staged row to `review`/`published` (migration 20261127120000). The
 * only other writes are the long-standing `deprecation-suggested` flag and
 * `value_set_dependencies` linking, both unchanged. `VSAC_AUTO_STAGE_MODE`
 * selects how far retrieval goes: unset / `preview` (the DEFAULT) stages the
 * match on the request only and a human still clicks Import Now; `draft` is the
 * explicit opt-in that lets this engine create the inert draft itself; `off`
 * disables the step.
 */

import {
  cleanedSearchKeyword,
  codeListFilter,
  recommendDefinitionType,
  requestTerminologyUpdate,
  suggestedRootConceptForStorage,
  type MinimalUmlsClient,
  type VsacExpansionResult,
} from "./value-set-registry.ts";
import {
  parseStageMode,
  QUOTED_REQUEST_NAME,
  runVsacDiscoveryPass,
  type StageMode,
  type VsacDiscoverySummary,
} from "./vsac-discovery.ts";
import type { VsacGateway } from "./vsac-client.ts";
import { buildEntryChecklist } from "./vsac-packet-checklist.ts";
import {
  checkCodesCovered,
  createConceptFhirClient,
  evaluateConditionTag,
  evaluateExtensionalSize,
  evaluateRuleExpansion,
  type ConceptCoverageVerdict,
  type ConceptEntry,
  type ConceptFhirClient,
  type ConceptOverlap,
} from "./concept-coverage.ts";
import {
  classifyCodeSystem,
  createSnomedResolver,
  createUmlsResolver,
  expandSnomedDescendantsTotal,
  expandSnomedRuleReference,
  INTENSIONAL_EXPANSION_MAX,
  INTENSIONAL_EXPANSION_MIN,
  lookupRxNormRelease,
  makeHttpEnv,
  MAX_DEPENDENCY_IDS,
  parseSnomedVersionUri,
  readDescendantRule,
  redactSecrets,
  SCTID_RE,
  SNOMED_INTERNATIONAL_MODULE,
  snomedVersionLabel,
  UMLS_SYSTEMS,
  umlsSabForCodeSystem,
  verifyPacket,
  verifyRxNormCode,
  type CodeVerdict,
  type FetchLike,
  type HttpEnv,
  type PacketForVerification,
  type PublishedCodeSet,
  type PublishedValueSetName,
  type SnomedResolver,
  type UmlsCodeSource,
  type UmlsResolver,
  type UmlsSab,
  type UmlsVerdict,
  type Verification,
} from "./vsac-packet-verification.ts";
import { allergenClassRequestName, findAllergenClassGaps } from "./allergen-class.ts";
import {
  classTokens,
  extensionalContains,
  substanceMatchesClass,
  type MatchableValueSet,
} from "./safety-alerts-matching.ts";
import {
  composePurpose,
  findForbiddenPurposePhrase,
  purposeKindForRequest,
  purposeKindOf,
} from "./vsac-purpose-text.ts";
import { vsacSafeText, vsacSafeTextPatch } from "./vsac-safe-text.ts";
import { allergenClassForRequest, classAliasTokenSource } from "./allergen-class-definitions.ts";
import { readRequirement, runRequirementPacketPass } from "./requirement-packets.ts";
import { createRequirementContentAuthor } from "./requirement-content-io.ts";
import { runCatalogueOrderPass } from "./catalogue-orders.ts";
import { catalogueUseFor } from "./use-catalogue.ts";
import type { AllergenClassPacketResult } from "./allergen-class-packets.ts";

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const RUN_INTERVAL_MS = 10 * 60_000;
const LEADER_LEASE_MS = 3 * 60_000;

// VSAC's own publish/expansion cadence is roughly daily — poll a linked OID
// at most this often so the 10-minute background cycle doesn't hammer VSAC
// for a value set that isn't published yet. Slightly under 24h so a check
// that lands a little late one day still catches up the next.
const VSAC_POLL_INTERVAL_MS = 20 * 60 * 60_000;

// Proactive sweep — bounded so a 10-minute cycle never has to walk every
// admitted patient. Rotates through at most this many admitted patients
// per cycle, oldest-checked-first, and never re-checks a patient sooner
// than SWEEP_RECHECK_MS later. At 15/cycle * 6 cycles/hour that's 90
// patients/hour of throughput — comfortably ahead of typical admitted
// census — while the 4h floor means a small census isn't re-swept every
// 10 minutes for no reason.
const SWEEP_BATCH_SIZE = 15;
const SWEEP_RECHECK_MS = 4 * 60 * 60_000;

// Real VSAC value sets need periodic re-review. VSAC's own value set
// lifecycle is a one-year review cycle, and the Auto Terminologist activity
// panel already treats 365 days as "stale" — this used to be 183 days, which
// made the server and the UI disagree. This is a flag for a human (via the
// existing "Re-sync from VSAC" action), never an auto-re-sync.
const VALUE_SET_REVIEW_DUE_MS = 365 * 24 * 60 * 60_000;

// A published value set nobody uses is proposed for retirement after this
// long: it must be at least this old, and (for a set that has a consumer
// bound) read tracking must have been live this long without a single read.
// Seven days is the owner's choice: published sets are meant to be used.
const VALUE_SET_DORMANCY_GRACE_MS = 7 * 24 * 60 * 60_000;
// After a steward chooses "Keep", the sweep leaves that set alone this long.
const VALUE_SET_KEEP_SNOOZE_MS = 30 * 24 * 60 * 60_000;

// Demand pass bounds. One cycle never reads more than DEMAND_SCAN_LIMIT
// requests, never runs more than UMLS_SEARCHES_PER_CYCLE candidate searches,
// and stops searching after UMLS_ERROR_BREAKER consecutive failures, so the
// first run over a backlog drains over a few cycles instead of hammering UMLS.
const DEMAND_SCAN_LIMIT = 500;
const UMLS_SEARCHES_PER_CYCLE = 25;
const UMLS_ERROR_BREAKER = 3;
// "approximate" is less strict than the default "words" (which needs every
// word to match and finds nothing for multi-word clinical phrases).
const UMLS_CANDIDATE_SEARCH_TYPE = "approximate";

const VALID_VOCABS = new Set(["SNOMED CT", "ICD-10", "RxNorm", "LOINC"]);

export type SeedCode = { code: string; display: string; vocabulary: string };

/* ------------------------------------------------------------------ */
/*  DB-backed lease (leader election across open tabs AND the          */
/*  cron-triggered edge function)                                      */
/* ------------------------------------------------------------------ */

/**
 * Atomically claim the auto_terminologist lease via a single UPDATE ...
 * WHERE ... RETURNING call in Postgres (claim_automation_lease). Zero rows
 * returned means another caller (a different tab, or the edge function)
 * currently holds the lease or the cadence interval hasn't elapsed yet —
 * skip this cycle. One row means this caller now owns the cycle and
 * `last_run_at` has already been advanced atomically.
 */
export async function claimLease(
  client: MinimalUmlsClient,
  holder: string,
  leaseMs: number = LEADER_LEASE_MS,
  minIntervalMs: number = RUN_INTERVAL_MS,
): Promise<boolean> {
  try {
    if (!client.rpc) return false;
    const { data, error } = await client.rpc("claim_automation_lease", {
      _engine: "auto_terminologist",
      _holder: holder,
      _lease_ms: leaseMs,
      _min_interval_ms: minIntervalMs,
    });
    if (error) {
      console.warn("[auto-term] claim_automation_lease failed", error);
      return false;
    }
    return Array.isArray(data) && data.length > 0;
  } catch (e) {
    console.warn("[auto-term] claim_automation_lease threw", e);
    return false;
  }
}

/**
 * Best-effort mid-cycle lease renewal so a long-running cycle can't have
 * its lease stolen by another caller before it finishes. Never throws — a
 * failed renewal just means the lease may lapse and another caller could
 * pick up the *next* cycle, which is an acceptable degradation, not a
 * correctness bug.
 */
export async function heartbeatLease(
  client: MinimalUmlsClient,
  holder: string,
  leaseMs: number = LEADER_LEASE_MS,
): Promise<void> {
  try {
    if (!client.rpc) return;
    const { error } = await client.rpc("heartbeat_automation_lease", {
      _engine: "auto_terminologist",
      _holder: holder,
      _lease_ms: leaseMs,
    });
    if (error) console.warn("[auto-term] heartbeat_automation_lease failed", error);
  } catch (e) {
    console.warn("[auto-term] heartbeat_automation_lease threw", e);
  }
}

/**
 * Best-effort release, purely an optimisation — never awaited, never lets
 * cleanup depend on it succeeding. Reuses heartbeat_automation_lease with
 * a negative lease so `leased_until` moves into the past, making the row
 * immediately claimable by the next caller rather than making it wait out
 * the full TTL.
 */
export function releaseLeaseBestEffort(client: MinimalUmlsClient, holder: string): void {
  try {
    if (!client.rpc) return;
    // supabase-js query/rpc builders are thenables — the HTTP request is
    // only actually sent once `.then()` (or `.catch()`) is called on them.
    client
      .rpc("heartbeat_automation_lease", {
        _engine: "auto_terminologist",
        _holder: holder,
        _lease_ms: -1000,
      })
      .then(
        () => {},
        () => {},
      );
  } catch {
    /* best-effort only — cleanup must not depend on this */
  }
}

/* ------------------------------------------------------------------ */
/*  Activity logging                                                   */
/* ------------------------------------------------------------------ */

export async function logActivity(
  client: MinimalUmlsClient,
  opts: {
    message: string;
    value_set_id?: string | null;
    confidence?: number | null;
    action: string;
    theme?: string | null;
    codes_count?: number | null;
  },
) {
  try {
    await client.from("auto_terminologist_log").insert({
      message: opts.message,
      value_set_id: opts.value_set_id ?? null,
      confidence: opts.confidence ?? null,
      action: opts.action,
      theme: opts.theme ?? null,
      codes_count: opts.codes_count ?? null,
    });
  } catch (e) {
    console.warn("[auto-term] activity log failed", e);
  }
}

/* ------------------------------------------------------------------ */
/*  Shared activity bus mirror                                         */
/*  Writes to terminology_activity_log (feature-scoped) so the         */
/*  Library / Cross-Map panels see automated activity.                 */
/*  Uses actor "Auto Terminologist" (vs. human handlers' actor         */
/*  "S.P.E.H.R. Terminology Services") so reviewers can distinguish    */
/*  automated rows from manual ones at a glance.                       */
/* ------------------------------------------------------------------ */
async function logToBus(
  client: MinimalUmlsClient,
  feature: "library" | "crossmap",
  action: string,
  message: string,
  ref_id?: string | null,
) {
  try {
    await client.from("terminology_activity_log").insert({
      feature,
      actor: "Auto Terminologist",
      action,
      message,
      ref_id: ref_id ?? null,
    });
  } catch (e) {
    console.warn("[auto-term] bus log failed", feature, action, e);
  }
}

/* ------------------------------------------------------------------ */
/*  Demand mode — terminology_requests quality gate + recommendation   */
/* ------------------------------------------------------------------ */

export function codeShapeMatches(vocab: string, code: string): boolean {
  const c = String(code ?? "").trim();
  if (!c) return false;
  if (vocab === "SNOMED CT") return /^\d{6,18}$/.test(c);
  if (vocab === "ICD-10") return /^[A-Z]\d[A-Z0-9]?(\.[A-Z0-9]+)?$/i.test(c);
  if (vocab === "RxNorm") return /^\d+$/.test(c);
  if (vocab === "LOINC") return /^\d+-\d+$/.test(c);
  return true;
}

function runQualityGate(
  seedCodes: SeedCode[],
  requestVocab: string | null | undefined,
): { ok: boolean; notes: string; empty: boolean } {
  if (!Array.isArray(seedCodes) || seedCodes.length === 0) {
    return {
      ok: false,
      empty: true,
      notes: "No seed codes supplied — no scan match available yet",
    };
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  let missingDisp = 0,
    missingCode = 0,
    missingVocab = 0,
    badVocab = 0,
    badDisp = 0,
    dupCount = 0,
    badShape = 0;
  for (const raw of seedCodes) {
    const code = String(raw?.code ?? "").trim();
    const disp = String(raw?.display ?? "").trim();
    const vocab = String(raw?.vocabulary ?? requestVocab ?? "").trim();
    if (!code) missingCode++;
    if (!disp) missingDisp++;
    if (!vocab) missingVocab++;
    if (vocab && !VALID_VOCABS.has(vocab)) badVocab++;
    if (disp && (disp.length < 3 || /^[\d\s]+$/.test(disp))) badDisp++;
    if (code) {
      if (seen.has(code)) dupCount++;
      seen.add(code);
    }
    if (vocab && code && VALID_VOCABS.has(vocab) && !codeShapeMatches(vocab, code)) badShape++;
  }
  const total = seedCodes.length;
  if (missingCode) problems.push(`${missingCode} of ${total} seed codes missing a code`);
  if (missingDisp)
    problems.push(`${missingDisp} of ${total} seed codes are missing a display name`);
  if (missingVocab) problems.push(`${missingVocab} of ${total} seed codes missing a vocabulary`);
  if (badVocab)
    problems.push(
      `${badVocab} seed code(s) use an unsupported vocabulary (must be SNOMED CT, ICD-10, RxNorm, or LOINC)`,
    );
  if (badDisp) problems.push(`${badDisp} seed code display(s) are too short or non-descriptive`);
  if (dupCount) problems.push(`${dupCount} duplicate code value(s) within the request`);
  if (badShape)
    problems.push(
      `${badShape} seed code(s) don't match the shape expected for their declared vocabulary`,
    );
  if (problems.length === 0) return { ok: true, empty: false, notes: "" };
  return { ok: false, empty: false, notes: `Rejected by quality gate: ${problems.join("; ")}` };
}

function normalizePriority(p: string | null | undefined): number {
  const v = String(p ?? "normal").toLowerCase();
  if (v === "urgent") return 0;
  if (v === "high") return 1;
  if (v === "normal") return 2;
  if (v === "low") return 3;
  return 2;
}

/**
 * Short deterministic fingerprint (FNV-1a, 32-bit, hex) of "what a request's
 * log line would say". Persisted as `terminology_requests.last_logged_state_hash`
 * so the log only gets a new row when the state actually changed — the
 * previous in-memory Map reset on every cold edge-function isolate (and, with
 * its 10-minute staleness window equal to the cycle interval, would have
 * re-logged every cycle even in a warm one).
 */
export function stateHash(...parts: Array<string | number | null | undefined>): string {
  const text = parts.map((p) => String(p ?? "")).join("␟");
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Log a request-level event only when its state changed since the last time
 * it was logged, and persist that fact on the row. Returns true if a log row
 * was written. `prevHash` is the row's stored `last_logged_state_hash`.
 */
export async function logOnStateChange(
  client: MinimalUmlsClient,
  requestId: string,
  prevHash: string | null | undefined,
  nextHash: string,
  entry: Parameters<typeof logActivity>[1],
): Promise<boolean> {
  if (prevHash === nextHash) return false;
  await logActivity(client, entry);
  try {
    await client
      .from("terminology_requests")
      .update({ last_logged_at: new Date().toISOString(), last_logged_state_hash: nextHash })
      .eq("id", requestId);
  } catch (e) {
    console.warn("[auto-term] persisting last_logged state failed", requestId, e);
  }
  return true;
}

/* ------------------------------------------------------------------ */
/*  UMLS candidates — suggestions for the steward, never seeds         */
/* ------------------------------------------------------------------ */

function pickSabForRequest(vocabHint: string | null | undefined): {
  sab: string;
  vocabLabel: SeedCode["vocabulary"];
} {
  const v = String(vocabHint ?? "").toLowerCase();
  if (v.includes("icd")) return { sab: "ICD10CM", vocabLabel: "ICD-10" };
  if (v.includes("loinc")) return { sab: "LNC", vocabLabel: "LOINC" };
  if (v.includes("rxnorm") || v.includes("rx")) return { sab: "RXNORM", vocabLabel: "RxNorm" };
  return { sab: "SNOMEDCT_US", vocabLabel: "SNOMED CT" };
}

/**
 * The clinical keyword to search UMLS for: the quoted term inside the
 * sweep's boilerplate names (`Condition coverage for "GERD"` -> `GERD`),
 * otherwise the name with the other known boilerplate stripped. Searching
 * the whole sentence is why the old UMLS-first step never matched anything.
 */
export function umlsSearchKeyword(requestedName: string): string {
  const name = String(requestedName ?? "").trim();
  const quoted = QUOTED_REQUEST_NAME.exec(name);
  return (quoted ? quoted[1] : cleanedSearchKeyword(name)).trim();
}

export type UmlsCandidates = {
  keyword: string;
  search_type: string;
  sab: string;
  searched_at: string;
  hits: SeedCode[];
};

/**
 * Search UMLS for concepts matching the request's clinical keyword and return
 * them as CANDIDATES. Returns null when UMLS could not be reached (so the
 * caller leaves `umls_candidates` NULL and retries next cycle) and an object
 * with an empty `hits` array when UMLS answered but found nothing.
 *
 * This function never writes: in particular it never touches `seed_codes`.
 * The seeds are real codes derived from the chart; UMLS word-search hits are
 * suggestions for a human steward and live only in `umls_candidates`.
 */
async function searchUmlsCandidates(
  client: MinimalUmlsClient,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  req: any,
): Promise<UmlsCandidates | null> {
  const keyword = umlsSearchKeyword(String(req?.requested_name ?? ""));
  if (!keyword)
    return {
      keyword,
      search_type: UMLS_CANDIDATE_SEARCH_TYPE,
      sab: "",
      searched_at: new Date().toISOString(),
      hits: [],
    };
  const { sab, vocabLabel } = pickSabForRequest(req?.vocabulary);
  try {
    const { data, error } = await client.functions.invoke("umls-proxy", {
      body: {
        action: "search",
        params: {
          string: keyword,
          sabs: sab,
          pageSize: 15,
          searchType: UMLS_CANDIDATE_SEARCH_TYPE,
          returnIdType: "sourceUi",
        },
      },
    });
    if (error || !data || data.error) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const results: any[] = data?.result?.results ?? [];
    const hits: SeedCode[] = [];
    const seen = new Set<string>();
    for (const r of results) {
      const code = String(r?.ui ?? "").trim();
      const display = String(r?.name ?? "").trim();
      if (!code || code === "NONE" || code === "NO RESULTS" || seen.has(code)) continue;
      if (!codeShapeMatches(vocabLabel, code)) continue;
      seen.add(code);
      hits.push({ code, display, vocabulary: vocabLabel });
      if (hits.length >= 15) break;
    }
    return {
      keyword,
      search_type: UMLS_CANDIDATE_SEARCH_TYPE,
      sab,
      searched_at: new Date().toISOString(),
      hits,
    };
  } catch (e) {
    console.warn("[auto-term] UMLS candidate search failed", e);
    return null;
  }
}

export type DemandPassResult = {
  /** Suggestion Brief stamped on a row that had none. */
  recommended: number;
  /** Rows newly sent to clarification_needed (or whose gate note changed). */
  gated: number;
  /** Rows newly parked as awaiting_steward. */
  awaitingSteward: number;
  /** umls_candidates written this cycle. */
  umlsCandidates: number;
  deprecationSuggested: number;
  rejected: number;
  scanned: number;
};

const EMPTY_DEMAND: DemandPassResult = {
  recommended: 0,
  gated: 0,
  awaitingSteward: 0,
  umlsCandidates: 0,
  deprecationSuggested: 0,
  rejected: 0,
  scanned: 0,
};

export async function processPendingTerminologyRequests(
  client: MinimalUmlsClient,
): Promise<DemandPassResult> {
  const result: DemandPassResult = { ...EMPTY_DEMAND };
  // Rows to look at: new (pending) requests; clarification_needed rows, which
  // are re-gated because a later hit may have merged seed codes into them; and
  // awaiting_steward rows that have never had a UMLS candidate search (the
  // migration parks the historical queue there with umls_candidates NULL).
  const { data: pending, error } = await client
    .from("terminology_requests")
    .select(
      "id, requesting_consumer, requested_name, justification, priority, vocabulary, seed_codes, clinical_application, related_mrn, quality_gate_notes, request_type, target_value_set_id, requested_at, recommended_type, status, umls_candidates, last_logged_state_hash",
    )
    .or(
      "status.eq.pending,status.eq.clarification_needed,and(status.eq.awaiting_steward,umls_candidates.is.null)",
    )
    .order("requested_at", { ascending: true })
    .limit(DEMAND_SCAN_LIMIT);
  if (error || !pending) return result;

  // Re-assert the filter in code: the query above is the cheap path, this is
  // the guarantee that a row in any other state (vsac_staged, sent_to_vsac,
  // resolved, ...) is never touched, whatever the query layer returns.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (pending as any[])
    .filter((r) => {
      const st = String(r?.status ?? "pending");
      return (
        st === "pending" ||
        st === "clarification_needed" ||
        (st === "awaiting_steward" && r?.umls_candidates == null)
      );
    })
    .sort((a, b) => {
      const dp = normalizePriority(a.priority) - normalizePriority(b.priority);
      if (dp !== 0) return dp;
      return String(a.requested_at ?? "").localeCompare(String(b.requested_at ?? ""));
    });
  result.scanned = rows.length;

  let umlsSearches = 0;
  let umlsConsecutiveErrors = 0;

  for (const req of rows) {
    try {
      const requestedName = String(req.requested_name ?? "").trim();
      const requestType = String(req.request_type ?? "create").toLowerCase();
      const currentStatus = String(req.status ?? "pending");
      const timeLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

      // ---------------- Deprecation branch ----------------
      if (requestType === "deprecate") {
        // Deprecate rows only ever move out of `pending`; the other statuses
        // selected above are create-request states.
        if (currentStatus !== "pending") continue;
        const targetId = req.target_value_set_id ? String(req.target_value_set_id) : null;
        const nowIso = new Date().toISOString();
        if (!targetId) {
          const notes = "Deprecation request missing target_value_set_id";
          const changed = await logOnStateChange(
            client,
            req.id,
            req.last_logged_state_hash,
            stateHash("deprecate-gated", notes),
            {
              action: "gated",
              message: `${timeLabel} — Deprecation request from ${req.requesting_consumer} rejected: no target_value_set_id supplied.`,
              theme: requestedName || null,
            },
          );
          if (changed) {
            result.gated += 1;
            await client
              .from("terminology_requests")
              .update({ quality_gate_notes: notes, updated_at: nowIso })
              .eq("id", req.id);
          }
          continue;
        }
        const { data: target, error: targetErr } = await client
          .from("custom_value_sets")
          .select("id, name, status, change_history")
          .eq("id", targetId)
          .maybeSingle();
        if (targetErr || !target) {
          const notes = "Target value set not found";
          const changed = await logOnStateChange(
            client,
            req.id,
            req.last_logged_state_hash,
            stateHash("deprecate-gated", notes, targetId),
            {
              action: "gated",
              message: `${timeLabel} — Deprecation request from ${req.requesting_consumer} rejected: target value set ${targetId} not found.`,
              theme: requestedName || null,
            },
          );
          if (changed) {
            result.gated += 1;
            await client
              .from("terminology_requests")
              .update({ quality_gate_notes: notes, updated_at: nowIso })
              .eq("id", req.id);
          }
          continue;
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tRow = target as any;
        const tStatus = String(tRow.status ?? "draft");
        const tName = String(tRow.name ?? "");
        if (tStatus === "draft") {
          result.rejected += 1;
          await client
            .from("terminology_requests")
            .update({
              status: "rejected",
              resolved_at: nowIso,
              updated_at: nowIso,
              quality_gate_notes:
                "Target is a draft — delete drafts directly instead of deprecating.",
            })
            .eq("id", req.id);
          await logActivity(client, {
            action: "gated",
            message: `${timeLabel} — Deprecation request from ${req.requesting_consumer} for draft '${tName}' — drafts should be deleted directly, not deprecated. Marked rejected.`,
            theme: tName,
            value_set_id: tRow.id ?? null,
          });
          continue;
        }
        if (tStatus === "review" || tStatus === "published") {
          // A proposal changes nothing about the set: it stays as it is and keeps
          // serving its consumers until a steward retires it (retire_value_set).
          const history = Array.isArray(tRow.change_history) ? tRow.change_history : [];
          const entry = {
            at: nowIso,
            actor: "Auto Terminologist",
            change:
              `Retirement proposed — requested by ${req.requesting_consumer}: ${req.justification ?? ""}`.trim(),
          };
          await client
            .from("custom_value_sets")
            .update({ change_history: [...history, entry], updated_at: nowIso })
            .eq("id", tRow.id);
          await client
            .from("terminology_requests")
            .update({
              status: "awaiting_steward",
              value_set_id: tRow.id,
              updated_at: nowIso,
              quality_gate_notes: null,
            })
            .eq("id", req.id);
          await logActivity(client, {
            action: "deprecation-suggested",
            message:
              `${timeLabel} — Retirement proposed for '${tName}' (${tStatus}) — requested by ${req.requesting_consumer}: ${req.justification ?? ""}`.trim(),
            theme: tName,
            value_set_id: tRow.id ?? null,
          });
          await logToBus(
            client,
            "library",
            "deprecation-suggested",
            `${timeLabel} — Retirement proposed for '${tName}' (${tStatus}) — requested by ${req.requesting_consumer}: ${req.justification ?? ""}`.trim(),
            tRow.id ?? null,
          );
          result.deprecationSuggested += 1;
          continue;
        }
        // Any other status (e.g. already deprecation-suggested / retired) — no-op
        await client
          .from("terminology_requests")
          .update({
            status: "rejected",
            resolved_at: nowIso,
            updated_at: nowIso,
            quality_gate_notes: `Target value set is '${tStatus}' — no deprecation action taken.`,
          })
          .eq("id", req.id);
        result.rejected += 1;
        continue;
      }

      // ---------------- Create branch (default) ----------------
      if (!requestedName) continue;

      const seedCodes: SeedCode[] = Array.isArray(req.seed_codes)
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (req.seed_codes as any[]).map((s) => ({
            code: String(s?.code ?? "").trim(),
            display: String(s?.display ?? "").trim(),
            vocabulary: String(s?.vocabulary ?? req.vocabulary ?? "").trim(),
          }))
        : [];

      const gate = runQualityGate(seedCodes, req.vocabulary);
      const nowIso = new Date().toISOString();

      // A request the gate rejects (no seed codes, malformed codes) is parked
      // as clarification_needed: someone has to supply real codes, and the
      // row is re-gated each cycle in case a later hit merges some in. It is
      // logged once per distinct reason, not once per cycle.
      if (!gate.ok) {
        const hash = stateHash("clarification_needed", gate.notes);
        if (currentStatus !== "clarification_needed") {
          result.gated += 1;
          await client
            .from("terminology_requests")
            .update({
              status: "clarification_needed",
              quality_gate_notes: gate.notes,
              updated_at: nowIso,
            })
            .eq("id", req.id);
          await logOnStateChange(client, req.id, req.last_logged_state_hash, hash, {
            action: "requested",
            message: `${timeLabel} — Terminology request from ${req.requesting_consumer}: '${requestedName}' — needs clarification: ${gate.notes}`,
            theme: requestedName,
            codes_count: seedCodes.length,
          });
        } else if (req.last_logged_state_hash == null) {
          // Parked here by the migration: just remember the state, no log.
          await client
            .from("terminology_requests")
            .update({ last_logged_at: nowIso, last_logged_state_hash: hash })
            .eq("id", req.id);
        } else if (req.last_logged_state_hash !== hash || req.quality_gate_notes !== gate.notes) {
          result.gated += 1;
          await client
            .from("terminology_requests")
            .update({ quality_gate_notes: gate.notes, updated_at: nowIso })
            .eq("id", req.id);
          await logOnStateChange(client, req.id, req.last_logged_state_hash, hash, {
            action: "requested",
            message: `${timeLabel} — Terminology request from ${req.requesting_consumer}: '${requestedName}' — still needs clarification: ${gate.notes}`,
            theme: requestedName,
            codes_count: seedCodes.length,
          });
        }
        continue;
      }

      // Gate passed. Build ONE update: park as awaiting_steward, stamp the
      // Suggestion Brief if the row somehow has none, and attach UMLS
      // candidates (never touching seed_codes).
      const update: Record<string, unknown> = {};
      let stamped = false;
      if (currentStatus !== "awaiting_steward") {
        update.status = "awaiting_steward";
        // Clear only the gate's own note (set while it was clarification_needed);
        // other notes, e.g. VSAC discovery's "already in the library" pointer, stay.
        if (currentStatus === "clarification_needed") update.quality_gate_notes = null;
      }

      if (!req.recommended_type) {
        const dominantVocab = seedCodes[0].vocabulary;
        const recommendation = await recommendDefinitionType(
          {
            vocabulary: dominantVocab,
            candidates: seedCodes.map((s) => ({
              code: s.code,
              display: s.display,
              vocabulary: s.vocabulary,
            })),
            requestedName,
            justification: req.justification,
            context: {
              clinicalApplication: req.clinical_application,
              requestingConsumer: req.requesting_consumer,
            },
          },
          client,
        );
        Object.assign(update, {
          recommended_type: recommendation.recommendedType,
          reasoning: recommendation.reasoning,
          suggested_root_concept: suggestedRootConceptForStorage(recommendation),
          recommended_binding_strength: recommendation.recommendedBindingStrength,
          possible_existing_match: recommendation.possibleExistingMatch,
          clinical_focus: recommendation.clinicalFocus,
          data_element_scope: recommendation.dataElementScope,
          inclusion_criteria: recommendation.inclusionCriteria,
          exclusion_criteria: recommendation.exclusionCriteria,
          known_vsac_candidates:
            recommendation.knownVsacCandidates && recommendation.knownVsacCandidates.length > 0
              ? recommendation.knownVsacCandidates
              : null,
        });
        stamped = true;
      }

      let candidatesWritten = false;
      if (
        req.umls_candidates == null &&
        umlsSearches < UMLS_SEARCHES_PER_CYCLE &&
        umlsConsecutiveErrors < UMLS_ERROR_BREAKER
      ) {
        umlsSearches += 1;
        const candidates = await searchUmlsCandidates(client, req);
        if (candidates) {
          umlsConsecutiveErrors = 0;
          update.umls_candidates = candidates;
          candidatesWritten = true;
        } else {
          umlsConsecutiveErrors += 1;
        }
      }

      if (Object.keys(update).length === 0) continue;
      update.updated_at = nowIso;
      await client.from("terminology_requests").update(update).eq("id", req.id);
      if (candidatesWritten) result.umlsCandidates += 1;

      if (stamped) {
        result.recommended += 1;
        await logActivity(client, {
          action: "recommendation_stamped",
          message:
            `${timeLabel} — Terminology request from ${req.requesting_consumer}: '${requestedName}' — quality gate passed; stamped a ${update.recommended_type} recommendation for the Suggestion Brief (no value set created — awaiting human review and authoring in VSAC). ${req.justification ?? ""}`.trim(),
          theme: requestedName,
          codes_count: seedCodes.length,
        });
      }
      if (currentStatus !== "awaiting_steward") {
        result.awaitingSteward += 1;
        await logOnStateChange(
          client,
          req.id,
          req.last_logged_state_hash,
          stateHash("awaiting_steward"),
          {
            action: "awaiting_steward",
            message: `${timeLabel} — Terminology request from ${req.requesting_consumer}: '${requestedName}' — quality gate passed; awaiting a steward's decision (${seedCodes.length} coded seed(s)${candidatesWritten ? ", UMLS candidates attached" : ""}).`,
            theme: requestedName,
            codes_count: seedCodes.length,
          },
        );
      }
    } catch (e) {
      console.warn("[auto-term] request processing failed", req?.id, e);
      const errorNote = `Processing error: ${e instanceof Error ? e.message : String(e)}`;
      try {
        // Log the error once per distinct message, not every cycle.
        const hash = stateHash("error", errorNote);
        if (req?.last_logged_state_hash !== hash) {
          await client
            .from("terminology_requests")
            .update({ quality_gate_notes: errorNote, updated_at: new Date().toISOString() })
            .eq("id", req.id);
          await logOnStateChange(client, req.id, req.last_logged_state_hash, hash, {
            action: "error",
            message: `Terminology request from ${req?.requesting_consumer ?? "unknown"} ('${req?.requested_name ?? "unknown"}') failed to process: ${errorNote}`,
            theme: req?.requested_name ?? null,
          });
        }
      } catch (e2) {
        console.warn("[auto-term] failed to record processing error", req?.id, e2);
      }
    }
  }

  return result;
}

/* ------------------------------------------------------------------ */
/*  Background VSAC-publication detection pass                         */
/*  For every terminology_requests row with a human-linked VSAC OID,    */
/*  poll vsacExpand at most ~once/day; once it returns codes, flip the  */
/*  row to 'ready_to_import' and stash the expansion as a preview for   */
/*  the one-click "Import Now" action in AutoTerminologistActivity.tsx. */
/*  NEVER writes to custom_value_sets itself — detection only, import   */
/*  always requires an explicit human click.                           */
/* ------------------------------------------------------------------ */

export async function runVsacPublicationPollPass(
  client: MinimalUmlsClient,
): Promise<{ checked: number; readyToImport: number }> {
  let checked = 0;
  let readyToImport = 0;
  try {
    const { data: linked, error } = await client
      .from("terminology_requests")
      .select("id, requested_name, linked_vsac_oid, last_vsac_check_at, status")
      .not("linked_vsac_oid", "is", null)
      .neq("status", "resolved");
    if (error || !linked) return { checked, readyToImport };

    const now = Date.now();
    for (const row of linked) {
      const oid = row.linked_vsac_oid;
      if (!oid) continue;
      try {
        const lastCheck = row.last_vsac_check_at ? new Date(row.last_vsac_check_at).getTime() : 0;
        if (lastCheck && now - lastCheck < VSAC_POLL_INTERVAL_MS) continue;
        checked += 1;
        const nowIso = new Date().toISOString();

        const { data, error: expErr } = await client.functions.invoke("umls-proxy", {
          body: { action: "vsacExpand", params: { oid } },
        });
        if (expErr || !data || data.error) {
          await client
            .from("terminology_requests")
            .update({ last_vsac_check_at: nowIso })
            .eq("id", row.id);
          continue;
        }

        const codes: Array<{ code: string; display: string; vocabulary: string }> = Array.isArray(
          data.codes,
        )
          ? data.codes
          : [];
        if (codes.length === 0) {
          await client
            .from("terminology_requests")
            .update({ last_vsac_check_at: nowIso })
            .eq("id", row.id);
          continue;
        }

        const preview: VsacExpansionResult = {
          oid: String(data.oid ?? oid),
          name: data.name ?? null,
          title: data.title ?? null,
          total: Number(data.total ?? codes.length),
          type: (data.type === "grouping" || data.type === "intensional"
            ? data.type
            : "extensional") as "grouping" | "intensional" | "extensional",
          codes,
          publisher: data.publisher ?? null,
        };
        await client
          .from("terminology_requests")
          .update({
            status: "ready_to_import",
            vsac_expansion_preview: preview,
            last_vsac_check_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", row.id);
        readyToImport += 1;

        const timeLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        await logActivity(client, {
          action: "vsac_publication_detected",
          message: `${timeLabel} — Detected linked VSAC OID ${oid} now published for '${row.requested_name}' (${codes.length} codes) — staged for one-click import, awaiting human confirmation.`,
          theme: row.requested_name ?? null,
          codes_count: codes.length,
        });
      } catch (e) {
        console.warn("[auto-term] vsac publication check failed for request", row?.id, e);
        try {
          await client
            .from("terminology_requests")
            .update({ last_vsac_check_at: new Date().toISOString() })
            .eq("id", row.id);
        } catch {
          /* best-effort only */
        }
      }
    }
  } catch (e) {
    console.warn("[auto-term] vsac publication poll pass crashed", e);
  }
  return { checked, readyToImport };
}

/* ------------------------------------------------------------------ */
/*  Drug-Allergy pair auto-link pass                                   */
/*  Wires up value_set_dependencies rows with NULL value_set_id when   */
/*  a matching PUBLISHED custom_value_sets row exists by exact name.   */
/*  Never touches draft/review rows and never re-links.                */
/* ------------------------------------------------------------------ */
export async function runPairAutoLinkPass(client: MinimalUmlsClient): Promise<number> {
  try {
    const { data: unlinked, error } = await client
      .from("value_set_dependencies")
      .select("id, purpose, lookup_mode, value_set_name")
      .eq("consumer", "Safety Alerts Engine · Drug-Allergy")
      .is("value_set_id", null);
    if (error) {
      console.warn("[auto-term] pair auto-link select failed", error);
      return 0;
    }
    if (!unlinked || unlinked.length === 0) return 0;

    let linked = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const dep of unlinked as any[]) {
      const name = String(dep?.value_set_name ?? "").trim();
      if (!name) continue;
      try {
        const { data: vsRows, error: vsErr } = await client
          .from("custom_value_sets")
          .select("id, name")
          .eq("name", name)
          .eq("status", "published")
          .limit(1);
        if (vsErr) {
          console.warn("[auto-term] pair vs lookup failed", name, vsErr);
          continue;
        }
        const vs = Array.isArray(vsRows) && vsRows.length > 0 ? vsRows[0] : null;
        if (!vs) continue;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const vsId = (vs as any).id as string;
        const { error: updErr } = await client
          .from("value_set_dependencies")
          .update({ value_set_id: vsId, updated_at: new Date().toISOString() })
          .eq("id", dep.id);
        if (updErr) {
          console.warn("[auto-term] pair link update failed", dep?.id, updErr);
          continue;
        }

        const timeLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const msg = `${timeLabel} — Activated Drug-Allergy pair '${dep.purpose}' (${dep.lookup_mode} side) — linked published value set '${name}'.`;
        await logActivity(client, {
          action: "pair-linked",
          message: msg,
          theme: String(dep.purpose ?? null),
          value_set_id: vsId,
        });
        await logToBus(client, "library", "pair-linked", msg, vsId);
        linked += 1;
      } catch (e) {
        console.warn("[auto-term] pair auto-link failed for", dep?.id, e);
      }
    }
    return linked;
  } catch (e) {
    console.warn("[auto-term] pair auto-link pass crashed", e);
    return 0;
  }
}

/* ------------------------------------------------------------------ */
/*  Published value-set catalogue — shared by the proactive sweep and   */
/*  the staleness pass below (one query, two passes, per cycle).        */
/* ------------------------------------------------------------------ */

type SweepValueSetRow = MatchableValueSet & {
  id: string;
  published_at: string | null;
  change_history: Array<{ at?: string; change?: string }> | null;
  /** When the next review falls due; written by the staleness pass. */
  review_due_at?: string | null;
};

async function loadPublishedValueSetsForSweep(
  client: MinimalUmlsClient,
): Promise<SweepValueSetRow[]> {
  try {
    const { data, error } = await client
      .from("custom_value_sets")
      .select("id, name, codes, published_at, change_history, status, review_due_at")
      .eq("status", "published");
    if (!error && data) return data as SweepValueSetRow[];
    // The Phase 0 migration adds review_due_at; if it has not been applied
    // yet, degrade to the old column list instead of blinding the sweep and
    // dormancy passes (they would otherwise see zero published value sets).
    const fallback = await client
      .from("custom_value_sets")
      .select("id, name, codes, published_at, change_history, status")
      .eq("status", "published");
    if (fallback.error || !fallback.data) return [];
    return fallback.data as SweepValueSetRow[];
  } catch (e) {
    console.warn("[auto-term] loadPublishedValueSetsForSweep failed", e);
    return [];
  }
}

/* ------------------------------------------------------------------ */
/*  Coverage — "never author a value set that already exists"           */
/*  A published library set OR a packet someone has already taken into   */
/*  VSAC (authoring / submitted / published / imported / bound) covers   */
/*  its need. The draft pass and the proactive sweep both consult it so   */
/*  the engine never drafts or files a second request for that need.    */
/* ------------------------------------------------------------------ */

export type CoverageEntry = {
  name: string;
  /** coverageTokens(name); an entry with none never covers (membership of a code is not coverage). */
  tokens: string[];
  codes: Array<{ code: string; display?: string }>;
  /** Set for entries that come from an authoring packet: the request that packet was drafted from. */
  requestId?: string | null;
  /** The value set's VSAC OID (library `oid`, packet `vsac_oid`), when it has one. */
  oid?: string | null;
  /** Where the entry comes from: a published library value set or an authoring packet. */
  source: "library" | "packet";
  /** Library `vocabulary` (falling back to `system`) or packet `code_system`. */
  vocabulary?: string | null;
  /** Packet status; absent for library entries. Only used to explain a triage decision. */
  status?: string | null;
  /**
   * True only when a NEW VERSION can be made of it: a published library set that has an OID, or a
   * packet that is published/imported/bound AND has a vsac_oid. A packet still in
   * authoring_in_vsac / submitted_for_steward is being created in VSAC and cannot be revised yet.
   */
  upgradable: boolean;
  /** Packet id (an entry from a packet only): lets the concept check ignore a packet's own entry. */
  packetId?: string | null;
  /** SNOMED CT root of a "descendants and self of one concept" set (packet consumer_ref.rule.code). */
  ruleRoot?: string | null;
  /**
   * What kind of need the set answers, from its purpose text (purposeKindOf). Only a "condition" set
   * covers a concept by listing it; a cohort or any other set never does. Absent for a library row with
   * no packet behind it.
   */
  purposeKind?: "condition" | "allergen" | "other" | null;
};

/**
 * Packet statuses that mean the value set is authored, ready to be authored, in flight in VSAC, or
 * done. 'ready_to_author' (verified, waiting for a person to type it into VSAC) counts: ordering a
 * second set for the same need would be a duplicate. 'draft' and 'needs_clinical_decision' are
 * unfinished and never count.
 */
export const COVERAGE_PACKET_STATUSES = [
  "ready_to_author",
  "authoring_in_vsac",
  "submitted_for_steward",
  "published",
  "imported",
  "bound",
];

/**
 * Generic words that must never make a coverage entry match by name: they
 * describe the container or the severity, not the clinical subject ("High
 * Acuity ED Presentations" keeps only "acuity"). Applies to COVERAGE tokens
 * only; the shared VS_NAME_STOPWORDS used by Safety Alerts Rule 1 is untouched.
 */
const COVERAGE_GENERIC_WORDS = new Set([
  "type",
  "high",
  "low",
  "master",
  "alert",
  "interaction",
  "maintenance",
  "comprehensive",
  "clinical",
  "findings",
  "finding",
  "diagnoses",
  "diagnosis",
  "presentation",
  "acute",
  "chronic",
  "disease",
  "disorder",
  "syndrome",
  "condition",
  "conditions",
  "request",
  "set",
  "list",
  "group",
  "panel",
]);

/** Light plural stemming for tokens of length >= 5: "nsaids" -> "nsaid", "boxes" -> "box". */
function stemToken(t: string): string {
  if (t.length < 5 || !t.endsWith("s") || t.endsWith("ss")) return t;
  if (/(?:ses|xes|zes|ches|shes)$/.test(t)) return t.slice(0, -2);
  return t.slice(0, -1);
}

/** Normalised, de-genericised, stemmed tokens of a coverage entry's name. */
function normaliseCoverageTokens(tokens: string[]): string[] {
  const out = new Set<string>();
  for (const raw of tokens) {
    const t = String(raw ?? "").toLowerCase();
    if (!t || COVERAGE_GENERIC_WORDS.has(t)) continue;
    const stem = stemToken(t);
    if (COVERAGE_GENERIC_WORDS.has(stem)) continue;
    out.add(stem);
  }
  return [...out];
}

/** The tokens a coverage entry matches on: classTokens(name) minus generic words, stemmed. */
export function coverageTokens(name: string): string[] {
  return normaliseCoverageTokens(classTokens(name));
}

/** Lowercased, stemmed word set of a candidate name. */
function candidateTokenSet(name: string): Set<string> {
  return new Set(
    String(name ?? "")
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean)
      .map(stemToken),
  );
}

/**
 * Pure: does a coverage entry cover this need BY NAME? True when a (stemmed) token of the candidate
 * name EQUALS a (stemmed, non-generic) token of any coverage entry.
 *
 * Seed-code membership alone is deliberately NOT coverage: a cohort that happens to contain a code
 * (the 17-code "High-Acuity ED Presentations" set contains the ischemic stroke code) is not a value
 * set for that need, and a false "covered" silently drops a real need. Membership is used only to
 * rank name-matched entries, to decide upgrade vs reuse, and to suggest a reuse candidate (see
 * {@link triageNeed}).
 */
export function isCovered(candidateName: string, coverage: CoverageEntry[]): boolean {
  const words = candidateTokenSet(candidateName);
  if (words.size === 0) return false;
  return coverage.some((entry) => normaliseCoverageTokens(entry.tokens).some((t) => words.has(t)));
}

/**
 * Everything that already covers a need: published library value sets plus
 * authoring packets in a status of {@link COVERAGE_PACKET_STATUSES}. Returns
 * null when either lookup fails, so the caller can skip with no writes.
 */
export async function loadCoverage(client: MinimalUmlsClient): Promise<CoverageEntry[] | null> {
  try {
    const [vsRes, pkRes] = await Promise.all([
      client
        .from("custom_value_sets")
        .select("id, name, codes, oid, vocabulary, system")
        .eq("status", "published"),
      client
        .from("vsac_authoring_packets")
        .select(
          "id, title, codes, request_id, status, code_system, vsac_oid, custom_value_set_id, consumer_ref, purpose",
        )
        .in("status", COVERAGE_PACKET_STATUSES),
    ]);
    if (vsRes.error || !vsRes.data || pkRes.error || !pkRes.data) return null;
    const out: CoverageEntry[] = [];
    const libraryIds = new Set<string>();
    const libraryById = new Map<string, CoverageEntry>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const v of vsRes.data as any[]) {
      const name = String(v?.name ?? "").trim();
      if (!name) continue;
      if (v.id) libraryIds.add(String(v.id));
      const oid = str(v.oid);
      const entry: CoverageEntry = {
        name,
        tokens: coverageTokens(name),
        codes: Array.isArray(v.codes) ? v.codes : [],
        oid: oid || null,
        source: "library",
        vocabulary: str(v.vocabulary) || str(v.system) || null,
        upgradable: !!oid,
      };
      if (v.id) libraryById.set(String(v.id), entry);
      out.push(entry);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const p of pkRes.data as any[]) {
      if (p?.status && !COVERAGE_PACKET_STATUSES.includes(p.status)) continue;
      const name = String(p?.title ?? "").trim();
      if (!name) continue;
      // The same value set, already in the library: keep only the library entry (which takes over the
      // packet's rule root, so the concept check still knows what the set is defined by).
      if (p.custom_value_set_id && libraryIds.has(String(p.custom_value_set_id))) {
        const lib = libraryById.get(String(p.custom_value_set_id));
        const root = isSnomedLabel(p.code_system) ? readDescendantRule(p.consumer_ref)?.code : null;
        if (lib && root && !lib.ruleRoot) lib.ruleRoot = root;
        if (lib && !lib.purposeKind) lib.purposeKind = purposeKindOf(p.purpose);
        continue;
      }
      // A revision packet carries only the codes to ADD, never the whole set; the set it
      // revises is already an entry of its own, so the revision adds nothing to coverage.
      if (revisesOf(p.consumer_ref)) continue;
      const oid = str(p.vsac_oid);
      out.push({
        name,
        // a drug-allergy class packet also covers its aliases ('Morphine' is the opioid class)
        tokens: [
          ...coverageTokens(name),
          ...classAliasTokenSource(p.consumer_ref).flatMap(coverageTokens),
        ],
        codes: Array.isArray(p.codes) ? p.codes : [],
        requestId: p.request_id ? String(p.request_id) : null,
        oid: oid || null,
        source: "packet",
        vocabulary: str(p.code_system) || null,
        status: p.status ? String(p.status) : null,
        upgradable: PACKET_UPGRADABLE_STATUSES.includes(String(p.status)) && !!oid,
        packetId: p.id ? String(p.id) : null,
        ruleRoot: isSnomedLabel(p.code_system)
          ? (readDescendantRule(p.consumer_ref)?.code ?? null)
          : null,
        purposeKind: purposeKindOf(p.purpose),
      });
    }
    return out;
  } catch (e) {
    console.warn("[auto-term] loadCoverage failed", e);
    return null;
  }
}

/** True for a SNOMED CT code system label ("SNOMED CT", "SNOMEDCT_US", the FHIR URL). */
function isSnomedLabel(v: unknown): boolean {
  return /snomed/i.test(String(v ?? ""));
}

/** Packet statuses whose value set exists in VSAC with an OID, so a new version can be made. */
const PACKET_UPGRADABLE_STATUSES = ["published", "imported", "bound"];

/** consumer_ref.revises when it names an OID, else null. */
function revisesOf(consumerRef: unknown): AnyRow | null {
  const r = (consumerRef as AnyRow | null | undefined)?.revises;
  return r && typeof r === "object" && str(r.oid) ? (r as AnyRow) : null;
}

/** Canonical vocabulary key so "SNOMED CT", "SNOMEDCT_US" and the FHIR URL compare equal. */
export function normalizeVocabulary(v: unknown): string {
  const k = String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  if (!k) return "";
  if (k.includes("snomed")) return "snomedct";
  if (k.includes("rxnorm")) return "rxnorm";
  if (k.includes("loinc")) return "loinc";
  if (k.includes("icd10pcs")) return "icd10pcs";
  if (k.includes("icd10")) return "icd10cm"; // "ICD-10" in this app's vocabulary list means ICD-10-CM
  if (k.includes("icd9")) return "icd9cm";
  return k;
}

export type TriageDisposition = "reuse" | "upgrade" | "new";
export type TriageResult = {
  disposition: TriageDisposition;
  matched?: CoverageEntry;
  /** Only for 'upgrade': the seed codes the existing set lacks (same vocabulary only). */
  addCodes: Array<{ code: string; display?: string }>;
  /** One plain sentence a person can read. */
  reason: string;
  /**
   * Only for 'new': existing sets that contain some of the seed codes although their NAMES do not
   * match. Not coverage; a person checks whether one of them already serves the need.
   */
  candidates: TriageReuseCandidate[];
};

/** An existing value set that holds seed codes but is not named for the need. */
export type TriageReuseCandidate = {
  name: string;
  oid: string | null;
  source: "library" | "packet";
  note: string;
};

const MAX_REASON_CODES = 10;
const MAX_TRIAGE_CANDIDATES = 5;

/**
 * Pure: what would a terminologist do with this need? Reuse the value set that already covers it,
 * upgrade (make a new version of) an existing set that lacks some of the chart's codes, or order a
 * new one when nothing covers it.
 *
 *  - no coverage entry matches BY NAME (the isCovered rule) -> 'new'. Seed-code membership alone is
 *    never coverage; entries that merely contain seed codes are returned as `candidates` (at most 5)
 *    for a person to check.
 *  - the match cannot be revised (still being authored, or no OID yet) -> 'reuse'
 *  - the match can be revised: seed codes of the SAME vocabulary that are not extensional members
 *    are the missing ones -> 'upgrade' with those codes; none missing -> 'reuse'
 *  - the vocabulary of the entry or of the seeds is unknown, or they differ -> 'reuse': a code from
 *    another vocabulary can never be added to this set, so it is never a reason to upgrade it.
 *
 * With several name matches the one that holds the most seed codes wins, then a library set over a
 * packet, then one that can be revised.
 */
export function triageNeed(
  name: string,
  seedCodes: Array<{ code?: unknown; display?: unknown; vocabulary?: unknown }> | null | undefined,
  requestVocabulary: string | null | undefined,
  coverage: CoverageEntry[],
): TriageResult {
  const seeds: Array<{ code: string; display?: string; vocab: string }> = [];
  const seenCode = new Set<string>();
  for (const c of Array.isArray(seedCodes) ? seedCodes : []) {
    const code = String(c?.code ?? "").trim();
    if (!code || seenCode.has(code)) continue;
    seenCode.add(code);
    const display = String(c?.display ?? "").trim();
    seeds.push({
      code,
      ...(display ? { display } : {}),
      vocab: normalizeVocabulary(c?.vocabulary) || normalizeVocabulary(requestVocabulary),
    });
  }

  let best: CoverageEntry | undefined;
  let bestScore: [number, number, number] = [-1, -1, -1];
  for (const entry of coverage) {
    if (!isCovered(name, [entry])) continue;
    const members = seeds.filter((s) => extensionalContains(entry, s.code)).length;
    const score: [number, number, number] = [
      members,
      entry.source === "library" ? 1 : 0,
      entry.upgradable ? 1 : 0,
    ];
    if (
      !best ||
      score[0] > bestScore[0] ||
      (score[0] === bestScore[0] && score[1] > bestScore[1]) ||
      (score[0] === bestScore[0] && score[1] === bestScore[1] && score[2] > bestScore[2])
    ) {
      best = entry;
      bestScore = score;
    }
  }
  if (!best) {
    const candidates: TriageReuseCandidate[] = [];
    const held = coverage
      .map((entry) => ({
        entry,
        codes: seeds.filter((s) => extensionalContains(entry, s.code)).map((s) => s.code),
      }))
      .filter((h) => h.codes.length > 0)
      .sort((a, b) => b.codes.length - a.codes.length);
    for (const { entry, codes } of held.slice(0, MAX_TRIAGE_CANDIDATES)) {
      const shown = codes.slice(0, MAX_REASON_CODES).join(", ");
      const more =
        codes.length > MAX_REASON_CODES ? `, and ${codes.length - MAX_REASON_CODES} more` : "";
      candidates.push({
        name: entry.name,
        oid: entry.oid ?? null,
        source: entry.source,
        note: `Seed code(s) ${shown}${more} are members of this set, but the names do not match; a person should check whether it already covers the need.`,
      });
    }
    return {
      disposition: "new",
      addCodes: [],
      reason:
        candidates.length > 0
          ? `No value set in the library or in authoring is named for this need; ${candidates.length} existing set(s) contain some of its codes (listed as reuse candidates to check).`
          : "No value set in the library or in authoring covers this need.",
      candidates,
    };
  }

  const what =
    best.source === "library"
      ? `library value set '${best.name}'${best.oid ? ` (OID ${best.oid})` : ""}`
      : `authoring packet '${best.name}'${best.oid ? ` (OID ${best.oid})` : ""}`;
  const reuse = (why: string): TriageResult => ({
    disposition: "reuse",
    matched: best,
    addCodes: [],
    candidates: [],
    reason: `Covered by ${what}; ${why}`,
  });

  if (!best.upgradable) {
    if (best.source === "packet" && best.status === "ready_to_author") {
      return reuse("it is ready to be authored in VSAC (To author) and cannot be revised yet.");
    }
    if (best.source === "packet" && !PACKET_UPGRADABLE_STATUSES.includes(String(best.status))) {
      return reuse(
        `it is still being authored in VSAC${best.status ? ` (${best.status.replace(/_/g, " ")})` : ""} and cannot be revised yet.`,
      );
    }
    return reuse("it has no VSAC OID recorded, so a new version cannot be made of it.");
  }

  const entryVocab = normalizeVocabulary(best.vocabulary);
  if (!entryVocab) {
    return reuse("its vocabulary is not recorded, so it is reused as it is.");
  }
  const comparable = seeds.filter((s) => s.vocab === entryVocab);
  if (seeds.length > 0 && comparable.length === 0) {
    const known = seeds.some((s) => s.vocab);
    return reuse(
      known
        ? `its seed codes are in a different vocabulary than ${best.vocabulary}, so it is reused as it is.`
        : "the vocabulary of the seed codes is not known, so it is reused as it is.",
    );
  }
  // A rule-based (intensional) set lists no codes: it is defined by a rule such as "descendants and
  // self of X". "Not a listed member" then says nothing, so never propose adding codes to it. Whether
  // the rule reaches the chart's concept is the concept-level check's job; changing a rule is a
  // person's decision, not an auto-drafted upgrade.
  if (best.ruleRoot || (best.codes ?? []).length === 0) {
    return reuse(
      best.ruleRoot
        ? `it is defined by a rule (descendants and self of ${best.ruleRoot}), which already reaches its descendants; changing a rule is a person's decision.`
        : "it is defined by a rule rather than a code list, so codes are never added to it automatically.",
    );
  }
  const missing = comparable.filter((s) => !extensionalContains(best, s.code));
  if (missing.length === 0) {
    return reuse(
      seeds.length === 0 ? "there are no seed codes to compare." : "all seed codes are members.",
    );
  }
  const shown = missing
    .slice(0, MAX_REASON_CODES)
    .map((m) => m.code)
    .join(", ");
  const more =
    missing.length > MAX_REASON_CODES ? `, and ${missing.length - MAX_REASON_CODES} more` : "";
  return {
    disposition: "upgrade",
    matched: best,
    addCodes: missing.map((m) => ({ code: m.code, ...(m.display ? { display: m.display } : {}) })),
    candidates: [],
    reason: `${best.source === "library" ? "Library value set" : "Authoring packet"} '${best.name}'${best.oid ? ` (OID ${best.oid})` : ""} lacks ${missing.length} code(s) seen in the chart: ${shown}${more}.`,
  };
}

/* ------------------------------------------------------------------ */
/*  NEW — Proactive sweep                                              */
/*  Gap-detection is otherwise purely event-driven (Safety Alerts       */
/*  Engine's Rule 1 reacts to new medication orders; Auto Doc/Auto      */
/*  Admin file gaps from their own triggers). That misses gaps in       */
/*  patients' EXISTING standing data that predates any trigger event    */
/*  — e.g. a patient admitted with a pre-existing med/allergy/condition */
/*  list that never went through the event path. This sweep runs the   */
/*  exact same value-set-membership / allergy-class matching Rule 1     */
/*  uses (imported from safety-alerts-matching.ts, not reimplemented)   */
/*  over a rotating, bounded batch of currently-admitted patients'      */
/*  standing conditions / medication_orders / allergies, and files a    */
/*  governed terminology_requests row — via the existing                */
/*  requestTerminologyUpdate(), reused rather than reimplemented — for  */
/*  any coverage gap found, tagged with requesting_consumer "Auto       */
/*  Terminologist · Proactive Sweep" so it's distinguishable in the UI  */
/*  from reactively-triggered gaps.                                    */
/* ------------------------------------------------------------------ */

const SWEEP_CONSUMER = "Auto Terminologist · Proactive Sweep";
const SWEEP_EVIDENCE_SOURCE = "proactive_sweep";

/** The request name for a standing-condition gap, built from the coded
 * display (`snomed_display` / `icd10_display`), never the free-text chief
 * complaint stored in `conditions.display_text`. */
export function conditionRequestName(codedDisplay: string): string {
  return `Condition coverage for "${codedDisplay}"`;
}

/**
 * Find the live sweep request that already carries this condition code, so
 * condition requests are keyed by code rather than by whichever display
 * string a chart happened to use. Returns its requested_name (filing under
 * that exact name merges into it) or null if there is none.
 */
async function findLiveConditionRequestName(
  client: MinimalUmlsClient,
  code: string,
): Promise<string | null> {
  try {
    const { data } = await client
      .from("terminology_requests")
      .select("requested_name")
      .eq("requesting_consumer", SWEEP_CONSUMER)
      .eq("request_type", "create")
      .like("requested_name", "Condition coverage for %")
      .in("status", ["pending", "awaiting_steward", "clarification_needed"])
      .contains("seed_codes", codeListFilter(code))
      .limit(1)
      .maybeSingle();
    const name = (data as { requested_name?: string } | null)?.requested_name;
    return name ? String(name) : null;
  } catch (e) {
    console.warn("[auto-term] live condition request lookup failed", code, e);
    return null;
  }
}

export async function runProactiveSweepPass(
  client: MinimalUmlsClient,
  publishedVs: SweepValueSetRow[],
  /** Published sets AND in-flight/authored packets; loaded here when omitted. */
  coverageIn?: CoverageEntry[],
): Promise<{ patientsChecked: number; gapsFiled: number; skipped?: string }> {
  let patientsChecked = 0;
  let gapsFiled = 0;
  // A lookup failure skips the whole pass before any write (including the
  // per-patient checkpoint), so the patients are simply revisited next cycle.
  const coverage = coverageIn ?? (await loadCoverage(client));
  if (!coverage) return { patientsChecked, gapsFiled, skipped: "coverage-lookup-failed" };
  // Allergen-class gaps: only PUBLISHED sets keep Rule 1's own matching (name and code membership).
  // Library and packet coverage entries are name-matched below with the stemmed, generic-word-guarded
  // rule; an authoring packet that merely contains an allergen's code does not cover the class.
  const coveringSets: MatchableValueSet[] = [...publishedVs];
  // Per-cycle cache: condition code -> the request name to file under.
  const conditionNameByCode = new Map<string, string>();
  try {
    const cutoff = new Date(Date.now() - SWEEP_RECHECK_MS).toISOString();
    const { data: candidates, error } = await client
      .from("patients")
      .select("mrn, terminology_sweep_checked_at")
      .eq("status", "Admitted")
      .or(`terminology_sweep_checked_at.is.null,terminology_sweep_checked_at.lt.${cutoff}`)
      .order("terminology_sweep_checked_at", { ascending: true, nullsFirst: true })
      .limit(SWEEP_BATCH_SIZE);
    if (error || !candidates) return { patientsChecked, gapsFiled };

    for (const p of candidates as Array<{ mrn: string }>) {
      const mrn = p.mrn;
      if (!mrn) continue;
      try {
        const [{ data: allergyRows }, { data: medRows }, { data: conditionRows }] =
          await Promise.all([
            client
              .from("allergies")
              .select("substance, substance_snomed, substance_rxcui")
              .eq("mrn", mrn)
              .eq("status", "active"),
            client
              .from("medication_orders")
              .select("rxnorm_code, rxnorm_display, drug_name, medication_name")
              .eq("mrn", mrn),
            client
              .from("conditions")
              .select("snomed_code, snomed_display, icd10_code, icd10_display")
              .eq("mrn", mrn)
              .eq("clinical_status", "active"),
          ]);

        // --- A. Allergen-class coverage gap ---
        // One request per allergen CLASS that no published value set covers
        // (Rule 1's own matching, so "covered" means Rule 1 could fire),
        // seeded only with that allergen's coded substance and the chart's
        // coded drugs that belong to the same class. Never unrelated drugs,
        // never empty seeds. This replaces both the old per-medication
        // `Drug-Allergy coverage for "<first allergy>"` requests and the
        // seedless `Allergy-class coverage` ones.
        const gaps = findAllergenClassGaps(
          (allergyRows ?? []) as Array<{
            substance: string;
            substance_snomed: string | null;
            substance_rxcui: string | null;
          }>,
          (medRows ?? []) as Array<{
            rxnorm_code: string | null;
            rxnorm_display: string | null;
            drug_name: string | null;
            medication_name: string | null;
          }>,
          coveringSets,
        );
        for (const gap of gaps) {
          if (isCovered(gap.label, coverage) || gap.substances.some((x) => isCovered(x, coverage)))
            continue;
          const hasRx = gap.seeds.some((s) => s.vocabulary === "RxNorm");
          await requestTerminologyUpdate(
            {
              requesting_consumer: SWEEP_CONSUMER,
              requested_name: allergenClassRequestName(gap.label),
              justification: `Active ${gap.label}-class allergy (${gap.substances.join(", ")}) on an admitted patient's chart is not named by, or coded in, any published drug-class value set — Drug-Allergy Conflict checking can never fire for it until one exists. Seeded with the charted allergen code(s) and the ${gap.label}-class drugs on the chart only.`,
              priority: "normal",
              vocabulary: hasRx ? "RxNorm" : "SNOMED CT",
              seed_codes: gap.seeds,
              clinical_application: "CDS",
              related_mrn: mrn,
              evidence_source: SWEEP_EVIDENCE_SOURCE,
            },
            client,
          );
          gapsFiled += 1;
        }

        // --- C. Standing condition coverage gap ---
        // Keyed by code (snomed_code, else icd10_code) and named from the
        // coded display, so one code is one request no matter how many
        // free-text phrasings the charts use for it.
        for (const c of (conditionRows ?? []) as Array<{
          snomed_code: string | null;
          snomed_display: string | null;
          icd10_code: string | null;
          icd10_display: string | null;
        }>) {
          const snomed = String(c?.snomed_code ?? "").trim();
          const icd10 = String(c?.icd10_code ?? "").trim();
          if (!snomed && !icd10) continue;
          const covered =
            (!!snomed && publishedVs.some((v) => extensionalContains(v, snomed))) ||
            (!!icd10 && publishedVs.some((v) => extensionalContains(v, icd10)));
          if (covered) continue;
          const code = snomed || icd10;
          const vocabulary = snomed ? "SNOMED CT" : "ICD-10";
          const display = String((snomed ? c?.snomed_display : c?.icd10_display) ?? "").trim();
          // Already being authored (or authored) under a packet NAMED for this condition? The
          // published library is judged by code membership above. A packet that merely contains
          // the code (an ED cohort) does not cover it, so only a name match suppresses here.
          if (
            display &&
            isCovered(
              display,
              coverage.filter((e) => e.source === "packet"),
            )
          )
            continue;
          // No coded display, no clean clinical name: skip rather than fall
          // back to the free-text chief complaint.
          if (!display) continue;

          let name = conditionNameByCode.get(code);
          if (!name) {
            name =
              (await findLiveConditionRequestName(client, code)) ?? conditionRequestName(display);
            conditionNameByCode.set(code, name);
          }
          await requestTerminologyUpdate(
            {
              requesting_consumer: SWEEP_CONSUMER,
              requested_name: name,
              justification: `Active condition "${display}" (${vocabulary} ${code}) on an admitted patient's chart is not contained in any published value set — value-set-keyed CDS rules (e.g. High-Acuity Triage, Sepsis Bundle) can never classify it.`,
              priority: "normal",
              vocabulary,
              seed_codes: [{ code, display, vocabulary }],
              clinical_application: "CDS",
              related_mrn: mrn,
              evidence_source: SWEEP_EVIDENCE_SOURCE,
            },
            client,
          );
          gapsFiled += 1;
        }

        patientsChecked += 1;
      } catch (e) {
        console.warn("[auto-term] proactive sweep failed for patient", mrn, e);
      } finally {
        // Advance the checkpoint regardless of outcome (found a gap, found
        // nothing, or errored) so a persistently-failing patient doesn't
        // monopolize every future cycle's batch.
        try {
          await client
            .from("patients")
            .update({ terminology_sweep_checked_at: new Date().toISOString() })
            .eq("mrn", mrn);
        } catch {
          /* best-effort only */
        }
      }
    }
  } catch (e) {
    console.warn("[auto-term] proactive sweep pass crashed", e);
  }
  return { patientsChecked, gapsFiled };
}

/* ------------------------------------------------------------------ */
/*  NEW — Value-set staleness ("due for review")                       */
/*  Flags published value sets that haven't been published or          */
/*  re-synced from VSAC in VALUE_SET_REVIEW_DUE_MS (one year, VSAC's   */
/*  own review cycle). Never re-syncs itself — the fix path is the     */
/*  existing human "Re-sync from VSAC" action in the Value Set          */
/*  Library; this only surfaces the flag.                              */
/*                                                                      */
/*  State lives in the database, not in this isolate: `review_due_at`   */
/*  on custom_value_sets is the date the review falls due (last         */
/*  published/re-synced + 1 year), kept current here, and a due set is  */
/*  logged exactly once per due date (an existing `review_due` log row  */
/*  at/after that date means it was already flagged). The old           */
/*  module-level Map reset on every cold isolate.                       */
/* ------------------------------------------------------------------ */

function lastReviewedAt(vs: SweepValueSetRow): number {
  let latest = vs.published_at ? new Date(vs.published_at).getTime() : 0;
  if (Array.isArray(vs.change_history)) {
    for (const entry of vs.change_history) {
      const change = String(entry?.change ?? "");
      if (!change.toLowerCase().startsWith("re-synced from vsac")) continue;
      const at = entry?.at ? new Date(entry.at).getTime() : 0;
      if (at > latest) latest = at;
    }
  }
  return latest;
}

export async function runValueSetStalenessPass(
  client: MinimalUmlsClient,
  publishedVs: SweepValueSetRow[],
): Promise<{ checked: number; dueForReview: number; newlyFlagged: number }> {
  let dueForReview = 0;
  let newlyFlagged = 0;
  const now = Date.now();

  // Pass 1 (no writes yet): work out each set's due date and which are due.
  const due: Array<{ vs: SweepValueSetRow; reviewedAt: number; dueAt: number }> = [];
  for (const vs of publishedVs) {
    try {
      const reviewedAt = lastReviewedAt(vs);
      if (reviewedAt === 0) continue; // no published_at at all — nothing to compare
      const dueAt = reviewedAt + VALUE_SET_REVIEW_DUE_MS;

      // Keep the persisted due date current (one write, and only on change).
      const stored = vs.review_due_at ? new Date(vs.review_due_at).getTime() : 0;
      if (Math.abs(stored - dueAt) > 1000) {
        await client
          .from("custom_value_sets")
          .update({ review_due_at: new Date(dueAt).toISOString() })
          .eq("id", vs.id);
      }
      if (now >= dueAt) due.push({ vs, reviewedAt, dueAt });
    } catch (e) {
      console.warn("[auto-term] staleness check failed for value set", vs?.id, e);
    }
  }
  dueForReview = due.length;
  if (due.length === 0) return { checked: publishedVs.length, dueForReview, newlyFlagged };

  // Pass 2: which due sets were already flagged for their current due date?
  const alreadyFlagged = new Set<string>();
  try {
    const earliest = new Date(Math.min(...due.map((d) => d.dueAt))).toISOString();
    const { data: prior } = await client
      .from("auto_terminologist_log")
      .select("value_set_id, run_at")
      .eq("action", "review_due")
      .in(
        "value_set_id",
        due.map((d) => d.vs.id),
      )
      .gte("run_at", earliest);
    for (const row of (prior ?? []) as Array<{ value_set_id: string | null; run_at: string }>) {
      const d = due.find((x) => x.vs.id === row.value_set_id);
      if (d && new Date(row.run_at).getTime() >= d.dueAt) alreadyFlagged.add(d.vs.id);
    }
  } catch (e) {
    // Can't tell what was flagged: log nothing this cycle rather than
    // re-flag everything (the exact spam this replaces).
    console.warn("[auto-term] staleness flag lookup failed", e);
    return { checked: publishedVs.length, dueForReview, newlyFlagged };
  }

  for (const { vs, reviewedAt } of due) {
    if (alreadyFlagged.has(vs.id)) continue;
    try {
      const months = Math.floor((now - reviewedAt) / (30 * 24 * 60 * 60_000));
      const timeLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const message = `${timeLabel} — "${vs.name}" hasn't been published or re-synced from VSAC in ~${months} month(s) (VSAC's review cycle is one year) — due for review (use "Re-sync from VSAC" in the Value Set Library to refresh it).`;
      await logActivity(client, {
        action: "review_due",
        message,
        theme: vs.name,
        value_set_id: vs.id,
      });
      await logToBus(client, "library", "review-due", message, vs.id);
      newlyFlagged += 1;
    } catch (e) {
      console.warn("[auto-term] staleness flag failed for value set", vs?.id, e);
    }
  }
  return { checked: publishedVs.length, dueForReview, newlyFlagged };
}

/* ------------------------------------------------------------------ */
/*  Value-set dormancy — propose retiring published sets nobody uses   */
/*                                                                      */
/*  A published value set exists to be used. This pass proposes        */
/*  retiring one (a governed `request_type: 'deprecate'` request, via  */
/*  requestTerminologyUpdate) when, at least VALUE_SET_DORMANCY_GRACE_MS */
/*  after it was published:                                            */
/*    - no consumer is bound to it, or                                 */
/*    - a consumer is bound but has never read it (value_set_reads),   */
/*      judged only once read tracking has been live for that long,    */
/*  and no safety alert has ever cited it by name (Safety Rule 1 reads */
/*  the catalogue directly, so its alerts are its read record).        */
/*                                                                      */
/*  A proposal changes NOTHING about the set: it stays published and   */
/*  keeps serving its consumers. It appears under "To retire" on the   */
/*  Auto Terminologist board; the vs agent deletes the set in VSAC and  */
/*  "Retire" (retire_value_set) marks it deprecated in SPEHR. "Keep"    */
/*  closes the request and snoozes the set VALUE_SET_KEEP_SNOOZE_MS.    */
/* ------------------------------------------------------------------ */

const DORMANCY_CONSUMER = "Auto Terminologist · Dormancy Sweep";
/** Consumers that read a set only when an event triggers them and keep no read record (alerts are purged). */
const EVENT_DRIVEN_CONSUMERS = /^safety alerts engine/i;

export async function runValueSetDormancyPass(
  client: MinimalUmlsClient,
  publishedVs: SweepValueSetRow[],
): Promise<{ checked: number; dormancyFlagged: number }> {
  let dormancyFlagged = 0;
  if (publishedVs.length === 0) return { checked: 0, dormancyFlagged };
  try {
    const now = Date.now();

    // One query per signal, not one per value set.
    const { data: depRows, error: depErr } = await client
      .from("value_set_dependencies")
      .select("value_set_id, consumer")
      .not("value_set_id", "is", null);
    if (depErr) {
      console.warn("[auto-term] dormancy dependency lookup failed", depErr);
      return { checked: publishedVs.length, dormancyFlagged };
    }
    const consumersOf = new Map<string, string[]>();
    for (const row of (depRows ?? []) as Array<{
      value_set_id: string | null;
      consumer?: string;
    }>) {
      if (!row.value_set_id) continue;
      const list = consumersOf.get(row.value_set_id) ?? [];
      list.push(String(row.consumer ?? "a consumer"));
      consumersOf.set(row.value_set_id, list);
    }

    // Reads, alerts, tracking start and recent "Keep" decisions. If any signal
    // cannot be read, do not guess: an unreadable signal means "do not propose".
    const { data: readRows, error: readErr } = await client
      .from("value_set_reads")
      .select("value_set_id");
    if (readErr) {
      console.warn("[auto-term] dormancy read lookup failed", readErr);
      return { checked: publishedVs.length, dormancyFlagged };
    }
    const hasRead = new Set<string>(
      ((readRows ?? []) as Array<{ value_set_id: string }>).map((r) => r.value_set_id),
    );

    const { data: alertRows } = await client
      .from("clinical_safety_alerts")
      .select("family")
      .ilike("family", "%Value Sets:%")
      .limit(2000);
    const alertText = ((alertRows ?? []) as Array<{ family?: string }>)
      .map((r) => String(r.family ?? ""))
      .join("\n")
      .toLowerCase();

    const { data: settingsRow } = await client
      .from("system_settings")
      .select("value_set_read_tracking_started_at")
      .eq("id", 1)
      .maybeSingle();
    const trackingStartedRaw = (
      settingsRow as { value_set_read_tracking_started_at?: string } | null
    )?.value_set_read_tracking_started_at;
    const trackingStarted = trackingStartedRaw ? new Date(trackingStartedRaw).getTime() : 0;
    const trackingLongEnough =
      trackingStarted > 0 && now - trackingStarted >= VALUE_SET_DORMANCY_GRACE_MS;

    const { data: keptRows } = await client
      .from("terminology_requests")
      .select("target_value_set_id, resolved_at")
      .eq("request_type", "deprecate")
      .eq("status", "kept");
    const keptRecently = new Set<string>();
    for (const r of (keptRows ?? []) as Array<{
      target_value_set_id: string | null;
      resolved_at: string | null;
    }>) {
      const at = r.resolved_at ? new Date(r.resolved_at).getTime() : 0;
      if (r.target_value_set_id && now - at < VALUE_SET_KEEP_SNOOZE_MS)
        keptRecently.add(r.target_value_set_id);
    }

    // A set with an enabled value_set_uses row is used by design (chart chip, alert, order set, care gap...), and a
    // set bound to the Safety Alerts Engine is read when an order or condition triggers a rule, which leaves no read
    // record and whose alerts are purged after the retention window: neither is ever "unused".
    const { data: useRows } = await client
      .from("value_set_uses")
      .select("value_set_name")
      .eq("enabled", true);
    const hasUse = new Set<string>(
      ((useRows ?? []) as Array<{ value_set_name?: string }>).map((r) =>
        String(r.value_set_name ?? "")
          .trim()
          .toLowerCase(),
      ),
    );
    const inUse = (vs: SweepValueSetRow): boolean =>
      hasRead.has(vs.id) ||
      hasUse.has(
        String(vs.name ?? "")
          .trim()
          .toLowerCase(),
      ) ||
      (consumersOf.get(vs.id) ?? []).some((c) => EVENT_DRIVEN_CONSUMERS.test(c)) ||
      (!!vs.name && alertText.includes(String(vs.name).toLowerCase()));

    // A proposal filed earlier for a set that has since come into use is closed, not left on the board.
    try {
      const { data: openRows } = await client
        .from("terminology_requests")
        .select("id, target_value_set_id")
        .eq("request_type", "deprecate")
        .in("status", ["pending", "awaiting_steward", "drafted"]);
      const byId = new Map(publishedVs.map((v) => [v.id, v]));
      for (const r of (openRows ?? []) as Array<{
        id: string;
        target_value_set_id: string | null;
      }>) {
        const vs = r.target_value_set_id ? byId.get(r.target_value_set_id) : undefined;
        if (!vs || !inUse(vs)) continue;
        await client
          .from("terminology_requests")
          .update({
            status: "kept",
            resolved_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            quality_gate_notes: "Closed automatically: the set is now in use",
          })
          .eq("id", r.id);
      }
    } catch (e) {
      console.warn("[auto-term] closing stale retirement proposals failed", e);
    }

    for (const vs of publishedVs) {
      try {
        const publishedAt = vs.published_at ? new Date(vs.published_at).getTime() : 0;
        // No published_at means there is nothing to measure the grace period against.
        if (!publishedAt) continue;
        if (now - publishedAt < VALUE_SET_DORMANCY_GRACE_MS) continue; // too new
        if (keptRecently.has(vs.id)) continue;
        if (inUse(vs)) continue;

        const consumers = consumersOf.get(vs.id) ?? [];
        let why: string;
        if (consumers.length === 0) {
          why = "No part of the system is bound to it.";
        } else {
          // Bound but never read: only a fair verdict once reads have been tracked for the grace period.
          if (!trackingLongEnough) continue;
          const names = Array.from(new Set(consumers)).join(", ");
          why = `It is bound to ${names}, but none of them has ever read it.`;
        }

        const days = Math.floor((now - publishedAt) / (24 * 60 * 60_000));
        // requestTerminologyUpdate() owns the dedup against an open request for this target, so a
        // set that already has an open proposal no-ops here every cycle until it is resolved.
        await requestTerminologyUpdate(
          {
            requesting_consumer: DORMANCY_CONSUMER,
            requested_name: vs.name,
            justification: `Published ${days} day(s) ago and unused. ${why} Proposed for retirement so the library only holds sets that are used.`,
            priority: "low",
            seed_codes: [],
            clinical_application: "Terminology Governance",
            request_type: "deprecate",
            target_value_set_id: vs.id,
          },
          client,
        );
        dormancyFlagged += 1;
      } catch (e) {
        console.warn("[auto-term] dormancy check failed for value set", vs?.id, e);
      }
    }
  } catch (e) {
    console.warn("[auto-term] dormancy pass crashed", e);
  }
  return { checked: publishedVs.length, dormancyFlagged };
}

/* ------------------------------------------------------------------ */
/*  VSAC authoring packets — draft a packet for each steward request   */
/* ------------------------------------------------------------------ */

// Bounds: one cycle drafts at most PACKET_DRAFT_LIMIT packets and reads at
// most PACKET_SCAN_LIMIT requests; a first run over a backlog drains over a
// few cycles.
const PACKET_DRAFT_LIMIT = 10;
const PACKET_SCAN_LIMIT = 500;

/**
 * Packet intake policy: a terminology team does not author a value set per
 * phrase, it triages by demand and keeps work-in-progress small. Tune here.
 *  - sweepMinPatients: a request from the "Proactive Sweep" consumer needs at
 *    least this many distinct patients to earn a packet (unless it is
 *    urgent/high priority). Requests from a named consumer or rule (Safety
 *    Alerts Engine, Auto Admin, ...) are always admitted.
 *  - wipCap: at most this many open auto packets (status draft or
 *    needs_clinical_decision) at once; new drafts only fill free slots.
 *    A packet the promotion pass has BLOCKED (consumer_ref.promotion.status
 *    'blocked': it waits for a person) does not count.
 * Requests that are not admitted stay awaiting_steward with no packet and are
 * reconsidered every cycle.
 */
export const PACKET_INTAKE = { sweepMinPatients: 10, wipCap: 10 };
export type PacketIntakePolicy = { sweepMinPatients: number; wipCap: number; draftLimit?: number };
const PACKET_WIP_STATUSES = ["draft", "needs_clinical_decision"];
const PACKET_TERMINAL_STATUSES = ["bound", "rejected", "withdrawn"];
const PACKET_ACTOR = "auto-terminologist";
const PACKET_DEFINITION_TYPES = new Set(["extensional", "intensional", "grouping"]);
const OID_SHAPE = /^[0-9]+(\.[0-9]+)+$/;

export type PacketDraftResult = {
  /** awaiting_steward requests with coded seeds that have no packet yet. */
  candidates: number;
  /** Packets inserted this cycle. */
  drafted: number;
  errors: number;
  /** Candidates that meet the intake policy (named consumer, high priority or enough patients). */
  admitted: number;
  /** Candidates that do not (yet): left as awaiting_steward requests with no packet. */
  deferred: number;
  /** Candidates whose need is already covered by a library set or an authored packet: not drafted. */
  covered: number;
  /** Alias of `covered` for the triage wording: needs answered by an existing value set as it is. */
  reused: number;
  /** Packets drafted this cycle that are a NEW VERSION of an existing value set. */
  upgrades: number;
  /** Packets drafted this cycle that order a brand-new value set. */
  newNeeds: number;
  /** Admitted candidates skipped because an open packet or another candidate has the same title. */
  duplicates: number;
  /** True when the WIP cap, not the per-cycle limit, kept admitted candidates from being drafted. */
  atCapacity: boolean;
  /**
   * Candidates not drafted because NONE of their seed codes is related to the need (the seeds are
   * candidates to check, not class members): a person must define the class. Counted in `candidates`,
   * never in `admitted` or `deferred`.
   */
  unrelated: number;
  /**
   * Needs the concept-level coverage check could not conclude (terminology server trouble): nothing was
   * drafted or written for them; they are tried again next cycle. Not counted in `covered`.
   */
  conceptInconclusive: number;
  skipped?: string;
};

const EMPTY_PACKET_RESULT: PacketDraftResult = {
  candidates: 0,
  drafted: 0,
  errors: 0,
  admitted: 0,
  deferred: 0,
  covered: 0,
  reused: 0,
  upgrades: 0,
  newNeeds: 0,
  duplicates: 0,
  atCapacity: false,
  unrelated: 0,
  conceptInconclusive: 0,
};

/** Lowercase, non-alphanumerics collapsed to one space, trimmed. */
export function normalizePacketTitle(title: unknown): string {
  return String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** What a revision packet revises: the existing value set and the codes to add to it. */
export type PacketRevision = {
  oid: string;
  name: string;
  source: "library" | "packet";
  add_codes: Array<{ code: string; display?: string }>;
};

export type PacketCandidate = {
  req: AnyRow;
  /** Distinct patients behind the request. */
  impact: number;
  /** A new value set's name, or (for a revision) the name of the set it revises. */
  title: string;
  /** Set when the need is an upgrade of an existing value set rather than a new one. */
  revises?: PacketRevision;
  /** Existing sets that contain seed codes but are not named for the need (see triageNeed). */
  reuseCandidates?: TriageReuseCandidate[];
};

/**
 * A value set is authored to be used, not to fill the library: a packet has a use when something in spehr waits for it
 * (a consumer dependency matched to it) or when it revises a set that already exists. A verified packet without one is
 * held back from Ready to author. Mirrored in src/lib/vsac-packets.ts (`packetHasUse`).
 */
export function packetHasUse(consumerRef: unknown): boolean {
  const ref = (consumerRef ?? {}) as AnyRow;
  if (Array.isArray(ref.dependency_ids) && ref.dependency_ids.length > 0) return true;
  return !!ref.revises;
}

export function isProactiveSweepConsumer(consumer: unknown): boolean {
  return String(consumer ?? "")
    .toLowerCase()
    .includes("proactive sweep");
}

/**
 * Pure intake decision: which candidates become packets this cycle.
 * Admit if a named consumer waits, priority is urgent/high, or impact meets
 * the sweep threshold; order by priority, named before sweep, impact desc,
 * oldest first; skip titles that match an open packet or an earlier pick;
 * fill at most min(draftLimit, wipCap - openCount) slots.
 */
export function selectPacketsToDraft(
  candidates: PacketCandidate[],
  existingOpenTitles: Iterable<string>,
  openCount: number,
  policy: PacketIntakePolicy = PACKET_INTAKE,
  /** OIDs that an open (non-terminal) revision packet already revises. */
  openRevisionOids: Iterable<string> = [],
): {
  selected: PacketCandidate[];
  admitted: number;
  deferred: number;
  duplicates: number;
  atCapacity: boolean;
} {
  const limit = policy.draftLimit ?? PACKET_DRAFT_LIMIT;
  const slots = Math.max(0, policy.wipCap - openCount);
  const max = Math.min(limit, slots);
  const admittedList = candidates
    .filter(
      (c) =>
        !isProactiveSweepConsumer(c.req.requesting_consumer) ||
        normalizePriority(c.req.priority) <= 1 ||
        c.impact >= policy.sweepMinPatients,
    )
    .sort((a, b) => {
      const dp = normalizePriority(a.req.priority) - normalizePriority(b.req.priority);
      if (dp !== 0) return dp;
      const sa = isProactiveSweepConsumer(a.req.requesting_consumer) ? 1 : 0;
      const sb = isProactiveSweepConsumer(b.req.requesting_consumer) ? 1 : 0;
      if (sa !== sb) return sa - sb;
      if (a.impact !== b.impact) return b.impact - a.impact;
      return String(a.req.requested_at ?? "").localeCompare(String(b.req.requested_at ?? ""));
    });
  const seen = new Set<string>();
  for (const t of existingOpenTitles) seen.add(normalizePacketTitle(t));
  for (const oid of openRevisionOids) seen.add(`revises:${oid}`);
  const selected: PacketCandidate[] = [];
  let duplicates = 0;
  let leftover = 0; // eligible but not drafted this cycle
  for (const c of admittedList) {
    // A revision has, by design, the very name of the set it revises, so its title is never
    // compared with other titles; only one open revision per OID is allowed.
    const key = c.revises ? `revises:${c.revises.oid}` : normalizePacketTitle(c.title);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    if (selected.length < max) {
      seen.add(key);
      selected.push(c);
    } else {
      leftover += 1;
    }
  }
  return {
    selected,
    admitted: admittedList.length,
    deferred: candidates.length - admittedList.length,
    duplicates,
    atCapacity: leftover > 0 && slots <= limit,
  };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** The title a draft packet for this request would get. */
export function packetTitleForRequest(req: AnyRow): string {
  const requestedName = str(req.requested_name);
  return (umlsSearchKeyword(requestedName) || requestedName || "Untitled value set").slice(0, 300);
}

/**
 * The four purpose fields of a draft packet. They are typed into VSAC as written, so each is the
 * request's own text when that is already publishable (English-only, no placeholder phrases), and
 * the shared template otherwise (requests filed before the templates carry placeholder text).
 * The promotion pass rewrites them again once it knows the confirmed codes and rule.
 */
function draftPurposeForRequest(
  req: AnyRow,
  title: string,
  vocab: string | null,
  seeds: AnyRow[],
): Record<string, string> {
  const stored = {
    clinical_focus: str(req.clinical_focus),
    data_element_scope: str(req.data_element_scope),
    inclusion_criteria: str(req.inclusion_criteria),
    exclusion_criteria: str(req.exclusion_criteria),
  };
  const kind = purposeKindForRequest(str(req.requested_name));
  const parsedRoot =
    str(req.recommended_type) === "intensional" ? parseDescendantRoot(stored) : null;
  const rule =
    parsedRoot && parsedRoot.ok
      ? {
          code: parsedRoot.code,
          display: /\(([^)]+)\)/.exec(stored.inclusion_criteria)?.[1] ?? parsedRoot.code,
        }
      : null;
  const composed = composePurpose({
    kind: kind === "other" ? purposeKindOf(stored) : kind,
    title: packetTitleForRequest(req) || title,
    codeSystem: vocab ?? "",
    rule,
    codes: seeds.map((s) => ({ code: str(s.code), display: str(s.display) })),
    dataElementScope: stored.data_element_scope,
  });
  const out: Record<string, string> = {};
  for (const key of Object.keys(stored) as Array<keyof typeof stored>) {
    const own = vsacSafeText(stored[key]);
    out[key] = own && !findForbiddenPurposePhrase(own) ? own : composed[key];
  }
  // The scope of a condition is always "Diagnosis, Active" (the generator's own rule for it).
  if (kind === "condition") out.data_element_scope = composed.data_element_scope;
  return out;
}

/**
 * Turn one `awaiting_steward` request into a DRAFT packet row.
 *
 * Nothing is validated at this point, so the request's seed codes go into
 * `unverified_codes` and `codes` stays EMPTY (the table also CHECKs that
 * every entry in `codes` carries validated = true). UMLS candidates are
 * suggestions and land in `unverified_codes` too. Pure: no I/O.
 */
export function buildDraftPacketFromRequest(
  req: AnyRow,
  patientImpact: number,
  revision?: PacketRevision,
  codeOnlyCandidates: TriageReuseCandidate[] = [],
): { row: AnyRow; seedCount: number; umlsCount: number; reuseCount: number } {
  const id = String(req.id);
  const requestedName = str(req.requested_name);
  // Typed into VSAC by a person or agent, so it must be text VSAC accepts.
  const title = vsacSafeText(revision ? revision.name.slice(0, 300) : packetTitleForRequest(req));
  const seeds: SeedCode[] = (Array.isArray(req.seed_codes) ? req.seed_codes : []).filter(
    (c: AnyRow) => c && str(c.code),
  );
  const vocab = str(req.vocabulary) || str(seeds[0]?.vocabulary) || null;

  const seen = new Set<string>();
  const unverified: AnyRow[] = [];
  // A revision lists ONLY the codes the existing set lacks; everything else is already in it.
  const addSet = revision ? new Set(revision.add_codes.map((c) => c.code)) : null;
  for (const c of seeds.slice(0, 200)) {
    const code = str(c.code);
    if (seen.has(code)) continue;
    if (addSet && !addSet.has(code)) continue;
    seen.add(code);
    unverified.push({
      code,
      display: str(c.display) || code,
      note: `Seed code from the chart (request ${id}${c.vocabulary ? `, ${str(c.vocabulary)}` : ""}). Not validated: check in VSAC.`,
    });
  }
  const seedCount = unverified.length;
  const umls = revision ? null : (req.umls_candidates as AnyRow | null | undefined);
  let umlsCount = 0;
  if (umls && Array.isArray(umls.hits)) {
    for (const h of umls.hits.slice(0, 15)) {
      const code = str(h?.code);
      if (!code || seen.has(code)) continue;
      seen.add(code);
      umlsCount += 1;
      unverified.push({
        code,
        display: str(h.display) || code,
        note: `UMLS candidate for "${str(umls.keyword)}"${umls.sab ? ` (${str(umls.sab)})` : ""}. A suggestion only, not validated: check in VSAC.`,
      });
    }
  }

  const reuse: AnyRow[] = [];
  const seenOid = new Set<string>();
  const addReuse = (c: AnyRow) => {
    const oid = str(c.oid);
    if (!OID_SHAPE.test(oid) || seenOid.has(oid) || reuse.length >= 10) return;
    seenOid.add(oid);
    reuse.push({ oid, name: str(c.name) || oid, ...c.extra });
  };
  // Sets that hold some seed codes without being named for the need: not coverage, but worth a look.
  if (!revision) {
    for (const c of codeOnlyCandidates.slice(0, MAX_TRIAGE_CANDIDATES)) {
      reuse.push({
        oid: c.oid,
        name: c.name,
        source: c.source,
        fit: "check_in_vsac",
        note: c.note,
      });
    }
  }
  const preview = revision ? null : (req.vsac_expansion_preview as AnyRow | null | undefined);
  if (preview && typeof preview === "object") {
    addReuse({
      oid: preview.oid,
      name: str(preview.title) || str(preview.name),
      extra: {
        ...(str(preview.publisher) ? { steward: str(preview.publisher) } : {}),
        ...(vocab ? { code_system: vocab } : {}),
        ...(Number.isFinite(Number(preview.total))
          ? { expansion_size: Number(preview.total) }
          : {}),
        fit: "candidate",
        note: "Expansion preview captured by the VSAC publication poll. Confirm it is Active in VSAC.",
      },
    });
  }
  const considered = revision
    ? null
    : (req.vsac_discovery_result as AnyRow | null | undefined)?.considered;
  if (Array.isArray(considered)) {
    for (const c of considered) {
      addReuse({
        oid: c?.oid,
        name: str(c?.name),
        extra: {
          ...(str(c?.publisher) ? { steward: str(c.publisher) } : {}),
          ...(vocab ? { code_system: vocab } : {}),
          ...(Number.isFinite(Number(c?.total)) ? { expansion_size: Number(c.total) } : {}),
          fit:
            c?.outcome === "rejected"
              ? "not_a_fit"
              : c?.outcome === "accepted"
                ? "candidate"
                : "check_in_vsac",
          note: str(c?.reason) || "Found by the VSAC discovery pass. Confirm it is Active in VSAC.",
        },
      });
    }
  }
  if (!revision && Array.isArray(req.known_vsac_candidates)) {
    for (const c of req.known_vsac_candidates) {
      addReuse({
        oid: c?.oid,
        name: str(c?.title) || str(c?.name),
        extra: {
          ...(str(c?.publisher) ? { steward: str(c.publisher) } : {}),
          fit: "check_in_vsac",
          note: "Name match only; not graded against the seed codes.",
        },
      });
    }
  }

  const purpose = draftPurposeForRequest(req, title, vocab, unverified.slice(0, seedCount));
  const consumer_ref: AnyRow = { dependency_names: [] as string[], files: [] as string[] };
  if (revision) {
    consumer_ref.revises = {
      oid: revision.oid,
      name: revision.name,
      source: revision.source,
      add_codes: revision.add_codes,
    };
  }
  // A revision adds codes to an extensional set (that is what the triage compared against).
  const definition_type = revision
    ? "extensional"
    : PACKET_DEFINITION_TYPES.has(str(req.recommended_type))
      ? str(req.recommended_type)
      : "extensional";

  const row = {
    slug: `${slugify(title) || "request"}-${id.replace(/-/g, "").slice(0, 8)}`,
    request_id: id,
    source: "auto",
    status: "draft",
    priority: "normal",
    patient_impact: Math.max(0, Math.trunc(patientImpact)),
    title,
    consumer: str(req.requesting_consumer) || null,
    consumer_ref,
    purpose,
    code_system: vocab,
    code_system_version: null,
    definition_type,
    // `codes` stays empty on purpose: nothing has been validated yet.
    codes: [] as AnyRow[],
    excluded_codes: [] as AnyRow[],
    unverified_codes: unverified,
    reuse_candidates: reuse,
    clinical_questions: [] as AnyRow[],
    entry_checklist: [] as string[],
    notes: revision
      ? `NEW VERSION of ${revision.name} (${revision.oid}): do not create a new value set. Auto-drafted by the Auto Terminologist from terminology request ${id} ("${requestedName}"). The ${seedCount} code(s) to add are UNVALIDATED chart codes that the existing set lacks: they are listed under unverified_codes, never in codes. A person must validate them in VSAC and settle any clinical questions before authoring.`
      : `Auto-drafted by the Auto Terminologist from terminology request ${id} ("${requestedName}"). The request's seed codes are UNVALIDATED chart codes: they are listed under unverified_codes, never in codes. A person must validate them in VSAC and settle any clinical questions before authoring.`,
  };
  row.entry_checklist = buildEntryChecklist({
    title,
    purpose,
    code_system: vocab,
    code_system_version: null,
    definition_type,
    codes: [],
    excluded_codes: [],
    unverified_codes: unverified,
    reuse_candidates: reuse,
    clinical_questions: [],
    consumer_ref,
  });
  return { row, seedCount, umlsCount, reuseCount: reuse.length };
}

/**
 * Audit trail for a need that an existing value set already answers: ONE
 * terminology_decisions row per request ('reuse_existing', reason 'covered').
 * Reads first, so a request that is re-triaged every cycle is recorded once and
 * the quiet cycles write nothing. Never touches the request row.
 */
export async function recordReuseDecisions(
  client: MinimalUmlsClient,
  reqs: AnyRow[],
  triage: Map<string, TriageResult>,
): Promise<{ errors: number; skipped?: string }> {
  // terminology_decisions is append-only, so a wrong reuse is corrected by a LATER
  // 'reuse_retracted' row. A request counts as recorded only while its latest decision of the two
  // kinds is 'reuse_existing'; after a retraction a genuine reuse gets a new row.
  const latest = new Map<string, { at: string; decision: string }>();
  for (let i = 0; i < reqs.length; i += 100) {
    const chunk = reqs.slice(i, i + 100).map((r) => String(r.id));
    const { data, error } = await client
      .from("terminology_decisions")
      .select("request_id, decision, decided_at")
      .in("decision", ["reuse_existing", "reuse_retracted"])
      .in("request_id", chunk);
    if (error || !data) return { errors: 0, skipped: "decision-lookup-failed" };
    for (const d of data as AnyRow[]) {
      const id = String(d.request_id);
      const at = String(d.decided_at ?? "");
      const prev = latest.get(id);
      // later wins; on a tie the later row in the result wins
      if (!prev || at >= prev.at) latest.set(id, { at, decision: String(d.decision) });
    }
  }
  const recorded = new Set<string>();
  for (const [id, l] of latest) if (l.decision === "reuse_existing") recorded.add(id);
  let errors = 0;
  for (const r of reqs) {
    const id = String(r.id);
    if (recorded.has(id)) continue;
    const { error } = await client.from("terminology_decisions").insert({
      request_id: id,
      packet_id: null,
      decision: "reuse_existing",
      reason_code: "covered",
      rationale: triage.get(id)!.reason,
      decided_by: PACKET_ACTOR,
    });
    if (error) {
      if (error.code === "42501") return { errors, skipped: "no-write-access" };
      errors += 1;
      console.warn("[auto-term] reuse decision insert failed", id, error.message ?? error);
    }
  }
  return { errors };
}

/**
 * Draft-time relevance gate. The Safety Alerts Engine files a Drug-Allergy request with EVERY drug
 * ordered for an allergic patient as its seed codes: candidates to check, not members of the class.
 * Same test as the promotion pass (a seed is relevant when its display shares a stemmed, non-generic
 * word with the need, or when it IS the root concept the request names for a descendants rule), applied
 * before a packet exists so a doomed draft is never created. A seed without a display cannot be judged
 * here and counts as relevant, and a title with no usable word is not judged at all (drafted as before).
 * Condition requests are exempt: their seeds are the condition's own concept.
 */
function seedsUnrelatedToNeed(
  req: AnyRow,
  title: string,
): { unrelated: boolean; seeds: Array<{ code: string; display: string }> } {
  const seeds = (Array.isArray(req.seed_codes) ? (req.seed_codes as AnyRow[]) : [])
    .filter((c) => c && str(c.code))
    .map((c) => ({ code: str(c.code), display: str(c.display) }));
  if (seeds.length === 0 || purposeKindForRequest(str(req.requested_name)) === "condition")
    return { unrelated: false, seeds };
  const titleTokens = new Set([
    ...coverageTokens(title),
    ...coverageTokens(packetTitleForRequest(req)),
  ]);
  if (titleTokens.size === 0) return { unrelated: false, seeds };
  const root =
    str(req.recommended_type) === "intensional"
      ? parseDescendantRoot({
          inclusion_criteria: str(req.inclusion_criteria),
          exclusion_criteria: str(req.exclusion_criteria),
        })
      : null;
  const relevant = seeds.some(
    (s) => !s.display || sharesToken(titleTokens, s.display) || (root?.ok && root.code === s.code),
  );
  return { unrelated: !relevant, seeds };
}

/**
 * Audit trail for a need whose seed codes are all unrelated to it: ONE 'seeds_unrelated' row per
 * request in terminology_decisions, written only when none exists yet (read first, so a request that
 * is re-examined every cycle is recorded once). Never touches the request row.
 */
async function recordSeedsUnrelatedDecisions(
  client: MinimalUmlsClient,
  items: Array<{ req: AnyRow; seeds: Array<{ code: string; display: string }> }>,
): Promise<{ errors: number; skipped?: string }> {
  const recorded = new Set<string>();
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100).map((it) => String(it.req.id));
    const { data, error } = await client
      .from("terminology_decisions")
      .select("request_id, decision, decided_at")
      .eq("decision", "seeds_unrelated")
      .in("request_id", chunk);
    if (error || !data) return { errors: 0, skipped: "decision-lookup-failed" };
    for (const d of data as AnyRow[]) recorded.add(String(d.request_id));
  }
  let errors = 0;
  for (const { req, seeds } of items) {
    const id = String(req.id);
    if (recorded.has(id)) continue;
    const shown = seeds
      .slice(0, 5)
      .map((s) => s.display || s.code)
      .join(", ");
    const { error } = await client.from("terminology_decisions").insert({
      request_id: id,
      packet_id: null,
      decision: "seeds_unrelated",
      reason_code: "needs_class_definition",
      rationale: `Seed codes are unrelated to the need (${shown}); the need is real but a person must define the class; no packet was drafted.`,
      decided_by: PACKET_ACTOR,
    });
    if (error) {
      if (error.code === "42501") return { errors, skipped: "no-write-access" };
      errors += 1;
      console.warn(
        "[auto-term] seeds_unrelated decision insert failed",
        id,
        error.message ?? error,
      );
    }
  }
  return { errors };
}

/* ------------------------------------------------------------------ */
/*  Concept-level coverage in the draft pass                           */
/* ------------------------------------------------------------------ */

// Bounds for the hierarchy lookups one draft pass may make (see concept-coverage.ts): a request budget and
// a wall-clock deadline, so a slow terminology server can never eat the lease.
const CONCEPT_DRAFT_MAX_REQUESTS = 600;
const CONCEPT_DRAFT_DEADLINE_MS = 60_000;
// The selection is repeated (a need found covered frees its slot for the next one) at most this often.
const CONCEPT_SELECTION_ROUNDS = 5;

export type PacketDraftOptions = {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** FHIR terminology server for SNOMED CT (default https://tx.fhir.org/r4). */
  snomedFhirBase?: string | null;
  /** UMLS key (never logged, never written): only the SNOMED calibration fallback uses it. */
  umlsApiKey?: string | null;
  timeoutMs?: number;
  rateGapMs?: number;
  maxRequests?: number;
  deadlineMs?: number;
  /** Injected for tests: replaces the FHIR-backed hierarchy client. */
  conceptClient?: ConceptFhirClient;
};

/**
 * The SNOMED CT concept codes a CONDITION request is about: its seed codes (a condition request's seed is
 * the condition's own concept). Empty for any other kind of need (an allergen class's seeds are candidates
 * to check, not the class), for a vocabulary other than SNOMED CT, and for a seed that is not an SCTID.
 */
export function conditionConceptCodes(req: AnyRow): string[] {
  if (purposeKindForRequest(str(req.requested_name)) !== "condition") return [];
  const requestVocab = normalizeVocabulary(req.vocabulary);
  const out = new Set<string>();
  for (const c of Array.isArray(req.seed_codes) ? (req.seed_codes as AnyRow[]) : []) {
    const code = str(c?.code);
    if (!code || !SCTID_RE.test(code)) continue;
    if ((normalizeVocabulary(c?.vocabulary) || requestVocab) !== "snomedct") continue;
    out.add(code);
  }
  return [...out];
}

/** A hierarchy client and request environment for one pass (the FHIR client is built on first use). */
function conceptRuntime(opts: PacketDraftOptions): { client: ConceptFhirClient; env: HttpEnv } {
  const now = opts.now ?? (() => Date.now());
  return {
    client:
      opts.conceptClient ??
      createConceptFhirClient(
        createSnomedResolver({ fhirBase: opts.snomedFhirBase, umlsApiKey: opts.umlsApiKey }),
      ),
    env: makeHttpEnv({
      fetchImpl: opts.fetchImpl,
      sleep: opts.sleep,
      now,
      timeoutMs: opts.timeoutMs,
      maxRequests: opts.maxRequests ?? CONCEPT_DRAFT_MAX_REQUESTS,
      rateGapMs: opts.rateGapMs,
      deadlineAt: now() + (opts.deadlineMs ?? CONCEPT_DRAFT_DEADLINE_MS),
    }),
  };
}

/**
 * For each `awaiting_steward` request that has coded seed codes and no
 * packet yet, insert one DRAFT authoring packet (source 'auto') plus its
 * 'created' audit row. Needs a SERVICE-ROLE client: anon has no write grant on
 * the packet tables, so the browser copy of the cycle never calls this
 * (the edge function opts in with `draftPackets`).
 *
 * Every request is triaged first (see {@link triageNeed}): a need an existing
 * value set already answers gets ONE 'reuse_existing' row in terminology_decisions
 * and no packet; an existing set that lacks codes the chart uses gets a packet
 * that is a NEW VERSION of it (consumer_ref.revises); only the rest are new.
 *
 * Idempotent and bounded: the partial unique index on
 * vsac_authoring_packets.request_id makes a second insert for a request fail
 * with 23505, which is treated as "already done". Logs once per packet created,
 * never per cycle, and never writes `seed_codes` or the request row.
 */
export async function runVsacPacketDraftPass(
  client: MinimalUmlsClient,
  opts: PacketDraftOptions = {},
): Promise<PacketDraftResult> {
  const result: PacketDraftResult = { ...EMPTY_PACKET_RESULT };
  const { data: awaiting, error } = await client
    .from("terminology_requests")
    .select(
      "id, requesting_consumer, requested_name, justification, priority, vocabulary, seed_codes, clinical_application, clinical_focus, data_element_scope, inclusion_criteria, exclusion_criteria, recommended_type, request_type, requested_at, related_mrn, status, known_vsac_candidates, vsac_discovery_result, vsac_expansion_preview, umls_candidates",
    )
    .eq("status", "awaiting_steward")
    .order("requested_at", { ascending: true })
    .limit(PACKET_SCAN_LIMIT);
  if (error || !awaiting) return { ...result, skipped: "request-query-failed" };

  const coded = (awaiting as AnyRow[]).filter(
    (r) =>
      r?.status === "awaiting_steward" &&
      String(r.request_type ?? "create").toLowerCase() !== "deprecate" &&
      !allergenClassForRequest(r.requested_name) && // a drug-allergy CLASS is built by the allergen-class pass
      Array.isArray(r.seed_codes) &&
      r.seed_codes.some((c: AnyRow) => c && str(c.code)),
  );
  if (coded.length === 0) return result;

  // Which of them already have a packet? If this lookup fails, do nothing:
  // the unique index would stop duplicates, but there is no point trying.
  const hasPacket = new Set<string>();
  for (let i = 0; i < coded.length; i += 100) {
    const chunk = coded.slice(i, i + 100).map((r) => String(r.id));
    const { data, error: lookupErr } = await client
      .from("vsac_authoring_packets")
      .select("request_id")
      .in("request_id", chunk);
    if (lookupErr || !data) return { ...result, skipped: "packet-lookup-failed" };
    for (const p of data as AnyRow[]) hasPacket.add(String(p.request_id));
  }
  const todoReqs = coded.filter((r) => !hasPacket.has(String(r.id)));
  result.candidates = todoReqs.length;
  if (todoReqs.length === 0) return result;

  // Triage, as a terminologist would: reuse what the library or authoring already has, upgrade an
  // existing value set that lacks codes the chart uses, and order a NEW one only when nothing
  // covers the need. A failed coverage lookup does nothing (no writes at all).
  const coverage = await loadCoverage(client);
  if (!coverage) return { ...result, skipped: "coverage-lookup-failed" };
  const triage = new Map<string, TriageResult>();
  for (const r of todoReqs) {
    triage.set(
      String(r.id),
      triageNeed(
        packetTitleForRequest(r),
        r.seed_codes,
        str(r.vocabulary) || null,
        // never let a request's own packet count against it
        coverage.filter((c) => c.requestId !== String(r.id)),
      ),
    );
  }
  const reusedReqs = todoReqs.filter((r) => triage.get(String(r.id))!.disposition === "reuse");
  result.reused = reusedReqs.length;
  result.covered = result.reused;
  if (reusedReqs.length > 0) {
    const w = await recordReuseDecisions(client, reusedReqs, triage);
    result.errors += w.errors;
    if (w.skipped) return { ...result, skipped: w.skipped };
  }
  const notReused = todoReqs.filter((r) => triage.get(String(r.id))!.disposition !== "reuse");
  // Relevance gate: a need whose seed codes are ALL unrelated to it (drugs ordered for an allergic
  // patient are not the allergy class) gets no packet; a person must define the class. The request row
  // stays as it is, and one audit row records why.
  const uncovered: AnyRow[] = [];
  const unrelatedItems: Array<{ req: AnyRow; seeds: Array<{ code: string; display: string }> }> =
    [];
  for (const r of notReused) {
    const t = triage.get(String(r.id))!;
    const gate = seedsUnrelatedToNeed(r, t.matched?.name ?? packetTitleForRequest(r));
    if (gate.unrelated) unrelatedItems.push({ req: r, seeds: gate.seeds });
    else uncovered.push(r);
  }
  result.unrelated = unrelatedItems.length;
  if (unrelatedItems.length > 0) {
    const w = await recordSeedsUnrelatedDecisions(client, unrelatedItems);
    result.errors += w.errors;
    if (w.skipped) return { ...result, skipped: w.skipped };
  }
  if (uncovered.length === 0) return result;

  // Patient impact for ALL candidates, one batched query per 100 request ids
  // (the evidence table is UNIQUE per request+mrn). A request filed before
  // evidence existed falls back to its related patient, if any.
  const mrnsByRequest = new Map<string, Set<string>>();
  for (let i = 0; i < uncovered.length; i += 100) {
    const chunk = uncovered.slice(i, i + 100).map((r) => String(r.id));
    const { data: ev, error: evErr } = await client
      .from("terminology_request_evidence")
      .select("request_id, mrn")
      .in("request_id", chunk);
    if (evErr) return { ...result, skipped: "evidence-lookup-failed" };
    for (const e of (ev as AnyRow[] | null) ?? []) {
      const k = String(e.request_id);
      if (!mrnsByRequest.has(k)) mrnsByRequest.set(k, new Set());
      mrnsByRequest.get(k)!.add(String(e.mrn));
    }
  }
  const candidates: PacketCandidate[] = uncovered.map((req) => {
    const distinct = mrnsByRequest.get(String(req.id))?.size ?? 0;
    const t = triage.get(String(req.id))!;
    const revises: PacketRevision | undefined =
      t.disposition === "upgrade" && t.matched?.oid
        ? {
            oid: t.matched.oid,
            name: t.matched.name,
            source: t.matched.source,
            add_codes: t.addCodes,
          }
        : undefined;
    return {
      req,
      impact: distinct > 0 ? distinct : req.related_mrn ? 1 : 0,
      title: revises ? revises.name : packetTitleForRequest(req),
      ...(revises ? { revises } : {}),
      ...(t.disposition === "new" && t.candidates.length > 0
        ? { reuseCandidates: t.candidates }
        : {}),
    };
  });

  // Work already in progress: the WIP cap counts open auto packets, and the
  // duplicate check looks at every non-terminal packet.
  const { data: openRows, error: openErr } = await client
    .from("vsac_authoring_packets")
    .select("id, title, source, status, consumer_ref")
    .not("status", "in", `(${PACKET_TERMINAL_STATUSES.join(",")})`);
  if (openErr || !openRows) return { ...result, skipped: "packet-lookup-failed" };
  const open = (openRows as AnyRow[]).filter((p) => !PACKET_TERMINAL_STATUSES.includes(p.status));
  // An auto packet the promotion pass BLOCKED is waiting for a person, not occupying a terminologist
  // slot: it does not count toward the cap (it still counts as an open title for the duplicate check).
  const openCount = open.filter(
    (p) =>
      p.source === "auto" &&
      PACKET_WIP_STATUSES.includes(p.status) &&
      !isPromotionBlocked(p.consumer_ref),
  ).length;

  const openRevisionOids = open
    .map((p) => str(revisesOf(p.consumer_ref)?.oid))
    .filter((oid) => oid !== "");
  const openTitles = open.map((p) => String(p.title ?? ""));
  let pick = selectPacketsToDraft(
    candidates,
    openTitles,
    openCount,
    PACKET_INTAKE,
    openRevisionOids,
  );

  // Concept-level coverage: a condition whose concept already sits inside an existing value set (the same
  // root, a listed member, or a descendant of a rule root) is a reuse, not a draft. Only the needs about to
  // be drafted are examined, closest-to-the-front first; a covered one frees its slot for the next.
  const overlaps = new Map<string, ConceptOverlap[]>();
  if (pick.selected.some((c) => !c.revises && conditionConceptCodes(c.req).length > 0)) {
    const runtime = conceptRuntime(opts);
    const verdicts = new Map<string, ConceptCoverageVerdict>();
    const needsCheck = (c: PacketCandidate) =>
      !c.revises && conditionConceptCodes(c.req).length > 0;
    let pool = candidates;
    for (let round = 0; round < CONCEPT_SELECTION_ROUNDS; round++) {
      const fresh = pick.selected.filter((c) => needsCheck(c) && !verdicts.has(String(c.req.id)));
      if (fresh.length === 0) break;
      for (const c of fresh) {
        verdicts.set(
          String(c.req.id),
          await checkCodesCovered(conditionConceptCodes(c.req), {
            ...runtime,
            entries: coverage,
            ownRequestId: String(c.req.id),
            needName: `${c.title} ${str((c.req.seed_codes as AnyRow[] | undefined)?.[0]?.display)}`,
          }),
        );
      }
      const dropped = new Set(
        fresh
          .filter((c) => verdicts.get(String(c.req.id))!.kind !== "clear")
          .map((c) => String(c.req.id)),
      );
      if (dropped.size === 0) break;
      pool = pool.filter((c) => !dropped.has(String(c.req.id)));
      pick = selectPacketsToDraft(pool, openTitles, openCount, PACKET_INTAKE, openRevisionOids);
    }
    // Nothing is drafted without a conclusive "not covered": a need the rounds did not reach waits.
    const coveredReqs: AnyRow[] = [];
    const coveredTriage = new Map<string, TriageResult>();
    for (const c of candidates) {
      const v = verdicts.get(String(c.req.id));
      if (!v) continue;
      if (v.kind === "covered") {
        coveredReqs.push(c.req);
        coveredTriage.set(String(c.req.id), {
          disposition: "reuse",
          matched: v.entry as CoverageEntry,
          addCodes: [],
          candidates: [],
          reason: v.reason,
        });
      } else if (v.kind === "inconclusive") {
        result.conceptInconclusive += 1;
      } else if (v.overlaps.length > 0) {
        overlaps.set(String(c.req.id), v.overlaps);
      }
    }
    pick = {
      ...pick,
      selected: pick.selected.filter(
        (c) => !needsCheck(c) || verdicts.get(String(c.req.id))?.kind === "clear",
      ),
    };
    if (coveredReqs.length > 0) {
      result.reused += coveredReqs.length;
      result.covered = result.reused;
      const w = await recordReuseDecisions(client, coveredReqs, coveredTriage);
      result.errors += w.errors;
      if (w.skipped) return { ...result, skipped: w.skipped };
    }
  }
  result.admitted = pick.admitted;
  result.deferred = pick.deferred;
  result.duplicates = pick.duplicates;
  result.atCapacity = pick.atCapacity;

  for (const { req, impact, revises, reuseCandidates } of pick.selected) {
    try {
      const { row, seedCount, umlsCount, reuseCount } = buildDraftPacketFromRequest(
        req,
        impact,
        revises,
        [
          ...(reuseCandidates ?? []),
          ...(overlaps.get(String(req.id)) ?? []).map((o) => o.candidate),
        ],
      );
      const { data: inserted, error: insErr } = await client
        .from("vsac_authoring_packets")
        .insert(row)
        .select("id, slug")
        .single();
      if (insErr || !inserted) {
        if (insErr?.code === "23505") continue; // a packet appeared meanwhile: done
        result.errors += 1;
        console.warn("[auto-term] packet draft insert failed", req.id, insErr?.message ?? insErr);
        if (insErr?.code === "42501") {
          // permission denied: this is not a service-role client. Stop trying.
          return { ...result, skipped: "no-write-access" };
        }
        continue;
      }
      result.drafted += 1;
      if (revises) result.upgrades += 1;
      else result.newNeeds += 1;
      const { error: auditErr } = await client.from("audit_events").insert({
        data_context: `vsac_packet:${inserted.slug}`,
        operation: "created",
        actor: PACKET_ACTOR,
        notes: revises
          ? `Drafted from terminology request ${req.id} as a new version of '${revises.name}' (${revises.oid}).`
          : `Drafted from terminology request ${req.id}.`,
        detail: {
          ...(revises ? { kind: "revision", revises_oid: revises.oid } : {}),
          packet_id: inserted.id,
          source: "auto",
          status: "draft",
          version: 1,
          request_id: req.id,
          seed_codes: seedCount,
          umls_candidates: umlsCount,
          reuse_candidates: reuseCount,
        },
      });
      if (auditErr)
        console.warn("[auto-term] packet audit insert failed", inserted.slug, auditErr.message);
      await logActivity(client, {
        action: "packet_drafted",
        message: revises
          ? `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} — Drafted a NEW VERSION packet for '${revises.name}' (${revises.oid}) from request '${str(req.requested_name)}': ${seedCount} code(s) to add, listed as unverified. No new value set is created. Nothing is validated; a person reviews it in the Steward Inbox.`
          : `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} — Drafted VSAC authoring packet "${row.title}" from request '${str(req.requested_name)}': ${seedCount} seed code(s) listed as unverified, ${reuseCount} reuse candidate(s). Nothing is validated; a person reviews it in the Steward Inbox.`,
        theme: str(req.requested_name) || null,
        codes_count: 0,
      });
    } catch (e) {
      result.errors += 1;
      console.warn("[auto-term] packet draft failed", req?.id, e);
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Phase 1b: background verification of authoring packets             */
/* ------------------------------------------------------------------ */

// At most this many packets are verified per cycle (a 40-code RxNorm packet is
// ~80 RxNav requests), and the whole pass stops starting new work after the
// deadline so it can never eat the lease or the function's wall-clock limit.
const PACKET_VERIFY_LIMIT = 15;
const PACKET_VERIFY_DEADLINE_MS = 90_000;
const PACKET_VERIFY_MAX_REQUESTS = 1_000; // per packet (MAX_CODES x 2 lookups + extras)
// Terminology moves: re-verify a PASSED packet at most this often.
const PACKET_PASS_RECHECK_MS = 24 * 60 * 60_000;
// A FAILED packet is re-checked more often because what failed it (a name
// collision, a missing dependency row) can be fixed outside the packet.
const PACKET_FAILED_RECHECK_MS = 6 * 60 * 60_000;
// A previously PASSED, unchanged packet whose re-verification is only
// inconclusive (RxNav down) keeps its pass this long, then drops to pending.
const PACKET_PASS_GRACE_MS = 72 * 60 * 60_000;
const VERIFIABLE_STATUSES = ["draft", "needs_clinical_decision", "ready_to_author"];
const PUBLISHED_NAMES_LIMIT = 5_000;

export type PacketVerificationOptions = {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Packets verified per cycle (default 5). */
  limit?: number;
  /** FHIR terminology server for SNOMED CT (default https://tx.fhir.org/r4). */
  snomedFhirBase?: string | null;
  /**
   * UMLS key: enables the UMLS fallback for SNOMED CT and the checks of ICD-10-CM, LOINC, MedDRA,
   * HCPCS and CPT. Never logged, never written.
   */
  umlsApiKey?: string | null;
  timeoutMs?: number;
  maxRequestsPerPacket?: number;
  rateGapMs?: number;
  deadlineMs?: number;
};

export type PacketVerificationResult = {
  /** Packets in a verifiable status. */
  candidates: number;
  /** Of those, due for (re-)verification. */
  due: number;
  /** Verified this cycle (conclusive or not). */
  attempted: number;
  passed: number;
  failed: number;
  /** Lookups that could not conclude (transient); retried next cycle. */
  inconclusive: number;
  errors: number;
  skipped?: string;
};

type VerifyRow = AnyRow;

function ms(v: unknown): number | null {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function verificationOf(row: VerifyRow): AnyRow {
  const v = row.verification;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as AnyRow) : {};
}

/** When this packet is next due, and in which order: pending first, then oldest check. */
export function packetVerificationDue(
  row: VerifyRow,
  nowMs: number,
): { due: boolean; rank: number; since: number } {
  const status = String(row.verification_status ?? "pending");
  const v = verificationOf(row);
  if (status === "passed") {
    const at = ms(row.verified_at);
    return { due: at === null || nowMs - at >= PACKET_PASS_RECHECK_MS, rank: 1, since: at ?? 0 };
  }
  if (status === "failed") {
    const at = ms(v.checked_at) ?? ms(v.last_attempt_at);
    return { due: at === null || nowMs - at >= PACKET_FAILED_RECHECK_MS, rank: 1, since: at ?? 0 };
  }
  // pending (and anything unexpected): always due, oldest attempt first
  return { due: true, rank: 0, since: ms(v.last_attempt_at) ?? ms(row.updated_at) ?? 0 };
}

/**
 * Verify authoring packets in the background (see vsac-packet-verification.ts
 * for the rules). Needs a SERVICE-ROLE client: it writes the verification_*
 * columns directly, which anon cannot (the browser copy of the cycle never
 * calls this; the edge function opts in with `verifyPackets`).
 *
 * Bounded (PACKET_VERIFY_LIMIT packets, a request budget per packet, a deadline
 * for the pass), respects the kill switch (re-checked before every packet; the
 * caller already holds the lease), and logs only when a packet's
 * verification_status CHANGES. Verification outcomes live in the packet's
 * `verification` jsonb only; nothing is written to audit_events.
 *
 * Each write is conditional on the row's `updated_at` being what was read, so a
 * packet edited while its codes were being looked up is NOT stamped with a stale
 * pass (the edit also resets it to pending via the DB trigger).
 */
export async function runPacketVerificationPass(
  client: MinimalUmlsClient,
  opts: PacketVerificationOptions = {},
): Promise<PacketVerificationResult> {
  const result: PacketVerificationResult = {
    candidates: 0,
    due: 0,
    attempted: 0,
    passed: 0,
    failed: 0,
    inconclusive: 0,
    errors: 0,
  };
  const now = opts.now ?? (() => Date.now());
  const startedAt = now();
  const deadlineAt = startedAt + (opts.deadlineMs ?? PACKET_VERIFY_DEADLINE_MS);

  const { data, error } = await client
    .from("vsac_authoring_packets")
    .select(
      "id, slug, status, title, patient_impact, consumer_ref, purpose, code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes, clinical_questions, vsac_oid, verification_status, verification, verified_at, updated_at",
    )
    .in("status", VERIFIABLE_STATUSES)
    .limit(PACKET_SCAN_LIMIT);
  if (error || !Array.isArray(data)) {
    // 42703/PGRST204: the Phase 1b migration is not applied yet. Quietly do nothing.
    const missingColumns = error?.code === "42703" || error?.code === "PGRST204";
    return { ...result, skipped: missingColumns ? "migration-not-applied" : "packet-query-failed" };
  }
  const rows = data as VerifyRow[];
  result.candidates = rows.length;

  const nowMs = now();
  const due = rows
    .map((r) => ({ r, d: packetVerificationDue(r, nowMs) }))
    .filter((x) => x.d.due)
    .sort((a, b) => a.d.rank - b.d.rank || a.d.since - b.d.since);
  result.due = due.length;
  if (due.length === 0) return result;

  // Published value-set names, once per pass (name-collision check).
  const { data: vsData, error: vsErr } = await client
    .from("custom_value_sets")
    .select("name, oid")
    .eq("status", "published")
    .limit(PUBLISHED_NAMES_LIMIT);
  if (vsErr || !Array.isArray(vsData)) return { ...result, skipped: "value-set-lookup-failed" };
  if (vsData.length >= PUBLISHED_NAMES_LIMIT)
    return { ...result, skipped: "value-set-lookup-truncated" };
  const publishedValueSets: PublishedValueSetName[] = (vsData as AnyRow[]).map((v) => ({
    name: String(v.name ?? ""),
    oid: v.oid ? String(v.oid) : null,
  }));

  // Authoring-packet OIDs, only when a packet in this batch revises something: a revision may
  // target a value set that exists only as a packet (revision_target check).
  let packetOids: string[] | undefined;
  const batch = due.slice(0, opts.limit ?? PACKET_VERIFY_LIMIT);
  if (batch.some((x) => revisesOf((x.r as AnyRow).consumer_ref))) {
    const { data: oidRows, error: oidErr } = await client
      .from("vsac_authoring_packets")
      .select("vsac_oid, status")
      .not("vsac_oid", "is", null);
    if (oidErr || !Array.isArray(oidRows)) return { ...result, skipped: "value-set-lookup-failed" };
    packetOids = (oidRows as AnyRow[])
      .filter((r) => r.vsac_oid && !["rejected", "withdrawn"].includes(String(r.status)))
      .map((r) => String(r.vsac_oid));
  }

  // Published code lists, only when a requirement brief in this batch carries codes (exact-overlap check).
  let publishedCodeSets: PublishedCodeSet[] | undefined;
  if (
    batch.some(
      (x) =>
        readRequirement((x.r as AnyRow).consumer_ref) &&
        Array.isArray((x.r as AnyRow).codes) &&
        (x.r as AnyRow).codes.length > 0,
    )
  ) {
    const { data: codeRows, error: codeErr } = await client
      .from("custom_value_sets")
      .select("name, oid, codes")
      .eq("status", "published")
      .limit(PUBLISHED_NAMES_LIMIT);
    if (!codeErr && Array.isArray(codeRows))
      publishedCodeSets = (codeRows as AnyRow[]).map((v) => ({
        name: String(v.name ?? ""),
        oid: v.oid ? String(v.oid) : null,
        codes: (Array.isArray(v.codes) ? v.codes : [])
          .map((c: unknown) => String((c as AnyRow)?.code ?? "").trim())
          .filter(Boolean),
      }));
  }

  const snomed = createSnomedResolver({
    fhirBase: opts.snomedFhirBase,
    umlsApiKey: opts.umlsApiKey,
  });
  const umls = opts.umlsApiKey ? createUmlsResolver({ apiKey: opts.umlsApiKey }) : undefined;
  const lookupDependencies = async (ids: string[]) => {
    const { data: dep, error: depErr } = await client
      .from("value_set_dependencies")
      .select("id")
      .in("id", ids);
    if (depErr || !Array.isArray(dep))
      return { ok: false as const, error: depErr?.message ?? "query failed" };
    return { ok: true as const, found: (dep as AnyRow[]).map((d) => String(d.id)) };
  };

  for (const { r: row } of batch) {
    if (now() >= deadlineAt - 15_000) break; // not enough time left for another packet
    // The kill switch can be thrown mid-pass.
    if (!(await isAutomationEnabled(client))) return { ...result, skipped: "automation-off" };

    result.attempted += 1;
    const previous = String(row.verification_status ?? "pending");
    // read before the write: what this packet's last verification said was wrong with it
    const priorFailures: unknown = verificationOf(row).failures;
    let patch: AnyRow;
    let next: string;
    try {
      const env = makeHttpEnv({
        fetchImpl: opts.fetchImpl,
        sleep: opts.sleep,
        now,
        timeoutMs: opts.timeoutMs,
        maxRequests: opts.maxRequestsPerPacket ?? PACKET_VERIFY_MAX_REQUESTS,
        rateGapMs: opts.rateGapMs,
        deadlineAt,
      });
      const outcome = await verifyPacket(row as PacketForVerification, {
        env,
        snomed,
        umls,
        lookupDependencies,
        publishedValueSets,
        packetOids,
        publishedCodeSets,
        nowIso: () => new Date(now()).toISOString(),
      });
      if (outcome.kind === "passed") {
        patch = {
          verification_status: "passed",
          verified_at: new Date(now()).toISOString(),
          verification: outcome.verification,
        };
        next = "passed";
        result.passed += 1;
      } else if (outcome.kind === "failed") {
        patch = {
          verification_status: "failed",
          verified_at: null,
          verification: outcome.verification,
        };
        next = "failed";
        result.failed += 1;
      } else {
        patch = inconclusivePatch(row, outcome.error, outcome.checks, now());
        next = String(patch.verification_status ?? previous);
        result.inconclusive += 1;
      }
    } catch (e) {
      // An unexpected error is inconclusive too: never a pass, never a fail.
      result.inconclusive += 1;
      result.errors += 1;
      // The UMLS key rides in request URLs, so nothing derived from an exception leaves here unscrubbed.
      const why = redactSecrets(e instanceof Error ? e.message : String(e), [opts.umlsApiKey]);
      console.warn("[auto-term] packet verification threw", row.slug, why);
      patch = inconclusivePatch(row, `unexpected error: ${why}`.slice(0, 300), [], now());
      next = String(patch.verification_status ?? previous);
    }

    const { data: written, error: upErr } = await client
      .from("vsac_authoring_packets")
      .update(patch)
      .eq("id", row.id)
      .eq("updated_at", row.updated_at)
      .select("id");
    if (upErr) {
      result.errors += 1;
      console.warn(
        "[auto-term] packet verification write failed",
        row.slug,
        upErr.message ?? upErr,
      );
      if (upErr.code === "42703" || upErr.code === "PGRST204" || upErr.code === "42501") {
        return {
          ...result,
          skipped: upErr.code === "42501" ? "no-write-access" : "migration-not-applied",
        };
      }
      continue;
    }
    if (!Array.isArray(written) || written.length === 0) continue; // edited meanwhile: next cycle

    // A packet the promotion pass re-stamped (its content edit reset the pass to pending) that fails for
    // exactly the same reasons as before is not a change anyone needs to read about again.
    const sameFailure =
      previous === "pending" &&
      next === "failed" &&
      Array.isArray(priorFailures) &&
      priorFailures.length > 0 &&
      JSON.stringify(priorFailures) ===
        JSON.stringify(((patch.verification ?? {}) as Partial<Verification>).failures ?? []);
    if (next !== previous && !sameFailure) {
      const v = (patch.verification ?? {}) as Partial<Verification>;
      const why =
        next === "failed"
          ? ` ${(v.failures ?? []).length} problem(s): ${String((v.failures ?? [])[0] ?? "").slice(0, 200)}`
          : "";
      await logActivity(client, {
        action: next === "passed" ? "packet_verified" : "packet_verification_changed",
        message: `${new Date(now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} — VSAC authoring packet "${str(row.title)}": verification ${previous} -> ${next}.${why}`,
        theme: str(row.title) || null,
        codes_count: Array.isArray(row.codes) ? row.codes.length : null,
      });
    }
  }
  return result;
}

/**
 * What to write when verification could not conclude. A packet that is
 * PASSED (and unchanged) keeps its pass for PACKET_PASS_GRACE_MS, then drops to
 * pending; a FAILED packet stays failed (the evidence has not changed); anything
 * else is pending. `last_error` and `last_attempt_at` are always recorded.
 */
function inconclusivePatch(
  row: VerifyRow,
  error: string,
  checks: unknown[],
  nowMsValue: number,
): AnyRow {
  const status = String(row.verification_status ?? "pending");
  const attempt = new Date(nowMsValue).toISOString();
  const prior = verificationOf(row);
  const verifiedAt = ms(row.verified_at);
  const keepPass =
    status === "passed" && verifiedAt !== null && nowMsValue - verifiedAt < PACKET_PASS_GRACE_MS;
  if (keepPass || status === "failed") {
    return { verification: { ...prior, last_error: error, last_attempt_at: attempt } };
  }
  return {
    verification_status: "pending",
    verified_at: null,
    verification: {
      versions: {},
      sources: {},
      checks,
      failures: [],
      warnings: [],
      last_error: error,
      last_attempt_at: attempt,
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Phase 1c: promote auto drafts into verifiable packets              */
/* ------------------------------------------------------------------ */

/**
 * An auto draft starts life as the chart's seed codes in `unverified_codes`, no code system version, no
 * consumer, an intensional rule only described in prose. The verification pass can therefore never pass it,
 * so nothing the engine drafts could ever reach "To author". This pass does what a terminologist does with
 * such a draft, deterministically (no LLM):
 *   - resolves each seed against the authority (RxNorm via RxNav, SNOMED CT via the FHIR terminology
 *     server; any other code system is left to a person),
 *   - refuses seeds that have nothing to do with the need (a draft titled "Latex" seeded with antibiotics),
 *   - moves the relevant, ACTIVE seeds into `codes` (or, for "descendants and self of ONE SNOMED root",
 *     records the rule and its expansion size), sets the code system version, matches the consumer,
 *   - and, once background verification has passed the edited packet, moves it to Ready to author.
 * Every write goes through packet_update_fields / packet_transition as actor 'auto-terminologist'.
 * Never writes `status` directly. Anything it cannot conclude is left alone (inconclusive: retried next
 * cycle) or BLOCKED for a person, with the reason on the packet (consumer_ref.promotion).
 */

/** Packets examined (network work) per cycle. */
export const PACKET_PROMOTE_LIMIT = 15;
const PACKET_PROMOTE_DEADLINE_MS = 60_000;
const PACKET_PROMOTE_MAX_REQUESTS = 600; // per packet (<= MAX_SEEDS x 2 lookups + extras)
const PACKET_PROMOTE_RECHECK_MS = 24 * 60 * 60_000;
const PACKET_PROMOTE_MAX_SEEDS = 100;
/**
 * Backpressure on the publish backlog. A set moved to To author is typed into VSAC by a person or the
 * browser agent and then has to be PUBLISHED by the steward; the pipeline must not outrun that. When at
 * least PACKET_BACKLOG_CAP packets are waiting on the steward (ready to author, being authored in VSAC or
 * submitted for the steward) nothing advances this cycle, and at most PACKET_ADVANCE_PER_CYCLE advance in
 * one cycle however many have passed verification (on 2026-12-05 the engine advanced 39 in one night).
 * The count is taken once per cycle, so the backlog can overshoot the cap by up to
 * PACKET_ADVANCE_PER_CYCLE - 1 before the pause engages.
 */
export const PACKET_BACKLOG_CAP = 10;
export const PACKET_ADVANCE_PER_CYCLE = 5;
/** The statuses that mean "waiting for the steward to publish" (backlog, in the order of the lifecycle). */
export const PACKET_BACKLOG_STATUSES = [
  "ready_to_author",
  "authoring_in_vsac",
  "submitted_for_steward",
];
const BACKLOG_PAUSED_ACTION = "packet_backlog_paused";
const BACKLOG_RESUMED_ACTION = "packet_backlog_resumed";
// Hierarchy lookups the advance step may make (re-checking a packet against what is authored by now).
const PACKET_ADVANCE_MAX_REQUESTS = 400;
const PROMOTE_DEPENDENCY_SCAN_LIMIT = 1_000;
const PROMOTE_REASON_MAX = 500;

export type PacketPromotionOptions = {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Packets examined per cycle (default PACKET_PROMOTE_LIMIT). */
  limit?: number;
  /** FHIR terminology server for SNOMED CT (default https://tx.fhir.org/r4). */
  snomedFhirBase?: string | null;
  /**
   * UMLS key: the SNOMED fallback for lookups (it cannot expand a SNOMED hierarchy) and the checks of
   * ICD-10-CM, LOINC, MedDRA, HCPCS and CPT. Never logged, never written.
   */
  umlsApiKey?: string | null;
  rxnavBase?: string;
  timeoutMs?: number;
  maxRequestsPerPacket?: number;
  rateGapMs?: number;
  deadlineMs?: number;
  /** Injected for tests: replaces the FHIR-backed hierarchy client. */
  conceptClient?: ConceptFhirClient;
};

export type PacketPromotionResult = {
  /** Auto drafts that could be worked on (not revisions). */
  candidates: number;
  /** Packets examined against the terminology sources this cycle. */
  attempted: number;
  /** Packets whose codes/rule, version and consumer were written. */
  promoted: number;
  /** Packets moved Draft -> Ready to author after passing verification. */
  advanced: number;
  /** Verified packets held back because nothing in spehr is waiting for them. */
  heldNoUse: number;
  /**
   * True when verified packets were ready to advance but the steward's publish backlog is at
   * PACKET_BACKLOG_CAP: nothing advanced this cycle.
   */
  backlogPaused: boolean;
  /** Packets waiting on the steward when the backlog was counted this cycle (0 when it was not counted). */
  awaitingSteward: number;
  /** Packets newly blocked (or blocked for a new reason): they wait for a person. */
  blocked: number;
  /** Packets a lookup could not conclude (transient): nothing written, retried next cycle. */
  inconclusive: number;
  errors: number;
  skipped?: string;
};

const EMPTY_PROMOTION_RESULT: PacketPromotionResult = {
  candidates: 0,
  attempted: 0,
  promoted: 0,
  advanced: 0,
  heldNoUse: 0,
  backlogPaused: false,
  awaitingSteward: 0,
  blocked: 0,
  inconclusive: 0,
  errors: 0,
};

/** `consumer_ref.promotion` of a packet row, or null. */
export function promotionOf(consumerRef: unknown): AnyRow | null {
  const p =
    consumerRef && typeof consumerRef === "object" && !Array.isArray(consumerRef)
      ? (consumerRef as AnyRow).promotion
      : null;
  return p && typeof p === "object" && !Array.isArray(p) ? (p as AnyRow) : null;
}

/** True when the promotion pass left this packet waiting for a person. */
export function isPromotionBlocked(consumerRef: unknown): boolean {
  return promotionOf(consumerRef)?.status === "blocked";
}

/** JSON with sorted object keys: equal for equal content however Postgres orders jsonb keys. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as AnyRow;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * Fingerprint of everything verification (and a person authoring) reads, EXCLUDING consumer_ref.promotion.
 * Recorded when the pass promotes a packet and compared before it advances it: if anyone edited the packet
 * after the promotion, it is no longer what the pass checked, so it is left for that person.
 */
export function promotionContentHash(row: AnyRow): string {
  const ref =
    row.consumer_ref && typeof row.consumer_ref === "object" && !Array.isArray(row.consumer_ref)
      ? { ...(row.consumer_ref as AnyRow) }
      : {};
  delete ref.promotion;
  const text = canonicalJson({
    title: str(row.title),
    purpose: row.purpose ?? {},
    code_system: str(row.code_system),
    code_system_version: str(row.code_system_version),
    definition_type: str(row.definition_type),
    grouping_oids: Array.isArray(row.grouping_oids) ? row.grouping_oids : [],
    codes: Array.isArray(row.codes) ? row.codes : [],
    excluded_codes: Array.isArray(row.excluded_codes) ? row.excluded_codes : [],
    unverified_codes: Array.isArray(row.unverified_codes) ? row.unverified_codes : [],
    consumer_ref: ref,
  });
  // two independent 32-bit FNV runs (the second over the reversed text): 64 bits, plenty for "was it edited"
  return `${stateHash(text)}${stateHash([...text].reverse().join(""))}`;
}

export type RootParse = { ok: true; code: string } | { ok: false; reason: string };

/**
 * Parse the ONE root concept of a "descendant-or-self of one root" packet from its purpose text.
 * Deliberately strict; anything that is not the simple form is not parsed:
 *  - inclusion_criteria must name exactly one concept, as "concept <SCTID>" (or "SCTID <id>"), and say
 *    "descendant" (the engine writes: "Includes SNOMED CT concept 38341003 (Hypertension) and all of its
 *    hierarchical descendant concepts.");
 *  - no OTHER SNOMED-shaped number may appear in the inclusion or exclusion criteria;
 *  - the inclusion criteria must not carry an exception ("except", "excluding", "other than", ...).
 */
export function parseDescendantRoot(purpose: unknown, sab: UmlsSab | null = null): RootParse {
  // For a UMLS source (ICD-10-CM, MedDRA) the root is "concept|code <code of that source>"; the rest of
  // the rules are the same. `sab` null is the SNOMED CT form, unchanged.
  const spec = sab ? UMLS_SYSTEMS[sab] : null;
  if (spec && (!spec.rootNamed || !spec.rootOther))
    return {
      ok: false,
      reason: `${spec.label} has no hierarchy rule that is checked automatically.`,
    };
  const noun = spec ? `${spec.label} code` : "SNOMED CT id";
  const p = purpose && typeof purpose === "object" ? (purpose as AnyRow) : {};
  const inclusion = str(p.inclusion_criteria);
  if (!inclusion)
    return { ok: false, reason: "The inclusion criteria are empty, so no root concept is named." };
  const named = new Set<string>();
  const namedRe = spec?.rootNamed ?? /\b(?:concept|sctid)\s*:?\s*(?:id\s*)?(\d{5,18})\b/gi;
  for (const m of inclusion.matchAll(namedRe)) named.add(m[1]);
  if (named.size === 0)
    return {
      ok: false,
      reason: `The inclusion criteria do not name a root concept ("concept <${noun}>").`,
    };
  if (named.size > 1)
    return {
      ok: false,
      reason: `The inclusion criteria name more than one concept (${[...named].join(", ")}), so the rule is not a single root.`,
    };
  const code = [...named][0];
  if (spec ? !spec.codeRe.test(code) : !SCTID_RE.test(code))
    return {
      ok: false,
      reason: `"${code}" is not a valid ${spec ? spec.label : "SNOMED CT"} ${spec ? "code" : "identifier"}.`,
    };
  const others = new Set<string>();
  const otherRe = spec?.rootOther ?? /(?<![\d.])\d{5,18}(?!\d|\.\d)/g;
  for (const text of [inclusion, str(p.exclusion_criteria)])
    for (const m of text.matchAll(otherRe)) if (m[0] !== code) others.add(m[0]);
  if (others.size > 0)
    return {
      ok: false,
      reason: `The criteria mention other numbers (${[...others].slice(0, 3).join(", ")}) besides the root ${code}, so the rule is ambiguous.`,
    };
  if (!/descendant/i.test(inclusion))
    return {
      ok: false,
      reason: `The inclusion criteria name concept ${code} but do not say "descendant", so it is not a descendant-or-self rule.`,
    };
  if (
    /\b(?:exclud\w*|except\w*|other than|not including|apart from|but not|without)\b/i.test(
      inclusion,
    )
  )
    return {
      ok: false,
      reason: `The inclusion criteria for ${code} carry an exception that a descendant-or-self rule cannot express.`,
    };
  return { ok: true, code };
}

/** Lowercase, drop parentheticals such as "(optum)", collapse punctuation to single spaces. */
export function normalizeDependencyName(name: unknown): string {
  return String(name ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenSetKey(name: string): string {
  return [...new Set(coverageTokens(name))].sort().join(" ");
}

/**
 * Unbound consumer dependencies (value_set_id IS NULL) that wait for this packet's value set: exact
 * equality of the normalised names first; only when there is none, equality of the coverage token sets.
 */
export function matchDependencies(
  title: string,
  deps: Array<{ id: string; value_set_name: string }>,
): Array<{ id: string; value_set_name: string }> {
  const t = normalizeDependencyName(title);
  if (!t) return [];
  const exact = deps.filter((d) => normalizeDependencyName(d.value_set_name) === t);
  if (exact.length > 0) return exact;
  const key = tokenSetKey(title);
  if (!key) return [];
  return deps.filter((d) => tokenSetKey(String(d.value_set_name ?? "")) === key);
}

type Seed = { code: string; display: string; note: string };

function readSeeds(raw: unknown): { seeds: Seed[]; withoutCode: AnyRow[] } {
  const seeds: Seed[] = [];
  const withoutCode: AnyRow[] = [];
  const seen = new Set<string>();
  for (const e of Array.isArray(raw) ? raw : []) {
    if (!e || typeof e !== "object") continue;
    const code = str((e as AnyRow).code);
    if (!code) {
      withoutCode.push(e as AnyRow);
      continue;
    }
    if (seen.has(code)) continue;
    seen.add(code);
    seeds.push({
      code,
      display: str((e as AnyRow).display) || code,
      note: str((e as AnyRow).note),
    });
  }
  return { seeds, withoutCode };
}

function namesOf(items: Array<{ display: string; code: string }>, max = 5): string {
  const head = items.slice(0, max).map((i) => `${i.display} (${i.code})`);
  return items.length > max
    ? `${head.join(", ")}, and ${items.length - max} more`
    : head.join(", ");
}

function sharesToken(titleTokens: Set<string>, display: string): boolean {
  return coverageTokens(display).some((t) => titleTokens.has(t));
}

type PromotionDecision =
  | { kind: "inconclusive"; error: string }
  | { kind: "blocked"; reason: string }
  | { kind: "promoted"; patch: AnyRow; summary: string };

type DependencyRows =
  { ok: true; rows: Array<{ id: string; value_set_name: string }> } | { ok: false; error: string };

type PromotionContext = {
  env: HttpEnv;
  snomed: SnomedResolver;
  /** UMLS sources (ICD-10-CM, LOINC, MedDRA, HCPCS, CPT); absent when no UMLS key is configured. */
  umls?: UmlsResolver;
  rxnavBase?: string;
  loadDependencies: () => Promise<DependencyRows>;
  nowIso: string;
  /** Concept-level guardrails (eligibility and coverage) for SNOMED needs. */
  concept: ConceptContext;
};

const blockedBy = (reason: string): PromotionDecision => ({
  kind: "blocked",
  reason: vsacSafeText(reason).slice(0, PROMOTE_REASON_MAX),
});

/** Concept-level guardrails for a pass: the hierarchy client and the coverage entries (loaded once). */
type ConceptContext = {
  client: ConceptFhirClient;
  /** Coverage entries (published sets and packets in or past To author); null when the lookup failed. */
  entries: () => Promise<ConceptEntry[] | null>;
};

/**
 * Eligibility and concept-level coverage for ONE SNOMED CT need, before anything is written. Returns the
 * decision to stop with (blocked for a person, or inconclusive: retry next cycle) or null to carry on, plus
 * the overlaps found (existing sets this need is broader than; a person should see them).
 *
 *  - Condition needs only (purposeKindOf = condition): the concept's FSN tag must be (disorder), (finding)
 *    or (disease); a rule must expand to MIN_RULE_EXPANSION or more concepts; an extensional set needs
 *    MIN_EXTENSIONAL_CODES confirmed codes. Allergen classes and other needs are not judged on these.
 *  - Every SNOMED need that is a rule (and every extensional condition set): is its concept (or are all its
 *    codes) already inside an existing set? See concept-coverage.ts.
 */
async function snomedNeedGuard(
  ctx: { env: HttpEnv; concept: ConceptContext },
  input: {
    row: AnyRow;
    isCondition: boolean;
    /** The "descendants and self of one root" rule; `total` null when its size is not recorded. */
    rule: { code: string; total: number | null } | null;
    /** Extensional: the confirmed codes. */
    codes: Array<{ code: string; display: string }>;
  },
): Promise<{ stop: PromotionDecision | null; overlaps: ConceptOverlap[] }> {
  const { row, rule } = input;
  const stop = (decision: PromotionDecision) => ({ stop: decision, overlaps: [] });
  if (input.isCondition) {
    if (!rule) {
      const size = evaluateExtensionalSize(input.codes.length);
      if (!size.ok) return stop(blockedBy(size.reason));
    }
    const toTag = rule ? [{ code: rule.code, display: "" }] : input.codes;
    for (const c of toTag) {
      const t = await ctx.concept.client.semanticTag(c.code, ctx.env);
      if (!t.ok) return stop({ kind: "inconclusive", error: t.error });
      const ok = evaluateConditionTag(t.value.tag);
      if (!ok.ok)
        return stop(
          blockedBy(
            rule ? ok.reason : `${ok.reason} (${c.code}${c.display ? ` ${c.display}` : ""})`,
          ),
        );
    }
    if (rule && rule.total !== null) {
      const size = evaluateRuleExpansion(rule.total);
      if (!size.ok) return stop(blockedBy(size.reason));
    }
  }
  const toCheck = rule ? [rule.code] : input.isCondition ? input.codes.map((c) => c.code) : [];
  if (toCheck.length === 0) return { stop: null, overlaps: [] };
  const entries = await ctx.concept.entries();
  if (!entries)
    return stop({ kind: "inconclusive", error: "coverage lookup failed (concept check)" });
  const verdict = await checkCodesCovered(toCheck, {
    client: ctx.concept.client,
    env: ctx.env,
    entries,
    ownRequestId: str(row.request_id) || null,
    ownPacketId: str(row.id) || null,
    needName: str(row.title),
  });
  if (verdict.kind === "inconclusive") return stop({ kind: "inconclusive", error: verdict.error });
  if (verdict.kind === "covered") return stop(blockedBy(verdict.reason));
  return { stop: null, overlaps: verdict.overlaps };
}

/**
 * Decide what to do with ONE auto draft. Pure of Supabase except for the injected dependency loader; all
 * terminology facts come from the verification module's lookups. Never throws for network trouble.
 */
async function decidePacketPromotion(
  row: AnyRow,
  ctx: PromotionContext,
): Promise<PromotionDecision> {
  const title = str(row.title);
  const system = str(row.code_system);
  if (!system)
    return blockedBy(
      "No code system is recorded, so there is no authority to check the seed codes against.",
    );
  const kind = classifyCodeSystem(system);
  // ICD-10-CM, LOINC, MedDRA, HCPCS and CPT are checked through UMLS, when a UMLS key is configured.
  const sab: UmlsSab | null = kind === "other" && ctx.umls ? umlsSabForCodeSystem(system) : null;
  if (kind === "other" && !sab)
    return blockedBy(
      umlsSabForCodeSystem(system)
        ? `No authoritative automatic check for ${system} yet (no UMLS API key is configured): a person must complete this packet.`
        : `No authoritative automatic check for ${system} yet: a person must complete this packet.`,
    );
  const defType = str(row.definition_type) || "extensional";
  if (defType === "grouping")
    return blockedBy(
      "Grouping value sets are assembled by a person: there is no automatic check for member value sets.",
    );
  if (defType === "intensional" && sab && !UMLS_SYSTEMS[sab].hierarchy)
    return blockedBy(
      `Only extensional ${UMLS_SYSTEMS[sab].label} sets can be promoted automatically (a ${UMLS_SYSTEMS[sab].label} hierarchy rule is neither checked nor authored automatically); this ${system} rule needs a person.`,
    );
  if (defType === "intensional" && kind !== "snomed" && !sab)
    return blockedBy(
      `Only descendant-or-self rules over SNOMED CT can be checked automatically; this ${system} rule needs a person.`,
    );

  const { seeds, withoutCode } = readSeeds(row.unverified_codes);
  if (seeds.length > PACKET_PROMOTE_MAX_SEEDS)
    return blockedBy(
      `Too many seed codes to check automatically (${seeds.length}; limit ${PACKET_PROMOTE_MAX_SEEDS}).`,
    );
  if (defType !== "intensional" && seeds.length === 0)
    return blockedBy("There are no seed codes to check; a person must add the codes.");

  // The SNOMED source (and its release) is needed by both SNOMED shapes; RxNorm needs the release; a
  // UMLS source is calibrated (one canary lookup) before any of its answers is trusted.
  let versionLabel = "";
  let source: Awaited<ReturnType<SnomedResolver["resolve"]>> | null = null;
  let umlsSource: UmlsCodeSource | null = null;
  if (sab && ctx.umls) {
    const resolved = await ctx.umls.resolve(sab, ctx.env);
    if (!resolved.ok) {
      return resolved.kind === "unavailable"
        ? blockedBy(`${resolved.error}: a person must complete this packet.`)
        : { kind: "inconclusive", error: resolved.error };
    }
    umlsSource = resolved.source;
    versionLabel = resolved.source.version;
  } else if (kind === "snomed") {
    source = await ctx.snomed.resolve(ctx.env);
    if (!source.ok) return { kind: "inconclusive", error: source.error };
    const parsed = parseSnomedVersionUri(source.source.version);
    if (!parsed)
      return {
        kind: "inconclusive",
        error: `the SNOMED CT terminology source did not report a release (${source.source.version})`,
      };
    const label = snomedVersionLabel(source.source.version);
    if (!label)
      return blockedBy(
        `The SNOMED CT terminology source is edition ${parsed.module}, not the International edition (${SNOMED_INTERNATIONAL_MODULE}); a person must choose the edition.`,
      );
    versionLabel = label;
  } else {
    const rel = await lookupRxNormRelease(ctx.env, ctx.rxnavBase);
    if (rel.kind === "inconclusive") return { kind: "inconclusive", error: rel.error };
    versionLabel = rel.label;
  }

  const titleTokens = new Set(coverageTokens(title));
  const cref: AnyRow =
    row.consumer_ref && typeof row.consumer_ref === "object" && !Array.isArray(row.consumer_ref)
      ? { ...(row.consumer_ref as AnyRow) }
      : {};
  const existingCodes: AnyRow[] = Array.isArray(row.codes) ? row.codes : [];
  const versionKey = kind === "rxnorm" ? "rxnorm" : sab ? "umls" : "snomed";
  const sourceName = kind === "rxnorm" ? "RxNorm" : sab ? UMLS_SYSTEMS[sab].label : "SNOMED CT";
  const stamp = ctx.nowIso;
  const day = stamp.slice(0, 10);

  let codes = existingCodes;
  let unverified: AnyRow[];
  let rule: AnyRow | null = null;
  let summary: string;
  let overlaps: ConceptOverlap[] = [];

  if (defType === "intensional" && sab && umlsSource) {
    /* ---- "descendants and self of ONE ICD-10-CM / MedDRA root", via UMLS /descendants ------- */
    const parsed = parseDescendantRoot(row.purpose, sab);
    if (!parsed.ok) return blockedBy(parsed.reason);
    const root = await umlsSource.verify(parsed.code, ctx.env);
    if (root.outcome === "inconclusive") return { kind: "inconclusive", error: root.error };
    if (root.outcome === "unavailable")
      return blockedBy(`${root.reason}: a person must complete this packet.`);
    if (root.outcome === "invalid")
      return blockedBy(
        `The root concept ${parsed.code} is not active in ${sourceName}: ${root.reason}.`,
      );
    const isSeed = seeds.some((s) => s.code === parsed.code);
    if (!isSeed && !sharesToken(titleTokens, root.display ?? ""))
      return blockedBy(
        `The root concept ${parsed.code} (${root.display ?? "no name"}) is unrelated to the need "${title}"; a person must review the request.`,
      );
    const desc = await umlsSource.descendants(parsed.code, ctx.env);
    if (desc.outcome === "inconclusive") return { kind: "inconclusive", error: desc.error };
    if (desc.outcome === "unavailable")
      return blockedBy(`${desc.reason}: a person must complete this packet.`);
    if (desc.outcome === "over-cap")
      return blockedBy(
        `The rule (descendants and self of ${parsed.code} ${root.display ?? ""}) expands to more than ${INTENSIONAL_EXPANSION_MAX} ${sourceName} concepts (${desc.atLeast} counted before stopping); only ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX} can be checked automatically, so a person must review it.`,
      );
    if (desc.outcome === "truncated")
      return blockedBy(
        `The rule (descendants and self of ${parsed.code} ${root.display ?? ""}) could not be counted completely: UMLS was still returning descendants after ${desc.pages} pages (${desc.counted} counted), so its size is unknown; a person must review it.`,
      );
    const total = desc.count + 1; // the root itself
    rule = {
      type: "descendant-or-self",
      code: parsed.code,
      display: root.display ?? "",
      expansion_total: total,
    };
    unverified = [
      ...(Array.isArray(row.unverified_codes) ? row.unverified_codes : []).filter(
        (e: AnyRow) => !(e && typeof e === "object" && str(e.code) === parsed.code),
      ),
    ];
    summary = `Rule recorded: descendants and self of ${parsed.code} ${root.display ?? ""} (${total} concept(s), ${versionLabel}).`;
  } else if (defType === "intensional") {
    /* ---- "descendants and self of ONE SNOMED CT root" -------------------------------------- */
    if (!source || !source.ok) return { kind: "inconclusive", error: "no SNOMED CT source" };
    const parsed = parseDescendantRoot(row.purpose);
    if (!parsed.ok) return blockedBy(parsed.reason);
    const root = await source.source.verify(parsed.code, ctx.env);
    if (root.outcome === "inconclusive") return { kind: "inconclusive", error: root.error };
    if (root.outcome === "invalid")
      return blockedBy(
        `The root concept ${parsed.code} is not active in SNOMED CT: ${root.reason}.`,
      );
    // Relevance: the root's own name shares a word with the need, or it IS the chart's seed code.
    const isSeed = seeds.some((s) => s.code === parsed.code);
    if (!isSeed && !sharesToken(titleTokens, root.display ?? ""))
      return blockedBy(
        `The root concept ${parsed.code} (${root.display ?? "no name"}) is unrelated to the need "${title}"; a person must review the request.`,
      );
    const ex = await expandSnomedDescendantsTotal(source.source, parsed.code, ctx.env);
    if (ex.outcome === "inconclusive") return { kind: "inconclusive", error: ex.error };
    if (ex.total < INTENSIONAL_EXPANSION_MIN || ex.total > INTENSIONAL_EXPANSION_MAX)
      return blockedBy(
        `The rule (descendants and self of ${parsed.code} ${root.display ?? ""}) expands to ${ex.total} concept(s); only ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX} can be checked automatically, so a person must review it.`,
      );
    // Guardrails: the concept's type, the rule's size and whether the concept is already inside a set.
    const guard = await snomedNeedGuard(ctx, {
      row,
      isCondition: purposeKindOf(row.purpose) === "condition",
      rule: { code: parsed.code, total: ex.total },
      codes: [],
    });
    if (guard.stop) return guard.stop;
    overlaps = guard.overlaps;
    // What VSAC should show (US Edition) next to what was verified (International): best effort, never blocks.
    const expected = await expandSnomedRuleReference(
      source.source,
      parsed.code,
      versionLabel,
      ctx.env,
    );
    rule = {
      type: "descendant-or-self",
      code: parsed.code,
      display: root.display ?? "",
      expansion_total: ex.total,
      ...(expected ? { expected } : {}),
    };
    // The root seed is now represented by the rule; any other seed stays as a suggestion, untouched.
    unverified = [
      ...(Array.isArray(row.unverified_codes) ? row.unverified_codes : []).filter(
        (e: AnyRow) => !(e && typeof e === "object" && str(e.code) === parsed.code),
      ),
    ];
    summary = `Rule recorded: descendants and self of ${parsed.code} ${root.display ?? ""} (${ex.total} concept(s) in ${versionLabel}).`;
  } else {
    /* ---- extensional: resolve every seed --------------------------------------------------- */
    const verdicts: CodeVerdict[] = [];
    for (const s of seeds) {
      const v: UmlsVerdict =
        sab && umlsSource
          ? await umlsSource.verify(s.code, ctx.env)
          : kind === "rxnorm"
            ? await verifyRxNormCode(s.code, ctx.env, ctx.rxnavBase)
            : source && source.ok
              ? await source.source.verify(s.code, ctx.env)
              : ({
                  code: s.code,
                  outcome: "inconclusive",
                  error: "no SNOMED CT source",
                } as CodeVerdict);
      if (v.outcome === "inconclusive") return { kind: "inconclusive", error: v.error };
      // The key is not licensed for this source: a person's job, never a pass.
      if (v.outcome === "unavailable")
        return blockedBy(`${v.reason}: a person must complete this packet.`);
      verdicts.push(v);
    }
    const promote: Array<{ seed: Seed; display: string; tty?: string }> = [];
    const left: Array<{ seed: Seed; why: string }> = [];
    const unrelated: Array<{ display: string; code: string }> = [];
    const inactiveRelevant: Array<{ display: string; code: string; why: string }> = [];
    seeds.forEach((seed, i) => {
      const v = verdicts[i];
      if (v.outcome === "active") {
        const display = v.display || seed.display;
        if (sharesToken(titleTokens, display)) {
          promote.push({ seed, display, tty: v.tty });
        } else {
          unrelated.push({ display, code: seed.code });
          left.push({ seed, why: `"${display}" has no word in common with the need "${title}"` });
        }
      } else if (v.outcome === "invalid") {
        if (sharesToken(titleTokens, seed.display))
          inactiveRelevant.push({ display: seed.display, code: seed.code, why: v.reason });
        else unrelated.push({ display: seed.display, code: seed.code });
        left.push({ seed, why: v.reason });
      }
    });
    if (promote.length === 0) {
      if (inactiveRelevant.length > 0)
        return blockedBy(
          `The seed codes that match the need are not active in ${sourceName} (${inactiveRelevant
            .slice(0, 4)
            .map((i) => `${i.display} ${i.code}: ${i.why}`)
            .join("; ")}); a person must choose current codes.`,
        );
      return blockedBy(
        `Seed codes are unrelated to the need (${namesOf(unrelated)}); a person must review the request.`,
      );
    }
    const promotedCodes = new Set(promote.map((p) => p.seed.code));
    const have = new Set(existingCodes.map((c) => str(c?.code)));
    codes = [
      ...existingCodes,
      ...promote
        .filter((p) => !have.has(p.seed.code))
        .map((p) => ({
          code: p.seed.code,
          display: p.display,
          ...(kind === "rxnorm" && p.tty ? { tty: p.tty } : {}),
          validated: true,
          note: `Confirmed active in ${sab ? `${sourceName} (${versionLabel})` : `${versionLabel} on ${day}`} and matched to the need by name (Auto Terminologist).`,
        })),
    ];
    // Guardrails for a SNOMED CT condition set: enough codes, the right concept types, not already covered.
    if (kind === "snomed" && !sab) {
      const guard = await snomedNeedGuard(ctx, {
        row,
        isCondition: purposeKindOf(row.purpose) === "condition",
        rule: null,
        codes: codes.map((c) => ({ code: str(c?.code), display: str(c?.display) })),
      });
      if (guard.stop) return guard.stop;
      overlaps = guard.overlaps;
    }
    const whyById = new Map(left.map((l) => [l.seed.code, l.why]));
    unverified = [
      ...withoutCode,
      ...seeds
        .filter((s) => !promotedCodes.has(s.code))
        .map((s) => ({
          code: s.code,
          display: s.display,
          note: `Not promoted by the Auto Terminologist on ${day}: ${whyById.get(s.code) ?? "not checked"}. ${s.note}`
            .trim()
            .slice(0, 600),
        })),
    ];
    summary = `${promote.length} code(s) confirmed active in ${versionLabel} and moved to codes; ${left.length} seed(s) left in unverified_codes.`;
  }

  /* ---- consumer: unbound dependencies that wait for a value set of this name ------------------ */
  const deps = await ctx.loadDependencies();
  if (!deps.ok) return { kind: "inconclusive", error: `dependency lookup: ${deps.error}` };
  const matched = matchDependencies(title, deps.rows);
  const ids = [
    ...new Set([
      ...(Array.isArray(cref.dependency_ids) ? cref.dependency_ids.map(String) : []),
      ...matched.map((m) => m.id),
    ]),
  ].slice(0, MAX_DEPENDENCY_IDS);
  const names = [
    ...new Set([
      ...(Array.isArray(cref.dependency_names) ? cref.dependency_names.map(String) : []),
      ...matched.map((m) => m.value_set_name),
    ]),
  ];

  const nextRef: AnyRow = { ...cref, dependency_ids: ids, dependency_names: names };
  if (rule) nextRef.rule = rule;
  const patch: AnyRow = {
    codes,
    unverified_codes: unverified,
    code_system_version: str(row.code_system_version) || versionLabel,
    consumer_ref: nextRef,
    // Typed into VSAC as written: a title VSAC rejects is repaired, and the four purpose fields
    // are (re)written from the templates now that the rule / confirmed codes are known.
    ...vsacSafeTextPatch({ title: row.title }),
    purpose: composePurpose({
      kind: purposeKindOf(row.purpose),
      title: vsacSafeText(str(row.title)),
      codeSystem: system,
      rule: rule ? { code: str(rule.code), display: str(rule.display) } : null,
      codes: rule ? [] : codes.map((c) => ({ code: str(c?.code), display: str(c?.display) })),
      dataElementScope: str((row.purpose as AnyRow | null)?.data_element_scope),
    }),
  };
  const after = { ...row, ...patch };
  patch.consumer_ref = {
    ...nextRef,
    promotion: {
      status: "promoted",
      checked_at: stamp,
      versions: { [versionKey]: versionLabel },
      notes: vsacSafeText(
        `${summary}${matched.length > 0 ? ` ${matched.length} consumer dependenc${matched.length === 1 ? "y" : "ies"} matched by name.` : " No consumer dependency matched by name."}${overlaps.length > 0 ? ` ${overlaps.map((o) => o.candidate.note).join(" ")}` : ""}`,
      ),
      content_hash: promotionContentHash(after),
    },
  };
  return { kind: "promoted", patch, summary };
}

type PromotionRpcOutcome = { ok: true } | { ok: false; code: string; message: string };

export async function callPacketRpc(
  client: MinimalUmlsClient,
  fn: "packet_update_fields" | "packet_transition",
  args: Record<string, unknown>,
): Promise<PromotionRpcOutcome> {
  try {
    const res = await client.rpc!(fn, args);
    if (res?.error)
      return {
        ok: false,
        code: String(res.error.code ?? ""),
        message: String(res.error.message ?? res.error),
      };
    return { ok: true };
  } catch (e) {
    return { ok: false, code: "", message: e instanceof Error ? e.message : String(e) };
  }
}

/** PostgREST / Postgres codes for "this function or column is not there" or "not allowed". */
export function rpcSetupProblem(code: string): "migration-not-applied" | "no-write-access" | null {
  if (code === "42883" || code === "PGRST202" || code === "42703" || code === "PGRST204")
    return "migration-not-applied";
  if (code === "42501") return "no-write-access";
  return null;
}

function undecidedCount(questions: unknown): number {
  return (Array.isArray(questions) ? questions : []).filter(
    (q) => !q || typeof q !== "object" || !str((q as AnyRow).decision),
  ).length;
}

/**
 * Log a change of the publish-backlog pause ONCE: "paused: N sets are waiting for the steward to publish" when
 * the pause starts and "resumed" when it ends. The state lives in the activity log itself (the latest of the
 * two actions), not in this isolate, so a cold start never repeats it and a quiet cycle writes nothing.
 * When the log cannot be read nothing is written (a missed line beats one every cycle).
 */
export async function logBacklogState(
  client: MinimalUmlsClient,
  paused: boolean,
  awaiting: number,
  time: string,
): Promise<void> {
  try {
    const { data, error } = await client
      .from("auto_terminologist_log")
      .select("action, run_at")
      .in("action", [BACKLOG_PAUSED_ACTION, BACKLOG_RESUMED_ACTION])
      .order("run_at", { ascending: false })
      .limit(10);
    if (error || !Array.isArray(data)) return;
    const last = (data as AnyRow[])
      .slice()
      .sort((a, b) => String(b.run_at ?? "").localeCompare(String(a.run_at ?? "")))[0];
    if (paused === (last?.action === BACKLOG_PAUSED_ACTION)) return; // no change
    if (!paused && !last) return; // never paused: nothing to announce
    await logActivity(client, {
      action: paused ? BACKLOG_PAUSED_ACTION : BACKLOG_RESUMED_ACTION,
      message: paused
        ? `${time} — paused: ${awaiting} sets are waiting for the steward to publish. Nothing more moves to To author until fewer than ${PACKET_BACKLOG_CAP} are waiting.`
        : `${time} — resumed: ${awaiting} sets are waiting for the steward to publish; verified sets move to To author again.`,
      theme: null,
      codes_count: null,
    });
  } catch (e) {
    console.warn("[auto-term] backlog state log failed", e);
  }
}

/**
 * The promotion pass (see the section comment). Needs a SERVICE-ROLE client: the RPCs it calls are
 * granted to the browser roles too, but the pass must run only server-side (the edge function opts in with
 * `promotePackets`; the browser hook never does).
 *
 * Bounded (PACKET_PROMOTE_LIMIT packets examined per cycle, a request budget per packet, a wall-clock
 * deadline), respects the kill switch (re-checked before every packet; the caller holds the lease), and
 * logs only when a packet's promotion state CHANGES. Before every write it re-reads the packet and writes
 * nothing if it was edited meanwhile.
 */
export async function runPacketPromotionPass(
  client: MinimalUmlsClient,
  opts: PacketPromotionOptions = {},
): Promise<PacketPromotionResult> {
  const result: PacketPromotionResult = { ...EMPTY_PROMOTION_RESULT };
  if (typeof client.rpc !== "function") return { ...result, skipped: "no-rpc" };
  const now = opts.now ?? (() => Date.now());
  const deadlineAt = now() + (opts.deadlineMs ?? PACKET_PROMOTE_DEADLINE_MS);

  const { data, error } = await client
    .from("vsac_authoring_packets")
    .select(
      "id, slug, source, status, request_id, title, patient_impact, consumer_ref, purpose, code_system, code_system_version, definition_type, grouping_oids, codes, excluded_codes, unverified_codes, clinical_questions, verification_status, verified_at, updated_at",
    )
    .eq("source", "auto")
    .eq("status", "draft")
    .limit(PACKET_SCAN_LIMIT);
  if (error || !Array.isArray(data)) {
    const missing = error?.code === "42703" || error?.code === "PGRST204";
    return { ...result, skipped: missing ? "migration-not-applied" : "packet-query-failed" };
  }
  // Revisions (a new version of an existing value set) are completed by a person: not this pass's job.
  const rows = (data as AnyRow[]).filter(
    (r) =>
      r.source === "auto" &&
      r.status === "draft" &&
      !revisesOf(r.consumer_ref) &&
      !readRequirement(r.consumer_ref), // a requirement brief has no codes to promote: its own pass advances it
  );
  result.candidates = rows.length;
  if (rows.length === 0) return result;

  const stillOn = () => isAutomationEnabled(client);
  const stop = (skipped: string): PacketPromotionResult => ({ ...result, skipped });
  const time = () => new Date(now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  /** Re-read the packet right before a write: edited meanwhile -> write nothing, retry next cycle. */
  const unchangedSince = async (row: AnyRow): Promise<boolean> => {
    const { data: cur, error: curErr } = await client
      .from("vsac_authoring_packets")
      .select("id, status, updated_at")
      .eq("id", row.id)
      .maybeSingle();
    return !curErr && !!cur && cur.status === "draft" && cur.updated_at === row.updated_at;
  };

  /* ---- 0. concept-level guardrails: one hierarchy client and one coverage list for the whole pass ---- */
  const snomed = createSnomedResolver({
    fhirBase: opts.snomedFhirBase,
    umlsApiKey: opts.umlsApiKey,
  });
  let entriesMemo: Promise<ConceptEntry[] | null> | null = null;
  const concept: ConceptContext = {
    client: opts.conceptClient ?? createConceptFhirClient(snomed),
    entries: () => (entriesMemo ??= loadCoverage(client)),
  };

  /** Block a packet for a person (the promotion pass's own blocked write), e.g. found covered at advance time. */
  const writeBlocked = async (row: AnyRow, reason: string): Promise<string | null> => {
    if (!(await unchangedSince(row))) {
      result.inconclusive += 1; // edited meanwhile: not what was checked
      return null;
    }
    const cref: AnyRow =
      row.consumer_ref && typeof row.consumer_ref === "object" ? (row.consumer_ref as AnyRow) : {};
    const safe = vsacSafeText(reason).slice(0, PROMOTE_REASON_MAX);
    const wrote = await callPacketRpc(client, "packet_update_fields", {
      p_packet_id: row.id,
      p_patch: {
        consumer_ref: {
          ...cref,
          promotion: { status: "blocked", reason: safe, checked_at: new Date(now()).toISOString() },
        },
      },
      p_actor: PACKET_ACTOR,
    });
    if (!wrote.ok) {
      result.errors += 1;
      console.warn("[auto-term] packet block write failed", row.slug, wrote.message);
      return rpcSetupProblem(wrote.code);
    }
    result.blocked += 1;
    await logActivity(client, {
      action: "packet_promotion_blocked",
      message: `${time()} — VSAC authoring packet "${str(row.title)}" is waiting for a person: ${safe}`,
      theme: str(row.title) || null,
      codes_count: null,
    });
    return null;
  };

  /* ---- 1. advance: promoted + verified (after the promotion) + nothing edited since ---------- */
  const readyToAdvance = rows.filter((row) => {
    const promo = promotionOf(row.consumer_ref);
    if (promo?.status !== "promoted" || row.verification_status !== "passed") return false;
    const verifiedAt = ms(row.verified_at);
    const promotedAt = ms(promo.checked_at);
    // A pass older than the promotion cannot exist (the edit reset it); >= tolerates one clock tick.
    if (verifiedAt === null || promotedAt === null || verifiedAt < promotedAt) return false;
    if (undecidedCount(row.clinical_questions) > 0) return false;
    return !!promo.content_hash && promo.content_hash === promotionContentHash(row);
  });
  // Backpressure: do not outrun the steward. Counted once per cycle, and only when something could advance.
  let advanceBudget = PACKET_ADVANCE_PER_CYCLE;
  if (readyToAdvance.length > 0) {
    const { data: waiting, error: waitErr } = await client
      .from("vsac_authoring_packets")
      .select("id")
      .in("status", PACKET_BACKLOG_STATUSES);
    if (waitErr || !Array.isArray(waiting)) {
      result.errors += 1; // cannot tell how long the queue is: advance nothing this cycle
      console.warn("[auto-term] packet backlog count failed", waitErr?.message ?? waitErr);
      advanceBudget = 0;
    } else {
      result.awaitingSteward = waiting.length;
      result.backlogPaused = waiting.length >= PACKET_BACKLOG_CAP;
      if (result.backlogPaused) advanceBudget = 0;
      await logBacklogState(client, result.backlogPaused, waiting.length, time());
    }
  }
  if (advanceBudget > 0) {
    const advanceEnv = makeHttpEnv({
      fetchImpl: opts.fetchImpl,
      sleep: opts.sleep,
      now,
      timeoutMs: opts.timeoutMs,
      maxRequests: PACKET_ADVANCE_MAX_REQUESTS,
      rateGapMs: opts.rateGapMs,
      deadlineAt,
    });
    for (const row of readyToAdvance) {
      if (result.advanced >= advanceBudget) break;
      if (!(await stillOn())) return stop("automation-off");
      // Re-check against what is authored BY NOW: two drafts of the same concept can both pass verification
      // in the same cycle, and a set can be authored while a draft waits. First to advance wins.
      const system = str(row.code_system);
      const rule = readDescendantRule(row.consumer_ref);
      const isCondition = purposeKindOf(row.purpose) === "condition";
      if (classifyCodeSystem(system) === "snomed" && (rule || isCondition)) {
        let guard: Awaited<ReturnType<typeof snomedNeedGuard>>;
        try {
          guard = await snomedNeedGuard(
            { env: advanceEnv, concept },
            {
              row,
              isCondition,
              rule: rule ? { code: rule.code, total: rule.expansion_total } : null,
              codes: (Array.isArray(row.codes) ? (row.codes as AnyRow[]) : []).map((c) => ({
                code: str(c?.code),
                display: str(c?.display),
              })),
            },
          );
        } catch (e) {
          console.warn("[auto-term] concept check at advance threw", row.slug, e);
          result.inconclusive += 1;
          continue;
        }
        if (guard.stop?.kind === "inconclusive") {
          result.inconclusive += 1; // nothing written; the next cycle tries again
          continue;
        }
        if (guard.stop?.kind === "blocked") {
          const setup = await writeBlocked(row, guard.stop.reason);
          if (setup) return stop(setup);
          continue;
        }
      }
      // Use-first: a verified packet that nothing in spehr is waiting for is held, not authored.
      if (!packetHasUse(row.consumer_ref)) {
        result.heldNoUse += 1;
        await logActivity(client, {
          action: "packet_held_no_use",
          message: `${time()} — "${str(row.title)}" passed verification but nothing in spehr is waiting for it, so it is held (not Ready to author). Declare a consumer for it to release it.`,
          theme: str(row.title) || null,
        });
        continue;
      }
      const moved = await callPacketRpc(client, "packet_transition", {
        p_packet_id: row.id,
        p_to: "ready_to_author",
        p_actor: PACKET_ACTOR,
        p_note: "Passed promotion and background verification",
      });
      if (!moved.ok) {
        result.errors += 1;
        console.warn("[auto-term] packet advance failed", row.slug, moved.message);
        const setup = rpcSetupProblem(moved.code);
        if (setup) return stop(setup);
        continue;
      }
      result.advanced += 1;
      // It now covers its concept: a sibling checked later in this loop must see it.
      (await (entriesMemo as Promise<ConceptEntry[] | null> | null))?.push({
        name: str(row.title),
        source: "packet",
        vocabulary: system,
        status: "ready_to_author",
        requestId: str(row.request_id) || null,
        packetId: str(row.id) || null,
        ruleRoot: rule?.code ?? null,
        codes: Array.isArray(row.codes) ? row.codes : [],
      });
      await logActivity(client, {
        action: "packet_advanced",
        message: `${time()} — VSAC authoring packet "${str(row.title)}" passed promotion and verification: moved to Ready to author.`,
        theme: str(row.title) || null,
        codes_count: Array.isArray(row.codes) ? row.codes.length : null,
      });
    }
  }

  /* ---- 2. promote: never-examined drafts first, then blocked ones due a re-check -------------- */
  const nowMs = now();
  const due = rows
    .map((r) => ({ r, promo: promotionOf(r.consumer_ref) }))
    .filter(({ r, promo }) => {
      if (!promo) return !(Array.isArray(r.codes) && r.codes.length > 0); // codes already entered by a person
      // A "descendants and self of X" packet that was promoted but then had its text rewritten (for
      // example a purpose-text migration): the advance step refuses a packet whose content no longer
      // matches its promotion record, so it would sit in draft for ever. Its promotion is derived from
      // the root named in its purpose, so it is safe to derive again; the new promotion records the new
      // hash. Extensional packets are NOT re-promoted: their codes were moved by the first promotion,
      // so an edit there is a person's work and a person completes it.
      if (promo.status === "promoted") {
        return (
          !!readDescendantRule(r.consumer_ref) &&
          !!promo.content_hash &&
          promo.content_hash !== promotionContentHash(r)
        );
      }
      if (promo.status !== "blocked") return false;
      const at = ms(promo.checked_at);
      return at === null || nowMs - at >= PACKET_PROMOTE_RECHECK_MS;
    })
    .sort((a, b) => {
      const ra = a.promo ? 1 : 0;
      const rb = b.promo ? 1 : 0;
      if (ra !== rb) return ra - rb;
      if (!a.promo || !b.promo)
        return Number(b.r.patient_impact ?? 0) - Number(a.r.patient_impact ?? 0);
      return (ms(a.promo.checked_at) ?? 0) - (ms(b.promo.checked_at) ?? 0);
    });
  if (due.length === 0) return result;

  const umls = opts.umlsApiKey ? createUmlsResolver({ apiKey: opts.umlsApiKey }) : undefined;
  // Unbound consumer dependencies, loaded once per pass and only if a packet gets that far.
  let depsMemo: Promise<DependencyRows> | null = null;
  const loadDependencies = (): Promise<DependencyRows> => {
    depsMemo ??= (async (): Promise<DependencyRows> => {
      const { data: dep, error: depErr } = await client
        .from("value_set_dependencies")
        .select("id, value_set_name")
        .is("value_set_id", null)
        .limit(PROMOTE_DEPENDENCY_SCAN_LIMIT);
      if (depErr || !Array.isArray(dep))
        return { ok: false, error: depErr?.message ?? "query failed" };
      return {
        ok: true,
        rows: (dep as AnyRow[])
          .filter((d) => d?.id && str(d.value_set_name))
          .map((d) => ({ id: String(d.id), value_set_name: str(d.value_set_name) })),
      };
    })();
    return depsMemo;
  };

  for (const { r: row, promo } of due.slice(0, opts.limit ?? PACKET_PROMOTE_LIMIT)) {
    if (now() >= deadlineAt - 15_000) break; // not enough time left for another packet
    if (!(await stillOn())) return stop("automation-off");
    result.attempted += 1;

    let decision: PromotionDecision;
    try {
      const env = makeHttpEnv({
        fetchImpl: opts.fetchImpl,
        sleep: opts.sleep,
        now,
        timeoutMs: opts.timeoutMs,
        maxRequests: opts.maxRequestsPerPacket ?? PACKET_PROMOTE_MAX_REQUESTS,
        rateGapMs: opts.rateGapMs,
        deadlineAt,
      });
      decision = await decidePacketPromotion(row, {
        env,
        snomed,
        umls,
        rxnavBase: opts.rxnavBase,
        loadDependencies,
        nowIso: new Date(now()).toISOString(),
        concept,
      });
    } catch (e) {
      // The UMLS key rides in request URLs, so nothing derived from an exception leaves here unscrubbed.
      const why = redactSecrets(e instanceof Error ? e.message : String(e), [opts.umlsApiKey]);
      console.warn("[auto-term] packet promotion threw", row.slug, why);
      decision = { kind: "inconclusive", error: `unexpected error: ${why}`.slice(0, 300) };
    }

    if (decision.kind === "inconclusive") {
      result.inconclusive += 1; // nothing written; the next cycle tries again
      continue;
    }

    const cref: AnyRow =
      row.consumer_ref && typeof row.consumer_ref === "object" ? (row.consumer_ref as AnyRow) : {};
    let patch: AnyRow;
    let changed = true; // is this a state change worth a log line (and a count)?
    if (decision.kind === "blocked") {
      changed = !(promo?.status === "blocked" && str(promo.reason) === decision.reason);
      patch = {
        consumer_ref: {
          ...cref,
          promotion: {
            status: "blocked",
            reason: decision.reason,
            checked_at: new Date(now()).toISOString(),
          },
        },
      };
    } else {
      patch = decision.patch;
    }

    if (!(await unchangedSince(row))) {
      result.inconclusive += 1; // edited meanwhile: its content is no longer what was checked
      continue;
    }
    const wrote = await callPacketRpc(client, "packet_update_fields", {
      p_packet_id: row.id,
      p_patch: patch,
      p_actor: PACKET_ACTOR,
    });
    if (!wrote.ok) {
      result.errors += 1;
      console.warn("[auto-term] packet promotion write failed", row.slug, wrote.message);
      const setup = rpcSetupProblem(wrote.code);
      if (setup) return stop(setup);
      continue;
    }
    if (decision.kind === "promoted") {
      result.promoted += 1;
      await logActivity(client, {
        action: "packet_promoted",
        message: `${time()} — VSAC authoring packet "${str(row.title)}" promoted by the Auto Terminologist: ${decision.summary} It is verified in the background next, then moved to Ready to author if it passes.`,
        theme: str(row.title) || null,
        codes_count: Array.isArray(patch.codes) ? patch.codes.length : null,
      });
    } else if (changed) {
      result.blocked += 1;
      await logActivity(client, {
        action: "packet_promotion_blocked",
        message: `${time()} — VSAC authoring packet "${str(row.title)}" is waiting for a person: ${decision.reason}`,
        theme: str(row.title) || null,
        codes_count: null,
      });
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Cycle orchestration                                                 */
/* ------------------------------------------------------------------ */

export type CycleSummary = {
  ran: boolean;
  reason?: string;
  demand?: DemandPassResult;
  pairsLinked?: number;
  vsacDiscovery?: VsacDiscoverySummary;
  vsacPoll?: { checked: number; readyToImport: number };
  proactiveSweep?: { patientsChecked: number; gapsFiled: number; skipped?: string };
  staleness?: { checked: number; dueForReview: number; newlyFlagged?: number };
  dormancy?: { checked: number; dormancyFlagged: number };
  allergenClassPackets?: AllergenClassPacketResult;
  packets?: PacketDraftResult;
  packetPromotion?: PacketPromotionResult;
  packetVerification?: PacketVerificationResult;
};

export async function isAutomationEnabled(client: MinimalUmlsClient): Promise<boolean> {
  try {
    const { data, error } = await client
      .from("system_settings")
      .select("automation_enabled")
      .eq("id", 1)
      .maybeSingle();
    if (error || !data) return true; // fail open, same default as the frontend flag
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (data as any).automation_enabled !== false;
  } catch {
    return true;
  }
}

/**
 * Runs one full Auto Terminologist cycle. The CALLER is responsible for
 * claiming the `auto_terminologist` lease first (`claimLease`) — this
 * function assumes it already owns the lease for `holder` and keeps that
 * lease alive (`heartbeatLease` on a ~30s cadence) for as long as the
 * cycle takes, exactly as the original in-hook implementation did.
 */
export type CycleDeps = {
  /** Read-only VSAC access for the discovery pass. Server-side only: the
   * edge function builds it from `UMLS_API_KEY`; the browser hook passes
   * nothing and the pass reports itself skipped. */
  vsac?: VsacGateway | null;
  /** `draft` | `preview` (the default when unset) | `off` — see the publish-gate note above. */
  vsacStageMode?: StageMode;
  /** Draft VSAC authoring packets for awaiting_steward requests. Set ONLY by
   * the edge function (service role): the browser runs as anon, which has no
   * write grant on the packet tables. */
  draftPackets?: boolean | PacketDraftOptions;
  /** Verify authoring packets in the background (Phase 1b). Set ONLY by the
   * edge function (service role). `true` uses defaults; an object tunes the
   * terminology sources. The browser hook passes nothing: it never verifies. */
  verifyPackets?: boolean | PacketVerificationOptions;
  /** Promote auto drafts into verifiable packets and move verified ones to Ready to author (Phase 1c).
   * Set ONLY by the edge function (service role). Runs just before the verification pass. */
  promotePackets?: boolean | PacketPromotionOptions;
  /** Build drug-allergy CLASS packets from RxNorm (allergen-class-packets.ts). Set ONLY by the edge function
   * (service role), which passes `runAllergenClassPacketPass` bound to its options. Runs before the draft pass. */
  allergenClassPass?: (client: MinimalUmlsClient) => Promise<AllergenClassPacketResult>;
  /** Turn each consumer waiting for a value set into a requirement packet (requirement-packets.ts). Set ONLY by the
   * edge function (service role). Runs before and after the verification pass. */
  requirementPackets?: boolean;
  /**
   * Place the use catalogue's orders (catalogue-orders.ts) just before the requirement pass, which turns them into
   * briefs that carry their use. On whenever `requirementPackets` is; `false` turns it off.
   */
  catalogueOrders?: boolean;
  /**
   * Author brief content inside the main cycle (default true). The edge function turns it off: the main cycle
   * already uses much of the platform's 150 second limit, and authoring has its own run (runContentAuthoringOnly).
   */
  authorContentInCycle?: boolean;
};

export async function runAutoTerminologistCycle(
  client: MinimalUmlsClient,
  holder: string,
  deps: CycleDeps = {},
): Promise<CycleSummary> {
  const automationOn = await isAutomationEnabled(client);

  if (!automationOn) {
    await client.from("automation_watchdog_logs").insert({
      global_control_status: "OFF",
      engines_checked: { auto_terminologist: { skipped: "global automation off" } },
      issues_detected: false,
      actions_taken: "auto_terminologist: paused — global automation OFF.",
      healed_engines: [],
    });
    return { ran: false, reason: "automation-off" };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const enginesChecked: Record<string, any> = {};
  const actions: string[] = [];

  // Mid-cycle lease renewal — the demand pass and proactive sweep are both
  // unbounded-ish (loop over pending requests / a batch of patients, each
  // with its own network calls) and can run longer than LEADER_LEASE_MS. A
  // single heartbeatLease() call at one fixed point isn't enough to
  // guarantee that, so renew on a fixed ~30s cadence for the lifetime of
  // this cycle and clear it in `finally` on every exit path.
  const heartbeatIntervalId = setInterval(() => {
    void heartbeatLease(client, holder);
  }, 30_000);

  try {
    // Discovery first: a request VSAC can satisfy leaves the pending queue
    // here, so the demand pass below never UMLS-suggests or self-authors it.
    let vsacDiscovery: VsacDiscoverySummary = {
      skipped: "no-gateway",
      scanned: 0,
      attempted: 0,
      staged: 0,
      previewed: 0,
      noMatch: 0,
      alreadyInLibrary: 0,
      reconciledResolved: 0,
      reconciledWithdrawn: 0,
      errors: 0,
      stopped: null,
      apiRequests: 0,
    };
    try {
      vsacDiscovery = await runVsacDiscoveryPass(client, deps.vsac, {
        mode: deps.vsacStageMode ?? parseStageMode(undefined),
        log: async (e) => {
          await logActivity(client, {
            action: e.action,
            message: e.message,
            theme: e.theme ?? null,
            value_set_id: e.value_set_id ?? null,
            codes_count: e.codes_count ?? null,
          });
          if (e.bus) await logToBus(client, "library", e.action, e.message, e.value_set_id ?? null);
        },
      });
    } catch (e) {
      console.warn("[auto-term] vsac discovery pass failed", e);
    }

    let demand: DemandPassResult = { ...EMPTY_DEMAND };
    try {
      demand = await processPendingTerminologyRequests(client);
    } catch (e) {
      console.warn("[auto-term] demand pass failed", e);
    }

    // Drug-allergy classes are defined from RxNorm, not from ordered drugs: this pass owns those
    // requests and runs BEFORE the draft pass, which skips them.
    let requirementCreated = 0;
    let requirementAdvanced = 0;
    let allergenClassPackets: AllergenClassPacketResult | undefined;
    if (deps.allergenClassPass) {
      try {
        allergenClassPackets = await deps.allergenClassPass(client);
      } catch (e) {
        console.warn("[auto-term] allergen class pass failed", e);
      }
    }

    // The value sets spehr REQUIRES come first: every consumer waiting for one gets a requirement packet.
    // The content of each brief is authored (first run only) with the same terminology sources verification uses;
    // with authoring on, only briefs that carry authored content advance (both runs).
    const verifyOpts = typeof deps.verifyPackets === "object" ? deps.verifyPackets : null;
    const authoring = !!verifyOpts?.umlsApiKey;
    const authorHere = authoring && deps.authorContentInCycle !== false;
    let authoredThisCycle = false;
    let catalogueOrdered = false;
    const runRequirements = async () => {
      if (!deps.requirementPackets) return;
      try {
        const author =
          authorHere && !authoredThisCycle && verifyOpts
            ? createRequirementContentAuthor({
                client,
                snomedFhirBase: verifyOpts.snomedFhirBase,
                umlsApiKey: verifyOpts.umlsApiKey,
                fetchImpl: verifyOpts.fetchImpl,
              })
            : null;
        authoredThisCycle = true;
        if (deps.catalogueOrders !== false && !catalogueOrdered) {
          catalogueOrdered = true;
          try {
            const c = await runCatalogueOrderPass(client);
            if (c.placed + c.adopted + c.repaired + c.errors > 0)
              console.log("[auto-term] catalogue orders", JSON.stringify(c));
          } catch (e) {
            console.warn("[auto-term] catalogue order pass failed", e);
          }
        }
        const r = await runRequirementPacketPass(client, {
          isHandledElsewhere: (name) => !!allergenClassForRequest(name),
          vsac: deps.vsac ?? null,
          author,
          requireContent: authoring,
          useFor: catalogueUseFor,
        });
        requirementCreated += r.created;
        requirementAdvanced += r.advanced;
      } catch (e) {
        console.warn("[auto-term] requirement pass failed", e);
      }
    };
    await runRequirements();

    // After the demand pass, so a request parked as awaiting_steward (with its
    // UMLS candidates) this cycle gets its packet in the same cycle.
    let packets: PacketDraftResult = { ...EMPTY_PACKET_RESULT, skipped: "not-enabled" };
    if (deps.draftPackets) {
      try {
        packets = await runVsacPacketDraftPass(
          client,
          deps.draftPackets === true ? {} : deps.draftPackets,
        );
      } catch (e) {
        console.warn("[auto-term] packet draft pass failed", e);
      }
    }

    let pairsLinked = 0;
    try {
      pairsLinked = await runPairAutoLinkPass(client);
    } catch (e) {
      console.warn("[auto-term] pair auto-link pass failed", e);
    }

    let vsacPoll = { checked: 0, readyToImport: 0 };
    try {
      vsacPoll = await runVsacPublicationPollPass(client);
    } catch (e) {
      console.warn("[auto-term] vsac publication poll pass failed", e);
    }

    const publishedVs = await loadPublishedValueSetsForSweep(client);

    let proactiveSweep: { patientsChecked: number; gapsFiled: number; skipped?: string } = {
      patientsChecked: 0,
      gapsFiled: 0,
    };
    try {
      proactiveSweep = await runProactiveSweepPass(client, publishedVs);
    } catch (e) {
      console.warn("[auto-term] proactive sweep pass failed", e);
    }

    let staleness: { checked: number; dueForReview: number; newlyFlagged?: number } = {
      checked: 0,
      dueForReview: 0,
      newlyFlagged: 0,
    };
    try {
      staleness = await runValueSetStalenessPass(client, publishedVs);
    } catch (e) {
      console.warn("[auto-term] staleness pass failed", e);
    }

    let dormancy = { checked: 0, dormancyFlagged: 0 };
    try {
      dormancy = await runValueSetDormancyPass(client, publishedVs);
    } catch (e) {
      console.warn("[auto-term] dormancy pass failed", e);
    }

    // Usage audit: keeps the "To wire" backlog current (unbound sets that match live data,
    // bound sets that match nothing, duplicate subsets). All the work is one database function.
    try {
      if (typeof client.rpc === "function") {
        const { data: auditResult, error: auditErr } = await client.rpc("refresh_value_set_audit");
        if (auditErr) console.warn("[auto-term] usage audit failed", auditErr);
        else console.log("[auto-term] usage audit", JSON.stringify(auditResult));
      }
    } catch (e) {
      console.warn("[auto-term] usage audit crashed", e);
    }

    // Promotion before verification: a packet promoted now is verified in this same cycle, and a packet
    // that passed verification last cycle is advanced here. Both are slow-lookup passes, so both come last.
    let packetPromotion: PacketPromotionResult = {
      ...EMPTY_PROMOTION_RESULT,
      skipped: "not-enabled",
    };
    if (deps.promotePackets) {
      try {
        packetPromotion = await runPacketPromotionPass(
          client,
          deps.promotePackets === true ? {} : deps.promotePackets,
        );
      } catch (e) {
        console.warn("[auto-term] packet promotion pass failed", e);
      }
    }

    // Last, so a slow terminology lookup can never delay the passes above.
    let packetVerification: PacketVerificationResult = {
      candidates: 0,
      due: 0,
      attempted: 0,
      passed: 0,
      failed: 0,
      inconclusive: 0,
      errors: 0,
      skipped: "not-enabled",
    };
    if (deps.verifyPackets) {
      try {
        packetVerification = await runPacketVerificationPass(
          client,
          deps.verifyPackets === true ? {} : deps.verifyPackets,
        );
      } catch (e) {
        console.warn("[auto-term] packet verification pass failed", e);
      }
    }
    await runRequirements(); // advance the briefs this cycle's verification just passed

    const totalActed =
      demand.recommended +
      demand.awaitingSteward +
      demand.umlsCandidates +
      demand.gated +
      demand.deprecationSuggested +
      demand.rejected +
      packets.drafted +
      packetPromotion.promoted +
      packetPromotion.advanced +
      packetPromotion.blocked +
      vsacDiscovery.staged +
      vsacDiscovery.previewed +
      vsacDiscovery.reconciledResolved +
      vsacDiscovery.reconciledWithdrawn;
    const reconcileNote =
      vsacDiscovery.reconciledResolved || vsacDiscovery.reconciledWithdrawn
        ? ` ${vsacDiscovery.reconciledResolved} staged request(s) resolved after publish, ${vsacDiscovery.reconciledWithdrawn} re-opened after the draft was deleted.`
        : "";
    const discoveryNote =
      (vsacDiscovery.skipped
        ? `VSAC discovery: skipped (${vsacDiscovery.skipped}).`
        : `VSAC discovery: ${vsacDiscovery.attempted} request(s) worked — ${vsacDiscovery.staged} staged as draft, ${vsacDiscovery.previewed} previewed, ${vsacDiscovery.noMatch} no match${vsacDiscovery.stopped ? `, paused (${vsacDiscovery.stopped})` : ""} (${vsacDiscovery.apiRequests} API call(s)).`) +
      reconcileNote;
    const promotionParts = [
      packetPromotion.promoted > 0 ? `promoted ${packetPromotion.promoted}` : "",
      packetPromotion.advanced > 0 ? `advanced ${packetPromotion.advanced} to To author` : "",
      packetPromotion.blocked > 0 ? `${packetPromotion.blocked} blocked` : "",
      packetPromotion.backlogPaused
        ? `paused: ${packetPromotion.awaitingSteward} sets are waiting for the steward to publish`
        : "",
    ].filter(Boolean);
    const promotionNote = promotionParts.length > 0 ? `; ${promotionParts.join(", ")}` : "";
    const timeLabel = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    await logActivity(client, {
      action: totalActed === 0 ? "heartbeat" : "cycle_summary",
      message: `${timeLabel} — Scanned ${demand.scanned} open request(s) — ${demand.awaitingSteward} parked as awaiting_steward, ${demand.recommended} recommendation(s) stamped, ${demand.umlsCandidates} UMLS candidate set(s) attached, ${demand.gated} sent to clarification, ${demand.deprecationSuggested} deprecation(s) suggested, ${demand.rejected} rejected. ${discoveryNote} VSAC authoring packets drafted: ${packets.drafted}${packets.deferred > 0 ? `, ${packets.deferred} deferred below the intake threshold` : ""}${packets.reused > 0 ? `, ${packets.reused} reused` : ""}${packets.unrelated > 0 ? `, ${packets.unrelated} need a class definition` : ""}${packets.upgrades > 0 ? `, ${packets.upgrades} upgrade(s) drafted` : ""}${packets.atCapacity ? ", at capacity" : ""}${promotionNote}${packetVerification.skipped ? "" : `; verified ${packetVerification.attempted} (${packetVerification.passed} passed, ${packetVerification.failed} failed, ${packetVerification.inconclusive} inconclusive)`}. Drug-Allergy pairs auto-linked: ${pairsLinked}. VSAC OIDs checked: ${vsacPoll.checked} (${vsacPoll.readyToImport} newly ready to import). Proactive sweep: ${proactiveSweep.patientsChecked} patient(s) checked, ${proactiveSweep.gapsFiled} gap(s) filed. Value sets due for review: ${staleness.dueForReview}/${staleness.checked}. Dormancy sweep: ${dormancy.dormancyFlagged} new deprecation request(s) filed (${dormancy.checked} published value set(s) checked).`,
      codes_count: 0,
    });

    enginesChecked["auto_terminologist"] = {
      requests_scanned: demand.scanned,
      requests_recommended: demand.recommended,
      requests_awaiting_steward: demand.awaitingSteward,
      umls_candidates_attached: demand.umlsCandidates,
      requests_gated: demand.gated,
      deprecation_suggested: demand.deprecationSuggested,
      requests_rejected: demand.rejected,
      vsac_discovery: vsacDiscovery,
      vsac_packets_drafted: packets.drafted,
      vsac_packet_candidates: packets.candidates,
      vsac_packets_promoted: packetPromotion.promoted,
      vsac_packets_advanced: packetPromotion.advanced,
      vsac_packets_promotion_blocked: packetPromotion.blocked,
      vsac_packets_promotion_inconclusive: packetPromotion.inconclusive,
      vsac_packets_verified: packetVerification.attempted,
      vsac_packets_passed: packetVerification.passed,
      vsac_packets_failed: packetVerification.failed,
      vsac_packets_verification_inconclusive: packetVerification.inconclusive,
      drug_allergy_pairs_linked: pairsLinked,
      vsac_oids_checked: vsacPoll.checked,
      vsac_newly_ready_to_import: vsacPoll.readyToImport,
      proactive_sweep_patients_checked: proactiveSweep.patientsChecked,
      proactive_sweep_gaps_filed: proactiveSweep.gapsFiled,
      value_sets_due_for_review: staleness.dueForReview,
      dormancy_checked: dormancy.checked,
      dormancy_deprecation_requests_filed: dormancy.dormancyFlagged,
    };
    actions.push(
      `auto_terminologist: demand queue — scanned ${demand.scanned}, awaiting_steward ${demand.awaitingSteward}, recommendation(s) stamped ${demand.recommended}, umls candidates ${demand.umlsCandidates}, clarification ${demand.gated}, deprecation-suggested ${demand.deprecationSuggested}, rejected ${demand.rejected}; ${discoveryNote} drug-allergy pairs linked ${pairsLinked}; vsac OIDs checked ${vsacPoll.checked} (${vsacPoll.readyToImport} newly ready to import); proactive sweep ${proactiveSweep.patientsChecked} patient(s)/${proactiveSweep.gapsFiled} gap(s); ${staleness.dueForReview} value set(s) due for review; dormancy sweep filed ${dormancy.dormancyFlagged} new deprecation request(s).`,
    );

    await client.from("automation_watchdog_logs").insert({
      global_control_status: "ON",
      engines_checked: enginesChecked,
      issues_detected: false,
      actions_taken: actions.join(" "),
      healed_engines: [],
    });

    return {
      ran: true,
      demand,
      vsacDiscovery,
      pairsLinked,
      vsacPoll,
      proactiveSweep,
      staleness,
      dormancy,
      allergenClassPackets,
      packets,
      packetPromotion,
      packetVerification,
    };
  } finally {
    clearInterval(heartbeatIntervalId);
  }
}

/**
 * Content authoring on its own, with its own time budget (the platform stops a function after 150 seconds; the main
 * cycle spends 30 to 100 of them before authoring would start). Creates and refreshes the briefs (cheap), then authors
 * as many as fit in `deadlineMs`, newest need first, never starting one it cannot finish. Writes as each brief
 * finishes, so a cut-off run loses nothing already done.
 */
export async function runContentAuthoringOnly(
  client: MinimalUmlsClient,
  opts: {
    snomedFhirBase: string | null;
    umlsApiKey: string | null;
    deadlineMs?: number;
    perRun?: number;
  },
): Promise<{ authored: number; held: number; attached: number; retries: number; errors: number }> {
  if (!opts.umlsApiKey) return { authored: 0, held: 0, attached: 0, retries: 0, errors: 0 };
  const author = createRequirementContentAuthor({
    client,
    snomedFhirBase: opts.snomedFhirBase,
    umlsApiKey: opts.umlsApiKey,
    deadlineMs: opts.deadlineMs ?? 110_000,
    perRun: opts.perRun ?? 6,
  });
  const r = await runRequirementPacketPass(client, {
    isHandledElsewhere: (name) => !!allergenClassForRequest(name),
    vsac: null,
    author,
    requireContent: true,
    useFor: catalogueUseFor,
  });
  return {
    authored: r.contentAuthored ?? 0,
    held: r.contentHeld ?? 0,
    attached: r.contentAttached ?? 0,
    retries: r.contentRetries ?? 0,
    errors: r.errors,
  };
}
