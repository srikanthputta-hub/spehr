/**
 * Requirement content, the I/O half: looks the concepts up and counts live matches, then hands everything to the pure
 * rules in requirement-content.ts. Every lookup goes through a small port (`ContentPort`) so the whole authoring run is
 * tested with fakes; the real port talks to the `umls-proxy` edge function (UMLS search, hierarchy, crosswalk, RxNav),
 * to the same terminology sources background verification trusts (activity of each code), and to spehr's own tables.
 *
 * A lookup that cannot be answered (network, rate limit, budget) makes the whole run a RETRY: nothing is written and
 * the requirement is authored again next cycle. Only a definite answer becomes content or a hold.
 *
 * Response shapes relied on (from supabase/functions/umls-proxy/index.ts; not checked live from this repo):
 *   search          -> { result: { results: [{ ui, name }] } }               (UTS /search, returnIdType sourceUi)
 *   subsumes        -> { outcome: "equivalent"|"subsumes"|"subsumed-by"|"not-subsumed" }
 *   hierarchyExpand -> { codes: [{ code, name }], truncated }               (self first; capped at 500 by the proxy)
 *   crosswalk       -> { matches: [{ code, name, rootSource }] }            (404 normalised to [] by the proxy)
 *   rxnormDetail    -> RxNav properties.json { properties: { rxcui, name, tty, suppress } }
 *   rxnormRelated   -> RxNav related.json { relatedGroup: { conceptGroup: [{ tty, conceptProperties: [...] }] } }
 */

import {
  CONTENT_MAX_CODES,
  DRUG_TTYS,
  SNOMED_SUBSTANCE_ROOT,
  UMLS_SAB,
  assembleContent,
  filterMembers,
  heldContent,
  liveCodeSet,
  liveMatchColumns,
  ARRAY_CODE_COLUMNS,
  isCptCodeTerm,
  isLoincCodeTerm,
  planDefinition,
  planSearch,
  rankRootHits,
  selectDrugCodes,
  shapeLiveMatches,
  trimCodes,
  parseRxNavRelated,
  type AuthoredContent,
  type ContentCode,
  type ContentRequirement,
  type ContentRule,
  type ContentVocabulary,
  type ExcludedCode,
  type ExpansionRow,
  type RootConcept,
  type RootExpansion,
  type RxRow,
  type SearchHit,
} from "./requirement-content.ts";
import {
  createSnomedResolver,
  createUmlsResolver,
  lookupRxNormRelease,
  makeHttpEnv,
  snomedVersionLabel,
  umlsSabForCodeSystem,
  verifyRxNormCode,
  type FetchLike,
  type HttpEnv,
} from "./vsac-packet-verification.ts";
import type { MinimalUmlsClient } from "./value-set-registry.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

export type CodeCheck =
  | { outcome: "active"; display?: string }
  | { outcome: "invalid"; reason: string }
  /** The source will never answer for this vocabulary (e.g. the UMLS key is not licensed for CPT). */
  | { outcome: "unavailable"; reason: string }
  | { outcome: "inconclusive"; error: string };

/** Per table ("allergies.substance_snomed"), per code: how many records carry it. */
export type LiveCounts = Record<string, Record<string, number>>;

/** Every lookup the authoring makes. `null` always means "not answered now": the run is retried. */
export type ContentPort = {
  search(term: string, sab: string): Promise<SearchHit[] | null>;
  /** Is `code` the same as or a descendant of `ancestor`? */
  isA(code: string, ancestor: string, sab: string): Promise<boolean | null>;
  /** The root and its descendants (root first). */
  /** `cap`: stop after this many rows (root included) when the caller will trim the list anyway. */
  expand(
    code: string,
    sab: string,
    cap?: number,
  ): Promise<{ rows: ExpansionRow[]; truncated: boolean } | null>;
  crosswalk(code: string, fromSab: string, toSab: string): Promise<SearchHit[] | null>;
  /** "unknown" when RxNav has no such concept. */
  rxProperties(rxcui: string): Promise<RxRow | "unknown" | null>;
  rxRelated(rxcui: string, ttys: readonly string[]): Promise<RxRow[] | null>;
  verify(vocab: ContentVocabulary, code: string): Promise<CodeCheck>;
  /** The release the codes were checked against, for code_system_version. */
  version(vocab: ContentVocabulary): Promise<string | null>;
  liveCounts(columns: string[], codes: string[]): Promise<LiveCounts | null>;
};

export type AuthorOutcome =
  { kind: "content"; content: AuthoredContent } | { kind: "retry"; error: string };

export type AuthorOptions = {
  nowIso: () => string;
  /** The packet's notes: a person's "keep without live match: ..." line is read from here. */
  notes?: unknown;
  /** Substances crosswalked to RxNorm per drug set. */
  maxSubstances?: number;
  /** SNOMED CT codes crosswalked to ICD-10-CM per set. */
  maxCrosswalk?: number;
  maxCodes?: number;
  /** Lookups run this many at a time. */
  workers?: number;
};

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

