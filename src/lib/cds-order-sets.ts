/**
 * Condition-triggered CDS order-set catalog + matcher.
 *
 * No auto-ordering, no writes to order tables here: a clinician orders the ticked lines on the chart
 * (`CdsProtocolModal`, order-set-lines.ts). Consumed by
 * `useCdsSuggestionsWatcher` which persists suggestions to localStorage,
 * and by `CdsSuggestionsBanners` which renders them on the patient chart.
 */

import type { OrderSetItem, ValueSetUseOf } from "../../supabase/functions/_shared/value-set-uses";

export type Severity = "critical" | "red" | "amber";

export type OrderSet = {
  id: string;
  label: string;
  severity: Severity;
  items: string[];
};

export const ORDER_SETS: Record<string, OrderSet> = {
  "sepsis-bundle": {
    id: "sepsis-bundle",
    label: "🔴 Sepsis Protocol — 3-hour bundle suggested",
    severity: "red",
    items: [
      "Blood cultures x2",
      "Serum lactate",
      "IV fluid bolus (30 ml/kg)",
      "Broad-spectrum antibiotics",
      "Urine output monitoring",
      "Repeat vitals every 30 min",
    ],
  },
  acs: {
    id: "acs",
    label: "🔴 ACS Protocol — immediate workup suggested",
    severity: "red",
    items: [
      "12-lead ECG immediately",
      "Troponin I + Troponin T",
      "Aspirin 300 mg",
      "Chest X-ray",
      "IV access + bloods",
      "Cardiology consult",
    ],
  },
  "septic-shock": {
    id: "septic-shock",
    label: "🔴 Septic Shock — escalated protocol suggested",
    severity: "critical",
    items: [
      "Blood cultures x2",
      "Serum lactate",
      "IV fluid bolus (30 ml/kg)",
      "Broad-spectrum antibiotics",
      "Urine output monitoring",
      "Repeat vitals every 30 min",
      "Vasopressors (Norepinephrine)",
      "ICU referral",
      "Central venous access",
      "Arterial line",
    ],
  },
  "infection-workup": {
    id: "infection-workup",
    label: "⚠ Infection Workup — suggested order set",
    severity: "amber",
    items: [
      "Blood cultures x2 before antibiotics",
      "FBC, CRP, Procalcitonin",
      "Urine MC&S",
      "Chest X-ray",
      "Antibiotics per local protocol",
    ],
  },
};

/**
 * ACS trigger codes are sourced from the published "Acute Coronary
 * Syndrome Presentations" value set (see `value_set_dependencies` /
 * `custom_value_sets`). This module keeps a mutable Set that starts
 * empty and is populated by `setAcsCodes()` on app boot from
 * `useCdsSuggestionsWatcher`. Preserves prior `matchTriggers` /
 * `firstTriggerCode` behavior.
 */
const ACS_CODES: Set<string> = new Set<string>();

/** Replace the ACS trigger code set (called from the CDS watcher hook). */
export function setAcsCodes(codes: Iterable<string>): void {
  ACS_CODES.clear();
  for (const c of codes) {
    const s = String(c ?? "").trim();
    if (s) ACS_CODES.add(s);
  }
}

/** Read-only view for debugging / tests. */
export function getAcsCodes(): ReadonlySet<string> {
  return ACS_CODES;
}
// Always: infection and sepsis. The published "Fever" set (findings) is added by `setInfectionCodes()`.
const BASE_INFECTION_CODES = ["5758002", "91302008"];
const INFECTION_CODES: Set<string> = new Set<string>(BASE_INFECTION_CODES);

/** Replace the extra infection-workup trigger codes (called from the CDS watcher hook); the base codes stay. */
export function setInfectionCodes(codes: Iterable<string>): void {
  INFECTION_CODES.clear();
  for (const c of BASE_INFECTION_CODES) INFECTION_CODES.add(c);
  for (const c of codes) {
    const s = String(c ?? "").trim();
    if (s) INFECTION_CODES.add(s);
  }
}
const SEPTIC_SHOCK_CODE = "76571007";
// Extra septic-shock trigger codes from any set wired to it in value_set_uses (none today); the base code stays.
const SEPTIC_SHOCK_EXTRA: Set<string> = new Set<string>();

/** Replace the extra septic-shock trigger codes (called from the CDS watcher hook); the base code stays. */
export function setSepticShockCodes(codes: Iterable<string>): void {
  SEPTIC_SHOCK_EXTRA.clear();
  for (const c of codes) {
    const s = String(c ?? "").trim();
    if (s) SEPTIC_SHOCK_EXTRA.add(s);
  }
}
const isSepticShock = (c: string) => c === SEPTIC_SHOCK_CODE || SEPTIC_SHOCK_EXTRA.has(c);

/**
 * Which published sets trigger which order set, as value_set_uses rows (use_type "order_set_trigger"). These are the
 * built-in rows, used when that table cannot answer, and what the seed migration inserts. The codes of each set are
 * read from the set as bound to the row's consumer; `findings_only` keeps SNOMED "(finding)" concepts only.
 */
export const DEFAULT_ORDER_SET_TRIGGER_USES: ValueSetUseOf<"order_set_trigger">[] = [
  ["CDS Order Sets", "Acute Coronary Syndrome Presentations", "acs", false],
  ["CDS Order Sets", "Chest pain", "acs", true],
  ["CDS Order Sets", "Fever", "infection-workup", true],
  ["Safety Alerts Engine", "Sepsis Indicators", "sepsis-bundle", false],
].map(([consumer, value_set_name, order_set_id, findings_only]) => ({
  consumer: consumer as string,
  value_set_name: value_set_name as string,
  use_type: "order_set_trigger" as const,
  enabled: true,
  config: { order_set_id: order_set_id as string, findings_only: findings_only as boolean },
}));

