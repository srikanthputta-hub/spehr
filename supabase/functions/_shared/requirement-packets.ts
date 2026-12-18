/**
 * Requirement packets: the value sets spehr REQUIRES, as work for the author, through the SAME pipeline as every other need.
 *
 * Code in spehr asks for a value set by name (a `value_set_dependencies` row with no `value_set_id`: a consumer is
 * waiting). That is a need like any other, so it enters as a terminology REQUEST (an existing request for the same name
 * is adopted, never duplicated). The Auto Terminologist then does what a terminologist does before anything is authored:
 * it searches VSAC for a published set that already fits (reuse-before-author) and records what it finds. The packet that
 * results is a brief (consumer, purpose, what VSAC already has); it is verified, moved to Ready to author and shown in
 * To author. After the set is published the vs agent imports it, publishes it in the library and binds the consumer.
 *
 * The brief carries the CONTENT: the Auto Terminologist authors the definition itself from UMLS / RxNorm
 * (requirement-content.ts: vocabulary, codes or a one-root rule, excluded codes with reasons, purpose text and how many
 * live records it matches). The vs agent only enters what is listed. A requirement whose content would match nothing in
 * spehr (inert) or could not be authored is held for a person with the reason, never advanced and never dropped.
 * Briefs already with the vs agent keep their status; the content is attached to them so it shows on their page.
 * Pure helpers plus one pass; no LLM.
 */

import { vsacSafeText } from "./vsac-safe-text.ts";
import {
  CONTENT_VERSION,
  contentSummary,
  planSearch,
  readAuthoredContent,
  type AuthoredContent,
  type ContentRequirement,
} from "./requirement-content.ts";
import type { RequirementContentAuthor } from "./requirement-content-io.ts";
import type { MinimalUmlsClient } from "./value-set-registry.ts";
import type { VsacGateway } from "./vsac-client.ts";
import { nameScore, significantTokens } from "./vsac-discovery.ts";
import { readUseSpec, type UseSpec } from "./value-set-uses.ts";

type AnyRow = Record<string, any>;

const ACTOR = "auto-terminologist";
/** Version of the brief's wording. Briefs written with an older wording are rewritten in place. */
export const BRIEF_VERSION = 3;
const MAX_CREATE_PER_CYCLE = 25;

/** What a requirement packet remembers about the consumer it serves (`consumer_ref.requirement`). */
export type Requirement = {
  dependency_id: string;
  consumer: string;
  consumer_file: string | null;
  lookup_mode: string | null;
  required: boolean;
  purpose: string | null;
};

export function readRequirement(consumerRef: unknown): Requirement | null {
  const r = (consumerRef as AnyRow | null)?.requirement;
  if (!r || typeof r !== "object") return null;
  const id = typeof r.dependency_id === "string" ? r.dependency_id.trim() : "";
  if (!id) return null;
  return {
    dependency_id: id,
    consumer: typeof r.consumer === "string" ? r.consumer : "",
    consumer_file: typeof r.consumer_file === "string" ? r.consumer_file : null,
    lookup_mode: typeof r.lookup_mode === "string" ? r.lookup_mode : null,
    required: r.required === true,
    purpose: typeof r.purpose === "string" ? r.purpose : null,
  };
}

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/** The vocabulary a consumer most likely needs, from how it looks the set up. A hint for the author, not a rule. */
export function vocabularyHint(dep: AnyRow): string | null {
  const mode = String(dep.lookup_mode ?? "");
  const text = `${dep.value_set_name ?? ""} ${dep.purpose ?? ""}`.toLowerCase();
  if (mode === "drug") return "RxNorm";
  if (mode === "lab") return "LOINC";
  if (mode === "icd10") return "ICD-10-CM";
  if (mode === "cpt") return "CPT";
  if (/\bicd|risk-adjust|diagnos/.test(text) && /risk-adjust|icd/.test(text)) return "ICD-10-CM";
  if (/procedure|cpt|imaging|ct |mri/.test(text)) return null;
  if (mode === "allergen") return "SNOMED CT";
  return "SNOMED CT";
}

/** What the content authoring needs to know about a waiting consumer. Pure. */
export function contentRequirementOf(dep: AnyRow): ContentRequirement {
  return {
    name: String(dep.value_set_name ?? dep.title ?? "").trim(),
    consumer: String(dep.consumer ?? ""),
    purpose: dep.purpose ? String(dep.purpose) : null,
    lookup_mode: dep.lookup_mode ? String(dep.lookup_mode) : null,
    vocabulary_hint: vocabularyHint(dep),
    required: dep.required === true,
  };
}