class Retry extends Error {}
const need = <T>(v: T | null, what: string): T => {
  if (v === null) throw new Retry(what);
  return v;
};

/**
 * Authors the content of one requirement. Never throws for a lookup problem: that is `retry`. A definite dead end
 * (no root, every code inactive, a vocabulary the sources will not answer for, inert) is content with status "held".
 */
export async function authorRequirementContent(
  req: ContentRequirement,
  port: ContentPort,
  opts: AuthorOptions,
): Promise<AuthorOutcome> {
  try {
    return { kind: "content", content: await author(req, port, opts) };
  } catch (e) {
    if (e instanceof Retry) return { kind: "retry", error: e.message };
    throw e;
  }
}

async function author(
  req: ContentRequirement,
  port: ContentPort,
  opts: AuthorOptions,
): Promise<AuthoredContent> {
  const now = opts.nowIso();
  const workers = opts.workers ?? 3;
  const maxCodes = opts.maxCodes ?? CONTENT_MAX_CODES;
  const plan = planSearch(req);
  const held = (reason: string) => heldContent(req, plan, reason, now);
  if (plan.terms.length === 0)
    return held(`No search term could be taken from the name "${req.name}".`);
  const vocab = plan.vocabulary;
  const searchSab = UMLS_SAB[plan.searchVocabulary];
  const rationale: string[] = [
    `Vocabulary ${vocab}: ${req.lookup_mode ? `the consumer looks the set up by ${req.lookup_mode}` : "chosen from the set name and purpose"}${plan.searchVocabulary !== vocab ? `; concepts are found in ${plan.searchVocabulary} first` : ""}.`,
  ];

  /* -- roots ---------------------------------------------------------------------------------------- */
  const roots: RootConcept[] = [];
  const unmatched: string[] = [];
  const multiHit = vocab === "CPT" || vocab === "LOINC";
  /** LOINC / CPT codes already confirmed active while resolving code terms (not checked twice). */
  const confirmed = new Set<string>();
  for (const term of plan.terms) {
    if ((vocab === "LOINC" && isLoincCodeTerm(term)) || (vocab === "CPT" && isCptCodeTerm(term))) {
      // A code term is that exact LOINC (or CPT) code: looked up (and its activity checked) directly, one member.
      const code = term.trim();
      const v = await port.verify(vocab, code);
      if (v.outcome === "inconclusive") throw new Retry(v.error);
      if (v.outcome === "unavailable") return held(v.reason);
      if (v.outcome === "invalid") {
        unmatched.push(term);
        continue;
      }
      confirmed.add(code);
      if (!roots.some((r) => r.code === code))
        roots.push({ code, display: v.display?.trim() || code, term });
      if (plan.shape === "one_root") break;
      continue;
    }
    const hits = need(await port.search(term, searchSab), `UMLS search for "${term}"`);
    const ranked = rankRootHits(term, hits, plan.rootKind);
    let picked = 0;
    for (const h of ranked.slice(0, multiHit ? 20 : 3)) {
      if (roots.some((r) => r.code === h.code)) continue;
      if (plan.rootKind === "substance" && plan.searchVocabulary === "SNOMED CT") {
        const ok = need(
          await port.isA(h.code, SNOMED_SUBSTANCE_ROOT, searchSab),
          `UMLS subsumption check for ${h.code}`,
        );
        if (!ok) continue;
      }
      roots.push({ code: h.code, display: h.name, term });
      picked += 1;
      if (!multiHit) break;
    }
    if (picked === 0) unmatched.push(term);
    else if (plan.shape === "one_root") break;
  }
  if (roots.length === 0)
    return held(
      `No ${plan.searchVocabulary} concept matched ${plan.terms.map((t) => `"${t}"`).join(" or ")} closely enough to be the root. A person chooses the content.`,
    );
  for (const r of roots)
    rationale.push(`Root ${r.code} ${r.display} (found by searching "${r.term}").`);
  if (unmatched.length > 0)
    rationale.push(
      `No confident match for ${unmatched.map((t) => `"${t}"`).join(", ")}; left out.`,
    );

  /* -- expansions (SNOMED CT has a hierarchy; CPT and LOINC do not) ------------------------------- */
  const expansions: RootExpansion[] = [];
  if (plan.searchVocabulary === "SNOMED CT") {
    // Several roots share one trimmed list (at most maxCodes), so fetching 500 descendants of each is wasted work:
    // ask for enough per root to fill the list with room to choose from. One root keeps its full expansion (the rule
    // path needs the true size).
    const perRoot =
      plan.shape === "members" && roots.length > 1
        ? Math.max(40, Math.ceil((maxCodes * 1.5) / roots.length))
        : undefined;
    for (const r of roots) {
      const ex = need(
        await port.expand(r.code, searchSab, perRoot),
        `UMLS hierarchy for ${r.code}`,
      );
      const rows = ex.rows.length > 0 ? ex.rows : [{ code: r.code, name: r.display }];
      if (rows[0].code !== r.code) rows.unshift({ code: r.code, name: r.display });
      if (!rows[0].name) rows[0] = { ...rows[0], name: r.display };
      expansions.push({ root: r, members: rows, truncated: ex.truncated });
    }
  } else {
    for (const r of roots)
      expansions.push({ root: r, members: [{ code: r.code, name: r.display }], truncated: false });
  }

  const columns = liveMatchColumns(vocab, plan.kind);
  let definition: "intensional" | "extensional" = "extensional";
  let rule: ContentRule | null = null;
  let codes: ContentCode[] = [];
  let excluded: ExcludedCode[] = [];
  let members: string[] = [];
  let lowerBound = false;
  let counts: LiveCounts;

  if (vocab === "SNOMED CT" || vocab === "CPT" || vocab === "LOINC") {
    const all = [...new Set(expansions.flatMap((e) => e.members.map((m) => m.code)))];
    counts = need(await port.liveCounts(columns, all), "live record counts");
    const def = planDefinition(plan, vocab, expansions, {
      liveCodes: liveCodeSet(counts),
      maxCodes,
    });
    if (def.kind === "hold") return held(def.reason);
    if (def.kind === "rule") {
      definition = "intensional";
      rule = def.rule;
      excluded = def.excluded;
      members = def.members.map((m) => m.code);
      lowerBound = def.lowerBound;
      rationale.push(
        `One root covers the need: entered as a rule (descendants and self of ${rule.code}), ${rule.expansion_total ?? `at least ${members.length}`} concepts.`,
      );
    } else {
      codes = def.codes;
      excluded = def.excluded;
      members = codes.map((c) => c.code);
      rationale.push(
        `Entered as an explicit list of ${codes.length} codes${plan.shape === "members" ? " (one entry per member concept and its descendants)" : ""}.`,
      );
      if (def.trimmed > 0)
        rationale.push(
          `${def.trimmed} more codes were left out to keep the list within ${maxCodes}; codes in use in spehr were kept first.`,
        );
    }
  } else if (vocab === "RxNorm") {
    const r = await authorDrugCodes(expansions, port, columns, {
      maxSubstances: opts.maxSubstances ?? 40,
      maxCodes,
      workers,
    });
    if ("hold" in r) return held(r.hold);
    codes = r.codes;
    excluded = r.excluded;
    members = codes.map((c) => c.code);
    counts = r.counts;
    rationale.push(...r.rationale);
  } else {
    // ICD-10-CM: SNOMED CT conditions crosswalked through UMLS
    const snomed: ContentCode[] = [];
    for (const e of expansions)
      for (const c of filterMembers(e.members, "condition", "SNOMED CT").kept)
        if (!snomed.some((x) => x.code === c.code)) snomed.push(c);
    const rootCodes = new Set(roots.map((r) => r.code));
    const pick = trimCodes(snomed, opts.maxCrosswalk ?? 60, (c) =>
      rootCodes.has(c.code) ? 0 : 1,
    ).codes;
    const walked = await pool(pick, workers, (c) =>
      port.crosswalk(c.code, "SNOMEDCT_US", UMLS_SAB["ICD-10-CM"]),
    );
    const byCode = new Map<string, ContentCode>();
    walked.forEach((w, i) => {
      for (const m of need(w, `UMLS crosswalk for ${pick[i].code}`))
        if (m.code && !byCode.has(m.code)) byCode.set(m.code, { code: m.code, display: m.name });
    });
    if (byCode.size === 0)
      return held(
        "No ICD-10-CM code maps to the SNOMED CT concepts found. A person chooses the content.",
      );
    counts = need(await port.liveCounts(columns, [...byCode.keys()]), "live record counts");
    const live = liveCodeSet(counts);
    const t = trimCodes([...byCode.values()], maxCodes, (c) => (live.has(c.code) ? 0 : 1));
    codes = t.codes;
    members = codes.map((c) => c.code);
    rationale.push(
      `${codes.length} ICD-10-CM codes from the UMLS crosswalk of ${pick.length} SNOMED CT concepts.`,
    );
  }

  /* -- activity: the rule's root, or every listed code -------------------------------------------- */
  const checkVocab: ContentVocabulary = vocab;
  if (rule) {
    const v = await port.verify("SNOMED CT", rule.code);
    if (v.outcome === "inconclusive") throw new Retry(v.error);
    if (v.outcome === "unavailable") return held(v.reason);
    if (v.outcome === "invalid")
      return held(`The root ${rule.code} is not active in SNOMED CT: ${v.reason}.`);
  } else if (vocab !== "RxNorm") {
    // RxNav related.json returns current concepts only and the suppress flag was read above, so drug codes are
    // checked by background verification alone.
    const verdicts = await pool(codes, workers, (c) =>
      confirmed.has(c.code)
        ? Promise.resolve<CodeCheck>({ outcome: "active" })
        : port.verify(checkVocab, c.code),
    );
    const stillActive: ContentCode[] = [];
    for (let i = 0; i < codes.length; i++) {
      const v = verdicts[i];
      if (v.outcome === "inconclusive") throw new Retry(v.error);
      if (v.outcome === "unavailable") return held(v.reason);
      if (v.outcome === "invalid")
        excluded.push({
          code: codes[i].code,
          display: codes[i].display || codes[i].code,
          reason: `inactive in ${vocab}: ${v.reason}`,
        });
      else stillActive.push(codes[i]);
    }
    if (stillActive.length === 0) return held(`None of the codes found is active in ${vocab}.`);
    codes = stillActive;
    members = codes.map((c) => c.code);
  }

  const version = await port.version(vocab);
  return assembleContent(
    req,
    {
      vocabulary: vocab,
      kind: plan.kind,
      definition,
      rule,
      codes,
      excluded,
      roots,
      live: shapeLiveMatches(counts, members, lowerBound),
      rationale,
      code_system_version: version,
      notes: opts.notes,
    },
    now,
  );
}

