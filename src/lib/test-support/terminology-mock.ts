/**
 * Mocked terminology servers for the promotion tests: RxNav and a FHIR terminology server
 * (https://tx.example.org/r4) answering the exact request shapes the engine sends. No network.
 */
import type { FetchLike } from "../../../supabase/functions/_shared/vsac-packet-verification";

export const json = (status: number, body: unknown) => ({ status, json: async () => body });
export const TX = "https://tx.example.org/r4";
export const VERSION_URI = "http://snomed.info/sct/900000000000207008/version/20260701";

export type RxEntry = { status: string; tty?: string; name?: string };
export const RX: Record<string, RxEntry> = {
  "1364430": { status: "Active", tty: "IN", name: "apixaban" },
  "1599538": { status: "Active", tty: "SCD", name: "apixaban 5 MG Oral Tablet" },
  "999001": { status: "Remapped", tty: "IN", name: "apixaban (retired)" },
  "161": { status: "Active", tty: "IN", name: "acetaminophen" },
  "2193": { status: "Active", tty: "IN", name: "azithromycin" },
  "1298839": { status: "Active", tty: "SCD", name: "azithromycin 250 MG Oral Tablet" },
  "2191": { status: "Active", tty: "IN", name: "amoxicillin" },
};
export type SnomedEntry = { display: string; inactive?: boolean };
export const SNOMED: Record<string, SnomedEntry> = {
  "91302008": { display: "Sepsis" },
  "38341003": { display: "Hypertension" },
  "6096002": { display: "Retired concept", inactive: true },
  "129125009": { display: "Procedure with explicit context" },
};

export function lookupBody(code: string, display: string, inactive: boolean) {
  return {
    resourceType: "Parameters",
    parameter: [
      { name: "code", valueCode: code },
      { name: "version", valueString: VERSION_URI },
      { name: "display", valueString: display },
      {
        name: "property",
        part: [
          { name: "code", valueCode: "inactive" },
          { name: "value", valueBoolean: inactive },
        ],
      },
    ],
  };
}

export type Expand = number | "503" | "no-total" | "total-only-with-count-1" | "404";
/** What a mocked CodeSystem/$subsumes says; "503"/"429" are server trouble, "404" an unknown concept. */
export type SubsumesAnswer =
  "equivalent" | "subsumes" | "subsumed-by" | "not-subsumed" | "503" | "429" | "404" | "no-outcome";

