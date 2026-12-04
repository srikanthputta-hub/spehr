/**
 * The four VSAC Purpose fields, written so they can be typed into VSAC AS WRITTEN.
 *
 * A browser agent copies this text into VSAC verbatim and nobody edits it, so it must read as a
 * finished value set description: no internal request name ("Condition coverage for ..."), no
 * consumer name, no "A human steward should refine ...", no "(e.g., ...)" sample lists.
 *
 * One home for the templates: the Auto Terminologist's request-time recommendation
 * (`value-set-registry.ts`), the draft-packet builder and the promotion pass all call
 * `composePurpose`, and verification's `purpose_publishable` check uses the same forbidden-phrase
 * list. Pure and dependency-free (only `vsac-safe-text.ts`), so Deno and Vite both import it.
 */
import { vsacSafeText } from "./vsac-safe-text.ts";

/** What the value set is for. Decides which sentence template applies. */
export type PurposeKind = "condition" | "allergen" | "other";

/** The most codes listed by name in the inclusion criteria of an extensional set. */
export const MAX_LISTED_CODES = 10;

/**
 * Phrases that mean a purpose field (or the title) is still engine placeholder text. Matched
 * case-insensitively. "Proactive Sweep" and "Dormancy Sweep" are the engine's own consumer names.
 */
export const FORBIDDEN_PURPOSE_PHRASES = [
  "Condition coverage for",
  "Allergen-class coverage for",
  "Drug-Allergy coverage for",
  "Auto Terminologist",
  "Proactive Sweep",
  "Dormancy Sweep",
  "flagged by",
  "A human steward should refine",
  "(e.g.,",
  "Not validated",
] as const;

/** The first forbidden phrase `text` contains, as spelled in the list, or null. */
export function findForbiddenPurposePhrase(text: unknown): string | null {
  if (typeof text !== "string" || !text) return null;
  const lower = text.toLowerCase();
  for (const phrase of FORBIDDEN_PURPOSE_PHRASES)
    if (lower.includes(phrase.toLowerCase())) return phrase;
  return null;
}

const FIELD_LABELS: Array<[string, string]> = [
  ["clinical_focus", "Clinical focus"],
  ["data_element_scope", "Data element scope"],
  ["inclusion_criteria", "Inclusion criteria"],
  ["exclusion_criteria", "Exclusion criteria"],
];

/** Human-readable failures naming the field and the phrase (empty when the text is publishable). */
export function describeUnpublishablePurpose(packet: {
  title?: unknown;
  purpose?: unknown;
}): string[] {
  const out: string[] = [];
  const check = (label: string, value: unknown) => {
    const phrase = findForbiddenPurposePhrase(value);
    if (phrase)
      out.push(
        `${label} contains placeholder text that cannot be typed into VSAC as written: "${phrase}".`,
      );
  };
  check("Title", packet.title);
  const purpose =
    packet.purpose && typeof packet.purpose === "object" && !Array.isArray(packet.purpose)
      ? (packet.purpose as Record<string, unknown>)
      : {};
  for (const [key, label] of FIELD_LABELS) check(label, purpose[key]);
  return out;
}

const QUOTED_REQUEST_NAME =
  /^(?:condition|allergy-class|allergen-class|drug-allergy)\s+coverage\s+for\s+"(.+)"$/i;