/** Substances -> RxNorm ingredients (crosswalk) -> the clinical drugs and packs that contain them (RxNav). */
async function authorDrugCodes(
  expansions: RootExpansion[],
  port: ContentPort,
  columns: string[],
  o: { maxSubstances: number; maxCodes: number; workers: number },
): Promise<
  | { codes: ContentCode[]; excluded: ExcludedCode[]; counts: LiveCounts; rationale: string[] }
  | { hold: string }
> {
  const substances: ContentCode[] = [];
  for (const e of expansions)
    for (const c of filterMembers(e.members, "substance", "SNOMED CT").kept)
      if (!substances.some((x) => x.code === c.code)) substances.push(c);
  const rootCodes = new Set(expansions.map((e) => e.root.code));
  const pick = trimCodes(substances, o.maxSubstances, (c) => (rootCodes.has(c.code) ? 0 : 1)).codes;
  const walked = await pool(pick, o.workers, (c) =>
    port.crosswalk(c.code, "SNOMEDCT_US", "RXNORM"),
  );
  const rxcuis: string[] = [];
  walked.forEach((w, i) => {
    for (const m of need(w, `UMLS crosswalk for ${pick[i].code}`))
      if (m.code && !rxcuis.includes(m.code)) rxcuis.push(m.code);
  });
  const props = await pool(rxcuis, o.workers, (c) => port.rxProperties(c));
  const ingredients: RxRow[] = [];
  props.forEach((p, i) => {
    const row = need(p, `RxNav properties for ${rxcuis[i]}`);
    if (row === "unknown") return;
    if (["IN", "PIN", "MIN"].includes(row.tty.toUpperCase())) ingredients.push(row);
  });
  if (ingredients.length === 0)
    return {
      hold: "No RxNorm ingredient maps to the substances found. A person chooses the content.",
    };
  const related = await pool(
    ingredients.filter((r) => r.tty.toUpperCase() === "IN"),
    o.workers,
    (r) =>
      port.rxRelated(
        r.code,
        DRUG_TTYS.filter((t) => t !== "IN"),
      ),
  );
  const rows: RxRow[] = [...ingredients];
  for (const r of related) rows.push(...need(r, "RxNav related concepts"));
  const allCodes = [...new Set(rows.map((r) => r.code))];
  const counts = need(await port.liveCounts(columns, allCodes), "live record counts");
  const sel = selectDrugCodes(rows, { liveCodes: liveCodeSet(counts), maxCodes: o.maxCodes });
  const rationale = [
    `${ingredients.length} RxNorm ingredient(s) from the UMLS crosswalk of ${pick.length} SNOMED CT substance(s), with their clinical drugs and packs (${DRUG_TTYS.join(", ")}).`,
  ];
  if (sel.trimmed > 0)
    rationale.push(
      `${sel.trimmed} more drug codes were left out to keep the list within ${o.maxCodes}; codes in use in spehr, then ingredients and clinical drugs were kept first.`,
    );
  return { codes: sel.codes, excluded: sel.excluded, counts, rationale };
}

