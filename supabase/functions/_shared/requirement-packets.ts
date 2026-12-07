/**
 * Requirement packets: the value sets spehr REQUIRES, as work for the author.
 *
 * Code in spehr asks for a value set by name (a `value_set_dependencies` row with no `value_set_id`: a consumer is
 * waiting). The Auto Terminologist turns each waiting consumer that has no packet into a requirement packet: a brief that
 * says what the set is for, who reads it and what to do. It is verified (the consumer still waits, the text is VSAC-safe),
 * moved to Ready to author and shown in To author, so the vs agent finds or authors the set in VSAC. After it is published
 * the set is imported by OID, verified and bound to the waiting consumer.
 *
 * The brief carries no codes: the vs agent decides the content in VSAC (reuse an existing published set first).
 * Pure helpers plus one pass; no LLM.
 */

import { vsacSafeText } from "./vsac-safe-text.ts";
import type { MinimalUmlsClient } from "./value-set-registry.ts";

type AnyRow = Record<string, any>;

const ACTOR = "auto-terminologist";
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
  if (/\bicd|risk-adjust|diagnos/.test(text) && /risk-adjust|icd/.test(text)) return "ICD-10-CM";
  if (/procedure|cpt|imaging|ct |mri/.test(text)) return null;
  if (mode === "allergen") return "SNOMED CT";
  return "SNOMED CT";
}

/** The packet row for one waiting consumer. Pure. */
export function buildRequirementPacketRow(dep: AnyRow): AnyRow {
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
  const purpose = {
    clinical_focus: vsacSafeText(
      `The value set "${name}", required by ${consumer} in spehr${use ? ` (${use})` : ""}.`,
    ),
    data_element_scope: vsacSafeText(
      `Concepts that ${consumer} looks up by the name "${name}"${vocab ? `; ${vocab} unless the consumer needs another vocabulary` : ""}.`,
    ),
    inclusion_criteria: vsacSafeText(
      `Every concept the consumer should treat as a member, as a clinician would define "${name}". Reuse an existing published VSAC value set when one fits.`,
    ),
    exclusion_criteria: vsacSafeText(
      `Concepts outside what "${name}" means to the consumer. Record anything excluded on purpose.`,
    ),
  };
  const checklist = [
    `Search VSAC for a published value set that already is "${name}" (or a close match). If one fits, do not author a new one: record its OID.`,
    `If none fits, author "${name}" in VSAC with the purpose text above, then publish it.`,
    `Tell the dashboard the OID once it is published. spehr imports it by OID, verifies it and binds it to ${consumer}.`,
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
      requirement,
      dependency_ids: [id],
      dependency_names: [String(dep.value_set_name ?? "")],
      files: dep.consumer_file ? [String(dep.consumer_file)] : [],
    },
    purpose,
    code_system: vocab,
    code_system_version: null,
    definition_type: "extensional",
    codes: [],
    excluded_codes: [],
    unverified_codes: [],
    reuse_candidates: [],
    clinical_questions: [],
    entry_checklist: checklist,
    notes: `Requirement: ${consumer} waits for "${name}" (${dep.consumer_file ?? "no file recorded"}). Created by the Auto Terminologist from the waiting consumer; the author decides the content in VSAC.`,
  };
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
  advanced: number;
  errors: number;
  skipped?: string;
};

/**
 * Create requirement packets for waiting consumers, and move verified ones to Ready to author. Never touches a
 * packet a person is working on. A failed lookup writes nothing.
 */
export async function runRequirementPacketPass(
  client: MinimalUmlsClient,
  opts: { isHandledElsewhere?: (name: string) => boolean } = {},
): Promise<RequirementPassResult> {
  const result: RequirementPassResult = { created: 0, advanced: 0, errors: 0 };
  const { data: deps, error: depErr } = await client
    .from("value_set_dependencies")
    .select(
      "id, consumer, consumer_file, value_set_name, lookup_mode, required, purpose, value_set_id",
    )
    .is("value_set_id", null);
  if (depErr || !Array.isArray(deps)) return { ...result, skipped: "dependency-lookup-failed" };
  const { data: packets, error: pkErr } = await client
    .from("vsac_authoring_packets")
    .select("id, slug, title, status, verification_status, consumer_ref");
  if (pkErr || !Array.isArray(packets)) return { ...result, skipped: "packet-lookup-failed" };
  const { data: sets, error: setErr } = await client
    .from("custom_value_sets")
    .select("name")
    .eq("status", "published");
  if (setErr || !Array.isArray(sets)) return { ...result, skipped: "value-set-lookup-failed" };
  const publishedNames = new Set((sets as AnyRow[]).map((s) => norm(s.name)));

  const need = dependenciesNeedingPackets(
    deps as AnyRow[],
    packets as AnyRow[],
    publishedNames,
    opts.isHandledElsewhere,
  ).slice(0, MAX_CREATE_PER_CYCLE);
  for (const dep of need) {
    const row = buildRequirementPacketRow(dep);
    const { error } = await client.from("vsac_authoring_packets").insert(row);
    if (error) {
      if (error.code === "23505") continue; // appeared meanwhile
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
  }

  // Verified requirement briefs go to Ready to author (they carry no clinical questions).
  for (const p of packets as AnyRow[]) {
    if (!readRequirement(p.consumer_ref)) continue;
    if (p.status !== "draft" || p.verification_status !== "passed") continue;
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