/** The steps the vs agent follows for a brief that carries authored content. Pure. */
export function contentChecklist(name: string, consumer: string, c: AuthoredContent): string[] {
  const version = c.code_system_version ? ` (${c.code_system_version})` : "";
  const what =
    c.definition === "intensional" && c.rule
      ? `Code system ${c.vocabulary}${version}. Use the Intensional definition with exactly this rule: descendants and self of ${c.rule.code} ${c.rule.display}. Do not add individual codes.`
      : `Code system ${c.vocabulary}${version}. Use the Extensional definition and add exactly the ${c.codes.length} codes listed, no others.`;
  return [
    `Create a new value set named "${name}" in VSAC and type the four purpose fields exactly as written above. Sets published by others are reference only: spehr uses only sets it authored.`,
    what,
    `Save it as a draft; do not submit or publish. Then click Mark as authored.`,
    `Once it is published in VSAC, spehr imports it by OID, publishes it in the library and binds it to ${consumer}.`,
  ];
}

/**
 * The packet row for one waiting consumer. Pure. With `content` (status "authored") the brief carries the definition
 * the vs agent enters: codes or the rule, the excluded codes, the purpose text written from the content.
 */
export function buildRequirementPacketRow(dep: AnyRow, content?: AuthoredContent | null): AnyRow {
  const name = vsacSafeText(String(dep.value_set_name ?? "")).slice(0, 300);
  const consumer = vsacSafeText(String(dep.consumer ?? "spehr"));
  const use = vsacSafeText(String(dep.purpose ?? "")).slice(0, 300);
  const vocab = vocabularyHint(dep);
  const id = String(dep.id);
  const required = dep.required === true;
  const requirement: Requirement = {
    dependency_id: id,
    consumer: String(dep.consumer ?? ""),
    consumer_file: dep.consumer_file ? String(dep.consumer_file) : null,
    lookup_mode: dep.lookup_mode ? String(dep.lookup_mode) : null,
    required,
    purpose: dep.purpose ? String(dep.purpose) : null,
  };
  const authored = content && content.status === "authored" ? content : null;
  const purpose = authored
    ? { ...authored.purpose }
    : {
        clinical_focus: vsacSafeText(
          `The value set "${name}", required by ${consumer} in spehr${use ? ` (${use})` : ""}.`,
        ),
        data_element_scope: vsacSafeText(
          `Concepts that ${consumer} looks up by the name "${name}"${vocab ? `; ${vocab} unless the consumer needs another vocabulary` : ""}.`,
        ),
        inclusion_criteria: vsacSafeText(
          `Every concept the consumer should treat as a member, as a clinician would define "${name}".`,
        ),
        exclusion_criteria: vsacSafeText(
          `Concepts outside what "${name}" means to the consumer. Record anything excluded on purpose.`,
        ),
      };
  const checklist = authored
    ? contentChecklist(name, consumer, authored)
    : [
        `Author "${name}" in VSAC with our own definition, using the purpose text above. Sets published by others are reference only: spehr uses only sets it authored.`,
        `Save it as a draft; do not submit or publish. Then click Mark as authored.`,
        `Once it is published in VSAC, spehr imports it by OID, publishes it in the library and binds it to ${consumer}.`,
      ];
  return {
    slug: `req-${slugify(name) || "value-set"}-${id.replace(/-/g, "").slice(0, 8)}`,
    request_id: null,
    source: "auto",
    status: "draft",
    priority: required ? "high" : "normal",
    patient_impact: 0,
    title: name,
    consumer: String(dep.consumer ?? "") || null,
    consumer_ref: {
      requirement: { ...requirement, brief_v: BRIEF_VERSION },
      dependency_ids: [id],
      dependency_names: [String(dep.value_set_name ?? "")],
      files: dep.consumer_file ? [String(dep.consumer_file)] : [],
      ...(content ? { authored_content: content } : {}),
      ...(authored?.rule ? { rule: { ...authored.rule } } : {}),
    },
    purpose,
    code_system: authored ? authored.vocabulary : vocab,
    code_system_version: authored ? contentVersionLabel(authored) : null,
    definition_type: authored ? authored.definition : "extensional",
    codes: authored && authored.definition === "extensional" ? packetCodes(authored) : [],
    excluded_codes: authored ? packetExcluded(authored) : [],
    unverified_codes: [],
    reuse_candidates: [],
    clinical_questions: [],
    entry_checklist: checklist,
    notes: `Requirement: ${consumer} waits for "${name}" (${dep.consumer_file ?? "no file recorded"}). Created from the waiting consumer; the content is authored from UMLS and RxNorm and the vs agent enters it.`,
  };
}