/* ------------------------------------------------------------------ */
/*  The real port                                                      */
/* ------------------------------------------------------------------ */

/** One umls-proxy call; null when the proxy or UMLS did not answer. */
/**
 * One call to the umls-proxy edge function, paced and retried.
 *
 * NLM's UMLS service pushes back on bursts (about 20 requests a second per address), and when it does, the calls in
 * the next second or so fail too. A drug set needs ~100 lookups, so calls are spaced `gapMs` (70ms, about 14 a second) apart across all
 * workers, and a failed call is retried with growing waits before it gives up and returns null (the caller then
 * treats the run as a retry). A valid empty answer (no mapping) is NOT a failure.
 */
const proxyTiming = { gapMs: 70, waitsMs: [600, 1500, 3500] };
let proxyNextSlot = 0;

/** For tests: shorten the pacing so a unit test does not wait seconds. */
export function setProxyTimingForTests(t: { gapMs: number; waitsMs: number[] }): void {
  proxyTiming.gapMs = t.gapMs;
  proxyTiming.waitsMs = t.waitsMs;
  proxyNextSlot = 0;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function paced(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, proxyNextSlot);
  proxyNextSlot = at + proxyTiming.gapMs;
  if (at > now) await sleep(at - now);
}

async function proxy(
  client: MinimalUmlsClient,
  action: string,
  params: AnyRow,
): Promise<AnyRow | null> {
  let why = "no response";
  for (let attempt = 0; ; attempt++) {
    await paced();
    try {
      const { data, error } = await client.functions.invoke("umls-proxy", {
        body: { action, params },
      });
      if (!error && data && !(data as AnyRow).error) return data as AnyRow;
      why = error
        ? String((error as { message?: unknown }).message ?? error).slice(0, 160)
        : String((data as AnyRow | null)?.error ?? "empty response") +
          ((data as AnyRow | null)?.detail
            ? `: ${String((data as AnyRow).detail).slice(0, 120)}`
            : "");
    } catch (e) {
      why = `threw ${String(e).slice(0, 120)}`;
    }
    const wait = proxyTiming.waitsMs[attempt];
    if (wait === undefined) {
      console.warn(
        `[auto-term] umls-proxy ${action} failed after ${attempt + 1} attempts: ${why} (${JSON.stringify(params).slice(0, 100)})`,
      );
      return null;
    }
    await sleep(wait);
  }
}

