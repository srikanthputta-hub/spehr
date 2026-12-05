/**
 * Concept-level guardrails for SNOMED CT needs: "is this concept already inside a value set that exists?",
 * and "is this concept the kind of thing a condition value set is made of?".
 * --------------------------------------------------------------------------------------------------------
 * Why this exists (live incident, 2026-12-05). With no limits the pipeline sent 39 auto drafts to To author
 * in one night and every one was authored in VSAC. A hierarchy check (CodeSystem/$subsumes) then found an
 * exact duplicate (two sets with the same root), sets wholly contained in another authored set (Retrosternal
 * pain, Crushing chest pain and Radiating chest pain inside Chest pain), a wrong-type concept ("Pressure -
 * physical agent", FSN tag "(physical force)") and many one- or two-concept symptom fragments. The
 * name-matching coverage in `auto-terminologist-cycle.ts` cannot see any of that: it compares WORDS, and
 * "Fever" is a descendant of "Body temperature above reference range" without sharing one.
 *
 * What it does (pure logic over a mockable FHIR client; no Supabase, no framework):
 *  - `checkCodesCovered`: a concept C is COVERED when an existing coverage entry (a published library set or
 *    a packet that is ready to author / being authored / submitted / published / imported / bound) holds it:
 *      same root:   the entry's rule root R equals C                     (no request)
 *      member:      C is one of the extensional codes of a CONDITION-kind entry (no request);
 *                   a cohort or any other kind of set never covers by listing the code
 *      under root:  `$subsumes(R, C)` says R subsumes C, i.e. C is a descendant of R   (one request)
 *    Direction matters. `CodeSystem/$subsumes?codeA=R&codeB=C` answers "subsumes" when A is the ANCESTOR of B
 *    and "subsumed-by" when A is a descendant of B. So "subsumes" / "equivalent" mean C is covered, and
 *    "subsumed-by" means the candidate C is BROADER than the existing set (C contains R): that is NOT
 *    coverage (the broader set is a legitimate larger set) but it is an overlap a person should see, so it
 *    comes back as a note.
 *  - Bounded: at most MAX_COVERAGE_CHECKS_PER_NEED hierarchy requests per concept (the closest entries by
 *    name first), at most COVERAGE_CONCURRENCY in flight, every answer cached for the life of the client
 *    (one pass), and the shared HttpEnv's request budget and deadline apply.
 *  - A network error, a 5xx or a 429 is INCONCLUSIVE, never "not covered": the caller writes nothing and
 *    retries next cycle. A covering entry that was found is final even if other lookups failed.
 *  - `eligibility*`: the thresholds and the semantic-tag allow-list for condition value sets.
 *
 * Reuses the verification module's FHIR source (the same terminology server, timeouts, request budget and
 * SNOMED version URI as the verification and promotion passes), so it runs unchanged in Deno and Node.
 */
import {
  fhirNotFound,
  httpJson,
  SCTID_RE,
  type HttpEnv,
  type SnomedResolver,
} from "./vsac-packet-verification.ts";

/* ------------------------------------------------------------------ */
/*  Thresholds                                                         */
/* ------------------------------------------------------------------ */

/**
 * A "descendants and self of one root" condition rule must expand to at least this many concepts. The
 * incident's 1-2 concept symptom fragments (Throbbing pain, Dull pain, Chill, Slurred speech) are not
 * value sets: nothing in the app keys a rule off them, and each one costs a person a VSAC authoring and a
 * steward publication. A smaller rule is BLOCKED for a person to decide whether it belongs in a larger set.
 */
export const MIN_RULE_EXPANSION = 5;
/**
 * An EXTENSIONAL condition set needs at least this many confirmed codes. One or two codes is a single
 * concept (or a pair) that a descendant rule over its parent would express better and keep current.
 */
export const MIN_EXTENSIONAL_CODES = 3;
/** Hierarchy requests per concept: the closest (by name) coverage entries that have a rule root. */
export const MAX_COVERAGE_CHECKS_PER_NEED = 60;
/** Hierarchy requests in flight at once. */
export const COVERAGE_CONCURRENCY = 6;
/** An extensional packet is judged on at most this many of its codes (all must be covered to be covered). */
export const MAX_EXTENSIONAL_CODES_CHECKED = 10;
/** Consecutive transient failures after which a client stops calling the server for the rest of the pass. */
export const COVERAGE_BREAKER = 5;
/**
 * FSN semantic tags a condition value set may be made of. Anything else ((physical force), (event),
 * (procedure), (substance), (morphologic abnormality), ...) is not a condition.
 */
