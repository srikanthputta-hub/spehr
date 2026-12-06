/**
 * Drug-allergy CLASS packets: the Auto Terminologist defines an allergy class from RxNorm, not from the
 * drugs that happened to be ordered for an allergic patient.
 * --------------------------------------------------------------
 * The Safety Alerts Engine files `Drug-Allergy coverage for "<allergy>"` and puts every drug ordered for an
 * allergic patient into `seed_codes`: candidates, not class members (Sulfa -> apixaban, acetaminophen).
 * The draft pass skips those requests; this pass owns them. For each request whose allergy resolves to a
 * class in the governed registry (allergen-class-definitions.ts) it:
 *
 *   1. BUILDS one packet per class (status needs_clinical_decision, source 'auto'): each member ingredient
 *      is resolved by NAME in RxNav and confirmed an active ingredient (TTY IN); its precise ingredients
 *      (PIN) and the combination products (MIN) that contain it are added, every code with
 *      `validated: true` and the RxNorm release it was read from. The clinical questions a person must
 *      decide are attached, with the recommended answer first.
 *   2. RECORDS REUSE for the other requests of the same class (a request for "Morphine" is answered by the
 *      "Phenanthrene Opioid Drugs" packet), one terminology_decisions row each.
 *   3. ADVANCES a packet whose questions are all decided and whose verification passed: the answers are
 *      applied (sulfasalazine joins the sulfa set when the person said so), verification runs again, and
 *      only then is the packet moved to Ready to author. A broad answer (all opioids, all first
 *      generation cephalosporins, non-antibiotic sulfonamides) or an answer in other words leaves the packet
 *      at needs_clinical_decision with a note: a person builds those.
 *
 * COMBINATION (MIN) RULE. A combination product is kept when it contains at least one member ingredient
 * (that is how RxNav relates it) AND none of its other ingredients is (a) in the class's
 * `excludedIngredients` (a class the person deliberately left out, e.g. tramadol for the opioid set) or
 * (b) a member of ANOTHER registry class (a combination belongs to one class definition). Everything else
 * is kept on purpose: an allergy alert that fires on "sulfamethoxazole / trimethoprim" or "hydrocodone /
 * acetaminophen" is the point of the class. Trimethoprim ALONE is not a member, so it is never added.
 * Combinations left out are listed under excluded_codes with the reason, and a combination whose
 * ingredient list cannot be read is left out the same way, never guessed.
 *
 * Needs a SERVICE-ROLE client and runs only in the edge function (the cycle's `allergenClassPass`
 * dependency); the browser never calls it. Bounded (a few classes and a request budget per cycle, a
 * wall-clock deadline), respects the kill switch (re-checked before every network step; the caller holds
 * the lease), logs only when a state CHANGES, and writes nothing on a transient RxNav failure (retried
 * next cycle). Every packet field write goes through packet_update_fields / packet_transition.
 */

import {
  PACKET_ADVANCE_PER_CYCLE,
  PACKET_BACKLOG_CAP,
  PACKET_BACKLOG_STATUSES,
  PACKET_INTAKE,
  callPacketRpc,
  isAutomationEnabled,
  isPromotionBlocked,
  logActivity,
  logBacklogState,
  logOnStateChange,
  normalizeDependencyName,
  recordReuseDecisions,
  rpcSetupProblem,
  stateHash,
  type TriageResult,
} from "./auto-terminologist-cycle.ts";
import {
  ALLERGEN_CLASSES,
  allergenClassForRequest,
  getAllergenClass,
  interpretDecisions,
  normalizeAllergenSubject,
  type AllergenClassDefinition,
} from "./allergen-class-definitions.ts";
import { buildEntryChecklist } from "./vsac-packet-checklist.ts";
import { EXCLUSION_CRITERIA_TEXT, composePurpose } from "./vsac-purpose-text.ts";
import { vsacSafeText } from "./vsac-safe-text.ts";
import {
  MAX_CODES,
  MAX_DEPENDENCY_IDS,
  RXNAV_BASE,
  httpJson,
  lookupRxNormRelease,
  makeHttpEnv,
  verifyRxNormCode,
  type FetchLike,
  type HttpEnv,
} from "./vsac-packet-verification.ts";
import type { MinimalUmlsClient } from "./value-set-registry.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

const ACTOR = "auto-terminologist";
const SCAN_LIMIT = 500;
const OPEN_STATUSES_EXCLUDED = "(rejected,withdrawn)";
const WIP_STATUSES = ["draft", "needs_clinical_decision"];
/** Classes built per cycle. */
const CLASS_LIMIT = 3;
const DEADLINE_MS = 60_000;
/** A class needs this much time left to start (a build is ~100 small requests). */
const MIN_TIME_LEFT_MS = 20_000;
const MAX_REQUESTS_PER_PACKET = 600;
const DEPENDENCY_SCAN_LIMIT = 1_000;
const MAX_RELATED = 5;
/** The QDM-style category a drug-allergy class is typed into VSAC with (same text the registry uses for RxNorm). */
const DATA_ELEMENT_SCOPE = "Medication, Administered or Medication, Order";
const HOLD_PREFIX = "Held for a person: ";