const LIVE_CHUNK = 150;

/** Counts records whose code column holds one of `codes`, per table and code. */
export function dbLiveCounter(client: MinimalUmlsClient): ContentPort["liveCounts"] {
  return async (columns, codes) => {
    const out: LiveCounts = {};
    for (const col of columns) {
      const [table, column] = col.split(".");
      const counts: Record<string, number> = {};
      for (let i = 0; i < codes.length; i += LIVE_CHUNK) {
        const chunk = codes.slice(i, i + LIVE_CHUNK);
        if (ARRAY_CODE_COLUMNS.has(col)) {
          // text[] column: rows whose array shares a code with the chunk; each matching element counts once per row
          const { data, error } = await client
            .from(table)
            .select(column)
            .overlaps(column, chunk)
            .limit(50_000);
          if (error || !Array.isArray(data)) return null;
          const want = new Set(chunk);
          for (const r of data as AnyRow[]) {
            const arr = Array.isArray(r?.[column]) ? (r[column] as unknown[]) : [];
            for (const k of new Set(arr.map((x) => String(x ?? "").trim())))
              if (want.has(k)) counts[k] = (counts[k] ?? 0) + 1;
          }
          continue;
        }
        const { data, error } = await client
          .from(table)
          .select(column)
          .in(column, chunk)
          .limit(50_000);
        if (error || !Array.isArray(data)) return null;
        for (const r of data as AnyRow[]) {
          const k = String(r?.[column] ?? "").trim();
          if (k) counts[k] = (counts[k] ?? 0) + 1;
        }
      }
      out[col] = counts;
    }
    return out;
  };
}

/**
 * Code activity through the same sources background verification trusts (FHIR terminology server or UMLS for SNOMED
 * CT, UMLS for ICD-10-CM / CPT / LOINC, RxNav for RxNorm). One HttpEnv per authoring run (budget and deadline).
 */
export function createContentVerifier(opts: {
  snomedFhirBase?: string | null;
  umlsApiKey?: string | null;
  env: HttpEnv;
}): Pick<ContentPort, "verify" | "version"> {
  const snomed = createSnomedResolver({
    fhirBase: opts.snomedFhirBase,
    umlsApiKey: opts.umlsApiKey,
  });
  const umls = opts.umlsApiKey ? createUmlsResolver({ apiKey: opts.umlsApiKey }) : null;
  return {
    async verify(vocab, code) {
      if (vocab === "RxNorm") {
        const v = await verifyRxNormCode(code, opts.env);
        return v.outcome === "active" ? { outcome: "active", display: v.display } : v;
      }
      if (vocab === "SNOMED CT") {
        const r = await snomed.resolve(opts.env);
        if (!r.ok) return { outcome: "inconclusive", error: r.error };
        const v = await r.source.verify(code, opts.env);
        return v.outcome === "active" ? { outcome: "active", display: v.display } : v;
      }
      const sab = umlsSabForCodeSystem(vocab);
      if (!sab || !umls)
        return {
          outcome: "unavailable",
          reason: `${vocab} codes cannot be checked: no UMLS key is configured`,
        };
      const r = await umls.resolve(sab, opts.env);
      if (!r.ok)
        return r.kind === "unavailable"
          ? { outcome: "unavailable", reason: r.error }
          : { outcome: "inconclusive", error: r.error };
      const v = await r.source.verify(code, opts.env);
      return v.outcome === "active" ? { outcome: "active", display: v.display } : v;
    },
    async version(vocab) {
      try {
        if (vocab === "RxNorm") {
          const r = await lookupRxNormRelease(opts.env);
          return r.kind === "ok" ? r.label : null;
        }
        if (vocab === "SNOMED CT") {
          const r = await snomed.resolve(opts.env);
          return r.ok ? (snomedVersionLabel(r.source.version) ?? r.source.version) : null;
        }
        const sab = umlsSabForCodeSystem(vocab);
        if (!sab || !umls) return null;
        const r = await umls.resolve(sab, opts.env);
        return r.ok ? r.source.version : null;
      } catch {
        return null;
      }
    },
  };
}