export function designationBody(code: string, display: string, tag: string | null) {
  const designation = (value: string, useCode: string, useDisplay: string) => ({
    name: "designation",
    part: [
      { name: "language", valueCode: "en" },
      {
        name: "use",
        valueCoding: { system: "http://snomed.info/sct", code: useCode, display: useDisplay },
      },
      { name: "value", valueString: value },
    ],
  });
  return {
    resourceType: "Parameters",
    parameter: [
      { name: "code", valueCode: code },
      { name: "version", valueString: VERSION_URI },
      { name: "display", valueString: display },
      // a synonym first, so the parser must pick the FSN, not the first designation
      designation(`${display} synonym`, "900000000000013009", "Synonym"),
      designation(
        tag ? `${display} (${tag})` : display,
        "900000000000003001",
        "Fully specified name",
      ),
    ],
  };
}
export function mockFetch(
  opts: {
    rx?: Record<string, RxEntry>;
    tx?: Record<string, SnomedEntry>;
    expand?: Record<string, Expand | { total: number }>;
    /**
     * FSN semantic tag by code ("finding", "physical force", ...; null = no tag). A code in `tx` without an
     * entry here is a "(disorder)".
     */
    tags?: Record<string, string | null>;
    /** CodeSystem/$subsumes answers: by "codeA>codeB", or a function. Default: not-subsumed (equivalent for A = B). */
    subsumes?: Record<string, SubsumesAnswer> | ((a: string, b: string) => SubsumesAnswer);
    down?: boolean;
    onFetch?: (url: string) => void;
  } = {},
) {
  const calls: string[] = [];
  const fn: FetchLike = async (url) => {
    calls.push(url);
    opts.onFetch?.(url);
    if (opts.down) return json(503, null);
    let m = url.match(/\/rxcui\/([^/]+)\/(historystatus|properties)\.json$/);
    if (m && url.startsWith("https://rxnav.nlm.nih.gov/REST")) {
      const e = (opts.rx ?? RX)[m[1]] ?? { status: "UNKNOWN" };
      if (m[2] === "historystatus")
        return json(200, {
          rxcuiStatusHistory: {
            metaData: { status: e.status },
            attributes: { rxcui: m[1], name: e.name ?? "", tty: e.tty ?? "" },
          },
        });
      return json(
        200,
        e.status === "UNKNOWN" || !e.tty
          ? {}
          : { properties: { rxcui: m[1], name: e.name ?? "", tty: e.tty, suppress: "N" } },
      );
    }
    if (url === "https://rxnav.nlm.nih.gov/REST/version.json")
      return json(200, { version: "02-Nov-2026", apiVersion: "3.1.358" });
    m = url.match(
      /^https:\/\/tx\.example\.org\/r4\/CodeSystem\/\$lookup\?system=http%3A%2F%2Fsnomed\.info%2Fsct&code=(\d+)&property=inactive$/,
    );
    if (m) {
      const code = m[1];
      if (code === "138875005") return json(200, lookupBody(code, "SNOMED CT Concept", false));
      const e = (opts.tx ?? SNOMED)[code];
      if (!e)
        return json(404, {
          resourceType: "OperationOutcome",
          issue: [{ severity: "error", code: "not-found", diagnostics: `Unable to find ${code}` }],
        });
      return json(200, lookupBody(code, e.display, e.inactive === true));
    }
    m = url.match(
      /^https:\/\/tx\.example\.org\/r4\/CodeSystem\/\$lookup\?system=http%3A%2F%2Fsnomed\.info%2Fsct&code=(\d+)&property=designation$/,
    );
    if (m) {
      const code = m[1];
      const e = (opts.tx ?? SNOMED)[code];
      if (!e)
        return json(404, {
          resourceType: "OperationOutcome",
          issue: [{ severity: "error", code: "not-found", diagnostics: `Unable to find ${code}` }],
        });
      const tag = opts.tags && code in opts.tags ? opts.tags[code] : "disorder";
      return json(200, designationBody(code, e.display, tag));
    }
    if (url.startsWith(`${TX}/CodeSystem/$subsumes?`)) {
      const u = new URL(url);
      if (u.searchParams.get("system") !== "http://snomed.info/sct")
        throw new Error(`subsumes without the SNOMED system: ${url}`);
      if (u.searchParams.get("version") !== VERSION_URI)
        throw new Error(`subsumes without the release version URI: ${url}`);
      const a = u.searchParams.get("codeA") ?? "";
      const b = u.searchParams.get("codeB") ?? "";
      const pick = opts.subsumes;
      const answer: SubsumesAnswer =
        typeof pick === "function"
          ? pick(a, b)
          : (pick?.[`${a}>${b}`] ?? (a === b ? "equivalent" : "not-subsumed"));
      if (answer === "503" || answer === "429") return json(Number(answer), null);
      if (answer === "404")
        return json(404, { resourceType: "OperationOutcome", issue: [{ code: "not-found" }] });
      if (answer === "no-outcome") return json(200, { resourceType: "Parameters", parameter: [] });
      return json(200, {
        resourceType: "Parameters",
        parameter: [{ name: "outcome", valueCode: answer }],
      });
    }
    if (url.startsWith(`${TX}/ValueSet/$expand?`)) {
      const u = new URL(url);
      const vs = u.searchParams.get("url") ?? "";
      const count = Number(u.searchParams.get("count"));
      const root = vs.match(/fhir_vs=isa\/(\d+)$/)?.[1] ?? "";
      const e = (opts.expand ?? {})[root];
      if (e === undefined || e === "404")
        return json(404, { resourceType: "OperationOutcome", issue: [{ code: "not-found" }] });
      if (e === "503") return json(503, null);
      if (e === "no-total") return json(200, { resourceType: "ValueSet", expansion: {} });
      if (e === "total-only-with-count-1")
        return count === 1
          ? json(200, { resourceType: "ValueSet", expansion: { total: 77, contains: [] } })
          : json(200, { resourceType: "ValueSet", expansion: {} });
      const total = typeof e === "number" ? e : e.total;
      return json(200, { resourceType: "ValueSet", expansion: { total } });
    }
    throw new Error(`unmocked url ${url}`);
  };
  return {
    fn,
    calls,
    expandCalls: () => calls.filter((c) => c.includes("/ValueSet/$expand")),
    subsumesCalls: () =>
      calls
        .filter((c) => c.includes("/CodeSystem/$subsumes"))
        .map((c) => {
          const u = new URL(c);
          return `${u.searchParams.get("codeA")}>${u.searchParams.get("codeB")}`;
        }),
    designationCalls: () => calls.filter((c) => c.endsWith("&property=designation")),
  };
}
