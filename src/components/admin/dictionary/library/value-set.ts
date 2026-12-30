import type { Tables } from "@/integrations/supabase/types";
import { isSpehrLocalOid } from "@/lib/value-set-registry";

/** One code of a set. The set's vocabulary applies when the code names none of its own. */
export interface SetCode {
  code: string;
  display: string;
  system?: string | null;
  vocabulary?: string | null;
}
export interface SetChange {
  at: string;
  actor?: string;
  change: string;
}
export interface SetRule {
  rootConcept?: string;
  rootDisplay?: string;
  include?: string;
  exclude?: string[] | string;
  activeOnly?: boolean;
}
export type ValueSetStatus = "draft" | "review" | "published" | "deprecated" | "retired";

/** A row of `custom_value_sets`, with its JSON columns given their shape. */
export type ValueSet = Omit<
  Tables<"custom_value_sets">,
  "codes" | "change_history" | "intensional_rule" | "grouping_members" | "status"
> & {
  codes: SetCode[];
  change_history: SetChange[];
  intensional_rule: SetRule | null;
  grouping_members: { valueSetId?: string }[];
  status: ValueSetStatus;
};

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export function toValueSet(row: Tables<"custom_value_sets">): ValueSet {
  return {
    ...row,
    codes: list(row.codes),
    change_history: list(row.change_history),
    grouping_members: list(row.grouping_members),
    intensional_rule: row.intensional_rule as SetRule | null,
    status: row.status as ValueSetStatus,
  };
}

export const vocabularyOf = (c: SetCode, set: ValueSet) =>
  c.system ?? c.vocabulary ?? set.vocabulary;

export const STATUS_LABEL: Record<ValueSetStatus, string> = {
  draft: "Draft",
  review: "In review",
  published: "Published",
  deprecated: "Deprecated",
  retired: "Retired",
};
export const typeLabel = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);

/** True for an OID that VSAC gave out. SPEHR's own OIDs must never be looked up there: they could name another set. */
export const isVsacOid = (oid: string | null): oid is string => !!oid && !isSpehrLocalOid(oid);

/** Written with every change this screen makes. */
export const LIBRARY_ACTOR = "S.P.E.H.R. Terminology Services";

const SYSTEM_URIS: [RegExp, string][] = [
  [/snomed/i, "http://snomed.info/sct"],
  [/icd-?10/i, "http://hl7.org/fhir/sid/icd-10-cm"],
  [/loinc/i, "http://loinc.org"],
  [/rxnorm/i, "http://www.nlm.nih.gov/research/umls/rxnorm"],
  [/cpt/i, "http://www.ama-assn.org/go/cpt"],
  [/meddra/i, "http://terminology.hl7.org/CodeSystem/meddra"],
];
/** The address of a code system. */
export const systemUri = (vocabulary: string | null) =>
  SYSTEM_URIS.find(([re]) => re.test(vocabulary ?? ""))?.[1] ?? "urn:oid:unknown";

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
export const fhirUrlOf = (set: ValueSet) => `http://spehr.live/fhir/ValueSet/${slugOf(set.name)}`;

const FHIR_STATUS: Record<ValueSetStatus, string> = {
  draft: "draft",
  review: "draft",
  published: "active",
  deprecated: "retired",
  retired: "retired",
};

/** The set as a FHIR ValueSet resource. */
export function toFhirValueSet(set: ValueSet) {
  const root = set.type === "intensional" ? set.intensional_rule?.rootConcept : undefined;
  return {
    resourceType: "ValueSet",
    id: slugOf(set.name),
    url: set.fhir_url ?? fhirUrlOf(set),
    identifier: set.oid
      ? [{ system: "urn:ietf:rfc:3986", value: `urn:oid:${set.oid}` }]
      : undefined,
    version: set.version ?? "1.0.0",
    name: set.name.replace(/[^A-Za-z0-9]/g, ""),
    title: set.name,
    status: FHIR_STATUS[set.status],
    experimental: set.status !== "published",
    description: set.description,
    compose: {
      include: [
        {
          system: systemUri(set.vocabulary),
          ...(root
            ? { filter: [{ property: "concept", op: "is-a", value: root }] }
            : { concept: set.codes.map((c) => ({ code: c.code, display: c.display })) }),
        },
      ],
    },
  };
}

/** The set's stored codes as a FHIR expansion. */
export function toFhirExpansion(set: ValueSet) {
  return {
    resourceType: "ValueSet",
    status: FHIR_STATUS[set.status],
    expansion: {
      timestamp: new Date().toISOString(),
      total: set.codes.length,
      contains: set.codes.map((c) => ({
        system: systemUri(vocabularyOf(c, set)),
        code: c.code,
        display: c.display,
      })),
    },
  };
}