/** The production port: umls-proxy for concepts, the verification sources for activity, the tables for live use. */
export function umlsProxyContentPort(
  client: MinimalUmlsClient,
  verifier: Pick<ContentPort, "verify" | "version">,
  liveCounts: ContentPort["liveCounts"] = dbLiveCounter(client),
): ContentPort {
  return {
    async search(term, sab) {
      const data = await proxy(client, "search", {
        string: term,
        sabs: sab,
        pageSize: 25,
        searchType: "words",
        returnIdType: "sourceUi",
      });
      if (!data) return null;
      const rows = Array.isArray(data?.result?.results) ? data.result.results : [];
      return (rows as AnyRow[])
        .map((r) => ({ code: String(r?.ui ?? "").trim(), name: String(r?.name ?? "") }))
        .filter((r) => r.code && r.code !== "NONE");
    },
    async isA(code, ancestor, sab) {
      const data = await proxy(client, "subsumes", { sab, codeA: code, codeB: ancestor });
      if (!data || typeof data.outcome !== "string") return null;
      return data.outcome === "subsumed-by" || data.outcome === "equivalent";
    },
    async expand(code, sab) {
      const data = await proxy(client, "hierarchyExpand", {
        sab,
        code,
        operator: "descendantOrSelfOf",
      });
      if (!data || !Array.isArray(data.codes)) return null;
      return {
        rows: (data.codes as AnyRow[])
          .map((r) => ({
            code: String(r?.code ?? "").trim(),
            name: String(r?.name ?? ""),
            ...(r?.obsolete === true ? { obsolete: true } : {}),
            ...(r?.suppressible === true ? { suppressible: true } : {}),
          }))
          .filter((r) => r.code),
        truncated: data.truncated === true,
      };
    },
    async crosswalk(code, fromSab, toSab) {
      const data = await proxy(client, "crosswalk", { fromSab, fromCode: code, toSab });
      if (!data) return null;
      const rows = Array.isArray(data.matches) ? data.matches : [];
      return (rows as AnyRow[])
        .map((r) => ({ code: String(r?.code ?? "").trim(), name: String(r?.name ?? "") }))
        .filter((r) => r.code && r.code !== "NONE");
    },
    async rxProperties(rxcui) {
      const data = await proxy(client, "rxnormDetail", { rxcui });
      if (!data) return null;
      const p = data.properties;
      if (!p || typeof p !== "object" || !p.rxcui) return "unknown";
      return {
        code: String(p.rxcui),
        name: String(p.name ?? ""),
        tty: String(p.tty ?? ""),
        suppress: p.suppress == null ? null : String(p.suppress),
      };
    },
    async rxRelated(rxcui, ttys) {
      const data = await proxy(client, "rxnormRelated", { rxcui, tty: ttys.join(" ") });
      if (!data) return null;
      return parseRxNavRelated(data);
    },
    verify: verifier.verify,
    version: verifier.version,
    liveCounts,
  };
}

/* ------------------------------------------------------------------ */
/*  The direct port: NLM's UMLS and RxNav, no second edge function        */
/* ------------------------------------------------------------------ */

const UTS = "https://uts-ws.nlm.nih.gov/rest";
const RXNAV = "https://rxnav.nlm.nih.gov/REST";
const HIERARCHY_CAP = 500;
const RELATION_PAGE = 50;

type Got = { status: number; body: AnyRow | null } | null;

/**
 * GET with pacing and retries. Resolves to null only when NLM cannot be reached after the retries (network error,
 * 429 or 5xx); a 404 is an answer ({status: 404}). The api key never appears in a message.
 */