/** code_system_version for a content-bearing brief (verification requires one). Pure. */
export function contentVersionLabel(c: AuthoredContent): string {
  return c.code_system_version || `${c.vocabulary} current release (${c.authored_at.slice(0, 10)})`;
}

/** The `codes` column for authored content (every code was checked, hence validated). Pure. */
export function packetCodes(c: AuthoredContent): AnyRow[] {
  return c.codes.map((x) => ({
    code: x.code,
    display: x.display || x.code,
    ...(x.tty ? { tty: x.tty } : {}),
    validated: true,
  }));
}

/** The `excluded_codes` column for authored content (each needs a display and a reason). Pure. */
export function packetExcluded(c: AuthoredContent): AnyRow[] {
  return c.excluded.map((x) => ({
    code: x.code,
    display: x.display || x.code,
    reason: x.reason || "excluded",
  }));
}

/** The line kept in a packet's notes for its authored content (replaced, never appended twice). Pure. */
export const CONTENT_NOTE_PREFIX = "Authored content: ";
export function notesWithContent(notes: unknown, c: AuthoredContent): string {
  const kept = String(notes ?? "")
    .split("\n")
    .filter((l) => !l.startsWith(CONTENT_NOTE_PREFIX));
  kept.push(`${CONTENT_NOTE_PREFIX}${contentSummary(c)}`);
  return kept
    .filter((l, i) => l.trim() || i > 0)
    .join("\n")
    .slice(0, 20_000);
}

/**
 * The packet_update_fields patch that puts authored content on an editable brief (draft / ready_to_author). Held
 * content is recorded (consumer_ref and notes) but no codes are written. Pure.
 */
export function contentPatch(p: AnyRow, dep: AnyRow, c: AuthoredContent): AnyRow {
  const cref: AnyRow = { ...(p.consumer_ref as AnyRow), authored_content: c };
  delete cref.rule;
  if (c.status !== "authored") return { consumer_ref: cref, notes: notesWithContent(p.notes, c) };
  const row = buildRequirementPacketRow(dep, c);
  if (c.rule) cref.rule = { ...c.rule };
  return {
    consumer_ref: cref,
    purpose: row.purpose,
    entry_checklist: row.entry_checklist,
    code_system: row.code_system,
    code_system_version: row.code_system_version,
    definition_type: row.definition_type,
    codes: row.codes,
    excluded_codes: row.excluded_codes,
    notes: notesWithContent(p.notes, c),
  };
}

/** Does this brief need (new) content? Pure. */
export function needsContent(consumerRef: unknown): boolean {
  const c = readAuthoredContent(consumerRef);
  return !c || c.v < CONTENT_VERSION;
}

/** Waiting consumers that still need a requirement packet. Pure. */
export function dependenciesNeedingPackets(
  deps: AnyRow[],
  packets: AnyRow[],
  publishedNames: Set<string>,
  isHandledElsewhere: (name: string) => boolean = () => false,
): AnyRow[] {
  const covered = new Set<string>();
  const coveredTitles = new Set<string>();
  for (const p of packets) {
    if (["withdrawn", "rejected"].includes(String(p.status))) continue;
    for (const id of Array.isArray(p.consumer_ref?.dependency_ids)
      ? p.consumer_ref.dependency_ids
      : [])
      covered.add(String(id));
    coveredTitles.add(norm(p.title));
  }
  const seenNames = new Set<string>();
  const out: AnyRow[] = [];
  for (const d of deps) {
    const name = String(d.value_set_name ?? "").trim();
    if (!name || name.startsWith("(")) continue; // "(dynamic: ...)" placeholders are not value sets
    if (d.value_set_id) continue;
    if (covered.has(String(d.id))) continue;
    const n = norm(name);
    if (publishedNames.has(n) || coveredTitles.has(n) || seenNames.has(n)) continue;
    if (isHandledElsewhere(name)) continue;
    seenNames.add(n);
    out.push(d);
  }
  // required first, then by consumer and name
  return out.sort(
    (a, b) =>
      Number(b.required === true) - Number(a.required === true) ||
      String(a.consumer).localeCompare(String(b.consumer)) ||
      String(a.value_set_name).localeCompare(String(b.value_set_name)),
  );
}

