/**
 * A mocked UMLS UTS for the ICD-10-CM / LOINC / MedDRA / HCPCS / CPT tests: it answers the two request
 * shapes the engine sends (source-concept lookup and /descendants) and records every URL. No network.
 *
 * The response shapes follow the UTS REST API's SourceAtomCluster (ui, name, rootSource, obsolete,
 * suppressible). They are hand-written, NOT recorded from a live call (the build sandbox cannot reach
 * UMLS and no key exists there): see the PR. That is why the engine calibrates every source first.
 */
import { afterEach, beforeEach } from "vitest";
import {
  UMLS_SYSTEMS,
  type FetchLike,
  type UmlsSab,
} from "../../../supabase/functions/_shared/vsac-packet-verification";

export const UMLS_KEY = "9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const UTS = "https://uts-ws.nlm.nih.gov/rest/content/current/source/";

export type UmlsConcept = {
  name: string;
  obsolete?: boolean | "omit";
  suppressible?: boolean | "omit";
  /** Override result.rootSource (default: the SAB asked for). */
  rootSource?: string;
};

/** The calibration canaries, as the engine asks for them. */
export const CANARIES: Record<UmlsSab, Record<string, UmlsConcept>> = {
  ICD10CM: { "E11.9": { name: "Type 2 diabetes mellitus without complications" } },
  LNC: { "4548-4": { name: "Hemoglobin A1c/Hemoglobin.total in Blood" } },
  MDR: { "10019211": { name: "Headache" } },
  HCPCS: { G0008: { name: "Administration of influenza virus vaccine" } },
  CPT: { "99213": { name: "Established patient office or other outpatient visit" } },
};

/**
 * What /descendants returns for a root.
 *  - a number: that many live descendants
 *  - { live, obsolete }: plus that many rows flagged obsolete
 *  - { endless: true }: every page is full, forever (a pagination that never ends)
 */
export type DescendantsSpec = number | { live: number; obsolete?: number } | { endless: true };

/**
 * Hierarchy rules are OFF for every UMLS system (VSAC's intensional support for ICD-10-CM and MedDRA is
 * not confirmed). The rule path is still built and tested: call this inside a describe to switch it on
 * for ICD-10-CM and MedDRA for the duration of each test there.
 */
export function switchOnUmlsHierarchy() {
  beforeEach(() => {
    UMLS_SYSTEMS.ICD10CM.hierarchy = true;
    UMLS_SYSTEMS.MDR.hierarchy = true;
  });
  afterEach(() => {
    UMLS_SYSTEMS.ICD10CM.hierarchy = false;
    UMLS_SYSTEMS.MDR.hierarchy = false;
  });
}

export type UmlsMockOpts = {
  /**
   * The release id the concept's `atoms` link names (the live API puts it there: ".../content/2026AB/source/...").
   * Default "2026AB". null: the response carries no such link.
   */
  release?: string | null;
  /** Concepts per SAB, ADDED to the canaries. */
  concepts?: Partial<Record<UmlsSab, Record<string, UmlsConcept>>>;
  /** Do not serve the canaries (to make calibration fail with a 404). */
  noCanaries?: boolean;
  /** Descendants by "SAB:root". A root that is not here has none (the API answers 404). */
  descendants?: Record<string, DescendantsSpec>;
  /** Answer every request for this SAB with this HTTP status (e.g. 403: not licensed). */
  deny?: Partial<Record<UmlsSab, number>>;
  /** Answer one code (or "SAB:code/descendants") with a status, or throw an Error. */
  override?: (url: string) => { status: number; json(): Promise<unknown> } | Error | undefined;
  /** Delay each UTS answer by this many ms (to observe concurrency). */
  delayMs?: number;
  /** Where every non-UTS URL goes (RxNav, a FHIR server). */
  base?: FetchLike;
};

const json = (status: number, body: unknown) => ({ status, json: async () => body });

export function mockUmls(opts: UmlsMockOpts = {}) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fn: FetchLike = async (url, init) => {
    calls.push(url);
    if (!url.startsWith(UTS)) {
      if (opts.base) return opts.base(url, init);
      throw new Error(`unmocked url ${url.replace(UMLS_KEY, "***")}`);
    }
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const o = opts.override?.(url);
      if (o instanceof Error) throw o;
      if (o) return o;
      const u = new URL(url);
      const m = u.pathname.match(
        /\/content\/current\/source\/([A-Z0-9]+)\/([^/]+)(\/descendants)?$/,
      );
      if (!m) return json(400, { error: "bad path" });
      const sab = m[1] as UmlsSab;
      const code = decodeURIComponent(m[2]);
      if (!u.searchParams.get("apiKey")) return json(401, { error: "no key" });
      const denied = opts.deny?.[sab];
      if (denied) return json(denied, { status: denied, error: "Forbidden" });
      if (m[3]) return descendants(sab, code, Number(u.searchParams.get("pageNumber") ?? 1));
      const concepts = {
        ...(opts.noCanaries ? {} : CANARIES[sab]),
        ...(opts.concepts?.[sab] ?? {}),
      };
      const c = concepts[code];
      if (!c)
        return json(404, { status: 404, error: "NotFound", message: "no such source concept" });
      return json(200, {
        pageSize: 25,
        pageNumber: 1,
        pageCount: 1,
        result: {
          classType: "SourceAtomCluster",
          ui: code,
          ...(c.suppressible === "omit" ? {} : { suppressible: c.suppressible ?? false }),
          ...(c.obsolete === "omit" ? {} : { obsolete: c.obsolete ?? false }),
          rootSource: c.rootSource ?? sab,
          atomCount: 1,
          ...(opts.release === null
            ? {}
            : {
                atoms: `https://uts-ws.nlm.nih.gov/rest/content/${opts.release ?? "2026AB"}/source/${sab}/${code}/atoms`,
              }),
          name: c.name,
        },
      });
    } finally {
      inFlight -= 1;
    }
  };

  function descendants(sab: UmlsSab, root: string, page: number) {
    const spec = opts.descendants?.[`${sab}:${root}`];
    if (spec === undefined) return json(404, { status: 404, error: "NotFound" });
    const size = 50;
    const rows: Array<Record<string, unknown>> = [];
    const row = (i: number, obsolete: boolean) => ({
      classType: "SourceAtomCluster",
      ui: `${root}.d${i}`,
      name: `descendant ${i} of ${root}`,
      rootSource: sab,
      obsolete,
      suppressible: false,
    });
    if (typeof spec === "object" && "endless" in spec) {
      // the same full page, forever, with the SAME ui values: a pagination that does not advance
      for (let i = 0; i < size; i++) rows.push(row(i, false));
    } else {
      const live = typeof spec === "number" ? spec : spec.live;
      const dead = typeof spec === "number" ? 0 : (spec.obsolete ?? 0);
      const all = [
        ...Array.from({ length: live }, (_, i) => row(i, false)),
        ...Array.from({ length: dead }, (_, i) => row(live + i, true)),
      ];
      rows.push(...all.slice((page - 1) * size, page * size));
    }
    return json(200, { pageSize: size, pageNumber: page, pageCount: 1, result: rows });
  }

  return {
    fn,
    calls,
    maxInFlight: () => maxInFlight,
    /** Concept lookups (not /descendants). */
    conceptCalls: () => calls.filter((c) => c.startsWith(UTS) && !c.includes("/descendants")),
    descendantCalls: () => calls.filter((c) => c.includes("/descendants")),
  };
}