function createDirectGet(fetchImpl: FetchLike, apiKey: string) {
  return async (url: string): Promise<Got> => {
    let why = "no response";
    for (let attempt = 0; ; attempt++) {
      await paced();
      try {
        const res = await fetchImpl(url, { headers: { Accept: "application/json" } });
        if (res.status === 404) return { status: 404, body: null };
        if (res.status >= 200 && res.status < 300) {
          let body: AnyRow | null = null;
          try {
            body = (await res.json()) as AnyRow;
          } catch {
            body = null;
          }
          return { status: res.status, body };
        }
        why = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) return { status: res.status, body: null };
      } catch (e) {
        why = `threw ${String(e).slice(0, 100)}`;
      }
      const wait = proxyTiming.waitsMs[attempt];
      if (wait === undefined) {
        const shown = url.split("?")[0].replace(UTS, "UTS").replace(RXNAV, "RxNav");
        console.warn(
          `[auto-term] direct lookup failed after ${attempt + 1} attempts: ${why} (${shown.replaceAll(apiKey, "***")})`,
        );
        return null;
      }
      await sleep(wait);
    }
  };
}

function relatedRows(body: AnyRow | null): Array<{ code: string; name: string }> {
  const rows = Array.isArray(body?.result) ? (body!.result as AnyRow[]) : [];
  const out: Array<{ code: string; name: string }> = [];
  for (const r of rows) {
    let code = String(r?.ui ?? "").trim();
    if (!code) {
      const tail = String(r?.code ?? "");
      code = tail.includes("/") ? (tail.split("/").pop() ?? "") : tail;
    }
    if (code && code !== "NONE") out.push({ code, name: String(r?.name ?? "") });
  }
  return out;
}

/**
 * The same lookups as the umls-proxy port, made straight to NLM from the authoring run. Used when a UMLS key is
 * configured: one fewer hop per lookup, and no edge-to-edge invocation limit to hit over ~100 lookups per drug set.
 */
export function directUmlsContentPort(
  verifier: Pick<ContentPort, "verify" | "version">,
  liveCounts: ContentPort["liveCounts"],
  opts: { apiKey: string; fetchImpl?: FetchLike },
): ContentPort {
  const key = encodeURIComponent(opts.apiKey);
  const get = createDirectGet(opts.fetchImpl ?? ((u, i) => fetch(u, i)), opts.apiKey);

  /** Pages of ancestors / descendants of a source concept (404 = none). null = NLM did not answer. */
  async function related(
    sab: string,
    code: string,
    relation: "ancestors" | "descendants",
    cap: number,
    maxPages: number,
  ): Promise<Array<{ code: string; name: string }> | null> {
    const out: Array<{ code: string; name: string }> = [];
    const seen = new Set<string>();
    for (let page = 1; page <= maxPages; page++) {
      const r = await get(
        `${UTS}/content/current/source/${encodeURIComponent(sab)}/${encodeURIComponent(code)}/${relation}` +
          `?pageNumber=${page}&pageSize=${RELATION_PAGE}&apiKey=${key}`,
      );
      if (r === null) return null;
      if (r.status !== 200) break;
      const rows = relatedRows(r.body);
      if (rows.length === 0) break;
      for (const row of rows) {
        if (seen.has(row.code)) continue;
        seen.add(row.code);
        out.push(row);
        if (out.length >= cap) return out;
      }
      if (rows.length < RELATION_PAGE) break;
    }
    return out;
  }

  return {
    async search(term, sab) {
      const qs = new URLSearchParams({
        string: term,
        sabs: sab,
        returnIdType: "sourceUi",
        searchType: "words",
        pageSize: "25",
      });
      const r = await get(`${UTS}/search/current?${qs}&apiKey=${key}`);
      if (r === null || r.status !== 200) return r === null ? null : [];
      const rows = Array.isArray(r.body?.result?.results)
        ? (r.body!.result.results as AnyRow[])
        : [];
      return rows
        .map((x) => ({ code: String(x?.ui ?? "").trim(), name: String(x?.name ?? "") }))
        .filter((x) => x.code && x.code !== "NONE");
    },
    async isA(code, ancestor, sab) {
      if (code === ancestor) return true;
      const anc = await related(sab, code, "ancestors", Infinity, 10);
      return anc === null ? null : anc.some((a) => a.code === ancestor);
    },
    async expand(code, sab, cap) {
      const limit = Math.min(cap ?? HIERARCHY_CAP, HIERARCHY_CAP);
      const anchor = await get(
        `${UTS}/content/current/source/${encodeURIComponent(sab)}/${encodeURIComponent(code)}?apiKey=${key}`,
      );
      if (anchor === null) return null;
      const name = String(anchor.body?.result?.name ?? "");
      const desc = await related(
        sab,
        code,
        "descendants",
        limit - 1,
        Math.ceil(limit / RELATION_PAGE) + 1,
      );
      if (desc === null) return null;
      const rows = [{ code, name }, ...desc];
      return { rows: rows.slice(0, limit), truncated: rows.length >= limit };
    },
    async crosswalk(code, fromSab, toSab) {
      const r = await get(
        `${UTS}/crosswalk/current/source/${encodeURIComponent(fromSab)}/${encodeURIComponent(code)}` +
          `?targetSource=${encodeURIComponent(toSab)}&apiKey=${key}`,
      );
      if (r === null) return null;
      if (r.status === 200) {
        const rows = Array.isArray(r.body?.result) ? (r.body!.result as AnyRow[]) : [];
        const hits = rows
          .map((x) => ({ code: String(x?.ui ?? "").trim(), name: String(x?.name ?? "") }))
          .filter((x) => x.code && x.code !== "NONE");
        if (hits.length > 0) return hits;
      }
      // no direct crosswalk: go through the concept (CUI) and take its atoms in the target vocabulary
      const src = await get(
        `${UTS}/content/current/source/${encodeURIComponent(fromSab)}/${encodeURIComponent(code)}?apiKey=${key}`,
      );
      if (src === null) return null;
      const cui = String(src.body?.result?.concept ?? "").match(/CUI\/([A-Z0-9]+)/i)?.[1];
      if (!cui) return [];
      const atoms = await get(
        `${UTS}/content/current/CUI/${encodeURIComponent(cui)}/atoms?sabs=${encodeURIComponent(toSab)}&apiKey=${key}`,
      );
      if (atoms === null) return null;
      const seen = new Set<string>();
      const out: SearchHit[] = [];
      for (const a of Array.isArray(atoms.body?.result) ? (atoms.body!.result as AnyRow[]) : []) {
        const c = a?.code ? String(a.code).split("/").pop() : "";
        if (!c || c === "NONE" || seen.has(c)) continue;
        seen.add(c);
        out.push({ code: c, name: String(a.name ?? "") });
        if (out.length >= 10) break;
      }
      return out;
    },
    async rxProperties(rxcui) {
      const r = await get(`${RXNAV}/rxcui/${encodeURIComponent(rxcui)}/properties.json`);
      if (r === null) return null;
      const p = r.body?.properties;
      if (!p || typeof p !== "object" || !p.rxcui) return "unknown";
      return {
        code: String(p.rxcui),
        name: String(p.name ?? ""),
        tty: String(p.tty ?? ""),
        suppress: p.suppress == null ? null : String(p.suppress),
      };
    },
    async rxRelated(rxcui, ttys) {
      const r = await get(
        `${RXNAV}/rxcui/${encodeURIComponent(rxcui)}/related.json?tty=${encodeURIComponent(ttys.join(" "))}`,
      );
      if (r === null) return null;
      return r.body ? parseRxNavRelated(r.body) : [];
    },
    verify: verifier.verify,
    version: verifier.version,
    liveCounts,
  };
}

