/**
 * Background verification of VSAC authoring packets (Phase 1b).
 * --------------------------------------------------------------
 * Why this exists: the owner's browser agent (Claude in Chrome) reads the
 * dashboard and authors value sets in the VSAC Authoring Tool, and does NOT
 * cross-verify. So every check happens here, in the background, and only a
 * packet that PASSED all of them is ever offered as work to do.
 *
 * HARD RULES (do not weaken; the tests pin each one):
 *  - Deterministic. No LLM anywhere. The packet's own `validated: true` flag is
 *    NOT evidence; every code is looked up in an authoritative source:
 *      RxNorm    -> RxNav REST (https://rxnav.nlm.nih.gov/REST)
 *      SNOMED CT -> a public FHIR terminology server (CodeSystem/$lookup) or,
 *                   as a fallback when a UMLS key is configured, the UMLS UTS
 *                   search API (the same endpoint the `umls-proxy` function uses).
 *      ICD-10-CM, LOINC, MedDRA, HCPCS, CPT
 *                -> the UMLS UTS source-concept lookup (needs a UMLS key; see
 *                   `umlsCodeSource`). A key that is not licensed for a source is
 *                   neither a pass nor a fail: the packet stays pending.
 *  - `passed` ONLY when every check affirmatively succeeds. Network errors,
 *    timeouts, HTTP 429/5xx, unparseable bodies, an exhausted request budget and
 *    a terminology server that cannot be calibrated are INCONCLUSIVE: the caller
 *    keeps the packet `pending`, records `last_error`, and retries next cycle.
 *    A transient problem is never `failed` and never `passed`.
 *  - A definitive negative answer (code unknown or inactive in the source,
 *    wrong tty, duplicate, ...) beats an inconclusive one elsewhere: the packet
 *    is `failed`, because it cannot pass whatever the other lookups say.
 *  - Display-text differences are WARNINGS (recorded, never fail a packet).
 *  - Bounded: at most MAX_CODES codes per packet, a request budget, a per-request
 *    timeout, a small worker pool, and a spacing between request starts (RxNav
 *    asks for <= 20 requests per second per IP).
 *
 * Pure of Supabase: the database reads it needs (consumer dependencies, the
 * published value-set names) are injected, so the module is unit-testable with a
 * mocked `fetch` and runs unchanged in Deno (edge function) and Node (vitest).
 */

import { readRequirement } from "./requirement-packets.ts";
import { readAuthoredContent } from "./requirement-content.ts";
import { describeUnpublishablePurpose } from "./vsac-purpose-text.ts";
import { describeVsacUnsafeText } from "./vsac-safe-text.ts";

/* ------------------------------------------------------------------ */
/*  Public types                                                       */
/* ------------------------------------------------------------------ */

export type CheckSeverity = "error" | "warning";
export type VerificationCheck = {
  name: string;
  ok: boolean;
  severity: CheckSeverity;
  detail: string;
};
export type Verification = {
  checked_at: string;
  versions: { rxnorm?: string; snomed?: string; umls?: string };
  /** Which authoritative source answered, e.g. {rxnorm:"RxNav REST ...", snomed:"FHIR terminology server ..."}. */
  sources: { rxnorm?: string; snomed?: string; umls?: string };
  checks: VerificationCheck[];
  failures: string[];
  warnings: string[];
  last_error?: string;
};

/** The packet columns verification reads. */
export type PacketForVerification = {
  title?: unknown;
  consumer_ref?: unknown;
  purpose?: unknown;
  code_system?: unknown;
  code_system_version?: unknown;
  definition_type?: unknown;
  grouping_oids?: unknown;
  codes?: unknown;
  excluded_codes?: unknown;
  clinical_questions?: unknown;
  vsac_oid?: unknown;
  /** Distinct patients behind the request; >= DEMAND_JUSTIFIED_MIN_PATIENTS justifies a packet with no consumer. */
  patient_impact?: unknown;
};

export type VerifyOutcome =
  | { kind: "passed"; verification: Verification }
  | { kind: "failed"; verification: Verification }
  | { kind: "inconclusive"; error: string; checks: VerificationCheck[] };

export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export type DependencyLookup = (
  ids: string[],
) => Promise<{ ok: true; found: string[] } | { ok: false; error: string }>;

export type PublishedValueSetName = { name: string; oid: string | null };
/** A published value set's member codes, for the "already covered exactly" check of authored requirement content. */
export type PublishedCodeSet = { name: string; oid: string | null; codes: string[] };

export type HttpEnv = {
  fetchImpl: FetchLike;
  sleep: (ms: number) => Promise<void>;
  /** Per-request timeout. */
  timeoutMs: number;
  /** Shared across everything one verification run does; null = unlimited (tests). */
  budget: { remaining: number } | null;
  /** Minimum gap between request starts, ms. */
  rateGapMs: number;
  /** Wall-clock deadline (ms since epoch) after which no new request starts; null = none. */
  deadlineAt: number | null;
  now: () => number;
  /** Internal: when the next request may start. */
  nextSlotAt: { at: number };
};

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

export const RXNAV_BASE = "https://rxnav.nlm.nih.gov/REST";
export const DEFAULT_SNOMED_FHIR_BASE = "https://tx.fhir.org/r4";
const UTS_BASE = "https://uts-ws.nlm.nih.gov/rest";
const SNOMED_SYSTEM = "http://snomed.info/sct";
/** SNOMED CT root concept: always active; used to calibrate a terminology source. */
const SNOMED_CANARY = "138875005";

export const MAX_CODES = 400;
export const MAX_DEPENDENCY_IDS = 100;
/**
 * A packet with no registered consumer dependency is still justified when at least this many distinct
 * patients need it. Deliberately a COPY of `PACKET_INTAKE.sweepMinPatients` in auto-terminologist-cycle.ts
 * (that file imports this one, so it cannot be imported here); a test pins the two together.
 */
export const DEMAND_JUSTIFIED_MIN_PATIENTS = 10;
/** An intensional SNOMED rule is verifiable when its expansion has 1..5000 concepts. */
export const INTENSIONAL_EXPANSION_MIN = 1;
export const INTENSIONAL_EXPANSION_MAX = 5000;
/** The International edition's module id: the only edition whose label we write as "International". */
export const SNOMED_INTERNATIONAL_MODULE = "900000000000207008";
const WORKERS = 4;
const MAX_LISTED = 25;
const PURPOSE_FIELDS = [
  "clinical_focus",
  "data_element_scope",
  "inclusion_criteria",
  "exclusion_criteria",
] as const;

/* ------------------------------------------------------------------ */
/*  Small pure helpers                                                 */
/* ------------------------------------------------------------------ */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