export type RequirementPassResult = {
  created: number;
  adopted: number;
  requestsCreated: number;
  vsacChecked: number;
  vsacFound: number;
  advanced: number;
  errors: number;
  /** Briefs that received authored content this cycle. */
  contentAuthored?: number;
  /** Briefs held for a person (inert, or no content could be authored). */
  contentHeld?: number;
  /** Briefs already with the vs agent that had content attached (status unchanged). */
  contentAttached?: number;
  /** Authoring runs that could not finish (a lookup did not answer): retried next cycle. */
  contentRetries?: number;
  /** Open briefs that were given the use their catalogue order carries (consumer_ref.use). */
  usesAttached?: number;
  skipped?: string;
};

/** VSAC searches per cycle for requirement briefs (the catalog is rate-limited). */
const MAX_VSAC_CHECKS_PER_CYCLE = 5;
/** A VSAC check is repeated after this long, in case a set was published since. */
const VSAC_CHECK_VERSION = 3;
const VSAC_RECHECK_MS = 7 * 24 * 60 * 60_000;
/** Candidate title must carry this share of the requested name's words. */
const MIN_NAME_MATCH = 0.75;
const OPEN_REQUEST_STATUSES = ["pending", "awaiting_steward", "clarification_needed"];
const OID_SHAPE = /^[0-9]+(\.[0-9]+)+$/;
/** Statuses in which a brief can still be given its use (before it is published in VSAC). */
const OPEN_FOR_USE = ["draft", "needs_clinical_decision", "ready_to_author", "authoring_in_vsac"];

/** An existing open request for the same set name, whoever filed it. Pure. */
export function findOpenRequest(requests: AnyRow[], name: string): AnyRow | null {
  const n = norm(name);
  return (
    requests.find(
      (r) =>
        norm(r.requested_name) === n &&
        String(r.request_type ?? "create") === "create" &&
        OPEN_REQUEST_STATUSES.includes(String(r.status)),
    ) ?? null
  );
}

/**
 * Similar sets published in VSAC by others, for the author's REFERENCE only: spehr imports only value sets it authored.
 * Active sets whose title carries the requested name; an exact title is "candidate", a longer one is "check_in_vsac".
 * Exact matches first.
 * Pure.
 */
export function vsacReuseCandidates(
  name: string,
  hits: Array<{
    oid: string;
    name: string | null;
    title: string | null;
    publisher: string | null;
    status: string | null;
  }>,
): AnyRow[] {
  const tokens = significantTokens(name);
  const want = new Set(tokens);
  const out: Array<AnyRow & { _extra: number }> = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    // VSAC's catalog returns the OID with the version appended ("2.16.840.1.113762.1.4.1264.24-20241214")
    const oid = String(hit.oid ?? "").replace(/-\d{6,8}$/, "");
    const h = { ...hit, oid };
    if (!OID_SHAPE.test(h.oid) || seen.has(h.oid)) continue;
    if (h.status && h.status.toLowerCase() !== "active") continue;
    const title = String(h.title || h.name || "");
    const score = nameScore(tokens, title);
    if (score < MIN_NAME_MATCH) continue;
    const have = significantTokens(title);
    const extra = have.filter((t) => !want.has(t)).length;
    const exact = score >= 0.99 && extra === 0;
    seen.add(h.oid);
    out.push({
      oid: h.oid,
      name: vsacSafeText(title || h.oid).slice(0, 200),
      ...(h.publisher ? { steward: vsacSafeText(h.publisher).slice(0, 120) } : {}),
      fit: exact ? "candidate" : "check_in_vsac",
      note: exact
        ? "A set with this title is published in VSAC by someone else. Reference only: spehr authors and imports its own."
        : `A similar set is published in VSAC by someone else (its title has ${extra} other word${extra === 1 ? "" : "s"}). Reference only.`,
      _extra: extra,
    });
  }
  out.sort(
    (a, b) => Number(b.fit === "candidate") - Number(a.fit === "candidate") || a._extra - b._extra,
  );
  return out.slice(0, 5).map(({ _extra, ...rest }) => rest);
}