/** Requirements authored per cycle (each is many lookups). */
export const AUTHOR_PER_CYCLE = 2;
const AUTHOR_DEADLINE_MS = 90_000;
/** Do not start another brief with less than this left of the run. */
const AUTHOR_START_MARGIN_MS = 25_000;
const AUTHOR_MAX_REQUESTS = 1_500;

/** What runRequirementPacketPass needs: author one requirement. */
export type RequirementContentAuthor = {
  author(req: ContentRequirement, notes: unknown): Promise<AuthorOutcome>;
  perCycle: number;
  /** False once too little of the run's time is left to start another brief (it would be cut off, wasting the work). */
  hasTime?: () => boolean;
};

/** The production author, built by the cycle from the verification options (same sources, same key). */
export function createRequirementContentAuthor(opts: {
  client: MinimalUmlsClient;
  snomedFhirBase?: string | null;
  umlsApiKey?: string | null;
  fetchImpl?: FetchLike;
  now?: () => number;
  /** How long this run may spend in total (default AUTHOR_DEADLINE_MS). */
  deadlineMs?: number;
  /** Briefs to author in this run (default AUTHOR_PER_CYCLE). */
  perRun?: number;
}): RequirementContentAuthor {
  const now = opts.now ?? (() => Date.now());
  const deadlineAt = now() + (opts.deadlineMs ?? AUTHOR_DEADLINE_MS);
  const env = makeHttpEnv({
    fetchImpl: opts.fetchImpl,
    now,
    maxRequests: opts.deadlineMs ? AUTHOR_MAX_REQUESTS * 3 : AUTHOR_MAX_REQUESTS,
    deadlineAt,
  });
  const verifier = createContentVerifier({
    snomedFhirBase: opts.snomedFhirBase,
    umlsApiKey: opts.umlsApiKey,
    env,
  });
  // With a UMLS key the lookups go straight to NLM; without one they go through the umls-proxy function.
  const port = opts.umlsApiKey
    ? directUmlsContentPort(verifier, dbLiveCounter(opts.client), {
        apiKey: opts.umlsApiKey,
        fetchImpl: opts.fetchImpl,
      })
    : umlsProxyContentPort(opts.client, verifier);
  return {
    perCycle: opts.perRun ?? AUTHOR_PER_CYCLE,
    hasTime: () => now() < deadlineAt - AUTHOR_START_MARGIN_MS,
    author: (req, notes) =>
      authorRequirementContent(req, port, {
        nowIso: () => new Date(now()).toISOString(),
        notes,
      }),
  };
}