export type AllergenClassPacketOptions = {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  rxnavBase?: string;
  timeoutMs?: number;
  rateGapMs?: number;
  maxRequestsPerPacket?: number;
  deadlineMs?: number;
  /** Classes built per cycle (default 3). */
  limit?: number;
};

export type AllergenClassPacketResult = {
  /** awaiting_steward allergy requests that resolve to a registry class. */
  requests: number;
  /** Class packets inserted this cycle. */
  created: number;
  /** Requests answered by their class packet (the reuse decision is written once, then already on record). */
  reused: number;
  /** Decided packets whose answers were applied (codes rebuilt, verification reset). */
  applied: number;
  /** Packets moved to Ready to author. */
  advanced: number;
  /** Packets newly held at needs_clinical_decision for a person (broad or unrecognised answer). */
  held: number;
  /** Classes (or packets) that cannot be built because a member did not resolve: waiting for a person. */
  blocked: number;
  /** Lookups that could not conclude (RxNav trouble): nothing written, retried next cycle. */
  inconclusive: number;
  /** True when the steward's publish backlog was at the cap: nothing advanced. */
  backlogPaused: boolean;
  /** True when the WIP cap kept a class packet from being created. */
  atCapacity: boolean;
  errors: number;
  skipped?: string;
};

const EMPTY: AllergenClassPacketResult = {
  requests: 0,
  created: 0,
  reused: 0,
  applied: 0,
  advanced: 0,
  held: 0,
  blocked: 0,
  inconclusive: 0,
  backlogPaused: false,
  atCapacity: false,
  errors: 0,
};

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isObj = (v: unknown): v is AnyRow => !!v && typeof v === "object" && !Array.isArray(v);
const nameKey = (v: unknown): string =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const ms = (v: unknown): number | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const slugify = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");

/** `consumer_ref.class` of a packet row, or null. */
function classRefOf(consumerRef: unknown): AnyRow | null {
  const c = isObj(consumerRef) ? consumerRef.class : null;
  return isObj(c) ? c : null;
}

/** The registry class key a packet was built for, or "". */
export function classKeyOf(consumerRef: unknown): string {
  return str(classRefOf(consumerRef)?.key);
}

/* ------------------------------------------------------------------ */
/*  RxNav lookups (name -> IN, IN -> PIN / MIN, MIN -> its ingredients) */
/* ------------------------------------------------------------------ */

type Concept = { rxcui: string; name: string; tty: string };
type Step<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "inconclusive"; error: string }
  | { ok: false; kind: "blocked"; reason: string };

/** RxNav's candidate RxCUIs for a name (`rxcui.json?name=<n>&search=2`, best match). */
async function rxcuisForName(name: string, env: HttpEnv, base: string): Promise<Step<string[]>> {
  const r = await httpJson(`${base}/rxcui.json?name=${encodeURIComponent(name)}&search=2`, env);
  if (r.kind === "transient")
    return { ok: false, kind: "inconclusive", error: `RxNav name lookup: ${r.error}` };
  if (r.kind === "http")
    return {
      ok: false,
      kind: "inconclusive",
      error: `RxNav name lookup: unexpected HTTP ${r.status}`,
    };
  const group = isObj(r.body) ? r.body.idGroup : null;
  if (!isObj(group))
    return {
      ok: false,
      kind: "inconclusive",
      error: "RxNav name lookup: unexpected response shape (no idGroup)",
    };
  const ids = Array.isArray(group.rxnormId) ? group.rxnormId.map((x: unknown) => str(x)) : [];
  return { ok: true, value: ids.filter(Boolean).slice(0, MAX_RELATED) };
}

/**
 * A member NAME resolved to an active RxNorm ingredient. `rxcui` is a hint that must itself be that
 * ingredient (checked by name); without one the best-match candidates of RxNav are tried in order.
 * Anything that is not an active IN with exactly that name is not accepted: a brand, a dose form or a
 * look-alike never becomes a class member.
 */
async function resolveIngredient(
  member: { name: string; rxcui?: string },
  env: HttpEnv,
  base: string,
): Promise<Step<Concept>> {
  let candidates: string[];
  if (member.rxcui) candidates = [member.rxcui];
  else {
    const found = await rxcuisForName(member.name, env, base);
    if (!found.ok) return found;
    candidates = found.value;
  }
  if (candidates.length === 0)
    return {
      ok: false,
      kind: "blocked",
      reason: `"${member.name}" was not found in RxNorm: RxNav returned no concept for that name.`,
    };
  const why: string[] = [];
  for (const code of candidates) {
    const v = await verifyRxNormCode(code, env, base);
    if (v.outcome === "inconclusive") return { ok: false, kind: "inconclusive", error: v.error };
    if (v.outcome === "invalid") {
      why.push(`${code}: ${v.reason}`);
      continue;
    }
    if ((v.tty ?? "").toUpperCase() !== "IN") {
      why.push(
        `${code} is ${v.display || "a concept"} (TTY ${v.tty || "unknown"}), not an ingredient`,
      );
      continue;
    }
    if (nameKey(v.display) !== nameKey(member.name)) {
      why.push(`${code} is "${v.display}", not "${member.name}"`);
      continue;
    }
    return { ok: true, value: { rxcui: code, name: v.display ?? member.name, tty: "IN" } };
  }
  return {
    ok: false,
    kind: "blocked",
    reason:
      `"${member.name}" did not resolve to an active RxNorm ingredient (${why.join("; ")}).`.slice(
        0,
        400,
      ),
  };
}