/** The request row for a waiting consumer. Pure. */
export function buildRequirementRequest(dep: AnyRow, nowIso: string): AnyRow {
  const name = String(dep.value_set_name ?? "").trim();
  const consumer = String(dep.consumer ?? "spehr");
  const purpose = String(dep.purpose ?? "").trim();
  return {
    requesting_consumer: consumer,
    requested_name: name,
    justification: `Required by spehr: ${consumer} waits for "${name}"${purpose ? ` (${purpose})` : ""}${dep.consumer_file ? `, read in ${dep.consumer_file}` : ""}.`,
    priority: dep.required === true ? "high" : "normal",
    request_type: "create",
    status: "awaiting_steward",
    vocabulary: vocabularyHint(dep),
    seed_codes: [],
    clinical_application: purpose || null,
    quality_gate_notes: `Required by ${consumer}. The content is authored from UMLS and RxNorm on the brief; VSAC is checked for similar sets first (reference only).`,
    // a request already examined for candidates is not re-gated for missing seed codes by the demand pass
    umls_candidates: { source: "requirement", keyword: name, hits: [] },
    requested_at: nowIso,
    created_by_type: "automation",
  };
}

/**
 * One pipeline for every need. For each consumer waiting for a value set: make sure a terminology request exists (adopt
 * an open one for the same name), make sure a requirement brief exists for it, record what VSAC already has, and move
 * verified briefs to Ready to author. Never touches a packet a person is working on. A failed lookup writes nothing.
 */