/** Best-effort display terms for codes we know about. */
export const CODE_DISPLAY: Record<string, string> = {
  "57054005": "Acute myocardial infarction",
  "413444003": "Acute ischemic heart disease",
  "194828000": "Angina",
  "425677008": "Pain radiating to left arm",
  "4568003": "Retrosternal pain",
  "59139008": "Crushing chest pain",
  "29857009": "Chest pain",
  "5758002": "Infection",
  "91302008": "Sepsis",
  "76571007": "Septic shock",
};

/**
 * Return the first code from `codes` that fires the given trigger id,
 * or null when nothing matches. Mirrors the logic in `matchTriggers`.
 */
export function firstTriggerCode(
  codes: string[],
  triggerId: string,
  sepsisIndicators: Set<string>,
  _highAcuity: Set<string>,
): string | null {
  for (const raw of codes) {
    const c = String(raw ?? "").trim();
    if (!c) continue;
    if (triggerId === "septic-shock" && isSepticShock(c)) return c;
    if (triggerId === "infection-workup" && INFECTION_CODES.has(c)) return c;
    if (triggerId === "sepsis-bundle" && sepsisIndicators.has(c)) return c;
    if (triggerId === "acs" && ACS_CODES.has(c)) return c;
  }
  return null;
}

/**
 * Match approved SNOMED codes against CDS triggers.
 *
 * @param codes            SNOMED codes flattened from an approved NLP audit row
 * @param sepsisIndicators  Codes in the `Sepsis Indicators` value set
 * @param highAcuity        Codes in the `High-Acuity ED Presentations` value set
 */
export function matchTriggers(
  codes: string[],
  sepsisIndicators: Set<string>,
  highAcuity: Set<string>,
): string[] {
  const fired = new Set<string>();
  for (const raw of codes) {
    const c = String(raw ?? "").trim();
    if (!c) continue;
    if (isSepticShock(c)) fired.add("septic-shock");
    if (INFECTION_CODES.has(c)) fired.add("infection-workup");
    if (sepsisIndicators.has(c)) fired.add("sepsis-bundle");
    if (ACS_CODES.has(c)) fired.add("acs");
  }
  // Septic Shock supersedes the base Sepsis Bundle.
  if (fired.has("septic-shock")) fired.delete("sepsis-bundle");
  // Order by severity: critical → red → amber.
  const order = ["septic-shock", "acs", "sepsis-bundle", "infection-workup"];
  return order.filter((id) => fired.has(id));
}

/* ------------------------------------------------------------------ */
/*  Order sets as data (value_set_uses, use_type order_set_suggestion) */
/* ------------------------------------------------------------------ */

/** A data-defined order set: the built-in shape plus its coded items. */
export type DataOrderSet = OrderSet & { codedItems: OrderSetItem[]; source: "data" };

const VOCAB_OF: Record<OrderSetItem["kind"], string | null> = {
  lab: "LOINC",
  med: "RxNorm",
  imaging: "SNOMED CT",
  nursing: null,
};

/** One item as a line in the suggestion ("Diltiazem 20 mg IV · IV · RxNorm 3443"). Pure. */
export function orderSetItemLine(it: OrderSetItem): string {
  const extras = [it.dose, it.route, it.frequency, it.priority]
    .map((x) => String(x ?? "").trim())
    .filter((x) => x && !it.display.toLowerCase().includes(x.toLowerCase()));
  const vocab = VOCAB_OF[it.kind];
  const code = it.code && vocab ? `${vocab} ${it.code}` : "";
  return [it.display, ...extras, code].filter(Boolean).join(" · ");
}

/**
 * The data-defined order sets, by id, from the enabled order_set_suggestion uses (the first row of an id wins; a
 * built-in id never comes from data: validation refuses it, and it is skipped here too). Pure.
 */
export function dataOrderSetsFrom(
  uses: ValueSetUseOf<"order_set_suggestion">[],
): Map<string, DataOrderSet> {
  const out = new Map<string, DataOrderSet>();
  for (const u of uses) {
    const c = u.config;
    if (ORDER_SETS[c.order_set_id] || out.has(c.order_set_id)) continue;
    out.set(c.order_set_id, {
      id: c.order_set_id,
      label: c.label,
      severity: c.severity,
      items: c.items.map(orderSetItemLine),
      codedItems: c.items.map((i) => ({ ...i })),
      source: "data",
    });
  }
  return out;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, red: 1, amber: 2 };

/**
 * Which data-defined order sets fire for these codes, with the first code that fired each (codes in the order given,
 * as for the built-ins), by severity then id. `triggers`: order-set id -> its trigger codes. Pure.
 */
export function matchDataOrderSets(
  codes: string[],
  triggers: Map<string, Set<string>>,
  defs: Map<string, DataOrderSet>,
): Array<{ id: string; triggerCode: string }> {
  const out: Array<{ id: string; triggerCode: string }> = [];
  for (const [id, set] of triggers) {
    if (!defs.has(id) || ORDER_SETS[id]) continue;
    const hit = codes.map((c) => String(c ?? "").trim()).find((c) => c && set.has(c));
    if (hit) out.push({ id, triggerCode: hit });
  }
  return out.sort(
    (a, b) =>
      SEVERITY_RANK[defs.get(a.id)!.severity] - SEVERITY_RANK[defs.get(b.id)!.severity] ||
      a.id.localeCompare(b.id),
  );
}