/** Concepts of one term type related to an RxCUI (`/rxcui/<id>/related.json?tty=<tty>`), suppressed ones dropped. */
async function relatedConcepts(
  rxcui: string,
  tty: "PIN" | "MIN" | "IN",
  env: HttpEnv,
  base: string,
): Promise<Step<Concept[]>> {
  const r = await httpJson(`${base}/rxcui/${rxcui}/related.json?tty=${tty}`, env);
  if (r.kind === "transient")
    return { ok: false, kind: "inconclusive", error: `RxNav related ${tty} lookup: ${r.error}` };
  if (r.kind === "http")
    return {
      ok: false,
      kind: "inconclusive",
      error: `RxNav related ${tty} lookup: unexpected HTTP ${r.status}`,
    };
  const group = isObj(r.body) ? r.body.relatedGroup : null;
  if (!isObj(group))
    return {
      ok: false,
      kind: "inconclusive",
      error: `RxNav related ${tty} lookup: unexpected response shape (no relatedGroup)`,
    };
  const out: Concept[] = [];
  for (const g of Array.isArray(group.conceptGroup) ? group.conceptGroup : []) {
    if (!isObj(g) || str(g.tty).toUpperCase() !== tty) continue;
    for (const c of Array.isArray(g.conceptProperties) ? g.conceptProperties : []) {
      if (!isObj(c) || !str(c.rxcui) || !str(c.name)) continue;
      if (str(c.tty).toUpperCase() !== tty) continue;
      const suppress = str(c.suppress).toUpperCase();
      if (suppress && suppress !== "N") continue; // suppressed in RxNorm: never a member
      out.push({ rxcui: str(c.rxcui), name: str(c.name), tty });
    }
  }
  return { ok: true, value: out };
}

/**
 * The MIN rule (see the file comment), pure. `ingredients` are the combination's ingredients as RxNav
 * lists them; `members` the RxCUIs of the class members; `excluded` / `otherClass` are normalised names.
 */
export function evaluateCombination(
  ingredients: Array<{ rxcui: string; name: string }>,
  members: Set<string>,
  excluded: Set<string>,
  otherClass: Set<string>,
): { keep: true } | { keep: false; reason: string } {
  if (ingredients.length === 0)
    return { keep: false, reason: "its ingredient list could not be read, so it was not added" };
  if (!ingredients.some((i) => members.has(i.rxcui)))
    return { keep: false, reason: "it contains no member ingredient of this class" };
  for (const i of ingredients) {
    if (members.has(i.rxcui)) continue;
    const key = nameKey(i.name);
    if (excluded.has(key))
      return {
        keep: false,
        reason: `it contains ${i.name}, which this class deliberately leaves out`,
      };
    if (otherClass.has(key))
      return {
        keep: false,
        reason: `it contains ${i.name}, a member of a different allergy class`,
      };
  }
  return { keep: true };
}

type Built =
  | { kind: "ok"; codes: AnyRow[]; excluded: AnyRow[]; memberNames: string[] }
  | { kind: "blocked"; reason: string }
  | { kind: "inconclusive"; error: string };

/** Member names of every OTHER registry class (normalised): a combination with one of them is not ours. */
function otherClassNames(def: AllergenClassDefinition): Set<string> {
  const out = new Set<string>();
  for (const c of ALLERGEN_CLASSES) {
    if (c.key === def.key) continue;
    for (const m of c.members) out.add(nameKey(m));
    for (const cm of c.conditionalMembers) for (const m of cm.members) out.add(nameKey(m.name));
  }
  return out;
}

/**
 * The full code list of a class: member ingredients, their precise ingredients and (when the class says so)
 * the combinations that pass the MIN rule. `extra` are members added by a recorded decision. Never throws
 * for network trouble; a member that does not resolve BLOCKS the build (never silently dropped).
 */