function isRec(v: unknown): v is AnyRec {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function s(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export type CodeSystemKind = "rxnorm" | "snomed" | "other";

/** Map the free-text code_system label to a verifiable system. */
export function classifyCodeSystem(label: unknown): CodeSystemKind {
  const k = s(label)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (k === "rxnorm") return "rxnorm";
  if (k === "snomed" || k.startsWith("snomedct")) return "snomed";
  return "other";
}

/** Case, whitespace and (SNOMED) trailing semantic tag are not differences. */
export function normalizeDisplay(text: unknown): string {
  return s(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s*\([a-z][a-z /-]*\)\s*$/, "") // "Sepsis (disorder)" -> "sepsis"
    .replace(/\s+/g, " ")
    .trim();
}

function normName(text: unknown): string {
  return s(text).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RXCUI_RE = /^[0-9]{1,12}$/;
export const SCTID_RE = /^[1-9][0-9]{4,17}$/;

function listed(items: string[]): string {
  const head = items.slice(0, MAX_LISTED).join("; ");
  return items.length > MAX_LISTED ? `${head}; and ${items.length - MAX_LISTED} more` : head;
}

/** 8-digit or ISO date inside a version label -> "YYYYMMDD". */
function versionDate(label: string): string | null {
  const iso = label.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  const compact = label.match(/(?<!\d)(\d{8})(?!\d)/);
  return compact ? compact[1] : null;
}

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};
/** RxNav `version` is e.g. "02-Nov-2026". */
export function rxnavVersionToIso(v: string): string | null {
  const m = v.match(/^(\d{1,2})-([A-Za-z]{3})[A-Za-z]*-(\d{4})$/);
  if (!m) return null;
  const mm = MONTHS[m[2].toLowerCase()];
  return mm ? `${m[3]}-${mm}-${m[1].padStart(2, "0")}` : null;
}

/* ------------------------------------------------------------------ */
/*  HTTP with timeout, budget, spacing, one retry                      */
/* ------------------------------------------------------------------ */

export type HttpResult =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "http"; status: number; body: unknown }
  | { kind: "transient"; error: string };

/**
 * Scrub a UMLS key from text that may leave this module (error messages, `last_error`, logs): the
 * `apiKey=` query parameter, and the literal secret (raw and URL-encoded) wherever else it appears.
 * Fetch implementations (Deno's among them) quote the request URL in their error messages, and the UTS
 * API authenticates through that URL.
 */
export function redactSecrets(
  text: string,
  secrets: ReadonlyArray<string | null | undefined> = [],
): string {
  let out = text.replace(/apiKey=[^&\s)"']+/gi, "apiKey=***");
  for (const secret of secrets) {
    if (!secret) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      out = out.split(form).join("***");
    }
  }
  return out;
}

function redact(text: string, secrets?: ReadonlyArray<string | null | undefined>): string {
  return redactSecrets(text, secrets).slice(0, 300);
}

async function httpJsonOnce(
  url: string,
  env: HttpEnv,
  headers?: Record<string, string>,
  secrets?: ReadonlyArray<string | null | undefined>,
): Promise<HttpResult> {
  if (env.budget) {
    if (env.budget.remaining <= 0) return { kind: "transient", error: "request budget exhausted" };
    env.budget.remaining -= 1;
  }
  if (env.deadlineAt != null && env.now() >= env.deadlineAt) {
    return { kind: "transient", error: "time budget for this cycle exhausted" };
  }
  // spacing between request starts, shared by all workers
  if (env.rateGapMs > 0) {
    const t = env.now();
    const startAt = Math.max(t, env.nextSlotAt.at);
    env.nextSlotAt.at = startAt + env.rateGapMs;
    if (startAt > t) await env.sleep(startAt - t);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), env.timeoutMs);
  try {
    const res = await env.fetchImpl(url, { signal: ctl.signal, headers });
    const status = res.status;
    if (status === 429 || status === 408 || status >= 500) {
      return { kind: "transient", error: `HTTP ${status}` };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (status >= 200 && status < 300) {
      if (body === null)
        return { kind: "transient", error: `HTTP ${status} with an unreadable body` };
      return { kind: "ok", status, body };
    }
    return { kind: "http", status, body };
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return {
      kind: "transient",
      error:
        name === "AbortError"
          ? `timed out after ${env.timeoutMs} ms`
          : redact(`network error: ${e instanceof Error ? e.message : String(e)}`, secrets),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** One retry for a transient failure; a 4xx or a 2xx is final. */
export async function httpJson(
  url: string,
  env: HttpEnv,
  headers?: Record<string, string>,
  /** Secrets (a UMLS key) to scrub from any error text this call produces. */
  secrets?: ReadonlyArray<string | null | undefined>,
): Promise<HttpResult> {
  const first = await httpJsonOnce(url, env, headers, secrets);
  if (first.kind !== "transient" || /budget/.test(first.error)) return first;
  await env.sleep(300);
  return httpJsonOnce(url, env, headers, secrets);
}

/* ------------------------------------------------------------------ */
/*  Per-code verdicts                                                  */
/* ------------------------------------------------------------------ */

export type CodeVerdict =
  | {
      code: string;
      outcome: "active";
      display?: string;
      tty?: string;
      suppress?: string;
      /** UMLS only: the release id the response's links name ("2026AB"), when they name one. */
      release?: string;
    }
  | { code: string; outcome: "invalid"; reason: string }
  | { code: string; outcome: "inconclusive"; error: string };

/**
 * What a UMLS source says about a code: a CodeVerdict, or "unavailable": PERMANENT (until a person
 * changes the key or the license), the source refused the key for this code system (HTTP 401/403).
 * Never a pass and never a fail.
 */
export type UmlsVerdict = CodeVerdict | { code: string; outcome: "unavailable"; reason: string };

/**
 * RxNorm via RxNav. Two calls per code, based on the live responses of
 * 2026-12-03 (see the PR for samples):
 *   GET {RXNAV}/rxcui/{rxcui}/historystatus.json
 *     -> rxcuiStatusHistory.metaData.status   "Active" | "Remapped" | "Obsolete" | "Quantified" | "NotCurrent" | "UNKNOWN"
 *   GET {RXNAV}/rxcui/{rxcui}/properties.json
 *     -> properties.{rxcui, name, tty, suppress}      ({} for an unknown rxcui)
 * Active requires BOTH status "Active" and a properties object whose rxcui
 * matches and whose suppress flag is "N".
 */
export async function verifyRxNormCode(
  code: string,
  env: HttpEnv,
  base = RXNAV_BASE,
): Promise<CodeVerdict> {
  if (!RXCUI_RE.test(code)) {
    return {
      code,
      outcome: "invalid",
      reason: `"${code.slice(0, 40)}" is not a valid RxCUI (digits only)`,
    };
  }
  const hist = await httpJson(`${base}/rxcui/${code}/historystatus.json`, env);
  if (hist.kind === "transient")
    return { code, outcome: "inconclusive", error: `RxNav status lookup: ${hist.error}` };
  if (hist.kind === "http")
    return {
      code,
      outcome: "inconclusive",
      error: `RxNav status lookup: unexpected HTTP ${hist.status}`,
    };
  const meta =
    isRec(hist.body) && isRec(hist.body.rxcuiStatusHistory)
      ? hist.body.rxcuiStatusHistory.metaData
      : null;
  const status = isRec(meta) ? s(meta.status) : "";
  if (!status)
    return {
      code,
      outcome: "inconclusive",
      error: "RxNav status lookup: unexpected response shape (no metaData.status)",
    };
  if (status.toLowerCase() !== "active") {
    return {
      code,
      outcome: "invalid",
      reason:
        status.toUpperCase() === "UNKNOWN"
          ? "unknown to RxNorm (RxNav status UNKNOWN)"
          : `not active in RxNorm (RxNav status ${status})`,
    };
  }

  const props = await httpJson(`${base}/rxcui/${code}/properties.json`, env);
  if (props.kind === "transient")
    return { code, outcome: "inconclusive", error: `RxNav properties lookup: ${props.error}` };
  if (props.kind === "http")
    return {
      code,
      outcome: "inconclusive",
      error: `RxNav properties lookup: unexpected HTTP ${props.status}`,
    };
  const p = isRec(props.body) ? props.body.properties : null;
  if (!isRec(p) || s(p.rxcui) !== code || !s(p.tty)) {
    // status says Active but no properties to confirm tty/suppress: cannot affirm.
    return {
      code,
      outcome: "inconclusive",
      error:
        "RxNav properties lookup: unexpected response shape (no properties for an Active rxcui)",
    };
  }
  const suppress = s(p.suppress).toUpperCase();
  if (suppress !== "N") {
    return {
      code,
      outcome: "invalid",
      reason: `suppressed in RxNorm (suppress flag ${suppress || "missing"}, expected N)`,
    };
  }
  return { code, outcome: "active", display: s(p.name), tty: s(p.tty), suppress };
}

/* ---- SNOMED sources --------------------------------------------- */

export type SnomedSource = {
  /** Human-readable, recorded in verification.sources.snomed. */
  label: string;
  /** Release/version string the source reported, recorded in verification.versions.snomed. */
  version: string;
  /** FHIR terminology server base URL (set only by the FHIR source; the UMLS fallback cannot expand). */
  base?: string;
  verify(code: string, env: HttpEnv): Promise<CodeVerdict>;
};

type LookupParse = { display?: string; version?: string; inactive?: boolean };

/** Parse a FHIR Parameters resource from CodeSystem/$lookup. */
export function parseFhirLookup(body: unknown): LookupParse | null {
  if (!isRec(body) || body.resourceType !== "Parameters" || !Array.isArray(body.parameter))
    return null;
  const out: LookupParse = {};
  for (const prm of body.parameter) {
    if (!isRec(prm)) continue;
    if (prm.name === "display" && typeof prm.valueString === "string")
      out.display = prm.valueString;
    if (prm.name === "version" && typeof prm.valueString === "string")
      out.version = prm.valueString;
    if (prm.name === "property" && Array.isArray(prm.part)) {
      let code = "";
      let val: unknown;
      for (const part of prm.part) {
        if (!isRec(part)) continue;
        if (part.name === "code") code = s(part.valueCode ?? part.valueString);
        if (part.name === "value" && typeof part.valueBoolean === "boolean")
          val = part.valueBoolean;
      }
      if (code === "inactive" && typeof val === "boolean") out.inactive = val;
    }
  }
  return out;
}

export function fhirNotFound(status: number, body: unknown): boolean {
  if (![400, 404, 422].includes(status) || !isRec(body) || body.resourceType !== "OperationOutcome")
    return false;
  const issues = Array.isArray(body.issue) ? body.issue : [];
  return issues.some((i) => {
    if (!isRec(i)) return false;
    const text = `${s(i.diagnostics)} ${s(i.details?.text)}`;
    return (
      ["not-found", "code-invalid"].includes(s(i.code)) ||
      /unable to find|not found|unknown code|not a valid|could not be found/i.test(text)
    );
  });
}

/**
 * SNOMED via a FHIR terminology server (default tx.fhir.org/r4):
 *   GET {base}/CodeSystem/$lookup?system=http://snomed.info/sct&code={sctid}&property=inactive
 *   200 Parameters: display (valueString), version (valueString,
 *     e.g. "http://snomed.info/sct/900000000000207008/version/20260701"),
 *     property[{part:[{name:"code",valueCode:"inactive"},{name:"value",valueBoolean:false}]}]
 * Active requires an EXPLICIT inactive=false: absence of the flag is not evidence.
 * A not-found OperationOutcome is a definitive "unknown code" (only trusted after
 * the source was calibrated against a known-active concept).
 */
export function fhirSnomedSource(base: string, version: string): SnomedSource {
  const root = base.replace(/\/+$/, "");
  const url = (code: string) =>
    `${root}/CodeSystem/$lookup?system=${encodeURIComponent(SNOMED_SYSTEM)}&code=${encodeURIComponent(code)}&property=inactive`;
  return {
    label: `FHIR terminology server ${root} (CodeSystem/$lookup)`,
    version,
    base: root,
    async verify(code, env) {
      if (!SCTID_RE.test(code)) {
        return {
          code,
          outcome: "invalid",
          reason: `"${code.slice(0, 40)}" is not a valid SNOMED CT identifier`,
        };
      }
      const r = await httpJson(url(code), env, { Accept: "application/fhir+json" });
      if (r.kind === "transient")
        return { code, outcome: "inconclusive", error: `SNOMED lookup: ${r.error}` };
      if (r.kind === "http") {
        if (fhirNotFound(r.status, r.body)) {
          return {
            code,
            outcome: "invalid",
            reason: "not found in SNOMED CT (terminology server: unknown code)",
          };
        }
        return {
          code,
          outcome: "inconclusive",
          error: `SNOMED lookup: unexpected HTTP ${r.status}`,
        };
      }
      const parsed = parseFhirLookup(r.body);
      if (!parsed || typeof parsed.display !== "string") {
        return {
          code,
          outcome: "inconclusive",
          error: "SNOMED lookup: unexpected response shape (no Parameters.display)",
        };
      }
      if (parsed.inactive === true)
        return {
          code,
          outcome: "invalid",
          reason: "inactive in SNOMED CT (terminology server: inactive = true)",
        };
      if (parsed.inactive !== false) {
        return {
          code,
          outcome: "inconclusive",
          error:
            "SNOMED lookup: the server did not return an explicit inactive flag, so activity cannot be confirmed",
        };
      }
      return { code, outcome: "active", display: parsed.display };
    },
  };
}

/**
 * SNOMED via UMLS (needs UMLS_API_KEY; same endpoint family as `umls-proxy`'s
 * "validate" action):
 *   GET {UTS}/search/current?string={sctid}&sabs=SNOMEDCT_US&inputType=sourceUi&searchType=exact
 *       &returnIdType=sourceUi&includeObsolete=false&includeSuppressible=false&pageSize=5&apiKey=...
 *   200 {"result":{"results":[{"ui":"91302008","name":"Sepsis (disorder)","rootSource":"SNOMEDCT_US"}]}}
 *   No match: results [{"ui":"NONE","name":"NO RESULTS"}].
 * Obsolete and suppressible concepts are excluded from the search, so a hit is
 * an active concept in the US edition (which contains the International content).
 */
export function umlsSnomedSource(apiKey: string): SnomedSource {
  const url = (code: string) =>
    `${UTS_BASE}/search/current?${new URLSearchParams({
      string: code,
      sabs: "SNOMEDCT_US",
      inputType: "sourceUi",
      searchType: "exact",
      returnIdType: "sourceUi",
      includeObsolete: "false",
      includeSuppressible: "false",
      pageSize: "5",
      apiKey,
    }).toString()}`;
  return {
    label: "UMLS UTS search (SNOMEDCT_US, obsolete and suppressible excluded)",
    version: "UMLS current release (SNOMEDCT_US)",
    async verify(code, env) {
      if (!SCTID_RE.test(code)) {
        return {
          code,
          outcome: "invalid",
          reason: `"${code.slice(0, 40)}" is not a valid SNOMED CT identifier`,
        };
      }
      const r = await httpJson(url(code), env, undefined, [apiKey]);
      if (r.kind === "transient")
        return { code, outcome: "inconclusive", error: `UMLS lookup: ${r.error}` };
      if (r.kind === "http")
        return { code, outcome: "inconclusive", error: `UMLS lookup: unexpected HTTP ${r.status}` };
      const results = isRec(r.body) && isRec(r.body.result) ? r.body.result.results : null;
      if (!Array.isArray(results)) {
        return {
          code,
          outcome: "inconclusive",
          error: "UMLS lookup: unexpected response shape (no result.results)",
        };
      }
      const hit = results.find((x) => isRec(x) && s(x.ui) === code);
      if (!hit) {
        return {
          code,
          outcome: "invalid",
          reason:
            "not an active SNOMED CT concept (no current, non-obsolete match in UMLS SNOMEDCT_US)",
        };
      }
      return { code, outcome: "active", display: s(hit.name) };
    },
  };
}

export type SnomedResolver = {
  resolve(env: HttpEnv): Promise<{ ok: true; source: SnomedSource } | { ok: false; error: string }>;
};

/**
 * Picks the first SNOMED source that passes a calibration lookup of a concept
 * that is always active (138875005). Without it a wrong base URL or a server
 * that never reports activity would turn every real code into a bogus
 * "unknown code" failure. Memoised for the lifetime of the resolver (one pass).
 */
export function createSnomedResolver(opts: {
  fhirBase?: string | null;
  umlsApiKey?: string | null;
}): SnomedResolver {
  let memo: Promise<{ ok: true; source: SnomedSource } | { ok: false; error: string }> | null =
    null;
  const attempt = async (env: HttpEnv) => {
    const problems: string[] = [];
    const base = (opts.fhirBase ?? "").trim() || DEFAULT_SNOMED_FHIR_BASE;
    // Calibrate the FHIR source (also reads the server's SNOMED release).
    {
      const url = `${base.replace(/\/+$/, "")}/CodeSystem/$lookup?system=${encodeURIComponent(SNOMED_SYSTEM)}&code=${SNOMED_CANARY}&property=inactive`;
      const r = await httpJson(url, env, { Accept: "application/fhir+json" });
      if (r.kind === "ok") {
        const parsed = parseFhirLookup(r.body);
        if (parsed && typeof parsed.display === "string" && parsed.inactive === false) {
          return {
            ok: true as const,
            source: fhirSnomedSource(base, parsed.version || "version not reported"),
          };
        }
        problems.push(
          "FHIR server answered the calibration lookup without display + explicit inactive=false",
        );
      } else if (r.kind === "transient") {
        problems.push(`FHIR server calibration: ${r.error}`);
      } else {
        problems.push(`FHIR server calibration: unexpected HTTP ${r.status}`);
      }
    }
    if (opts.umlsApiKey) {
      const umls = umlsSnomedSource(opts.umlsApiKey);
      const v = await umls.verify(SNOMED_CANARY, env);
      if (v.outcome === "active") return { ok: true as const, source: umls };
      problems.push(`UMLS calibration: ${v.outcome === "inconclusive" ? v.error : v.reason}`);
    }
    return { ok: false as const, error: `no usable SNOMED CT source (${problems.join("; ")})` };
  };
  return {
    resolve(env) {
      // Do not memoise a transient failure past this pass: the resolver is per-pass anyway.
      memo ??= attempt(env);
      return memo;
    },
  };
}

/* ------------------------------------------------------------------ */
/*  UMLS code systems: ICD-10-CM, LOINC, MedDRA, HCPCS, CPT            */
/* ------------------------------------------------------------------ */

/** UMLS source abbreviations (SAB) this module can check. */
export type UmlsSab = "ICD10CM" | "LNC" | "MDR" | "HCPCS" | "CPT";

export type UmlsSystemSpec = {
  sab: UmlsSab;
  /** How a packet's code system is named to people ("ICD-10-CM"). */
  label: string;
  /** Shape of a code of this system; anything else is invalid without a request. */
  codeRe: RegExp;
  codeHint: string;
  /**
   * A code that is long-lived and certainly active, looked up before a source is trusted in a run
   * (calibration, like SNOMED's 138875005).
   */
  canary: string;
  /**
   * Intensional "descendants and self of one root" rules are checked (UMLS /descendants) and promoted for
   * this system. FALSE everywhere today, so a rule packet is never promoted that nobody can author:
   *  - MedDRA (MDR): FALSE for good. VSAC cannot define an intensional MedDRA set (MedDRA is not offered in
   *    its Rule-Based code-system list), so an extensional list is the only form that can be authored.
   *  - ICD-10-CM and LOINC: both ARE offered in VSAC's Rule-Based list, but a "descendants of" rule over
   *    them is untested there, so they stay false until someone has authored one. Setting ICD10CM to true
   *    switches the (tested) rule path on.
   *  - HCPCS and CPT: no hierarchy rule at all.
   */
  hierarchy: boolean;
  /** "(concept|code) <root>" in a purpose text, root in group 1; null where rules are not supported. */
  rootNamed: RegExp | null;
  /** Any code-shaped token (a second one makes a rule ambiguous); null where rules are not supported. */
  rootOther: RegExp | null;
};

export const UMLS_SYSTEMS: Record<UmlsSab, UmlsSystemSpec> = {
  ICD10CM: {
    sab: "ICD10CM",
    label: "ICD-10-CM",
    // UMLS stores ICD-10-CM codes WITH the dot ("E11.9"); a dotless "E119" is not the same string.
    codeRe: /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/,
    codeHint: "uppercase, with the dot after the third character, e.g. E11.9",
    canary: "E11.9",
    hierarchy: false,
    rootNamed:
      /\b(?:[Cc]oncept|[Cc]ode)\s*:?\s*([A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?)(?![0-9A-Za-z]|\.[0-9A-Za-z])/g,
    rootOther:
      /(?<![0-9A-Za-z.])[A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?(?![0-9A-Za-z]|\.[0-9A-Za-z])/g,
  },
  LNC: {
    sab: "LNC",
    label: "LOINC",
    codeRe: /^[0-9]{1,7}-[0-9]$/,
    codeHint: "digits, a hyphen and the check digit, e.g. 4548-4",
    canary: "4548-4",
    hierarchy: false,
    rootNamed: null,
    rootOther: null,
  },
  MDR: {
    sab: "MDR",
    label: "MedDRA",
    codeRe: /^[0-9]{8}$/,
    codeHint: "8 digits, e.g. 10019211",
    // Headache (Preferred Term); a long-standing, never-retired PT.
    canary: "10019211",
    hierarchy: false,
    rootNamed: /\b(?:[Cc]oncept|[Cc]ode|[Tt]erm)\s*:?\s*([0-9]{8})(?![0-9])/g,
    rootOther: /(?<![0-9.])[0-9]{8}(?![0-9]|\.[0-9])/g,
  },
  HCPCS: {
    sab: "HCPCS",
    label: "HCPCS",
    codeRe: /^[A-V][0-9]{4}$/,
    codeHint: "a letter A-V and 4 digits, e.g. G0008",
    // Administration of influenza virus vaccine: the Medicare flu-shot administration code since 2002.
    canary: "G0008",
    hierarchy: false,
    rootNamed: null,
    rootOther: null,
  },
  CPT: {
    sab: "CPT",
    label: "CPT",
    codeRe: /^[0-9]{4}[0-9FTU]$/,
    codeHint: "4 digits and a 5th digit or F/T/U, e.g. 99213",
    // Office or other outpatient visit, established patient.
    canary: "99213",
    hierarchy: false,
    rootNamed: null,
    rootOther: null,
  },
};

/**
 * Packet `code_system` label -> UMLS source, or null. This app's "ICD-10" means ICD-10-CM (see the
 * engine's vocabulary list), so both map to ICD10CM. Anything else (ICD-10-PCS, ICD-9, ...) is null.
 */
export function umlsSabForCodeSystem(label: unknown): UmlsSab | null {
  const k = s(label)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (k === "icd10cm" || k === "icd10") return "ICD10CM";
  if (k === "loinc") return "LNC";
  if (k === "meddra") return "MDR";
  if (k === "hcpcs") return "HCPCS";
  if (k === "cpt") return "CPT";
  return null;
}

/** The reason text for a source the key may not use; promotion and verification both show it. */
export function umlsNotLicensed(sab: UmlsSab, status: number): string {
  return `UMLS key is not licensed for ${sab} (HTTP ${status})`;
}

/**
 * The UMLS release id ("2026AB") a UTS response names in its own links, e.g. the `atoms` URL
 * "https://uts-ws.nlm.nih.gov/rest/content/2026AB/source/ICD10CM/E11.9/atoms". Looks at `atoms` first, then
 * at any other string field of the record. Null when no link names a release (a "current" link does not).
 */
const UMLS_RELEASE_RE = /\/content\/(\d{4}A[AB])\b/;
export function umlsReleaseOf(record: unknown): string | null {
  if (!isRec(record)) return null;
  const atoms = typeof record.atoms === "string" ? UMLS_RELEASE_RE.exec(record.atoms) : null;
  if (atoms) return atoms[1];
  for (const v of Object.values(record)) {
    const m = typeof v === "string" ? UMLS_RELEASE_RE.exec(v) : null;
    if (m) return m[1];
  }
  return null;
}

/** UTS page size for /descendants (the size `umls-proxy`'s fetchRelatedCodes uses). */
export const UMLS_DESCENDANT_PAGE_SIZE = 50;
/** 5000 concepts / 50 per page = 100 full pages, plus slack to see the (empty) page that ends the list. */
export const UMLS_DESCENDANT_MAX_PAGES = 105;

export type UmlsDescendants =
  /** `count` live descendants, the root NOT included. */
  | { outcome: "ok"; count: number }
  /** More than INTENSIONAL_EXPANSION_MAX concepts including the root; `atLeast` is how many were counted. */
  | { outcome: "over-cap"; atLeast: number }
  /** The list was still going after UMLS_DESCENDANT_MAX_PAGES pages: the size is not known. */
  | { outcome: "truncated"; counted: number; pages: number }
  | { outcome: "unavailable"; reason: string }
  | { outcome: "inconclusive"; error: string };

export type UmlsCodeSource = {
  sab: UmlsSab;
  /** Human-readable, recorded in verification.sources.umls. */
  label: string;
  /**
   * Recorded in verification.versions.umls: "UMLS 2026AB (<SAB>)" once calibration has read the release
   * id from a real response (see `umlsReleaseOf`), else "UMLS current release (<SAB>) checked <YYYY-MM-DD>".
   */
  version: string;
  hierarchy: boolean;
  verify(code: string, env: HttpEnv): Promise<UmlsVerdict>;
  /** Live descendants of a source concept (only where `hierarchy`). */
  descendants(code: string, env: HttpEnv): Promise<UmlsDescendants>;
};

/**
 * A code of one UMLS source, checked through the UTS source-concept endpoint (the endpoint family the
 * `umls-proxy` function uses; needs UMLS_API_KEY):
 *
 *   GET {UTS}/content/current/source/{SAB}/{code}?apiKey=...
 *   200 {"result": {"classType": "SourceAtomCluster", "ui": "E11.9", "name": "Type 2 diabetes mellitus
 *        without complications", "rootSource": "ICD10CM", "obsolete": false, "suppressible": false, ...}}
 *   404 for a code that is not in the source.  401/403 when the key may not use the source.
 *
 * Fields relied on. `umls-proxy` reads `result.name` of this same call; `obsolete`, `suppressible`, `ui`
 * and `rootSource` are the SourceAtomCluster fields of the UTS REST API and are NOT read anywhere else in
 * this repo (no recorded response exists), which is why every source is calibrated first, below:
 *   result.ui           must equal the requested code
 *   result.rootSource   when present, must equal the SAB
 *   result.obsolete     must be the boolean false  (true -> inactive: retired by the source)
 *   result.suppressible must be the boolean false  (true -> inactive: hidden by the source)
 *   result.name         the display; must be non-empty
 * A flag that is absent or not a boolean is NOT read as "false": that is INCONCLUSIVE, never active.
 *
 *   GET {UTS}/content/current/source/{SAB}/{code}/descendants?pageNumber=N&pageSize=50&apiKey=...
 *   200 {"result": [{"ui": "E11.0", "name": ..., "obsolete": false, "suppressible": false, ...}, ...]}
 *   (the layout `umls-proxy`'s fetchRelatedCodes reads: rows carry `ui` and `name`; a short page is the
 *   last one; 404 means none.) Rows flagged obsolete or suppressible are not counted.
 *
 * HTTP 401/403 -> outcome "unavailable" (permanent, neither pass nor fail). 429, 408, 5xx, timeouts,
 * network errors and unexpected shapes -> "inconclusive". The key never appears in an error text.
 */
export function umlsCodeSource(
  sab: UmlsSab,
  apiKey: string,
  opts: { now?: () => number } = {},
): UmlsCodeSource {
  const spec = UMLS_SYSTEMS[sab];
  const secrets = [apiKey];
  const today = new Date((opts.now ?? (() => Date.now()))()).toISOString().slice(0, 10);
  const base = (code: string) =>
    `${UTS_BASE}/content/current/source/${sab}/${encodeURIComponent(code)}`;
  const conceptUrl = (code: string) => `${base(code)}?apiKey=${encodeURIComponent(apiKey)}`;
  const descendantsUrl = (code: string, page: number) =>
    `${base(code)}/descendants?pageNumber=${page}&pageSize=${UMLS_DESCENDANT_PAGE_SIZE}&apiKey=${encodeURIComponent(apiKey)}`;
  const shape = (what: string) => `UMLS lookup (${sab}): unexpected response shape (${what})`;

  return {
    sab,
    label: `UMLS UTS source concept lookup (${sab}; obsolete and suppressible excluded)`,
    version: `UMLS current release (${sab}) checked ${today}`,
    hierarchy: spec.hierarchy,
    async verify(code, env) {
      if (!spec.codeRe.test(code)) {
        return {
          code,
          outcome: "invalid",
          reason: `"${code.slice(0, 40)}" is not a valid ${spec.label} code (${spec.codeHint})`,
        };
      }
      const r = await httpJson(conceptUrl(code), env, undefined, secrets);
      if (r.kind === "transient")
        return { code, outcome: "inconclusive", error: `UMLS lookup (${sab}): ${r.error}` };
      if (r.kind === "http") {
        if (r.status === 401 || r.status === 403)
          return { code, outcome: "unavailable", reason: umlsNotLicensed(sab, r.status) };
        if (r.status === 404) {
          return {
            code,
            outcome: "invalid",
            reason: `not found in ${spec.label} (UMLS ${sab}: no such source concept)`,
          };
        }
        return {
          code,
          outcome: "inconclusive",
          error: `UMLS lookup (${sab}): unexpected HTTP ${r.status}`,
        };
      }
      const res = isRec(r.body) ? r.body.result : null;
      if (!isRec(res) || s(res.ui) !== code)
        return { code, outcome: "inconclusive", error: shape("no result.ui equal to the code") };
      if (s(res.rootSource) && s(res.rootSource) !== sab)
        return {
          code,
          outcome: "inconclusive",
          error: shape(`result.rootSource is ${s(res.rootSource)}, not ${sab}`),
        };
      const why: string[] = [];
      if (res.obsolete === true) why.push("obsolete");
      if (res.suppressible === true) why.push("suppressible");
      if (why.length) {
        return {
          code,
          outcome: "invalid",
          reason: `${why.join(" and ")} in ${spec.label} (UMLS ${why.map((w) => `${w} = true`).join(", ")})`,
        };
      }
      if (res.obsolete !== false || res.suppressible !== false) {
        return {
          code,
          outcome: "inconclusive",
          error: `UMLS lookup (${sab}): the response did not carry explicit obsolete and suppressible flags, so activity cannot be confirmed`,
        };
      }
      const name = s(res.name);
      if (!name) return { code, outcome: "inconclusive", error: shape("no result.name") };
      const release = umlsReleaseOf(res);
      return { code, outcome: "active", display: name, ...(release ? { release } : {}) };
    },
    async descendants(code, env) {
      if (!spec.hierarchy) {
        return {
          outcome: "inconclusive",
          error: `UMLS descendants (${sab}): ${spec.label} has no hierarchy that can be listed`,
        };
      }
      const cap = INTENSIONAL_EXPANSION_MAX - 1; // the root itself is the other one
      const seen = new Set<string>();
      for (let page = 1; page <= UMLS_DESCENDANT_MAX_PAGES; page++) {
        const r = await httpJson(descendantsUrl(code, page), env, undefined, secrets);
        if (r.kind === "transient")
          return { outcome: "inconclusive", error: `UMLS descendants (${sab}): ${r.error}` };
        if (r.kind === "http") {
          if (r.status === 401 || r.status === 403)
            return { outcome: "unavailable", reason: umlsNotLicensed(sab, r.status) };
          // 404: the concept has no descendants (callers look the root up successfully first).
          if (r.status === 404) return { outcome: "ok", count: seen.size };
          return {
            outcome: "inconclusive",
            error: `UMLS descendants (${sab}): unexpected HTTP ${r.status}`,
          };
        }
        const rows = isRec(r.body) && Array.isArray(r.body.result) ? r.body.result : null;
        if (!rows)
          return {
            outcome: "inconclusive",
            error: `UMLS descendants (${sab}): unexpected response shape (no result array)`,
          };
        for (const row of rows) {
          const ui = isRec(row) ? s(row.ui) : "";
          if (!isRec(row) || !ui || ui === "NONE")
            return {
              outcome: "inconclusive",
              error: `UMLS descendants (${sab}): unexpected response shape (a row without ui)`,
            };
          if (row.obsolete === true || row.suppressible === true) continue;
          seen.add(ui);
          if (seen.size > cap) return { outcome: "over-cap", atLeast: seen.size + 1 };
        }
        if (rows.length < UMLS_DESCENDANT_PAGE_SIZE) return { outcome: "ok", count: seen.size };
      }
      return { outcome: "truncated", counted: seen.size, pages: UMLS_DESCENDANT_MAX_PAGES };
    },
  };
}

export type UmlsResolution =
  | { ok: true; source: UmlsCodeSource }
  /** `unavailable`: the key is not licensed for this source (permanent). `inconclusive`: try again. */
  | { ok: false; kind: "unavailable" | "inconclusive"; error: string };

export type UmlsResolver = {
  resolve(sab: UmlsSab, env: HttpEnv): Promise<UmlsResolution>;
};

/**
 * Calibrates a UMLS source before it is trusted: one lookup of that source's canary (a long-lived,
 * certainly active code). Without it a wrong response shape, or a source that never reports its flags,
 * would turn every real code into a bogus "unknown" or "obsolete" failure.
 *  - canary active   -> the source is usable for the rest of the pass (memoised per SAB)
 *  - HTTP 401/403    -> unavailable (memoised): the key is not licensed for the source
 *  - anything else   -> inconclusive, never a failure of a packet, and NOT memoised, so a transient
 *                       outage does not poison the rest of the pass
 */
export function createUmlsResolver(opts: { apiKey: string }): UmlsResolver {
  const memo = new Map<UmlsSab, UmlsResolution>();
  return {
    async resolve(sab, env) {
      const cached = memo.get(sab);
      if (cached) return cached;
      const spec = UMLS_SYSTEMS[sab];
      const source = umlsCodeSource(sab, opts.apiKey, { now: env.now });
      const v = await source.verify(spec.canary, env);
      if (v.outcome === "active") {
        // A real response of this run names the release; use it, else keep the dated fallback.
        if (v.release) source.version = `UMLS ${v.release} (${sab})`;
        const ok: UmlsResolution = { ok: true, source };
        memo.set(sab, ok);
        return ok;
      }
      if (v.outcome === "unavailable") {
        const no: UmlsResolution = { ok: false, kind: "unavailable", error: v.reason };
        memo.set(sab, no);
        return no;
      }
      return {
        ok: false,
        kind: "inconclusive",
        error:
          v.outcome === "inconclusive"
            ? `UMLS calibration (${sab}): ${v.error}`
            : `UMLS calibration (${sab}): the canary ${spec.canary} was reported as not active (${v.reason}), so ${spec.label} answers cannot be trusted this run`,
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Terminology facts shared with the promotion pass                   */
/*  (the engine's packet promotion reuses these lookups; it does not   */
/*  talk to RxNav or the FHIR server any other way)                    */
/* ------------------------------------------------------------------ */

/** "http://snomed.info/sct/900000000000207008/version/20260701" -> {module, date}. */
export function parseSnomedVersionUri(uri: string): { module: string; date: string } | null {
  const m = s(uri).match(/^http:\/\/snomed\.info\/sct\/(\d+)\/version\/(\d{8})$/);
  return m ? { module: m[1], date: m[2] } : null;
}

/**
 * The label a packet's code_system_version carries for a SNOMED release:
 * "SNOMED CT International 20260701". Null unless the version URI names the International edition.
 */
export function snomedVersionLabel(uri: string): string | null {
  const v = parseSnomedVersionUri(uri);
  return v && v.module === SNOMED_INTERNATIONAL_MODULE ? `SNOMED CT International ${v.date}` : null;
}

export type ReleaseLookup =
  { kind: "ok"; label: string; iso: string } | { kind: "inconclusive"; error: string };

/** The current RxNorm release, e.g. {label: "RxNorm 2026-11-02"}, from RxNav's version.json. */
export async function lookupRxNormRelease(env: HttpEnv, base = RXNAV_BASE): Promise<ReleaseLookup> {
  const r = await httpJson(`${base}/version.json`, env);
  if (r.kind === "transient")
    return { kind: "inconclusive", error: `RxNav release lookup: ${r.error}` };
  if (r.kind === "http")
    return { kind: "inconclusive", error: `RxNav release lookup: unexpected HTTP ${r.status}` };
  const raw = isRec(r.body) ? s(r.body.version) : "";
  const iso = raw ? rxnavVersionToIso(raw) : null;
  if (!iso)
    return {
      kind: "inconclusive",
      error: "RxNav release lookup: unexpected response shape (no readable version)",
    };
  return { kind: "ok", iso, label: `RxNorm ${iso}` };
}

export type ExpansionVerdict =
  { outcome: "total"; total: number } | { outcome: "inconclusive"; error: string };

/**
 * How many concepts does "descendants and self of <root>" have in the SNOMED release the source reports?
 *   GET {fhir}/ValueSet/$expand?url=<{versionUri}?fhir_vs=isa/{root}>&count=0   -> expansion.total
 * Asks for the total only (count=0); a server that rejects or ignores count=0 is asked again with count=1.
 * Anything that is not a clear integer total (transient trouble, an unreadable body, a server that is
 * not a FHIR server, a version that is not the International edition) is INCONCLUSIVE: this function
 * never invents a number.
 */
export async function expandSnomedDescendantsTotal(
  source: SnomedSource,
  root: string,
  env: HttpEnv,
): Promise<ExpansionVerdict> {
  if (!source.base)
    return {
      outcome: "inconclusive",
      error:
        "SNOMED expansion: the available SNOMED CT source cannot expand a hierarchy (no FHIR terminology server)",
    };
  const v = parseSnomedVersionUri(source.version);
  if (!v)
    return {
      outcome: "inconclusive",
      error: "SNOMED expansion: the terminology server did not report a SNOMED CT version URI",
    };
  if (!SCTID_RE.test(root))
    return { outcome: "inconclusive", error: `SNOMED expansion: "${root}" is not a SNOMED CT id` };
  const vs = `http://snomed.info/sct/${v.module}/version/${v.date}?fhir_vs=isa/${root}`;
  const url = (count: number) =>
    `${source.base}/ValueSet/$expand?url=${encodeURIComponent(vs)}&count=${count}`;
  let last = "no total reported";
  for (const count of [0, 1]) {
    const r = await httpJson(url(count), env, { Accept: "application/fhir+json" });
    if (r.kind === "transient")
      return { outcome: "inconclusive", error: `SNOMED expansion: ${r.error}` };
    if (r.kind === "http") {
      last = `unexpected HTTP ${r.status}`;
      continue;
    }
    const expansion =
      isRec(r.body) && r.body.resourceType === "ValueSet" && isRec(r.body.expansion)
        ? r.body.expansion
        : null;
    const total = expansion ? expansion.total : undefined;
    if (typeof total === "number" && Number.isInteger(total) && total >= 0)
      return { outcome: "total", total };
    last = "the response had no expansion.total";
  }
  return { outcome: "inconclusive", error: `SNOMED expansion: ${last}` };
}

/* ------------------------------------------------------------------ */
/*  Expected expansion (what VSAC should report for a rule)            */
/* ------------------------------------------------------------------ */

/** The SNOMED CT US Edition module. VSAC expands "SNOMEDCT" against this edition. */
export const SNOMED_US_MODULE = "731000124108";
/** Code lists are kept on the packet only up to this size; a larger rule keeps its total only. */
export const EXPECTED_EXPANSION_LIST_MAX = 200;

export type ExpectedExpansionSide = {
  /** Human label of the release, e.g. "SNOMED CT International 20260701". */
  edition: string;
  total: number;
  /** Present only when total <= EXPECTED_EXPANSION_LIST_MAX. */
  codes?: Array<{ code: string; display: string }>;
};
/**
 * What an authoring person (or browser agent) should see. `international` is what this engine verified.
 * `us` is what VSAC reports for the same rule, because VSAC's SNOMEDCT is the US Edition: it holds every
 * International concept plus US-extension concepts, so its count can be larger. `us_only` lists the
 * concepts the US Edition adds (when both lists are present).
 */
export type ExpectedExpansion = {
  international: ExpectedExpansionSide;
  us: ExpectedExpansionSide | null;
  us_only?: Array<{ code: string; display: string }>;
};

function readExpansionSide(body: unknown, fallbackEdition: string): ExpectedExpansionSide | null {
  const ex =
    isRec(body) && body.resourceType === "ValueSet" && isRec(body.expansion)
      ? body.expansion
      : null;
  if (!ex) return null;
  const total = ex.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;
  const contains = Array.isArray(ex.contains) ? ex.contains : [];
  const codes = contains
    .filter(isRec)
    .map((c) => ({ code: s(c.code), display: s(c.display) }))
    .filter((c) => c.code);
  let edition = fallbackEdition;
  const params = Array.isArray(ex.parameter) ? ex.parameter : [];
  for (const p of params) {
    if (!isRec(p) || p.name !== "used-codesystem") continue;
    const uri = s(p.valueUri);
    const m = /\/sct\/(\d+)\/version\/(\d{8})/.exec(uri);
    if (m)
      edition = `${m[1] === SNOMED_US_MODULE ? "SNOMED CT US Edition" : fallbackEdition.replace(/ \d{8}$/, "")} ${m[2]}`;
  }
  // A truncated or partial list must never pass for the whole set.
  const complete = total <= EXPECTED_EXPANSION_LIST_MAX && codes.length === total;
  return { edition, total, ...(complete ? { codes } : {}) };
}

/**
 * Best effort: expand the rule on the International release this engine verified AND on the US Edition,
 * and keep totals (and code lists for small rules) so an author knows what VSAC should show. Anything
 * unreadable returns null for that side; this function never throws and never blocks a promotion.
 */
export async function expandSnomedRuleReference(
  source: SnomedSource,
  root: string,
  internationalLabel: string,
  env: HttpEnv,
): Promise<ExpectedExpansion | null> {
  try {
    if (!source.base || !SCTID_RE.test(root)) return null;
    const v = parseSnomedVersionUri(source.version);
    if (!v) return null;
    const get = async (vs: string) => {
      const r = await httpJson(
        `${source.base}/ValueSet/$expand?url=${encodeURIComponent(vs)}&count=${EXPECTED_EXPANSION_LIST_MAX + 1}`,
        env,
        { Accept: "application/fhir+json" },
      );
      return r.kind === "ok" ? r.body : null;
    };
    const intl = readExpansionSide(
      await get(`http://snomed.info/sct/${v.module}/version/${v.date}?fhir_vs=isa/${root}`),
      internationalLabel,
    );
    if (!intl) return null;
    const us = readExpansionSide(
      await get(`http://snomed.info/sct/${SNOMED_US_MODULE}?fhir_vs=isa/${root}`),
      "SNOMED CT US Edition",
    );
    const out: ExpectedExpansion = { international: intl, us };
    if (us?.codes && intl.codes) {
      const have = new Set(intl.codes.map((c) => c.code));
      const extra = us.codes.filter((c) => !have.has(c.code));
      if (extra.length > 0) out.us_only = extra;
    }
    return out;
  } catch {
    return null;
  }
}

/** `consumer_ref.rule` of a packet that is "descendants and self of ONE SNOMED CT concept". */
export type DescendantRule = {
  type: "descendant-or-self";
  code: string;
  display: string;
  expansion_total: number | null;
};

/**
 * The recognised rule on a packet's consumer_ref, or null (anything else is not verifiable). The root
 * must be a SNOMED CT id, or (with `sab`) a code of that UMLS source.
 */
export function readDescendantRule(
  consumerRef: unknown,
  sab: UmlsSab | null = null,
): DescendantRule | null {
  const rule = isRec(consumerRef) ? consumerRef.rule : null;
  if (!isRec(rule) || rule.type !== "descendant-or-self") return null;
  const code = s(rule.code);
  if (!(sab ? UMLS_SYSTEMS[sab].codeRe.test(code) : SCTID_RE.test(code))) return null;
  const total = rule.expansion_total;
  return {
    type: "descendant-or-self",
    code,
    display: s(rule.display),
    expansion_total: typeof total === "number" && Number.isInteger(total) ? total : null,
  };
}

/* ------------------------------------------------------------------ */
/*  Packet verification                                                */
/* ------------------------------------------------------------------ */

export type VerifyContext = {
  env: HttpEnv;
  snomed: SnomedResolver;
  /** UMLS sources (ICD-10-CM, LOINC, MedDRA, HCPCS, CPT); absent when no UMLS key is configured. */
  umls?: UmlsResolver;
  rxnavBase?: string;
  lookupDependencies: DependencyLookup;
  /** Published custom_value_sets (name, oid), loaded once per pass. */
  publishedValueSets: PublishedValueSetName[];
  /**
   * `vsac_oid` of every authoring packet, for the revision_target check (a revision may target a
   * value set that exists only as a packet). Optional: only loaded when a packet revises something.
   */
  packetOids?: string[];
  /**
   * Published value sets with their codes. Loaded only when a batch holds a requirement brief that carries codes; when
   * absent the exact-overlap check is skipped with a warning.
   */
  publishedCodeSets?: PublishedCodeSet[];
  nowIso: () => string;
};

/** The published set whose code list is exactly `codes` (order and duplicates ignored), or null. Pure. */
export function exactPublishedOverlap(
  codes: string[],
  published: PublishedCodeSet[],
): PublishedCodeSet | null {
  const want = [...new Set(codes.map((c) => c.trim()).filter(Boolean))].sort();
  if (want.length === 0) return null;
  const key = want.join("|");
  for (const p of published) {
    const have = [...new Set(p.codes.map((c) => String(c).trim()).filter(Boolean))].sort();
    if (have.length === want.length && have.join("|") === key) return p;
  }
  return null;
}

type CodeEntry = { code: string; display: string; tty: string };

function readCodes(raw: unknown): CodeEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => ({
    code: isRec(e) ? s(e.code) : "",
    display: isRec(e) ? s(e.display) : "",
    tty: isRec(e) ? s(e.tty) : "",
  }));
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
  return out;
}

/**
 * Verify one packet. Never throws for network problems (they come back as
 * `inconclusive`); an unexpected programming error propagates to the caller,
 * which treats it as inconclusive too.
 */
export async function verifyPacket(
  packet: PacketForVerification,
  ctx: VerifyContext,
): Promise<VerifyOutcome> {
  const checks: VerificationCheck[] = [];
  const failures: string[] = [];
  const warnings: string[] = [];
  const versions: Verification["versions"] = {};
  const sources: Verification["sources"] = {};

  const error = (name: string, detail: string) => {
    checks.push({ name, ok: false, severity: "error", detail });
    failures.push(detail);
  };
  const okCheck = (name: string, detail: string) =>
    checks.push({ name, ok: true, severity: "error", detail });
  const warn = (name: string, detail: string) => {
    checks.push({ name, ok: false, severity: "warning", detail });
    warnings.push(detail);
  };

  /* -- a requirement brief: its brief fields, then (when it carries authored content) the content itself -- */
  const requirement = readRequirement(packet.consumer_ref);
  if (requirement) {
    const missingBrief: string[] = [];
    if (!s(packet.title)) missingBrief.push("title");
    const briefPurpose = isRec(packet.purpose) ? packet.purpose : {};
    for (const f of PURPOSE_FIELDS) if (!s(briefPurpose[f])) missingBrief.push(`purpose.${f}`);
    if (missingBrief.length)
      error("required_fields", `Missing required field(s): ${missingBrief.join(", ")}.`);
    else okCheck("required_fields", "Title and all four purpose fields are present.");
    const unsafeBrief = describeVsacUnsafeText(packet);
    if (unsafeBrief.length) error("vsac_text_safe", unsafeBrief.join(" "));
    else
      okCheck("vsac_text_safe", "Title and purpose fields contain only characters VSAC accepts.");
    const placeholdersBrief = describeUnpublishablePurpose(packet);
    if (placeholdersBrief.length) error("purpose_publishable", placeholdersBrief.join(" "));
    else okCheck("purpose_publishable", "Title and purpose fields contain no placeholder text.");
    const waiting = await ctx.lookupDependencies([requirement.dependency_id]);
    if (!waiting.ok) return { kind: "inconclusive", error: waiting.error, checks };
    if (!waiting.found.includes(requirement.dependency_id))
      error(
        "consumer_waiting",
        `The consumer dependency ${requirement.dependency_id} no longer exists.`,
      );
    else
      okCheck(
        "consumer_waiting",
        `${requirement.consumer || "A consumer"} waits for this value set (dependency ${requirement.dependency_id}).`,
      );
    const content = readAuthoredContent(packet.consumer_ref);
    if (content?.status === "held")
      error(
        "content_authored",
        `The content is held for a person: ${content.hold_reason ?? "no reason recorded"}`,
      );
    const briefCodes = readCodes(packet.codes);
    const bearing = briefCodes.length > 0 || s(packet.definition_type) === "intensional";
    const briefDone = (): VerifyOutcome => ({
      kind: failures.length ? "failed" : "passed",
      verification: { checked_at: ctx.nowIso(), versions, sources, checks, failures, warnings },
    });
    // A brief without content passes on its brief fields, as before.
    if (!bearing || failures.length > 0) return briefDone();

    // The content is verified like any other packet (codes active, tty, rule root and size, duplicates, excluded).
    const ref = isRec(packet.consumer_ref) ? { ...packet.consumer_ref } : {};
    delete ref.requirement;
    const inner = await verifyPacket({ ...packet, consumer_ref: ref }, ctx);
    if (inner.kind === "inconclusive")
      return { kind: "inconclusive", error: inner.error, checks: [...checks, ...inner.checks] };
    const have = new Set(checks.map((c) => c.name));
    for (const c of inner.verification.checks) {
      if (have.has(c.name) && c.ok) continue; // the brief already recorded the same passing check
      checks.push(c);
      if (!c.ok && c.severity === "error") failures.push(c.detail);
      if (!c.ok && c.severity === "warning") warnings.push(c.detail);
    }
    Object.assign(versions, inner.verification.versions);
    Object.assign(sources, inner.verification.sources);
    if (inner.kind === "failed" && failures.length === 0)
      error("content_verified", "The authored content did not pass verification.");

    // A set spehr already has, code for code, is not authored again.
    if (briefCodes.length > 0) {
      if (!ctx.publishedCodeSets)
        warn(
          "no_exact_published_overlap",
          "Published value sets were not loaded, so the content was not compared with them.",
        );
      else {
        const same = exactPublishedOverlap(
          briefCodes.map((c) => c.code),
          ctx.publishedCodeSets,
        );
        if (same)
          error(
            "no_exact_published_overlap",
            `The published value set "${same.name}"${same.oid ? ` (OID ${same.oid})` : ""} already has exactly these ${briefCodes.length} codes: bind the consumer to it instead of authoring a copy.`,
          );
        else
          okCheck("no_exact_published_overlap", "No published value set has exactly these codes.");
      }
    }
    return briefDone();
  }

  const kind = classifyCodeSystem(packet.code_system);
  const definitionType = s(packet.definition_type);
  const codes = readCodes(packet.codes);

  /* -- 3. required fields ------------------------------------------ */
  const missing: string[] = [];
  if (!s(packet.title)) missing.push("title");
  if (!s(packet.code_system)) missing.push("code system");
  if (!s(packet.code_system_version)) missing.push("code system version");
  if (!definitionType) missing.push("definition type");
  const purpose = isRec(packet.purpose) ? packet.purpose : {};
  for (const f of PURPOSE_FIELDS) if (!s(purpose[f])) missing.push(`purpose.${f}`);
  if (missing.length) error("required_fields", `Missing required field(s): ${missing.join(", ")}.`);
  else
    okCheck(
      "required_fields",
      "Title, code system, version, definition type and all four purpose fields are present.",
    );

  /* -- text VSAC accepts: the title and purpose fields are typed into VSAC, which rejects non-English characters -- */
  const unsafeText = describeVsacUnsafeText(packet);
  if (unsafeText.length) error("vsac_text_safe", unsafeText.join(" "));
  else okCheck("vsac_text_safe", "Title and purpose fields contain only characters VSAC accepts.");
  const placeholders = describeUnpublishablePurpose(packet);
  if (placeholders.length) error("purpose_publishable", placeholders.join(" "));
  else okCheck("purpose_publishable", "Title and purpose fields contain no placeholder text.");

  /* -- definition type ------------------------------------------------- */
  // An intensional SNOMED CT packet whose consumer_ref.rule is "descendants and self of ONE concept"
  // is verified deterministically (root active + expansion total within bounds). Any other
  // intensional or grouping definition has no authoritative check.
  // The same holds for an intensional packet of a UMLS system that has `hierarchy` switched on (none today).
  const sab = ctx.umls ? umlsSabForCodeSystem(packet.code_system) : null;
  const umlsRuleSab = sab && UMLS_SYSTEMS[sab].hierarchy ? sab : null;
  const rule =
    definitionType === "intensional" && kind === "snomed"
      ? readDescendantRule(packet.consumer_ref)
      : definitionType === "intensional" && umlsRuleSab
        ? readDescendantRule(packet.consumer_ref, umlsRuleSab)
        : null;
  if (definitionType && definitionType !== "extensional" && !rule) {
    const ruleSystems = [
      "SNOMED CT",
      ...Object.values(UMLS_SYSTEMS)
        .filter((x) => x.hierarchy)
        .map((x) => x.label),
    ].join(", ");
    error(
      "definition_type_verifiable",
      `Only extensional value sets can be verified automatically (this one is ${definitionType}); there is no authoritative check for its rule or its member value sets. (An intensional ${ruleSystems} set is verified only when consumer_ref.rule records "descendants and self of one concept".)`,
    );
  }
  const extensional = definitionType === "extensional";
  if (rule && codes.length > 0) {
    error(
      "intensional_no_codes",
      "An intensional value set defined by a rule must not also list individual codes.",
    );
  }

  /* -- code system supported ------------------------------------------ */
  if (s(packet.code_system) && kind === "other" && !sab) {
    const needsKey = umlsSabForCodeSystem(packet.code_system) !== null;
    error(
      "code_system_verifiable",
      `Code system "${s(packet.code_system)}" has no automatic verifier yet (supported: RxNorm, SNOMED CT${needsKey ? "; ICD-10-CM, LOINC, MedDRA, HCPCS and CPT need a UMLS API key, which is not configured" : ""}).`,
    );
  }

  /* -- 2. duplicates, overlap, non-empty ---------------------------------- */
  if (extensional && codes.length === 0)
    error("codes_present", "An extensional value set needs at least one code in `codes`.");
  if (codes.length > MAX_CODES)
    error(
      "codes_bounded",
      `Too many codes to verify automatically (${codes.length}; limit ${MAX_CODES}).`,
    );
  const blank = codes.filter((c) => !c.code).length;
  if (blank)
    error("codes_well_formed", `${blank} entr${blank === 1 ? "y" : "ies"} in codes have no code.`);
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const c of codes) {
    if (!c.code) continue;
    if (seen.has(c.code)) dups.add(c.code);
    seen.add(c.code);
  }
  if (dups.size) error("no_duplicate_codes", `Duplicate code(s) in codes: ${listed([...dups])}.`);
  else if (codes.length) okCheck("no_duplicate_codes", "No code appears twice.");
  const excluded = new Set(
    (Array.isArray(packet.excluded_codes) ? packet.excluded_codes : [])
      .map((e) => (isRec(e) ? s(e.code) : ""))
      .filter(Boolean),
  );
  const both = [...seen].filter((c) => excluded.has(c));
  if (both.length)
    error(
      "no_code_in_both_lists",
      `Code(s) listed both in codes and in excluded_codes: ${listed(both)}.`,
    );
  else if (codes.length) okCheck("no_code_in_both_lists", "No code is both included and excluded.");

  /* -- 5. clinical questions --------------------------------------------- */
  const undecided = (
    Array.isArray(packet.clinical_questions) ? packet.clinical_questions : []
  ).filter((q) => !isRec(q) || !s(q.decision)).length;
  if (undecided)
    error("clinical_questions_decided", `${undecided} clinical question(s) are still undecided.`);
  else okCheck("clinical_questions_decided", "Every clinical question has a recorded decision.");

  /* -- 6. name collision ------------------------------------------------------ */
  // A revision (consumer_ref.revises) deliberately has the name of the value set it revises, so a
  // published set with that very OID is not a collision.
  const revises = isRec(packet.consumer_ref) ? packet.consumer_ref.revises : undefined;
  const revisesPresent = revises !== undefined && revises !== null;
  const revisesOid = isRec(revises) ? s(revises.oid) : "";
  const title = normName(packet.title);
  if (title && !s(packet.vsac_oid)) {
    const clash = ctx.publishedValueSets.filter(
      (v) => normName(v.name) === title && !(revisesOid && s(v.oid) === revisesOid),
    );
    if (clash.length) {
      error(
        "name_collision",
        `A published value set named "${s(packet.title)}" already exists (OID ${clash.map((c) => c.oid || "none recorded").join(", ")}). Choose another name or reuse that set.`,
      );
    } else okCheck("name_collision", "No published value set has this name.");
  } else if (title) {
    okCheck("name_collision", "The packet already has a VSAC OID; name collision not applicable.");
  }

  /* -- 6b. revision target ---------------------------------------------------- */
  if (revisesPresent) {
    if (!revisesOid) {
      error(
        "revision_target",
        "This packet is a new version of an existing value set, but consumer_ref.revises has no OID.",
      );
    } else if (
      ctx.publishedValueSets.some((v) => s(v.oid) === revisesOid) ||
      (ctx.packetOids ?? []).some((o) => s(o) === revisesOid)
    ) {
      okCheck(
        "revision_target",
        `The value set to revise (OID ${revisesOid}) exists in the library or in authoring.`,
      );
    } else {
      error(
        "revision_target",
        `This packet is a new version of the value set with OID ${revisesOid}, but no published value set or authoring packet has that OID.`,
      );
    }
  }

  /* -- 4. consumer dependencies ---------------------------------------------- */
  // Passes when a registered consumer dependency exists OR the need is demand-justified
  // (>= DEMAND_JUSTIFIED_MIN_PATIENTS distinct patients). The detail says which.
  {
    const raw = isRec(packet.consumer_ref) ? packet.consumer_ref.dependency_ids : undefined;
    const ids = Array.isArray(raw) ? raw.map((x) => s(x)) : [];
    const impact = Number(packet.patient_impact);
    const demandJustified = Number.isFinite(impact) && impact >= DEMAND_JUSTIFIED_MIN_PATIENTS;
    let problem: string | null = null;
    let found = false;
    if (ids.length === 0) {
      problem =
        "No consumer dependency is recorded (consumer_ref.dependency_ids is empty), so nothing is known to wait on this value set.";
    } else if (ids.length > MAX_DEPENDENCY_IDS) {
      problem = `Too many consumer dependency ids (${ids.length}; limit ${MAX_DEPENDENCY_IDS}).`;
    } else if (ids.some((i) => !UUID_RE.test(i))) {
      problem = "consumer_ref.dependency_ids contains an entry that is not a valid id.";
    } else {
      const unique = [...new Set(ids.map((i) => i.toLowerCase()))];
      const r = await ctx.lookupDependencies(unique);
      if (!r.ok) {
        if (!demandJustified)
          return {
            kind: "inconclusive",
            error: `consumer dependency lookup failed: ${r.error}`,
            checks,
          };
        problem = `The consumer dependency lookup failed (${r.error}), so the recorded dependency ids were not confirmed.`;
      } else {
        const have = new Set(r.found.map((i) => i.toLowerCase()));
        const missingIds = unique.filter((i) => !have.has(i));
        if (missingIds.length)
          problem = `Consumer dependency id(s) not found in value_set_dependencies: ${listed(missingIds)}.`;
        else {
          found = true;
          okCheck(
            "consumer_dependencies",
            `${unique.length} consumer dependenc${unique.length === 1 ? "y exists" : "ies exist"} in value_set_dependencies.`,
          );
        }
      }
    }
    if (!found) {
      if (demandJustified) {
        okCheck(
          "consumer_dependencies",
          `Demand-justified: ${impact} patient(s) need this value set (threshold ${DEMAND_JUSTIFIED_MIN_PATIENTS}), so no consumer dependency is required.`,
        );
        if (ids.length > 0 && problem) warn("consumer_dependency_ids", problem);
      } else if (problem) {
        error("consumer_dependencies", problem);
      }
    }
  }

  /* -- 1. every code, against the authoritative source -------------------------- */
  // Network lookups run only when every local check passed: a packet that is
  // already going to fail should not cost hundreds of requests.
  const localOk = failures.length === 0;
  if (!localOk) {
    checks.push({
      name: "codes_active",
      ok: false,
      severity: "error",
      detail: "Not checked against the terminology source yet: fix the errors above first.",
    });
    return finish("failed");
  }

  /* -- 1b'. an intensional "descendants and self of one ICD-10-CM / MedDRA concept" rule ---- */
  if (rule && umlsRuleSab && ctx.umls) {
    const spec = UMLS_SYSTEMS[umlsRuleSab];
    const resolved = await ctx.umls.resolve(umlsRuleSab, ctx.env);
    if (!resolved.ok) return { kind: "inconclusive", error: resolved.error, checks };
    sources.umls = resolved.source.label;
    versions.umls = resolved.source.version;
    const root = await resolved.source.verify(rule.code, ctx.env);
    if (root.outcome === "inconclusive") return { kind: "inconclusive", error: root.error, checks };
    if (root.outcome === "unavailable") return { kind: "inconclusive", error: root.reason, checks };
    if (root.outcome === "invalid") {
      error(
        "intensional_root_active",
        `The root concept ${rule.code} is not active in ${spec.label}: ${root.reason}.`,
      );
      checks.push({
        name: "intensional_expansion",
        ok: false,
        severity: "error",
        detail: "Not checked: the root concept is not active.",
      });
      return finish("failed");
    }
    okCheck(
      "intensional_root_active",
      `Root concept ${rule.code}${root.display ? ` (${root.display})` : ""} is active in ${spec.label} (${versions.umls}).`,
    );
    const desc = await resolved.source.descendants(rule.code, ctx.env);
    if (desc.outcome === "inconclusive") return { kind: "inconclusive", error: desc.error, checks };
    if (desc.outcome === "unavailable") return { kind: "inconclusive", error: desc.reason, checks };
    if (desc.outcome === "truncated") {
      // Not a proof that the rule is too big: the size is simply unknown. Retried next cycle.
      return {
        kind: "inconclusive",
        error: `UMLS descendants (${umlsRuleSab}): the list was still going after ${desc.pages} pages (${desc.counted} counted), so the size of the rule is not known`,
        checks,
      };
    }
    if (desc.outcome === "over-cap") {
      error(
        "intensional_expansion",
        `The rule (descendants and self of ${rule.code}) expands to more than ${INTENSIONAL_EXPANSION_MAX} concepts (${desc.atLeast} counted before stopping); only ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX} can be verified automatically.`,
      );
    } else {
      const total = desc.count + 1; // the root itself
      okCheck(
        "intensional_expansion",
        `The rule (descendants and self of ${rule.code}) expands to ${total} concept(s), within ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX}.`,
      );
      if (rule.expansion_total !== null && rule.expansion_total !== total) {
        warn(
          "intensional_expansion_drift",
          `The recorded expansion total was ${rule.expansion_total} but the current release expands to ${total}.`,
        );
      }
    }
    return finish(failures.length ? "failed" : "passed");
  }

  /* -- 1b. an intensional "descendants and self of one SNOMED concept" rule ----------- */
  if (rule) {
    const resolved = await ctx.snomed.resolve(ctx.env);
    if (!resolved.ok) return { kind: "inconclusive", error: resolved.error, checks };
    sources.snomed = resolved.source.label;
    versions.snomed = resolved.source.version;
    const root = await resolved.source.verify(rule.code, ctx.env);
    if (root.outcome === "inconclusive") return { kind: "inconclusive", error: root.error, checks };
    if (root.outcome === "invalid") {
      error(
        "intensional_root_active",
        `The root concept ${rule.code} is not active in SNOMED CT: ${root.reason}.`,
      );
      checks.push({
        name: "intensional_expansion",
        ok: false,
        severity: "error",
        detail: "Not checked: the root concept is not active.",
      });
      return finish("failed");
    }
    okCheck(
      "intensional_root_active",
      `Root concept ${rule.code}${root.display ? ` (${root.display})` : ""} is active in SNOMED CT (${versions.snomed}).`,
    );
    const ex = await expandSnomedDescendantsTotal(resolved.source, rule.code, ctx.env);
    if (ex.outcome === "inconclusive") return { kind: "inconclusive", error: ex.error, checks };
    if (ex.total < INTENSIONAL_EXPANSION_MIN || ex.total > INTENSIONAL_EXPANSION_MAX) {
      error(
        "intensional_expansion",
        `The rule (descendants and self of ${rule.code}) expands to ${ex.total} concept(s); only ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX} can be verified automatically.`,
      );
    } else {
      okCheck(
        "intensional_expansion",
        `The rule (descendants and self of ${rule.code}) expands to ${ex.total} concept(s), within ${INTENSIONAL_EXPANSION_MIN} to ${INTENSIONAL_EXPANSION_MAX}.`,
      );
    }
    if (rule.expansion_total !== null && rule.expansion_total !== ex.total) {
      warn(
        "intensional_expansion_drift",
        `The recorded expansion total was ${rule.expansion_total} but the current release expands to ${ex.total}.`,
      );
    }
    const claimedRule = versionDate(s(packet.code_system_version));
    const actualRule = versionDate(versions.snomed);
    if (claimedRule && actualRule && claimedRule !== actualRule) {
      warn(
        "version_matches",
        `Claimed version ${s(packet.code_system_version)} but the terminology source is at ${versions.snomed}; the rule was checked against the source's current release.`,
      );
    }
    return finish(failures.length ? "failed" : "passed");
  }

  let verdicts: CodeVerdict[];
  if (kind === "rxnorm") {
    sources.rxnorm = `RxNav REST ${ctx.rxnavBase ?? RXNAV_BASE}`;
    verdicts = await pool(codes, WORKERS, (c) => verifyRxNormCode(c.code, ctx.env, ctx.rxnavBase));
    // release label (informational)
    const v = await httpJson(`${ctx.rxnavBase ?? RXNAV_BASE}/version.json`, ctx.env);
    if (v.kind === "ok" && isRec(v.body) && s(v.body.version)) {
      versions.rxnorm = rxnavVersionToIso(s(v.body.version)) ?? s(v.body.version);
    } else {
      warn(
        "rxnorm_version",
        "Could not read the current RxNorm release from RxNav, so the claimed version was not compared.",
      );
    }
  } else if (sab && ctx.umls) {
    const resolved = await ctx.umls.resolve(sab, ctx.env);
    if (!resolved.ok) return { kind: "inconclusive", error: resolved.error, checks };
    sources.umls = resolved.source.label;
    versions.umls = resolved.source.version;
    const looked = await pool(codes, WORKERS, (c) => resolved.source.verify(c.code, ctx.env));
    // A source the key may not use is neither a pass nor a fail: the packet stays pending.
    const refused = looked.find((v) => v.outcome === "unavailable");
    if (refused && refused.outcome === "unavailable")
      return { kind: "inconclusive", error: refused.reason, checks };
    verdicts = looked.filter((v): v is CodeVerdict => v.outcome !== "unavailable");
  } else {
    const resolved = await ctx.snomed.resolve(ctx.env);
    if (!resolved.ok) return { kind: "inconclusive", error: resolved.error, checks };
    sources.snomed = resolved.source.label;
    versions.snomed = resolved.source.version;
    verdicts = await pool(codes, WORKERS, (c) => resolved.source.verify(c.code, ctx.env));
  }

  const byCode = new Map(codes.map((c) => [c.code, c]));
  const invalid = verdicts.filter(
    (v): v is Extract<CodeVerdict, { outcome: "invalid" }> => v.outcome === "invalid",
  );
  const inconclusive = verdicts.filter(
    (v): v is Extract<CodeVerdict, { outcome: "inconclusive" }> => v.outcome === "inconclusive",
  );
  const active = verdicts.filter(
    (v): v is Extract<CodeVerdict, { outcome: "active" }> => v.outcome === "active",
  );
  const sourceName = kind === "rxnorm" ? "RxNorm" : sab ? UMLS_SYSTEMS[sab].label : "SNOMED CT";

  if (invalid.length) {
    error(
      "codes_active",
      `${invalid.length} of ${codes.length} code(s) are not active in ${sourceName}: ${listed(invalid.map((v) => `${v.code} ${v.reason}`))}.`,
    );
  }

  // tty (RxNorm): a claimed tty must equal the authoritative one.
  if (kind === "rxnorm") {
    const wrong = active.filter((v) => {
      const claimed = byCode.get(v.code)?.tty;
      return claimed && v.tty && claimed.toLowerCase() !== v.tty.toLowerCase();
    });
    const unclaimed = active.filter((v) => !byCode.get(v.code)?.tty);
    if (wrong.length) {
      error(
        "code_tty",
        `Term type mismatch for ${wrong.length} code(s): ${listed(wrong.map((v) => `${v.code} is ${v.tty} in RxNorm, packet says ${byCode.get(v.code)?.tty}`))}.`,
      );
    } else if (!unclaimed.length)
      okCheck("code_tty", "Every code's term type (tty) matches RxNorm.");
    if (unclaimed.length)
      warn(
        "code_tty_claimed",
        `${unclaimed.length} code(s) state no tty, so it was not compared: ${listed(unclaimed.map((v) => v.code))}.`,
      );
  }

  if (inconclusive.length && invalid.length === 0 && failures.length === 0) {
    return {
      kind: "inconclusive",
      error: `${inconclusive.length} of ${codes.length} code lookup(s) were inconclusive; first: ${inconclusive[0].error}`,
      checks,
    };
  }

  if (invalid.length === 0 && inconclusive.length > 0) {
    // Definitively failed by another check (e.g. tty); record that the rest were not conclusive.
    checks.push({
      name: "codes_active",
      ok: false,
      severity: "error",
      detail: `${inconclusive.length} of ${codes.length} code lookup(s) were inconclusive (retried next cycle).`,
    });
  }
  if (invalid.length === 0 && inconclusive.length === 0) {
    // Affirmative for EVERY code, by construction: each verdict is `active`.
    okCheck(
      "codes_active",
      `All ${codes.length} code(s) confirmed active in ${sourceName} (${versions.rxnorm ?? versions.snomed ?? versions.umls ?? "current release"}) via ${kind === "rxnorm" ? sources.rxnorm : sab ? sources.umls : sources.snomed}.`,
    );
  }

  // display text: warnings only
  const mism = active.filter((v) => {
    const mine = byCode.get(v.code)?.display ?? "";
    return v.display && mine && normalizeDisplay(v.display) !== normalizeDisplay(mine);
  });
  if (mism.length) {
    warn(
      "display_text",
      `${mism.length} display text(s) differ from ${sourceName}: ${listed(mism.map((v) => `${v.code} "${byCode.get(v.code)?.display}" vs "${v.display}"`))}.`,
    );
  }

  // claimed code system version vs the source's release: warning only
  const claimed = versionDate(s(packet.code_system_version));
  const actual = versionDate(versions.rxnorm ?? versions.snomed ?? "");
  if (claimed && actual && claimed !== actual) {
    warn(
      "version_matches",
      `Claimed version ${s(packet.code_system_version)} but the terminology source is at ${versions.rxnorm ?? versions.snomed}; codes were checked against the source's current release.`,
    );
  }

  return finish(failures.length ? "failed" : "passed");

  function finish(kindOut: "passed" | "failed"): VerifyOutcome {
    const verification: Verification = {
      checked_at: ctx.nowIso(),
      versions,
      sources,
      checks,
      failures,
      warnings,
    };
    // Defence in depth: never report a pass unless every error check is ok and
    // every code was individually confirmed active.
    if (kindOut === "passed") {
      const allOk = checks.every((c) => c.ok || c.severity === "warning");
      const confirmed = rule
        ? ["intensional_root_active", "intensional_expansion"].every((n) =>
            checks.some((c) => c.name === n && c.ok),
          )
        : checks.some((c) => c.name === "codes_active" && c.ok) && codes.length > 0;
      if (!allOk || !confirmed || failures.length > 0) return { kind: "failed", verification };
    }
    return { kind: kindOut, verification };
  }
}

/** A fresh HttpEnv for one verification pass. */
export function makeHttpEnv(opts: {
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  maxRequests?: number | null;
  rateGapMs?: number;
  deadlineAt?: number | null;
}): HttpEnv {
  return {
    fetchImpl: opts.fetchImpl ?? ((url, init) => fetch(url, init)),
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: opts.now ?? (() => Date.now()),
    timeoutMs: opts.timeoutMs ?? 8000,
    budget: opts.maxRequests == null ? null : { remaining: opts.maxRequests },
    rateGapMs: opts.rateGapMs ?? 60,
    deadlineAt: opts.deadlineAt ?? null,
    nextSlotAt: { at: 0 },
  };
}