/** The clinical topic of a request name: `Condition coverage for "Hypertension"` -> `Hypertension`. */
export function requestTopic(requestedName: string): string {
  const name = String(requestedName ?? "").trim();
  const quoted = QUOTED_REQUEST_NAME.exec(name);
  const bare = (quoted ? quoted[1] : name.replace(/^drug-allergy coverage for\s+/i, ""))
    .replace(/["“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return bare || name;
}

/** The kind of need a request name came from (the sweep's names are fixed shapes). */
export function purposeKindForRequest(requestedName: string): PurposeKind {
  const name = String(requestedName ?? "").trim();
  if (/^condition\s+coverage\s+for\b/i.test(name)) return "condition";
  if (/^(?:allergy-class|allergen-class|drug-allergy)\s+coverage\s+for\b/i.test(name))
    return "allergen";
  return "other";
}

/**
 * The kind of need a stored packet answers, read from its own purpose text (a packet row does not
 * carry the request name). Placeholder text from older drafts is recognised as well as the
 * published templates.
 */
export function purposeKindOf(purpose: unknown): PurposeKind {
  const p = purpose && typeof purpose === "object" ? (purpose as Record<string, unknown>) : {};
  const focus = typeof p.clinical_focus === "string" ? p.clinical_focus : "";
  const scope = typeof p.data_element_scope === "string" ? p.data_element_scope : "";
  if (/condition coverage for|diagnosis concepts for/i.test(focus)) return "condition";
  if (/allergen-class coverage|drug-allergy|allergy-class coverage/i.test(focus)) return "allergen";
  if (/^\s*(diagnosis|encounter diagnosis|symptom)/i.test(scope)) return "condition";
  if (/allerg/i.test(scope)) return "allergen";
  return "other";
}

/** "Hypertension" -> "hypertension"; an acronym or code-like word ("COPD", "T2DM") keeps its case. */
function lowerTitle(title: string): string {
  return title
    .split(" ")
    .map((w) => ((w.match(/[A-Z]/g) ?? []).length >= 2 ? w : w.toLowerCase()))
    .join(" ");
}

export type PurposeCode = { code: string; display?: string | null };

export type PurposeInput = {
  kind: PurposeKind;
  /** The clinical topic, e.g. "Hypertension". Never the request name. */
  title: string;
  /** The code system as VSAC names it, e.g. "SNOMED CT", "RxNorm". */
  codeSystem: string;
  /** A "descendants and self of one concept" rule; when present the set is defined by it. */
  rule?: { code: string; display?: string | null } | null;
  /** The codes of an extensional set (listed by code and display, at most MAX_LISTED_CODES). */
  codes?: PurposeCode[];
  /** Kept as given when non-empty; "Diagnosis, Active" for a condition otherwise. */
  dataElementScope?: string;
};

export type ComposedPurpose = {
  clinical_focus: string;
  data_element_scope: string;
  inclusion_criteria: string;
  exclusion_criteria: string;
};

const withDisplay = (c: PurposeCode): string => {
  const display = (c.display ?? "").trim();
  return display ? `${c.code} (${display})` : c.code;
};

export function composeClinicalFocus(i: PurposeInput): string {
  const title = i.title.trim() || "this clinical topic";
  const system = i.codeSystem.trim() || "Coded";
  const codeCount = i.codes?.length ?? 0;
  if (i.kind === "allergen")
    return `Medications and substances in the ${title} class (${system}), used in SPEHR to detect drug-allergy conflicts in clinical decision support.`;
  if (i.kind === "condition") {
    const use =
      "used in SPEHR for clinical decision support, diagnosis coding and population reporting";
    if (i.rule)
      return `${system} diagnosis concepts for ${title}, ${use}. Defined as the concept ${(i.rule.display ?? "").trim() || i.rule.code} and all of its descendants.`;
    return `${system} ${codeCount > 1 ? "concepts" : "concept"} for ${lowerTitle(title)}, ${use}.`;
  }
  return `${system} concepts for ${lowerTitle(title)}, used in SPEHR for clinical decision support.`;
}

export function composeInclusionCriteria(i: PurposeInput): string {
  const system = i.codeSystem.trim() || "Coded";
  if (i.rule)
    return `Includes ${system} concept ${i.rule.code} (${(i.rule.display ?? "").trim() || i.rule.code}) and all of its hierarchical descendant concepts.`;
  const codes = (i.codes ?? []).filter((c) => c && c.code);
  if (codes.length === 0) return `Includes the ${system} concepts listed in this value set.`;
  if (codes.length === 1) return `Includes ${system} concept ${withDisplay(codes[0])}.`;
  const listed = codes.slice(0, MAX_LISTED_CODES).map(withDisplay).join("; ");
  const more = codes.length - MAX_LISTED_CODES;
  return `Includes ${system} concepts ${listed}${more > 0 ? `; and ${more} more concepts in the code list` : ""}.`;
}

export const EXCLUSION_CRITERIA_TEXT = "Excludes inactive and retired concepts.";

/** The four purpose fields for a non-grouping value set, VSAC-safe and publishable as written. */
export function composePurpose(i: PurposeInput): ComposedPurpose {
  const given = (i.dataElementScope ?? "").trim();
  const scope = i.kind === "condition" ? "Diagnosis, Active" : given || "Diagnosis, Active";
  return {
    clinical_focus: vsacSafeText(composeClinicalFocus(i)),
    data_element_scope: vsacSafeText(scope),
    inclusion_criteria: vsacSafeText(composeInclusionCriteria(i)),
    exclusion_criteria: vsacSafeText(EXCLUSION_CRITERIA_TEXT),
  };
}