export async function runRequirementPacketPass(
  client: MinimalUmlsClient,
  opts: {
    isHandledElsewhere?: (name: string) => boolean;
    vsac?: VsacGateway | null;
    now?: () => number;
    /**
     * Authors the content of each brief (requirement-content-io.ts). When set, a brief advances to Ready to author only
     * with content whose status is "authored". Absent (no UMLS key, or the browser): briefs behave as before.
     */
    author?: RequirementContentAuthor | null;
    /** Only briefs with authored content advance (default: whenever `author` is set). */
    requireContent?: boolean;
    /**
     * The use a waiting consumer's set will drive (the use catalogue, use-catalogue.ts `catalogueUseFor`). A brief for
     * such a dependency carries it in `consumer_ref.use`, so "Finish in SPEHR" wires it on import. Absent: no uses.
     */
    useFor?: (dep: AnyRow) => UseSpec | null;
  } = {},
): Promise<RequirementPassResult> {
  const result: RequirementPassResult = {
    created: 0,
    adopted: 0,
    requestsCreated: 0,
    vsacChecked: 0,
    vsacFound: 0,
    advanced: 0,
    errors: 0,
  };
  const now = opts.now ?? (() => Date.now());
  const nowIso = () => new Date(now()).toISOString();

  const { data: deps, error: depErr } = await client
    .from("value_set_dependencies")
    .select(
      "id, consumer, consumer_file, value_set_name, lookup_mode, required, purpose, value_set_id",
    )
    .is("value_set_id", null);
  if (depErr || !Array.isArray(deps)) return { ...result, skipped: "dependency-lookup-failed" };
  const { data: packets, error: pkErr } = await client
    .from("vsac_authoring_packets")
    .select(
      "id, slug, title, status, verification_status, consumer_ref, request_id, reuse_candidates, notes",
    );
  if (pkErr || !Array.isArray(packets)) return { ...result, skipped: "packet-lookup-failed" };
  const { data: sets, error: setErr } = await client
    .from("custom_value_sets")
    .select("name")
    .eq("status", "published");
  if (setErr || !Array.isArray(sets)) return { ...result, skipped: "value-set-lookup-failed" };
  const { data: reqs, error: reqErr } = await client
    .from("terminology_requests")
    .select(
      "id, requesting_consumer, requested_name, request_type, status, priority, umls_candidates",
    )
    .in("status", OPEN_REQUEST_STATUSES);
  if (reqErr || !Array.isArray(reqs)) return { ...result, skipped: "request-lookup-failed" };
  const publishedNames = new Set((sets as AnyRow[]).map((s) => norm(s.name)));
  const openRequests = reqs as AnyRow[];

  /** The request that stands for this need: adopt an open one for the same name, else file one. */
  const ensureRequest = async (dep: AnyRow): Promise<string | null> => {
    const found = findOpenRequest(openRequests, String(dep.value_set_name));
    if (found) {
      const patch: AnyRow = { updated_at: nowIso() };
      if (
        dep.required === true &&
        String(found.priority) !== "high" &&
        String(found.priority) !== "urgent"
      )
        patch.priority = "high";
      if (String(found.status) !== "awaiting_steward") patch.status = "awaiting_steward";
      if (found.umls_candidates == null)
        patch.umls_candidates = {
          source: "requirement",
          keyword: String(dep.value_set_name),
          hits: [],
        };
      if (Object.keys(patch).length > 1) {
        const { error } = await client
          .from("terminology_requests")
          .update(patch)
          .eq("id", found.id);
        if (error) {
          result.errors += 1;
          console.warn("[auto-term] requirement: could not adopt request", found.id, error.message);
        } else {
          Object.assign(found, patch);
        }
      }
      return String(found.id);
    }
    const { data, error } = await client
      .from("terminology_requests")
      .insert(buildRequirementRequest(dep, nowIso()))
      .select("id")
      .single();
    if (error || !data) {
      if (error?.code !== "23505") {
        result.errors += 1;
        console.warn(
          "[auto-term] requirement: request insert failed",
          dep.value_set_name,
          error?.message,
        );
      }
      return null;
    }
    result.requestsCreated += 1;
    return String((data as AnyRow).id);
  };

  // 1. new needs: a request and a brief
  const need = dependenciesNeedingPackets(
    deps as AnyRow[],
    packets as AnyRow[],
    publishedNames,
    opts.isHandledElsewhere,
  ).slice(0, MAX_CREATE_PER_CYCLE);
  for (const dep of need) {
    const requestId = await ensureRequest(dep);
    const row: AnyRow = { ...buildRequirementPacketRow(dep), request_id: requestId };
    const use = opts.useFor?.(dep) ?? null;
    if (use) row.consumer_ref = { ...row.consumer_ref, use };
    const { data: inserted, error } = await client
      .from("vsac_authoring_packets")
      .insert(row)
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") continue; // appeared meanwhile, or the request already has a packet
      result.errors += 1;
      console.warn(
        "[auto-term] requirement packet insert failed",
        dep.value_set_name,
        error.message,
      );
      if (error.code === "42501") return { ...result, skipped: "no-write-access" };
      continue;
    }
    result.created += 1;
    (packets as AnyRow[]).push({
      ...row,
      id: (inserted as AnyRow | null)?.id,
      verification_status: "pending",
    });
  }

  // 2. briefs made before requests were part of this: adopt them into the pipeline
  const byDepId = new Map((deps as AnyRow[]).map((d) => [String(d.id), d]));
  for (const p of packets as AnyRow[]) {
    const req = readRequirement(p.consumer_ref);
    if (!req || p.request_id || ["withdrawn", "rejected"].includes(String(p.status))) continue;
    const dep = byDepId.get(req.dependency_id);
    if (!dep) continue;
    const requestId = await ensureRequest(dep);
    if (!requestId) continue;
    const { error } = await client
      .from("vsac_authoring_packets")
      .update({ request_id: requestId })
      .eq("id", p.id);
    if (error) {
      if (error.code !== "23505") {
        result.errors += 1;
        console.warn(
          "[auto-term] requirement: could not link brief to its request",
          p.slug,
          error.message,
        );
      }
      continue;
    }
    p.request_id = requestId;
    result.adopted += 1;
  }

  // 2a. an open brief whose consumer has a catalogue use but does not carry it yet gets it (a brief made before the
  // order, or adopted by it). The status never changes; a brief with the vs agent is updated directly.
  if (opts.useFor) {
    for (const p of packets as AnyRow[]) {
      const req = readRequirement(p.consumer_ref);
      const st = String(p.status);
      if (!req || !OPEN_FOR_USE.includes(st)) continue;
      if ((p.consumer_ref as AnyRow)?.use != null) continue;
      const names = (p.consumer_ref as AnyRow)?.dependency_names;
      const dep = byDepId.get(req.dependency_id) ?? {
        consumer: req.consumer,
        value_set_name: Array.isArray(names) ? names[0] : p.title,
      };
      const use = opts.useFor(dep);
      if (!use || readUseSpec({ use }).reason) continue;
      const cref = { ...(p.consumer_ref as AnyRow), use };
      let failed: string | null = null;
      if (st === "authoring_in_vsac") {
        const { error } = await client
          .from("vsac_authoring_packets")
          .update({ consumer_ref: cref })
          .eq("id", p.id)
          .eq("status", "authoring_in_vsac");
        failed = error ? String(error.message ?? error) : null;
      } else {
        const wrote = await client.rpc!("packet_update_fields", {
          p_packet_id: p.id,
          p_patch: { consumer_ref: cref },
          p_actor: ACTOR,
        });
        failed = wrote?.error ? String(wrote.error.message ?? wrote.error) : null;
        if (!failed) p.verification_status = "pending";
      }
      if (failed) {
        result.errors += 1;
        console.warn("[auto-term] requirement: could not attach the use", p.slug, failed);
        continue;
      }
      p.consumer_ref = cref;
      result.usesAttached = (result.usesAttached ?? 0) + 1;
    }
  }

  // 2b. briefs written with an older wording are rewritten in place (only while nobody is authoring them)
  for (const p of packets as AnyRow[]) {
    const req = readRequirement(p.consumer_ref);
    if (!req || !["draft", "ready_to_author"].includes(String(p.status))) continue;
    const have = Number((p.consumer_ref as AnyRow)?.requirement?.brief_v ?? 1);
    if (have >= BRIEF_VERSION) continue;
    const dep = byDepId.get(req.dependency_id);
    if (!dep) continue;
    const fresh = buildRequirementPacketRow(dep, readAuthoredContent(p.consumer_ref));
    const cref = {
      ...(p.consumer_ref as AnyRow),
      requirement: {
        ...((p.consumer_ref as AnyRow).requirement as AnyRow),
        brief_v: BRIEF_VERSION,
      },
    };
    const wrote = await client.rpc!("packet_update_fields", {
      p_packet_id: p.id,
      p_patch: {
        purpose: fresh.purpose,
        entry_checklist: fresh.entry_checklist,
        consumer_ref: cref,
      },
      p_actor: ACTOR,
    });
    if (wrote?.error) {
      result.errors += 1;
      console.warn("[auto-term] requirement: could not rewrite brief", p.slug, wrote.error.message);
      continue;
    }
    p.consumer_ref = cref;
    p.verification_status = "pending"; // content changed: verified again before it is offered
  }

  // 2c. the content: the Auto Terminologist authors each brief's definition (a few per cycle, briefs already with the
  // vs agent first). Editable briefs get it through packet_update_fields; a brief in authoring_in_vsac can no longer be
  // edited through that RPC, so the content is attached to consumer_ref and notes directly (its status never changes).
  if (opts.author) {
    const rank = (st: string) =>
      st === "authoring_in_vsac" ? 0 : st === "ready_to_author" ? 1 : st === "draft" ? 2 : 9;
    // Lighter briefs first within a status (fewer roots to expand and check): a heavy brief that cannot finish in one
    // run must not starve the ones behind it.
    const cost = (p: AnyRow): number => {
      const req = readRequirement(p.consumer_ref);
      if (!req) return 0;
      const dep = byDepId.get(req.dependency_id) ?? {
        consumer: req.consumer,
        lookup_mode: req.lookup_mode,
        purpose: req.purpose,
      };
      return planSearch(
        contentRequirementOf({ ...dep, value_set_name: String(p.title ?? "") } as never),
      ).terms.length;
    };
    const todo = (packets as AnyRow[])
      .filter((p) => readRequirement(p.consumer_ref) && rank(String(p.status)) < 9)
      .filter((p) => needsContent(p.consumer_ref))
      .sort((a, b) => rank(String(a.status)) - rank(String(b.status)) || cost(a) - cost(b));
    let budget = opts.author.perCycle;
    for (const p of todo) {
      if (budget <= 0) break;
      if (opts.author.hasTime && !opts.author.hasTime()) break; // too little time left to finish another brief
      budget -= 1;
      const req = readRequirement(p.consumer_ref)!;
      const dep = byDepId.get(req.dependency_id) ?? {
        id: req.dependency_id,
        consumer: req.consumer,
        consumer_file: req.consumer_file,
        lookup_mode: req.lookup_mode,
        required: req.required,
        purpose: req.purpose,
      };
      const depRow = { ...dep, value_set_name: String(p.title ?? dep.value_set_name ?? "") };
      let outcome;
      try {
        outcome = await opts.author.author(contentRequirementOf(depRow), p.notes);
      } catch (e) {
        result.errors += 1;
        console.warn("[auto-term] requirement: content authoring failed", p.slug, e);
        continue;
      }
      if (outcome.kind === "retry") {
        result.contentRetries = (result.contentRetries ?? 0) + 1;
        console.warn("[auto-term] requirement: content not authored yet", p.slug, outcome.error);
        continue; // this brief is tried again next cycle; do not let it block the briefs behind it
      }
      const content = outcome.content;
      if (String(p.status) === "authoring_in_vsac") {
        const cref = { ...(p.consumer_ref as AnyRow), authored_content: content };
        const notes = notesWithContent(p.notes, content);
        const { error } = await client
          .from("vsac_authoring_packets")
          .update({ consumer_ref: cref, notes })
          .eq("id", p.id)
          .eq("status", "authoring_in_vsac");
        if (error) {
          result.errors += 1;
          console.warn("[auto-term] requirement: could not attach content", p.slug, error.message);
          continue;
        }
        p.consumer_ref = cref;
        p.notes = notes;
        result.contentAttached = (result.contentAttached ?? 0) + 1;
        continue;
      }
      const patch = contentPatch(p, depRow, content);
      const wrote = await client.rpc!("packet_update_fields", {
        p_packet_id: p.id,
        p_patch: patch,
        p_actor: ACTOR,
      });
      if (wrote?.error) {
        result.errors += 1;
        console.warn(
          "[auto-term] requirement: could not write content",
          p.slug,
          wrote.error.message,
        );
        continue;
      }
      p.consumer_ref = patch.consumer_ref;
      p.notes = patch.notes;
      p.verification_status = "pending"; // content changed: verified again before it is offered
      if (content.status === "authored") result.contentAuthored = (result.contentAuthored ?? 0) + 1;
      else result.contentHeld = (result.contentHeld ?? 0) + 1;
    }
  }

  // 3. reuse-before-author: what does VSAC already have for each brief?
  if (opts.vsac) {
    let budget = MAX_VSAC_CHECKS_PER_CYCLE;
    for (const p of packets as AnyRow[]) {
      if (budget <= 0) break;
      const req = readRequirement(p.consumer_ref);
      if (!req || !["draft", "ready_to_author"].includes(String(p.status))) continue;
      const mark = (p.consumer_ref as AnyRow)?.requirement as AnyRow | undefined;
      const checkedAt = Date.parse(String(mark?.vsac_checked_at ?? ""));
      // a check made before the OID-version fix (check version below 2) is repeated
      if (
        mark?.vsac_check_v === VSAC_CHECK_VERSION &&
        Number.isFinite(checkedAt) &&
        now() - checkedAt < VSAC_RECHECK_MS
      )
        continue;
      budget -= 1;
      let hits;
      try {
        hits = await opts.vsac.search(String(p.title), 10);
      } catch (e) {
        console.warn(
          "[auto-term] requirement: VSAC search stopped",
          e instanceof Error ? e.message : e,
        );
        break; // VSAC is unavailable or rate-limiting: try again next cycle
      }
      result.vsacChecked += 1;
      const found = vsacReuseCandidates(String(p.title), hits);
      if (found.length > 0) result.vsacFound += 1;
      const cref = { ...(p.consumer_ref as AnyRow) };
      cref.requirement = {
        ...(cref.requirement as AnyRow),
        vsac_checked_at: nowIso(),
        vsac_check_v: VSAC_CHECK_VERSION,
      };
      const wrote = await client.rpc!("packet_update_fields", {
        p_packet_id: p.id,
        p_patch: { reuse_candidates: found, consumer_ref: cref },
        p_actor: ACTOR,
      });
      if (wrote?.error) {
        result.errors += 1;
        console.warn(
          "[auto-term] requirement: could not record VSAC result",
          p.slug,
          wrote.error.message,
        );
      } else {
        // content changed: the packet is verified again before it is offered
        p.verification_status = "pending";
        p.reuse_candidates = found;
        p.consumer_ref = cref;
      }
    }
  }

  // 4. verified requirement briefs go to Ready to author (they carry no clinical questions)
  for (const p of packets as AnyRow[]) {
    if (!readRequirement(p.consumer_ref)) continue;
    if (p.status !== "draft" || p.verification_status !== "passed") continue;
    // with content authoring on, only a brief that carries authored (not held) content is offered
    if (
      (opts.requireContent ?? !!opts.author) &&
      readAuthoredContent(p.consumer_ref)?.status !== "authored"
    )
      continue;
    const moved = await client.rpc!("packet_transition", {
      p_packet_id: p.id,
      p_to: "ready_to_author",
      p_actor: ACTOR,
      p_note: "Requirement brief verified: a consumer in spehr waits for this value set",
    });
    if (moved?.error) {
      result.errors += 1;
      console.warn("[auto-term] requirement advance failed", p.slug, moved.error.message);
      continue;
    }
    result.advanced += 1;
  }
  return result;
}