export async function buildClassCodes(
  def: AllergenClassDefinition,
  extra: Array<{ name: string; rxcui: string }>,
  env: HttpEnv,
  base: string,
  nowIso: string,
  versionLabel: string,
): Promise<Built> {
  const wanted: Array<{ name: string; rxcui?: string }> = [
    ...def.members.map((name) => ({ name })),
    ...extra,
  ];
  const ins: Concept[] = [];
  const blocked: string[] = [];
  for (const m of wanted) {
    const r = await resolveIngredient(m, env, base);
    if (!r.ok) {
      if (r.kind === "inconclusive") return { kind: "inconclusive", error: r.error };
      blocked.push(r.reason);
      continue;
    }
    if (!ins.some((i) => i.rxcui === r.value.rxcui)) ins.push(r.value);
  }
  if (blocked.length > 0)
    return {
      kind: "blocked",
      reason: `A member of the ${def.title} class could not be resolved in RxNorm, so the class was not built: ${blocked.join(" ")}`,
    };

  const day = nowIso.slice(0, 10);
  const memberIds = new Set(ins.map((i) => i.rxcui));
  const pins = new Map<string, Concept & { of: string }>();
  const mins = new Map<string, Concept & { of: string }>();
  for (const i of ins) {
    const p = await relatedConcepts(i.rxcui, "PIN", env, base);
    if (!p.ok)
      return { kind: "inconclusive", error: p.kind === "inconclusive" ? p.error : p.reason };
    for (const c of p.value)
      if (!memberIds.has(c.rxcui) && !pins.has(c.rxcui)) pins.set(c.rxcui, { ...c, of: i.name });
    if (!def.includeCombinations) continue;
    const m = await relatedConcepts(i.rxcui, "MIN", env, base);
    if (!m.ok)
      return { kind: "inconclusive", error: m.kind === "inconclusive" ? m.error : m.reason };
    for (const c of m.value) if (!mins.has(c.rxcui)) mins.set(c.rxcui, { ...c, of: i.name });
  }

  const excludedNames = new Set(def.excludedIngredients.map(nameKey));
  const others = otherClassNames(def);
  const keptMins: Array<Concept & { with: string }> = [];
  const excluded: AnyRow[] = [];
  for (const c of [...mins.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const ing = await relatedConcepts(c.rxcui, "IN", env, base);
    if (!ing.ok)
      return { kind: "inconclusive", error: ing.kind === "inconclusive" ? ing.error : ing.reason };
    const verdict = evaluateCombination(ing.value, memberIds, excludedNames, others);
    if (verdict.keep) keptMins.push({ ...c, with: ing.value.map((i) => i.name).join(", ") });
    else
      excluded.push({
        code: c.rxcui,
        display: c.name,
        reason: vsacSafeText(`Combination left out: ${verdict.reason}.`),
      });
  }

  const codes: AnyRow[] = [
    ...ins.map((c) => ({
      code: c.rxcui,
      display: c.name,
      tty: "IN",
      validated: true,
      note: `Class member (ingredient), confirmed active in ${versionLabel} on ${day}.`,
    })),
    ...[...pins.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => ({
        code: c.rxcui,
        display: c.name,
        tty: "PIN",
        validated: true,
        note: `Precise ingredient (salt or ester form) of ${c.of}, read from ${versionLabel} on ${day}.`,
      })),
    ...keptMins.map((c) => ({
      code: c.rxcui,
      display: c.name,
      tty: "MIN",
      validated: true,
      note: `Combination of ${c.with}, read from ${versionLabel} on ${day}.`,
    })),
  ];
  if (codes.length > MAX_CODES)
    return {
      kind: "blocked",
      reason: `The ${def.title} class expands to ${codes.length} codes; only ${MAX_CODES} can be verified automatically, so a person must define it.`,
    };
  return { kind: "ok", codes, excluded, memberNames: ins.map((i) => i.name) };
}

/* ------------------------------------------------------------------ */
/*  The packet row                                                      */
/* ------------------------------------------------------------------ */

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The four purpose fields: the shared allergen templates, with the class's own inclusion and exclusion text. */
export function buildClassPurpose(
  def: AllergenClassDefinition,
  decided?: { inclusions: string[]; exclusions: string[] },
): Record<string, string> {
  const base = composePurpose({
    kind: "allergen",
    title: def.title,
    codeSystem: "RxNorm",
    codes: [],
    dataElementScope: DATA_ELEMENT_SCOPE,
  });
  const inclusion = [
    `Includes RxNorm ingredient (IN), precise ingredient (PIN)${def.includeCombinations ? " and multiple ingredient (MIN)" : ""} concepts for ${listNames(def.members)}.`,
    def.includeCombinations
      ? "A combination product is included when it contains at least one of these ingredients."
      : "",
    ...(decided?.inclusions ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  const exclusion = [
    EXCLUSION_CRITERIA_TEXT,
    ...def.staticExclusions,
    ...(decided?.exclusions ?? []),
  ].join(" ");
  return {
    clinical_focus: base.clinical_focus,
    data_element_scope: base.data_element_scope,
    inclusion_criteria: vsacSafeText(inclusion),
    exclusion_criteria: vsacSafeText(exclusion),
  };
}

type ClassRequest = { req: AnyRow; def: AllergenClassDefinition };

/** Pure: the vsac_authoring_packets row for a freshly built class. */
export function buildClassPacketRow(input: {
  def: AllergenClassDefinition;
  built: Extract<Built, { kind: "ok" }>;
  versionLabel: string;
  requests: AnyRow[];
  leadRequestId: string | null;
  impact: number;
  dependencies: Array<{ id: string; value_set_name: string }>;
}): AnyRow {
  const { def, built, versionLabel } = input;
  const title = vsacSafeText(def.title);
  const purpose = buildClassPurpose(def);
  const depIds = input.dependencies.map((d) => d.id).slice(0, MAX_DEPENDENCY_IDS);
  const consumer_ref = {
    class: { key: def.key, aliases: [...def.aliases] },
    dependency_names: [...new Set(input.dependencies.map((d) => d.value_set_name))],
    dependency_ids: depIds,
    files: [] as string[],
  };
  const clinical_questions = def.questions.map((q) => ({
    id: q.id,
    question: q.question,
    options: [...q.options],
    decision: null,
    rationale: null,
    decided_by: null,
    decided_at: null,
  }));
  const consumer = str(input.requests[0]?.requesting_consumer) || null;
  const notes = vsacSafeText(
    `Allergen class defined from the governed class registry (${def.key}), not from the drugs ordered for allergic patients. ${def.rationale} Members, precise ingredients and combinations are read from RxNorm through RxNav (${versionLabel}). A combination is kept when it contains a member ingredient and nothing the class leaves out or that belongs to a different allergy class; combinations left out are listed under excluded codes with the reason. Answer the clinical questions to sign off the definition: verification then runs again and the packet moves to Ready to author by itself.`,
  );
  const row = {
    slug: slugify(title) || def.key,
    request_id: input.leadRequestId,
    source: "auto",
    status: "needs_clinical_decision",
    priority: "high",
    patient_impact: Math.max(0, Math.trunc(input.impact)),
    title,
    consumer,
    consumer_ref,
    purpose,
    code_system: "RxNorm",
    code_system_version: versionLabel,
    definition_type: "extensional",
    codes: built.codes,
    excluded_codes: built.excluded,
    unverified_codes: [] as AnyRow[],
    reuse_candidates: [] as AnyRow[],
    clinical_questions,
    entry_checklist: [] as string[],
    notes,
  };
  row.entry_checklist = buildEntryChecklist({
    title,
    purpose,
    code_system: "RxNorm",
    code_system_version: versionLabel,
    definition_type: "extensional",
    codes: built.codes,
    excluded_codes: built.excluded,
    unverified_codes: [],
    reuse_candidates: [],
    clinical_questions,
    consumer_ref: { dependency_names: consumer_ref.dependency_names },
  });
  return row;
}

/** Unbound consumer dependencies whose (normalised) name equals one of the class's dependency names. */
export function matchClassDependencies(
  def: AllergenClassDefinition,
  rows: Array<{ id: string; value_set_name: string }>,
): Array<{ id: string; value_set_name: string }> {
  const wanted = new Set(def.dependencyNames.map(normalizeDependencyName).filter(Boolean));
  return rows.filter((d) => wanted.has(normalizeDependencyName(d.value_set_name)));
}

/* ------------------------------------------------------------------ */
/*  The pass                                                            */
/* ------------------------------------------------------------------ */

export async function runAllergenClassPacketPass(
  client: MinimalUmlsClient,
  opts: AllergenClassPacketOptions = {},
): Promise<AllergenClassPacketResult> {
  const result: AllergenClassPacketResult = { ...EMPTY };
  if (typeof client.rpc !== "function") return { ...result, skipped: "no-rpc" };
  const now = opts.now ?? (() => Date.now());
  const deadlineAt = now() + (opts.deadlineMs ?? DEADLINE_MS);
  const base = opts.rxnavBase ?? RXNAV_BASE;
  const stillOn = () => isAutomationEnabled(client);
  const stop = (skipped: string): AllergenClassPacketResult => ({ ...result, skipped });
  const time = () => new Date(now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const newEnv = () =>
    makeHttpEnv({
      fetchImpl: opts.fetchImpl,
      sleep: opts.sleep,
      now,
      timeoutMs: opts.timeoutMs,
      maxRequests: opts.maxRequestsPerPacket ?? MAX_REQUESTS_PER_PACKET,
      rateGapMs: opts.rateGapMs,
      deadlineAt,
    });

  /* ---- the allergy requests that resolve to a class ---------------------------------------- */
  const { data: reqRows, error: reqErr } = await client
    .from("terminology_requests")
    .select(
      "id, requesting_consumer, requested_name, priority, request_type, requested_at, related_mrn, status",
    )
    .eq("status", "awaiting_steward")
    .order("requested_at", { ascending: true })
    .limit(SCAN_LIMIT);
  if (reqErr || !Array.isArray(reqRows)) return stop("request-query-failed");
  const classRequests: ClassRequest[] = [];
  for (const r of reqRows as AnyRow[]) {
    if (r?.status !== "awaiting_steward") continue;
    if (String(r.request_type ?? "create").toLowerCase() === "deprecate") continue;
    const def = allergenClassForRequest(r.requested_name);
    if (def) classRequests.push({ req: r, def });
  }
  result.requests = classRequests.length;

  /* ---- packets: every non-terminal one, plus which requests hold a packet at all ----------- */
  const { data: pkRows, error: pkErr } = await client
    .from("vsac_authoring_packets")
    .select(
      "id, slug, request_id, source, status, title, patient_impact, consumer_ref, purpose, code_system, code_system_version, codes, excluded_codes, clinical_questions, verification_status, verified_at, notes, updated_at",
    )
    .not("status", "in", OPEN_STATUSES_EXCLUDED);
  if (pkErr || !Array.isArray(pkRows)) return stop("packet-lookup-failed");
  const packets = (pkRows as AnyRow[]).filter((p) => !["rejected", "withdrawn"].includes(p.status));
  const classPackets = new Map<string, AnyRow>();
  for (const p of packets) {
    const key = classKeyOf(p.consumer_ref);
    if (key && !classPackets.has(key)) classPackets.set(key, p);
  }
  // The partial unique index on request_id holds for EVERY status (a withdrawn junk draft still owns it).
  const hasPacket = new Set<string>();
  for (let i = 0; i < classRequests.length; i += 100) {
    const chunk = classRequests.slice(i, i + 100).map((c) => String(c.req.id));
    const { data, error } = await client
      .from("vsac_authoring_packets")
      .select("request_id")
      .in("request_id", chunk);
    if (error || !Array.isArray(data)) return stop("packet-lookup-failed");
    for (const p of data as AnyRow[]) hasPacket.add(String(p.request_id));
  }

  /** Re-read a packet right before a write: edited meanwhile -> write nothing, retry next cycle. */
  const unchangedSince = async (row: AnyRow): Promise<boolean> => {
    const { data: cur, error } = await client
      .from("vsac_authoring_packets")
      .select("id, status, updated_at")
      .eq("id", row.id)
      .maybeSingle();
    return !error && !!cur && cur.status === row.status && cur.updated_at === row.updated_at;
  };

  /* ---- 1. advance packets whose clinical questions are decided ------------------------------ */
  let backlog: { paused: boolean; budget: number } | null = null;
  const backlogState = async (): Promise<{ paused: boolean; budget: number }> => {
    if (backlog) return backlog;
    const { data, error } = await client
      .from("vsac_authoring_packets")
      .select("id")
      .in("status", PACKET_BACKLOG_STATUSES);
    if (error || !Array.isArray(data)) {
      result.errors += 1; // cannot tell how long the queue is: advance nothing this cycle
      return (backlog = { paused: true, budget: 0 });
    }
    const paused = data.length >= PACKET_BACKLOG_CAP;
    await logBacklogState(client, paused, data.length, time());
    return (backlog = { paused, budget: paused ? 0 : PACKET_ADVANCE_PER_CYCLE });
  };

  /** Keep ONE "Held for a person" line in notes; notes is not verified content, so this resets nothing. */
  const holdNote = async (row: AnyRow, def: AllergenClassDefinition, note: string) => {
    const line = `${HOLD_PREFIX}${vsacSafeText(note)}`;
    const lines = String(row.notes ?? "")
      .split("\n")
      .filter((l) => l.trim() !== "");
    if (lines.includes(line)) return;
    if (!(await unchangedSince(row))) return;
    const next = [...lines.filter((l) => !l.startsWith(HOLD_PREFIX)), line].join("\n");
    const wrote = await callPacketRpc(client, "packet_update_fields", {
      p_packet_id: row.id,
      p_patch: { notes: next },
      p_actor: ACTOR,
    });
    if (!wrote.ok) {
      result.errors += 1;
      console.warn("[auto-term] allergen class hold note failed", row.slug, wrote.message);
      return;
    }
    result.held += 1;
    await logActivity(client, {
      action: "allergen_class_packet_held",
      message: `${time()} — Class packet "${str(row.title)}" stays at needs clinical decision: ${vsacSafeText(note)}`,
      theme: def.title,
      codes_count: null,
    });
  };

  for (const row of classPackets.values()) {
    if (row.source !== "auto" || row.status !== "needs_clinical_decision") continue;
    const def = getAllergenClass(classKeyOf(row.consumer_ref));
    if (!def) continue;
    const questions: AnyRow[] = Array.isArray(row.clinical_questions) ? row.clinical_questions : [];
    if (questions.length === 0 || questions.some((q) => !str(q?.decision))) continue; // still undecided
    const outcome = interpretDecisions(def, questions);
    if (outcome.kind === "hold") {
      await holdNote(row, def, outcome.note);
      continue;
    }
    if (row.verification_status !== "passed") continue; // wait for the verification of the decided packet
    const cref = isObj(row.consumer_ref) ? (row.consumer_ref as AnyRow) : {};
    const cls = classRefOf(cref) ?? {};
    const applied = isObj(cls.applied) ? cls.applied : null;

    if (str(applied?.signature) !== outcome.signature) {
      /* apply the answers: rebuild the codes with the conditional members, reset verification */
      if (now() >= deadlineAt - MIN_TIME_LEFT_MS) continue;
      if (!(await stillOn())) return stop("automation-off");
      const env = newEnv();
      const nowIso = new Date(now()).toISOString();
      const rel = await lookupRxNormRelease(env, base);
      if (rel.kind === "inconclusive") {
        result.inconclusive += 1;
        continue;
      }
      const built = await buildClassCodes(def, outcome.extraMembers, env, base, nowIso, rel.label);
      if (built.kind === "inconclusive") {
        result.inconclusive += 1;
        continue;
      }
      if (built.kind === "blocked") {
        await holdNote(row, def, built.reason);
        result.blocked += 1;
        continue;
      }
      const purpose = buildClassPurpose(def, outcome);
      const notes = String(row.notes ?? "")
        .split("\n")
        .filter((l) => l.trim() !== "" && !l.startsWith(HOLD_PREFIX))
        .join("\n");
      const patch: AnyRow = {
        codes: built.codes,
        excluded_codes: built.excluded,
        code_system_version: rel.label,
        purpose,
        consumer_ref: {
          ...cref,
          class: { ...cls, applied: { signature: outcome.signature, at: nowIso } },
        },
        entry_checklist: buildEntryChecklist({
          title: str(row.title),
          purpose,
          code_system: "RxNorm",
          code_system_version: rel.label,
          definition_type: "extensional",
          codes: built.codes,
          excluded_codes: built.excluded,
          unverified_codes: [],
          reuse_candidates: [],
          clinical_questions: questions as never,
          consumer_ref: {
            dependency_names: Array.isArray(cref.dependency_names) ? cref.dependency_names : [],
          },
        }),
      };
      if (notes !== String(row.notes ?? "")) patch.notes = notes;
      if (!(await unchangedSince(row))) {
        result.inconclusive += 1;
        continue;
      }
      const wrote = await callPacketRpc(client, "packet_update_fields", {
        p_packet_id: row.id,
        p_patch: patch,
        p_actor: ACTOR,
      });
      if (!wrote.ok) {
        result.errors += 1;
        console.warn("[auto-term] allergen class apply failed", row.slug, wrote.message);
        const setup = rpcSetupProblem(wrote.code);
        if (setup) return stop(setup);
        continue;
      }
      result.applied += 1;
      await logActivity(client, {
        action: "allergen_class_packet_applied",
        message: `${time()} — Class packet "${str(row.title)}": the recorded answers were applied (${built.codes.length} code(s) in ${rel.label}). It is verified again, then moved to Ready to author.`,
        theme: def.title,
        codes_count: built.codes.length,
      });
      continue;
    }

    /* answers applied; verification must have passed AFTER the applying edit */
    const verifiedAt = ms(row.verified_at);
    const appliedAt = ms(applied?.at);
    if (verifiedAt === null || appliedAt === null || verifiedAt < appliedAt) continue;
    const state = await backlogState();
    result.backlogPaused = state.paused;
    if (state.budget <= 0 || result.advanced >= state.budget) continue;
    if (!(await stillOn())) return stop("automation-off");
    if (!(await unchangedSince(row))) {
      result.inconclusive += 1;
      continue;
    }
    const moved = await callPacketRpc(client, "packet_transition", {
      p_packet_id: row.id,
      p_to: "ready_to_author",
      p_actor: ACTOR,
      p_note: "Class definition signed off and verified",
    });
    if (!moved.ok) {
      result.errors += 1;
      console.warn("[auto-term] allergen class advance failed", row.slug, moved.message);
      const setup = rpcSetupProblem(moved.code);
      if (setup) return stop(setup);
      continue;
    }
    result.advanced += 1;
    await logActivity(client, {
      action: "allergen_class_packet_advanced",
      message: `${time()} — Class packet "${str(row.title)}": definition signed off and verified, moved to Ready to author.`,
      theme: def.title,
      codes_count: Array.isArray(row.codes) ? row.codes.length : null,
    });
  }

  /* ---- 2. build a packet for every class that has requests and no packet --------------------- */
  const byClass = new Map<string, ClassRequest[]>();
  for (const c of classRequests) {
    const list = byClass.get(c.def.key) ?? [];
    list.push(c);
    byClass.set(c.def.key, list);
  }
  const todo = [...byClass.entries()].filter(([key]) => !classPackets.has(key));
  if (todo.length > 0) {
    // Patient impact: distinct patients per request (the evidence table is UNIQUE per request+mrn).
    const mrns = new Map<string, Set<string>>();
    let evidenceOk = true;
    for (let i = 0; i < classRequests.length && evidenceOk; i += 100) {
      const chunk = classRequests.slice(i, i + 100).map((c) => String(c.req.id));
      const { data, error } = await client
        .from("terminology_request_evidence")
        .select("request_id, mrn")
        .in("request_id", chunk);
      if (error) evidenceOk = false;
      for (const e of (Array.isArray(data) ? data : []) as AnyRow[]) {
        const k = String(e.request_id);
        if (!mrns.has(k)) mrns.set(k, new Set());
        mrns.get(k)!.add(String(e.mrn));
      }
    }
    // WIP cap: open auto packets (draft / needs_clinical_decision) that are not waiting for a person.
    let openCount = packets.filter(
      (p) =>
        p.source === "auto" &&
        WIP_STATUSES.includes(p.status) &&
        !isPromotionBlocked(p.consumer_ref),
    ).length;
    let depsMemo: Promise<Step<Array<{ id: string; value_set_name: string }>>> | null = null;
    const loadDependencies = () => {
      depsMemo ??= (async (): Promise<Step<Array<{ id: string; value_set_name: string }>>> => {
        const { data, error } = await client
          .from("value_set_dependencies")
          .select("id, value_set_name")
          .is("value_set_id", null)
          .limit(DEPENDENCY_SCAN_LIMIT);
        if (error || !Array.isArray(data))
          return { ok: false, kind: "inconclusive", error: error?.message ?? "query failed" };
        return {
          ok: true,
          value: (data as AnyRow[])
            .filter((d) => d?.id && str(d.value_set_name))
            .map((d) => ({ id: String(d.id), value_set_name: str(d.value_set_name) })),
        };
      })();
      return depsMemo;
    };

    let built = 0;
    for (const [key, list] of todo) {
      if (!evidenceOk) {
        result.errors += 1;
        break;
      }
      if (built >= (opts.limit ?? CLASS_LIMIT)) break;
      if (now() >= deadlineAt - MIN_TIME_LEFT_MS) break;
      if (openCount >= PACKET_INTAKE.wipCap) {
        result.atCapacity = true;
        break;
      }
      if (!(await stillOn())) return stop("automation-off");
      const def = getAllergenClass(key)!;
      const lead = list.find((c) => !hasPacket.has(String(c.req.id)))?.req ?? null;

      const deps = await loadDependencies();
      if (!deps.ok) {
        result.inconclusive += 1;
        continue;
      }
      const env = newEnv();
      const nowIso = new Date(now()).toISOString();
      const rel = await lookupRxNormRelease(env, base);
      if (rel.kind === "inconclusive") {
        result.inconclusive += 1;
        continue;
      }
      const out = await buildClassCodes(def, [], env, base, nowIso, rel.label);
      if (out.kind === "inconclusive") {
        result.inconclusive += 1; // nothing written; the next cycle tries again
        continue;
      }
      if (out.kind === "blocked") {
        // No packet exists to carry the reason, so it is logged once per change on the oldest request.
        result.blocked += 1;
        const anchor = list[0].req;
        const { data: cur } = await client
          .from("terminology_requests")
          .select("id, last_logged_state_hash")
          .eq("id", anchor.id)
          .maybeSingle();
        await logOnStateChange(
          client,
          String(anchor.id),
          cur?.last_logged_state_hash,
          stateHash("allergen-class-blocked", def.key, out.reason),
          {
            action: "allergen_class_blocked",
            message: `${time()} — Allergen class "${def.title}" was not built: ${vsacSafeText(out.reason)} A person must resolve it.`,
            theme: def.title,
            codes_count: null,
          },
        );
        continue;
      }

      const impact = Math.max(
        0,
        ...list.map(({ req }) => {
          const distinct = mrns.get(String(req.id))?.size ?? 0;
          return distinct > 0 ? distinct : req.related_mrn ? 1 : 0;
        }),
      );
      const matched = matchClassDependencies(def, deps.value);
      const buildRow = (requestId: string | null) =>
        buildClassPacketRow({
          def,
          built: out,
          versionLabel: rel.label,
          requests: list.map((c) => c.req),
          leadRequestId: requestId,
          impact,
          dependencies: matched,
        });
      let row = buildRow(lead ? String(lead.id) : null);
      let ins = await client.from("vsac_authoring_packets").insert(row).select("id, slug").single();
      if (ins.error?.code === "23505" && row.request_id) {
        // the request got a packet meanwhile (or the slug is taken): one retry detached from the request
        row = buildRow(null);
        ins = await client.from("vsac_authoring_packets").insert(row).select("id, slug").single();
      }
      if (ins.error || !ins.data) {
        if (ins.error?.code === "23505") continue; // the class packet already exists: done
        result.errors += 1;
        console.warn(
          "[auto-term] allergen class insert failed",
          key,
          ins.error?.message ?? ins.error,
        );
        if (ins.error?.code === "42501") return stop("no-write-access");
        continue;
      }
      built += 1;
      openCount += 1;
      result.created += 1;
      classPackets.set(key, { ...row, id: ins.data.id, status: "needs_clinical_decision" });
      const { error: auditErr } = await client.from("audit_events").insert({
        data_context: `vsac_packet:${ins.data.slug}`,
        operation: "created",
        actor: ACTOR,
        notes: `Allergen class "${def.title}" defined from the class registry (${def.key}) and RxNorm ${rel.label}.`,
        detail: {
          kind: "allergen_class",
          class_key: def.key,
          packet_id: ins.data.id,
          source: "auto",
          status: "needs_clinical_decision",
          version: 1,
          request_id: row.request_id,
          codes: row.codes.length,
          excluded_codes: row.excluded_codes.length,
        },
      });
      if (auditErr)
        console.warn(
          "[auto-term] allergen class audit insert failed",
          ins.data.slug,
          auditErr.message,
        );
      await logActivity(client, {
        action: "allergen_class_packet_created",
        message: `${time()} — Defined allergen class "${row.title}" from RxNorm (${rel.label}): ${row.codes.length} code(s), ${row.excluded_codes.length} combination(s) left out, ${row.clinical_questions.length} clinical question(s) for a person. The drugs ordered for allergic patients were not used.`,
        theme: def.title,
        codes_count: row.codes.length,
      });
    }
  }

  /* ---- 3. a request for any other drug of a class that has a packet is answered by it -------- */
  const triage = new Map<string, TriageResult>();
  const reuseReqs: AnyRow[] = [];
  for (const c of classRequests) {
    const packet = classPackets.get(c.def.key);
    if (!packet || hasPacket.has(String(c.req.id))) continue;
    // the packet this very cycle created is attached to its lead request, which then has a packet
    if (packet.request_id && String(packet.request_id) === String(c.req.id)) continue;
    const subject = normalizeAllergenSubject(c.req.requested_name);
    triage.set(String(c.req.id), {
      disposition: "reuse",
      addCodes: [],
      candidates: [],
      reason: vsacSafeText(
        `Covered by authoring packet '${str(packet.title)}' (allergen class ${c.def.key}, ${str(packet.status).replace(/_/g, " ")}): a drug-allergy class is defined once from RxNorm, so the request for '${subject}' is answered by it.`,
      ),
    });
    reuseReqs.push(c.req);
  }
  if (reuseReqs.length > 0) {
    const w = await recordReuseDecisions(client, reuseReqs, triage);
    result.errors += w.errors;
    if (w.skipped) return stop(w.skipped);
    result.reused = reuseReqs.length;
  }
  return result;
}