export const CONDITION_CONCEPT_TAGS: readonly string[] = ["disorder", "finding", "disease"];

const SNOMED_SYSTEM = "http://snomed.info/sct";
/** The SNOMED CT designation use code of a fully specified name. */
const FSN_USE_CODE = "900000000000003001";

/* ------------------------------------------------------------------ */
/*  FHIR client                                                        */
/* ------------------------------------------------------------------ */

export type SubsumesOutcome = "equivalent" | "subsumes" | "subsumed-by" | "not-subsumed";
export type FhirResult<T> = { ok: true; value: T } | { ok: false; error: string };

export type ConceptFhirClient = {
  /**
   * `CodeSystem/$subsumes` with codeA = `ancestorCandidate`, codeB = `code`:
   * "subsumes" = A is an ancestor of B, "subsumed-by" = A is a descendant of B.
   */
  subsumes(
    ancestorCandidate: string,
    code: string,
    env: HttpEnv,
  ): Promise<FhirResult<SubsumesOutcome>>;
  /** The FSN semantic tag ("finding", "physical force", ...), lower case, or null when none was found. */
  semanticTag(
    code: string,
    env: HttpEnv,
  ): Promise<FhirResult<{ tag: string | null; fsn: string | null }>>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;
const isRec = (v: unknown): v is AnyRec => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const SUBSUMES_OUTCOMES: readonly string[] = [
  "equivalent",
  "subsumes",
  "subsumed-by",
  "not-subsumed",
];

/** Parameters.outcome of a CodeSystem/$subsumes answer, or null when the body is not one. */
export function parseSubsumesOutcome(body: unknown): SubsumesOutcome | null {
  if (!isRec(body) || body.resourceType !== "Parameters" || !Array.isArray(body.parameter))
    return null;
  for (const p of body.parameter) {
    if (isRec(p) && p.name === "outcome" && SUBSUMES_OUTCOMES.includes(text(p.valueCode)))
      return text(p.valueCode) as SubsumesOutcome;
  }
  return null;
}

/**
 * The fully specified name of a CodeSystem/$lookup?property=designation answer and its semantic tag. The FSN
 * is the designation whose text ENDS with a tag in parentheses ("Chest pain (finding)"); when several end
 * that way, the one whose `use` is the FSN code wins. Null when no designation carries a tag.
 */
export function parseFsnTag(body: unknown): { tag: string | null; fsn: string | null } {
  const none = { tag: null, fsn: null };
  if (!isRec(body) || body.resourceType !== "Parameters" || !Array.isArray(body.parameter))
    return none;
  const found: Array<{ value: string; tag: string; isFsn: boolean }> = [];
  for (const p of body.parameter) {
    if (!isRec(p) || p.name !== "designation" || !Array.isArray(p.part)) continue;
    let value = "";
    let use = "";
    for (const part of p.part) {
      if (!isRec(part)) continue;
      if (part.name === "value") value = text(part.valueString);
      if (part.name === "use" && isRec(part.valueCoding)) use = text(part.valueCoding.code);
    }
    const m = /\(([^()]+)\)\s*$/.exec(value);
    if (m) found.push({ value, tag: m[1].trim().toLowerCase(), isFsn: use === FSN_USE_CODE });
  }
  const best = found.find((f) => f.isFsn) ?? found[0];
  return best ? { tag: best.tag, fsn: best.value } : none;
}

/**
 * A FHIR-backed client for the verification module's SNOMED source. The source (and so the terminology
 * server and its SNOMED version URI) is resolved lazily, once, by the same resolver the verification and
 * promotion passes use. Conclusive answers are cached; failures are not (the next caller may have a
 * bigger budget), but COVERAGE_BREAKER consecutive transient failures stop further requests this pass.
 */
export function createConceptFhirClient(resolver: SnomedResolver): ConceptFhirClient {
  const subsumesCache = new Map<string, Promise<FhirResult<SubsumesOutcome>>>();
  const tagCache = new Map<
    string,
    Promise<FhirResult<{ tag: string | null; fsn: string | null }>>
  >();
  let transientRun = 0;

  const source = async (env: HttpEnv): Promise<FhirResult<{ base: string; version: string }>> => {
    const r = await resolver.resolve(env);
    if (!r.ok) return { ok: false, error: r.error };
    if (!r.source.base)
      return {
        ok: false,
        error:
          "the available SNOMED CT source cannot answer hierarchy questions (no FHIR terminology server)",
      };
    if (!/^http:\/\/snomed\.info\/sct\/\d+\/version\/\d{8}$/.test(r.source.version))
      return {
        ok: false,
        error: `the terminology server did not report a SNOMED CT version URI (${r.source.version})`,
      };
    return { ok: true, value: { base: r.source.base, version: r.source.version } };
  };

  /** One request: transient trouble -> failure; a not-found answer -> `notFound`; else the body. */
  const call = async (
    url: string,
    env: HttpEnv,
    what: string,
  ): Promise<
    { kind: "ok"; body: unknown } | { kind: "notFound" } | { kind: "error"; error: string }
  > => {
    if (transientRun >= COVERAGE_BREAKER)
      return {
        kind: "error",
        error: `${what}: the terminology server kept failing, not asked again this cycle`,
      };
    const r = await httpJson(url, env, { Accept: "application/fhir+json" });
    if (r.kind === "transient") {
      transientRun += 1;
      return { kind: "error", error: `${what}: ${r.error}` };
    }
    transientRun = 0;
    if (r.kind === "http") {
      if (fhirNotFound(r.status, r.body)) return { kind: "notFound" };
      return { kind: "error", error: `${what}: unexpected HTTP ${r.status}` };
    }
    return { kind: "ok", body: r.body };
  };

  const cached = <T>(
    cache: Map<string, Promise<FhirResult<T>>>,
    key: string,
    run: () => Promise<FhirResult<T>>,
  ): Promise<FhirResult<T>> => {
    const hit = cache.get(key);
    if (hit) return hit;
    const p = run().then((r) => {
      if (!r.ok) cache.delete(key); // only conclusive answers stay cached
      return r;
    });
    cache.set(key, p);
    return p;
  };

  return {
    subsumes(a, b, env) {
      return cached(subsumesCache, `${a}|${b}`, async () => {
        const src = await source(env);
        if (!src.ok) return src;
        const url = `${src.value.base}/CodeSystem/$subsumes?system=${encodeURIComponent(SNOMED_SYSTEM)}&version=${encodeURIComponent(src.value.version)}&codeA=${encodeURIComponent(a)}&codeB=${encodeURIComponent(b)}`;
        const r = await call(url, env, "SNOMED subsumes");
        if (r.kind === "error") return { ok: false, error: r.error };
        // A concept the release does not know cannot be shown to contain or be contained: no evidence.
        if (r.kind === "notFound") return { ok: true, value: "not-subsumed" };
        const outcome = parseSubsumesOutcome(r.body);
        return outcome
          ? { ok: true, value: outcome }
          : {
              ok: false,
              error: "SNOMED subsumes: unexpected response shape (no Parameters.outcome)",
            };
      });
    },
    semanticTag(code, env) {
      return cached(tagCache, code, async () => {
        const src = await source(env);
        if (!src.ok) return src;
        const url = `${src.value.base}/CodeSystem/$lookup?system=${encodeURIComponent(SNOMED_SYSTEM)}&code=${encodeURIComponent(code)}&property=designation`;
        const r = await call(url, env, "SNOMED designation lookup");
        if (r.kind === "error") return { ok: false, error: r.error };
        if (r.kind === "notFound") return { ok: true, value: { tag: null, fsn: null } };
        return { ok: true, value: parseFsnTag(r.body) };
      });
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Coverage                                                           */
/* ------------------------------------------------------------------ */

/** What the check needs of a coverage entry (`CoverageEntry` in the cycle file is assignable to it). */
export type ConceptEntry = {
  name: string;
  source: "library" | "packet";
  vocabulary?: string | null;
  oid?: string | null;
  /** The request an authoring packet was drafted from; used to ignore a request's own packet. */
  requestId?: string | null;
  /** The packet's own id (an entry from a packet only). */
  packetId?: string | null;
  status?: string | null;
  /** SNOMED CT rule root of a "descendants and self of one root" set (consumer_ref.rule.code). */
  ruleRoot?: string | null;
  /**
   * The kind of need the set answers (purposeKindOf). Listing a concept covers it ONLY in a "condition"
   * set: a cohort (High Acuity ED Presentations), a drug or allergy set, or a library row with no purpose
   * kind merely contains the code and is not a value set for that concept (#112).
   */
  purposeKind?: string | null;
  codes: Array<{ code?: unknown; display?: string }>;
};

export type CoverageVia = "same-root" | "under-root" | "member";

export type ConceptOverlap = {
  entry: ConceptEntry;
  root: string;
  code: string;
  /** The existing set, in the shape of a packet reuse candidate. */
  candidate: { name: string; oid: string | null; source: "library" | "packet"; note: string };
};

export type ConceptCoverageVerdict =
  | {
      kind: "covered";
      code: string;
      entry: ConceptEntry;
      via: CoverageVia;
      /** The rule root the concept sits under (same-root / under-root); null for a member. */
      root: string | null;
      /** "Concept <C> is contained in <entry> (<root>)" */
      reason: string;
    }
  | { kind: "clear"; overlaps: ConceptOverlap[] }
  | { kind: "inconclusive"; error: string };

const isSnomedVocabulary = (v: unknown): boolean => /snomed/i.test(String(v ?? ""));
const EXCLUDED_STATUSES = new Set(["withdrawn", "rejected"]);

function nameWords(name: string): Set<string> {
  return new Set(
    String(name ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
      .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

/** How many words a coverage entry's name shares with the need's name. Used only to rank. */
function closeness(entryName: string, need: Set<string>): number {
  let n = 0;
  for (const w of nameWords(entryName)) if (need.has(w)) n += 1;
  return n;
}

export type CheckOptions = {
  client: ConceptFhirClient;
  env: HttpEnv;
  entries: ConceptEntry[];
  /** The request whose packet is being drafted/promoted: its own packet never covers it. */
  ownRequestId?: string | null;
  ownPacketId?: string | null;
  /** The need's name (a display or title), to rank the entries to check. */
  needName?: string;
  maxChecks?: number;
  concurrency?: number;
};

const describeVia = (via: CoverageVia, code: string, root: string | null): string =>
  via === "member" ? "listed in its codes" : (root ?? code);

/**
 * Is ONE SNOMED concept already inside an existing value set? See the file comment for the three ways it
 * can be, the `$subsumes` direction and the bounds. Never throws.
 */
export async function checkConceptCovered(
  code: string,
  opts: CheckOptions,
): Promise<ConceptCoverageVerdict> {
  if (!SCTID_RE.test(code)) return { kind: "clear", overlaps: [] };
  const need = nameWords(opts.needName ?? "");
  const candidates = opts.entries
    .filter(
      (e) =>
        isSnomedVocabulary(e.vocabulary) &&
        !EXCLUDED_STATUSES.has(String(e.status ?? "")) &&
        !(opts.ownRequestId && e.requestId && e.requestId === opts.ownRequestId) &&
        !(opts.ownPacketId && e.packetId && e.packetId === opts.ownPacketId),
    )
    .map((entry) => ({ entry, score: closeness(entry.name, need) }))
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .map((x) => x.entry);

  const covered = (entry: ConceptEntry, via: CoverageVia, root: string | null) => ({
    kind: "covered" as const,
    code,
    entry,
    via,
    root,
    reason: `Concept ${code} is contained in ${entry.name} (${describeVia(via, code, root)})`,
  });

  // 1. No request needed: the same root, or a listed member.
  for (const e of candidates) {
    if (e.ruleRoot && e.ruleRoot === code) return covered(e, "same-root", e.ruleRoot);
    if (e.purposeKind === "condition" && e.codes.some((c) => text(c?.code) === code))
      return covered(e, "member", null);
  }

  // 2. Is C a descendant of an entry's rule root? One $subsumes(R, C) request each, closest entries first.
  const rooted = candidates
    .filter(
      (e): e is ConceptEntry & { ruleRoot: string } => !!e.ruleRoot && SCTID_RE.test(e.ruleRoot),
    )
    .slice(0, opts.maxChecks ?? MAX_COVERAGE_CHECKS_PER_NEED);
  const answers = new Map<number, FhirResult<SubsumesOutcome>>();
  let next = 0;
  let found = false;
  const worker = async () => {
    while (!found) {
      const i = next++;
      if (i >= rooted.length) return;
      let r: FhirResult<SubsumesOutcome>;
      try {
        r = await opts.client.subsumes(rooted[i].ruleRoot, code, opts.env);
      } catch (e) {
        r = { ok: false, error: `SNOMED subsumes: ${e instanceof Error ? e.message : String(e)}` };
      }
      answers.set(i, r);
      if (r.ok && (r.value === "subsumes" || r.value === "equivalent")) found = true;
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(opts.concurrency ?? COVERAGE_CONCURRENCY, rooted.length) },
      worker,
    ),
  );

  const overlaps: ConceptOverlap[] = [];
  let failure: string | null = null;
  for (let i = 0; i < rooted.length; i++) {
    const r = answers.get(i);
    if (!r) continue;
    if (!r.ok) {
      failure ??= r.error;
      continue;
    }
    const e = rooted[i];
    if (r.value === "subsumes" || r.value === "equivalent")
      return covered(e, "under-root", e.ruleRoot);
    if (r.value === "subsumed-by")
      overlaps.push({
        entry: e,
        root: e.ruleRoot,
        code,
        candidate: {
          name: e.name,
          oid: e.oid ?? null,
          source: e.source,
          note: `Overlap: this need (concept ${code}) is broader than the existing set ${e.name} (${e.ruleRoot}), which sits inside it. Not covered, but a person should check that the larger set is wanted alongside it.`,
        },
      });
  }
  if (failure) return { kind: "inconclusive", error: failure };
  return { kind: "clear", overlaps };
}

/**
 * A need made of one or several concepts: it is covered only when EVERY concept is (a set wholly inside
 * other sets adds nothing). Stops at the first concept that is not covered; any inconclusive concept before
 * that makes the whole answer inconclusive. At most MAX_EXTENSIONAL_CODES_CHECKED concepts are examined.
 */
export async function checkCodesCovered(
  codes: string[],
  opts: CheckOptions,
): Promise<ConceptCoverageVerdict> {
  const list = [...new Set(codes.map((c) => c.trim()).filter(Boolean))].slice(
    0,
    MAX_EXTENSIONAL_CODES_CHECKED,
  );
  if (list.length === 0) return { kind: "clear", overlaps: [] };
  let first: ConceptCoverageVerdict | null = null;
  for (const code of list) {
    const v = await checkConceptCovered(code, opts);
    if (v.kind === "inconclusive") return v;
    if (v.kind === "clear") return v;
    first ??= v;
  }
  return first as ConceptCoverageVerdict;
}

/* ------------------------------------------------------------------ */
/*  Eligibility                                                        */
/* ------------------------------------------------------------------ */

export type Eligibility = { ok: true } | { ok: false; reason: string };

/** A condition value set is made of disorders, findings and diseases; any other FSN tag is not a condition. */
export function evaluateConditionTag(tag: string | null): Eligibility {
  const t = (tag ?? "").trim().toLowerCase();
  if (CONDITION_CONCEPT_TAGS.includes(t)) return { ok: true };
  return { ok: false, reason: `concept type '${t || "unknown"}' is not a condition` };
}

/** A descendant-or-self rule below MIN_RULE_EXPANSION concepts is too small to be a value set. */
export function evaluateRuleExpansion(total: number): Eligibility {
  if (total >= MIN_RULE_EXPANSION) return { ok: true };
  return {
    ok: false,
    reason: `too small to be a value set: ${total} concept(s); a person should decide whether it belongs in a larger set`,
  };
}

/** An extensional condition set needs MIN_EXTENSIONAL_CODES confirmed codes. */
export function evaluateExtensionalSize(confirmed: number): Eligibility {
  if (confirmed >= MIN_EXTENSIONAL_CODES) return { ok: true };
  return {
    ok: false,
    reason: "single-concept set; a descendant rule would be better; needs a person",
  };
}
