/**
 * Value-set uses: what a published value set DOES once it is bound to a consumer, held as data.
 *
 * A `value_set_dependencies` row says "consumer X reads set Y". A `value_set_uses` row says what X does with it (show a
 * chart chip, raise an alert, suggest an order set, count a cohort, code an admitting diagnosis). Together they mean a
 * value set imported from VSAC works on arrival: bind the dependency, insert one uses row, and no code changes.
 *
 * ## Use types (closed set) and their `config`
 *
 * | use_type            | consumer (reads it)                                         | config fields |
 * |---------------------|-------------------------------------------------------------|---------------|
 * | `chart_chip`        | "Patient Condition Flags" (src/lib/condition-flags.ts)       | `label` (short chip text, <= 12 chars), `title` (tooltip), `order` (int, display order) |
 * | `condition_alert`   | "Safety Alerts Engine" (src/lib/safety-alerts-engine.ts, rules over current encounter diagnoses) | `rule_key` (alert rule id, one alert per rule per code), `message`, `severity` ("HIGH" or "CRITICAL"), `kind` (always "Clinical-Acuity"), `rule_order` (int, evaluation order of rules), `set_order` (int, which set names the alert when several sets of one rule match) |
 * | `order_set_trigger` | "CDS Order Sets" or "Safety Alerts Engine" (src/hooks/useCdsSuggestionsWatcher.ts; the codes come from the set as bound to that consumer) | `order_set_id` (an id in `ORDER_SETS`, src/lib/cds-order-sets.ts: acs, infection-workup, sepsis-bundle, septic-shock; or the id of a data-defined order set, an `order_set_suggestion` row), `findings_only` (bool: only SNOMED "(finding)" concepts in the set trigger) |
 * | `cohort_tile`       | "Cohort Counts Strip" (src/hooks/useCohortCounts.ts; the set is read by its library name, published) | `tile_key` (stable id), `label` (tile heading after "Admitted · "), `subtitle`, `description` (examples in the hint; may be ""), `order` (int) |
 * | `coding_lookup`     | "Admission Diagnosis Coding" (src/lib/diagnosis-value-set-map.ts) | `keywords` (free-text synonyms, whole-word, case-insensitive), `target_code` (the code looked up inside the set), `order` (int: first matching rule wins) |
 * | `drug_pair_alert`   | "Safety Alerts Engine" (src/lib/safety-alerts-engine.ts, active medication orders) | `rule_key`, `message`, `severity` ("HIGH" or "CRITICAL"), `kind` (always "Drug-Drug"), `a_set`, `b_set` (dependency or library names of the two drug sets; equal for "two different drugs of one set"), `rule_order` |
 * | `order_panel`       | "Physician Order Panels" (src/components/physician/OrderPanelPicker.tsx, src/lib/order-panels.ts; a published LOINC set, one lab order per member) | `label` (panel name on the picker, <= 40 chars), `description` (<= 200 chars, may be ""), `category` (e.g. "Chemistry", "Hematology", "Cardiac", "Coagulation", "Lipids", "Microbiology"; <= 40 chars), `order` (int, display order), `max_members` (int 1-100: at most this many members are ordered; the picker shows "showing first N") |
 * | `drug_condition_alert` | "Safety Alerts Engine" (active medication orders x current conditions) | `rule_key`, `message`, `severity` ("HIGH" or "CRITICAL"), `kind` (always "Clinical-Acuity"), `drug_set`, `condition_set`, `rule_order`, optional `condition_scope` ("active", the default: any active condition row, e.g. CKD charted as medical history; "encounter": only this encounter's active diagnoses plus patients.snomed_codes, for an acute condition such as ischaemic stroke) |
 * | `care_gap`          | "Care Gaps" (src/lib/care-gaps.ts: a CDS suggestion from src/hooks/useCdsSuggestionsWatcher.ts and the chart's Preventive / Screening widget) | `gap_key` (slug, one suggestion per gap per admission), `message` (<= 300), `severity` ("INFO", "MODERATE" or "HIGH"), `condition_set` (the diagnosis set), `expected_set` (the drug / lab / imaging set an order should come from), `lookback_days` (int 1-3650), `rule_order` (int), optional `condition_scope` (as drug_condition_alert), optional `gaps` (1-10 more gaps, each with exactly the fields above and no `gaps` of its own; every gap_key in the row distinct). Fires when a current condition is in condition_set and the patient has NO order from expected_set (not cancelled / rejected) within lookback_days. |
 * | `order_set_suggestion` | "CDS Order Sets" (src/hooks/useCdsSuggestionsWatcher.ts, src/lib/cds-order-sets.ts) | `order_set_id` (slug, not one of the four built-in ids), `label` (<= 120), `severity` ("critical", "red" or "amber"), `findings_only` (bool), `items` (1-12 of `{ kind: "lab" \| "med" \| "imaging" \| "nursing", code (required except for nursing), display (<= 120), optional dose / route / frequency / priority (<= 60 each) }`). An order set defined as data: the row's own set triggers it, and an `order_set_trigger` row may name its id too. |
 * | `follow_up_rule`    | "Discharge Follow-Up" (supabase/functions/_shared/operations-uses.ts, read by ghost-discharge-worker's recall scheduler and the discharge summary's Follow-Up Care) | `rule_key` (slug), `label` (<= 120, why: "Heart failure / AMI / COPD / pneumonia (HRRP)"), `specialty` (<= 60, e.g. "Cardiology", "Neurology", "Primary Care"), `within_days` (int 1-90), `severity` ("INFO", "MODERATE" or "HIGH"). A diagnosis in the row's set books the recall visit with that specialty within that many days; the shortest matching window wins. |
 * | `discharge_instruction` | "Discharge Instructions" (operations-uses.ts, read into the discharge summary's Patient Education & Counseling) | `instruction_key` (slug), `title` (<= 80), `text` (<= 600), `audience` ("patient", "caregiver" or "patient_and_caregiver"), optional `order` (int). The row's set is matched on the patient's medication orders when it is an RxNorm set, else on the diagnoses. |
 * | `nursing_task`      | "Nursing Board Tasks" (src/routes/nursing-board.tsx, Tasks column) | `task_key` (slug), `label` (<= 40), `due_hint` (<= 60, e.g. "Every shift"), optional `order` (int). |
 * | `board_alert`       | "Nursing Board Alert Pill" (src/routes/nursing-board.tsx, Clinical Alerts pill) | `pill_key` (slug), `label` (<= 40), `severity` ("critical" or "warning"), optional `order` (int). A diagnosis code in the set shows the pill; the chief-complaint keyword pill stays the fallback. |
 *
 * ## Two-set rules (drug_pair_alert, drug_condition_alert)
 *
 * A two-set rule is carried by the use row of each DRUG set it names, with the full rule (both set names) in its
 * config: the row's `value_set_name` must be `a_set` or `b_set` (pair) or `drug_set` (drug-condition). "Finish in
 * SPEHR" writes the row when that set is imported, so a pair gets one row per side (identical config, same
 * `rule_key`). The partner set is looked up by name (bound to the consumer, else the published library), and the rule
 * stays silent until every set it names is published. The condition set of a drug-condition rule needs no row of its
 * own (e.g. "SPEHR Chronic Kidney Disease", ordered as a chart chip).
 *
 * Rows are keyed by (consumer, value_set_name, use_type); `value_set_name` is the dependency name the consumer binds
 * (except `cohort_tile`, which is the library set name). `enabled = false` turns a use off.
 *
 * ## Care gaps
 *
 * A care_gap row belongs to one of the two sets it names (value_set_name = condition_set or expected_set), so a
 * catalogue order for a drug/lab set carries its gap (SPEHR Statins: ACS without a statin), and a published diagnosis
 * set can carry another gap with the same expected set (SPEHR Ischemic Stroke: stroke without a statin). The other set
 * is looked up by name (bound to "Care Gaps", else the published library); the gap is silent until both exist.
 *
 * One row may carry several gaps (`gaps`, wave 3): the key stays one row per (consumer, set, kind), so heart failure,
 * ACS and stroke, which need several gaps each, put the extra ones in `gaps`. Each gap in the row names the row's set
 * (as condition_set or expected_set), and each is its own rule and suggestion (care-gap:<gap_key>).
 *
 * ## Safety
 *
 * Consumers never trust the table blindly. `validateValueSetUse` rejects malformed rows, and `resolveUses` falls back to
 * the consumer's built-in defaults (today's behaviour) when the table is missing, unreadable, or has no rows for that
 * consumer and use type; an invalid row is replaced by its built-in default when one exists for the same key, and
 * dropped otherwise. Every fallback warns once on the console. Nothing here throws into a consumer.
 *
 * Pure and dependency-free apart from a structural client type, so it imports from both Vite and Deno.
 */

export const USE_TYPES = [
  "chart_chip",
  "condition_alert",
  "order_set_trigger",
  "cohort_tile",
  "coding_lookup",
  "drug_pair_alert",
  "drug_condition_alert",
  "order_panel",
  "care_gap",
  "order_set_suggestion",
  "follow_up_rule",
  "discharge_instruction",
  "nursing_task",
  "board_alert",
] as const;
export type UseType = (typeof USE_TYPES)[number];

export const VALUE_SET_USES_TTL_MS = 5 * 60_000;

export type ChartChipConfig = { label: string; title: string; order: number };
export type ConditionAlertConfig = {
  rule_key: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  /** Alert kind; condition alerts are always "Clinical-Acuity" (the kind the alert list and risk score know). */
  kind: "Clinical-Acuity";
  rule_order: number;
  set_order: number;
};
export type OrderSetTriggerConfig = { order_set_id: string; findings_only: boolean };
export type CohortTileConfig = {
  tile_key: string;
  label: string;
  subtitle: string;
  description: string;
  order: number;
};
export type CodingLookupConfig = { keywords: string[]; target_code: string; order: number };
export type DrugPairAlertConfig = {
  rule_key: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  /** Alert kind; always "Drug-Drug" (clinical_safety_alerts.kind allows Drug-Allergy, Drug-Drug, Clinical-Acuity). */
  kind: "Drug-Drug";
  /** Name of drug set A (dependency name for the consumer, else the published library name). */
  a_set: string;
  /** Name of drug set B; equal to a_set for "two different drugs of the same set" (e.g. QT prolonging drugs). */
  b_set: string;
  rule_order: number;
};
export type DrugConditionAlertConfig = {
  rule_key: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  /** Always "Clinical-Acuity": the alerts table has no drug-disease kind (see value-set-uses.ts docs). */
  kind: "Clinical-Acuity";
  drug_set: string;
  condition_set: string;
  /**
   * Which conditions count as current. "active" (the default when absent): every active condition row, any category,
   * plus patients.snomed_codes. "encounter": only active encounter diagnoses plus patients.snomed_codes (the same
   * codes the condition alerts read), so a past stroke in the medical history does not fire.
   */
  condition_scope?: ConditionScope;
  rule_order: number;
};
export type OrderPanelConfig = {
  /** The panel's name on the picker (<= 40 characters). */
  label: string;
  /** One line under the name (<= 200 characters; may be ""). */
  description: string;
  /** Grouping on the picker: "Chemistry", "Hematology", "Cardiac", "Coagulation", "Lipids", "Microbiology", ... */
  category: string;
  order: number;
  /** At most this many members are ordered (1-100); extra codes are not ordered and the picker says so. */
  max_members: number;
};
/** The member cap a panel gets when it has no use row (a published LOINC set listed as before). */
export const ORDER_PANEL_DEFAULT_MAX_MEMBERS = 25;
export const ORDER_PANEL_MAX_MEMBERS_LIMIT = 100;
export type ConditionScope = "active" | "encounter";
export const CONDITION_SCOPES: readonly ConditionScope[] = ["active", "encounter"];

export type CareGapSeverity = "INFO" | "MODERATE" | "HIGH";
export const CARE_GAP_SEVERITIES: readonly CareGapSeverity[] = ["INFO", "MODERATE", "HIGH"];
export const CARE_GAP_MAX_LOOKBACK_DAYS = 3650;
export type CareGapConfig = {
  /** Stable id (slug): one suggestion per gap per admission. */
  gap_key: string;
  message: string;
  severity: CareGapSeverity;
  /** The diagnosis set (dependency name for "Care Gaps", else the published library name). */
  condition_set: string;
  /** The set an order should come from: drugs (RxNorm), lab tests (LOINC) or imaging/procedures (SNOMED CT, CPT). */
  expected_set: string;
  /** An order counts when it was placed within this many days (1-3650). */
  lookback_days: number;
  rule_order: number;
  /** Which conditions are current (as drug_condition_alert); "active" when absent. */
  condition_scope?: ConditionScope;
  /** More gaps carried by the same row (1-10), each a single gap; every gap_key in the row is distinct. */
  gaps?: CareGapEntry[];
};
/** One gap: the single-gap fields of a care_gap config (an entry of `gaps` has no `gaps` of its own). */
export type CareGapEntry = Omit<CareGapConfig, "gaps">;
export const CARE_GAP_MAX_EXTRA_GAPS = 10;

export const ORDER_SET_ITEM_KINDS = ["lab", "med", "imaging", "nursing"] as const;
export type OrderSetItemKind = (typeof ORDER_SET_ITEM_KINDS)[number];
/** One line of a data-defined order set: a coded lab / med / imaging order, or a nursing instruction. */
export type OrderSetItem = {
  kind: OrderSetItemKind;
  /** LOINC (lab), RxNorm (med), SNOMED CT (imaging); optional for a nursing instruction. */
  code?: string;
  display: string;
  dose?: string;
  route?: string;
  frequency?: string;
  priority?: string;
};
export const ORDER_SET_ITEM_DEFAULT_FIELDS = ["dose", "route", "frequency", "priority"] as const;
export const ORDER_SET_MAX_ITEMS = 12;
export type OrderSetSeverity = "critical" | "red" | "amber";
/** The built-in order sets (src/lib/cds-order-sets.ts ORDER_SETS): a data definition cannot replace them. */
export const BUILT_IN_ORDER_SET_IDS = ["sepsis-bundle", "acs", "septic-shock", "infection-workup"];
export type OrderSetSuggestionConfig = {
  order_set_id: string;
  label: string;
  severity: OrderSetSeverity;
  findings_only: boolean;
  items: OrderSetItem[];
};

export type FollowUpRuleConfig = {
  /** Stable id (slug). */
  rule_key: string;
  /** Why the visit is needed (<= 120), quoted in the discharge summary. */
  label: string;
  /** Who sees the patient (<= 60): "Cardiology", "Neurology", "Primary Care", ... */
  specialty: string;
  /** The visit is booked within this many days of discharge (1-90). */
  within_days: number;
  severity: CareGapSeverity;
};
export const FOLLOW_UP_MAX_DAYS = 90;

export type InstructionAudience = "patient" | "caregiver" | "patient_and_caregiver";
export const INSTRUCTION_AUDIENCES: readonly InstructionAudience[] = [
  "patient",
  "caregiver",
  "patient_and_caregiver",
];
export const INSTRUCTION_MAX_TEXT = 600;
export type DischargeInstructionConfig = {
  instruction_key: string;
  /** Heading of the block (<= 80). */
  title: string;
  /** The instruction itself (<= 600), plain text. */
  text: string;
  audience: InstructionAudience;
  /** Display order (lower first); absent sorts last. */
  order?: number;
};

export type NursingTaskConfig = {
  task_key: string;
  /** Short text for the Tasks column (<= 40). */
  label: string;
  /** When it is due (<= 60): "Every shift", "Before any oral intake", ... */
  due_hint: string;
  order?: number;
};

export type BoardAlertSeverity = "critical" | "warning";
export type BoardAlertConfig = {
  pill_key: string;
  /** Pill text (<= 40). */
  label: string;
  severity: BoardAlertSeverity;
  /** Which pill wins when several match (lower first, after severity); absent sorts last. */
  order?: number;
};

export type UseConfigByType = {
  chart_chip: ChartChipConfig;
  condition_alert: ConditionAlertConfig;
  order_set_trigger: OrderSetTriggerConfig;
  cohort_tile: CohortTileConfig;
  coding_lookup: CodingLookupConfig;
  drug_pair_alert: DrugPairAlertConfig;
  drug_condition_alert: DrugConditionAlertConfig;
  order_panel: OrderPanelConfig;
  care_gap: CareGapConfig;
  order_set_suggestion: OrderSetSuggestionConfig;
  follow_up_rule: FollowUpRuleConfig;
  discharge_instruction: DischargeInstructionConfig;
  nursing_task: NursingTaskConfig;
  board_alert: BoardAlertConfig;
};

/** One validated uses row of a given type. */
export type ValueSetUseOf<T extends UseType> = {
  consumer: string;
  value_set_name: string;
  use_type: T;
  config: UseConfigByType[T];
  enabled: boolean;
};
export type ValueSetUse = { [T in UseType]: ValueSetUseOf<T> }[UseType];

/**
 * What a VSAC authoring packet carries (in `consumer_ref.use`) so "Finish in SPEHR" can wire the set on arrival:
 * the consumer that reads it, the dependency name it binds under, and the behaviour.
 */
export type UseSpec = {
  use_type: UseType;
  consumer: string;
  value_set_name: string;
  config: Record<string, unknown>;
};

export type UseValidation = { ok: true; use: ValueSetUse } | { ok: false; reason: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" && v.length <= max ? v : null;
const int = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10_000 ? v : null;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/;

function validateConfig(type: UseType, c: Record<string, unknown>): string | null {
  switch (type) {
    case "chart_chip": {
      if (!text(c.label, 12)) return "chart_chip.label must be 1-12 characters";
      if (!text(c.title, 120)) return "chart_chip.title must be 1-120 characters";
      if (int(c.order) === null) return "chart_chip.order must be a non-negative integer";
      return null;
    }
    case "condition_alert": {
      if (typeof c.rule_key !== "string" || !SLUG.test(c.rule_key))
        return "condition_alert.rule_key must be a lowercase slug";
      if (!text(c.message, 300)) return "condition_alert.message must be 1-300 characters";
      if (c.severity !== "HIGH" && c.severity !== "CRITICAL")
        return 'condition_alert.severity must be "HIGH" or "CRITICAL"';
      if (c.kind !== "Clinical-Acuity") return 'condition_alert.kind must be "Clinical-Acuity"';
      if (int(c.rule_order) === null) return "condition_alert.rule_order must be an integer";
      if (int(c.set_order) === null) return "condition_alert.set_order must be an integer";
      return null;
    }
    case "order_set_trigger": {
      if (typeof c.order_set_id !== "string" || !SLUG.test(c.order_set_id))
        return "order_set_trigger.order_set_id must be a lowercase slug";
      if (typeof c.findings_only !== "boolean")
        return "order_set_trigger.findings_only must be true or false";
      return null;
    }
    case "cohort_tile": {
      if (typeof c.tile_key !== "string" || !SLUG.test(c.tile_key))
        return "cohort_tile.tile_key must be a lowercase slug";
      if (!text(c.label, 40)) return "cohort_tile.label must be 1-40 characters";
      if (!text(c.subtitle, 120)) return "cohort_tile.subtitle must be 1-120 characters";
      if (typeof c.description !== "string" || c.description.length > 400)
        return "cohort_tile.description must be a string of at most 400 characters";
      if (int(c.order) === null) return "cohort_tile.order must be a non-negative integer";
      return null;
    }
    case "coding_lookup": {
      const kw = c.keywords;
      if (!Array.isArray(kw) || kw.length === 0 || kw.length > 50)
        return "coding_lookup.keywords must be a list of 1-50 phrases";
      if (!kw.every((k) => !!text(k, 80)))
        return "coding_lookup.keywords must be 1-80 characters each";
      if (typeof c.target_code !== "string" || !CODE.test(c.target_code))
        return "coding_lookup.target_code must be a code";
      if (int(c.order) === null) return "coding_lookup.order must be a non-negative integer";
      return null;
    }
    case "drug_pair_alert":
    case "drug_condition_alert": {
      const t = type;
      if (typeof c.rule_key !== "string" || !SLUG.test(c.rule_key))
        return `${t}.rule_key must be a lowercase slug`;
      if (!text(c.message, 300)) return `${t}.message must be 1-300 characters`;
      if (c.severity !== "HIGH" && c.severity !== "CRITICAL")
        return `${t}.severity must be "HIGH" or "CRITICAL"`;
      const kind = t === "drug_pair_alert" ? "Drug-Drug" : "Clinical-Acuity";
      if (c.kind !== kind) return `${t}.kind must be "${kind}"`;
      const names = t === "drug_pair_alert" ? ["a_set", "b_set"] : ["drug_set", "condition_set"];
      for (const n of names)
        if (!text(c[n], 300)) return `${t}.${n} must be a set name (1-300 characters)`;
      if (int(c.rule_order) === null) return `${t}.rule_order must be an integer`;
      if (
        t === "drug_condition_alert" &&
        c.condition_scope !== undefined &&
        !(CONDITION_SCOPES as readonly unknown[]).includes(c.condition_scope)
      )
        return `${t}.condition_scope must be "active" or "encounter"`;
      return null;
    }
    case "order_panel": {
      if (!text(c.label, 40)) return "order_panel.label must be 1-40 characters";
      if (typeof c.description !== "string" || c.description.length > 200)
        return "order_panel.description must be a string of at most 200 characters";
      if (!text(c.category, 40)) return "order_panel.category must be 1-40 characters";
      if (int(c.order) === null) return "order_panel.order must be a non-negative integer";
      const max = int(c.max_members);
      if (max === null || max < 1 || max > ORDER_PANEL_MAX_MEMBERS_LIMIT)
        return `order_panel.max_members must be an integer from 1 to ${ORDER_PANEL_MAX_MEMBERS_LIMIT}`;
      return null;
    }
    case "care_gap": {
      const why = careGapEntryProblem(c);
      if (why) return `care_gap.${why}`;
      if (c.gaps === undefined) return null;
      if (!Array.isArray(c.gaps) || c.gaps.length === 0 || c.gaps.length > CARE_GAP_MAX_EXTRA_GAPS)
        return `care_gap.gaps must be a list of 1-${CARE_GAP_MAX_EXTRA_GAPS} gaps`;
      const keys = [c.gap_key];
      for (let i = 0; i < c.gaps.length; i++) {
        const g = c.gaps[i];
        if (!isObj(g)) return `care_gap.gaps[${i}] must be an object`;
        if (g.gaps !== undefined) return `care_gap.gaps[${i}] cannot carry gaps of its own`;
        const bad = careGapEntryProblem(g);
        if (bad) return `care_gap.gaps[${i}].${bad}`;
        if (keys.includes(g.gap_key))
          return `care_gap.gaps[${i}].gap_key repeats "${String(g.gap_key)}"`;
        keys.push(g.gap_key);
      }
      return null;
    }
    case "order_set_suggestion": {
      if (typeof c.order_set_id !== "string" || !SLUG.test(c.order_set_id))
        return "order_set_suggestion.order_set_id must be a lowercase slug";
      if (BUILT_IN_ORDER_SET_IDS.includes(c.order_set_id))
        return `order_set_suggestion.order_set_id "${c.order_set_id}" is a built-in order set`;
      if (!text(c.label, 120)) return "order_set_suggestion.label must be 1-120 characters";
      if (c.severity !== "critical" && c.severity !== "red" && c.severity !== "amber")
        return 'order_set_suggestion.severity must be "critical", "red" or "amber"';
      if (typeof c.findings_only !== "boolean")
        return "order_set_suggestion.findings_only must be true or false";
      const items = c.items;
      if (!Array.isArray(items) || items.length === 0 || items.length > ORDER_SET_MAX_ITEMS)
        return `order_set_suggestion.items must be a list of 1-${ORDER_SET_MAX_ITEMS} items`;
      for (let i = 0; i < items.length; i++) {
        const why = orderSetItemProblem(items[i]);
        if (why) return `order_set_suggestion.items[${i}] ${why}`;
      }
      return null;
    }
    case "follow_up_rule": {
      if (typeof c.rule_key !== "string" || !SLUG.test(c.rule_key))
        return "follow_up_rule.rule_key must be a lowercase slug";
      if (!text(c.label, 120)) return "follow_up_rule.label must be 1-120 characters";
      if (!text(c.specialty, 60)) return "follow_up_rule.specialty must be 1-60 characters";
      const days = int(c.within_days);
      if (days === null || days < 1 || days > FOLLOW_UP_MAX_DAYS)
        return `follow_up_rule.within_days must be an integer from 1 to ${FOLLOW_UP_MAX_DAYS}`;
      if (!(CARE_GAP_SEVERITIES as readonly unknown[]).includes(c.severity))
        return 'follow_up_rule.severity must be "INFO", "MODERATE" or "HIGH"';
      return null;
    }
    case "discharge_instruction": {
      if (typeof c.instruction_key !== "string" || !SLUG.test(c.instruction_key))
        return "discharge_instruction.instruction_key must be a lowercase slug";
      if (!text(c.title, 80)) return "discharge_instruction.title must be 1-80 characters";
      if (!text(c.text, INSTRUCTION_MAX_TEXT))
        return `discharge_instruction.text must be 1-${INSTRUCTION_MAX_TEXT} characters`;
      if (!(INSTRUCTION_AUDIENCES as readonly unknown[]).includes(c.audience))
        return 'discharge_instruction.audience must be "patient", "caregiver" or "patient_and_caregiver"';
      if (c.order !== undefined && int(c.order) === null)
        return "discharge_instruction.order must be a non-negative integer";
      return null;
    }
    case "nursing_task": {
      if (typeof c.task_key !== "string" || !SLUG.test(c.task_key))
        return "nursing_task.task_key must be a lowercase slug";
      if (!text(c.label, 40)) return "nursing_task.label must be 1-40 characters";
      if (!text(c.due_hint, 60)) return "nursing_task.due_hint must be 1-60 characters";
      if (c.order !== undefined && int(c.order) === null)
        return "nursing_task.order must be a non-negative integer";
      return null;
    }
    case "board_alert": {
      if (typeof c.pill_key !== "string" || !SLUG.test(c.pill_key))
        return "board_alert.pill_key must be a lowercase slug";
      if (!text(c.label, 40)) return "board_alert.label must be 1-40 characters";
      if (c.severity !== "critical" && c.severity !== "warning")
        return 'board_alert.severity must be "critical" or "warning"';
      if (c.order !== undefined && int(c.order) === null)
        return "board_alert.order must be a non-negative integer";
      return null;
    }
  }
}

/** Why one gap (the single-gap fields of a care_gap config) is malformed, or null (field name first). */
function careGapEntryProblem(c: Record<string, unknown>): string | null {
  if (typeof c.gap_key !== "string" || !SLUG.test(c.gap_key))
    return "gap_key must be a lowercase slug";
  if (!text(c.message, 300)) return "message must be 1-300 characters";
  if (!(CARE_GAP_SEVERITIES as readonly unknown[]).includes(c.severity))
    return 'severity must be "INFO", "MODERATE" or "HIGH"';
  for (const n of ["condition_set", "expected_set"])
    if (!text(c[n], 300)) return `${n} must be a set name (1-300 characters)`;
  const days = int(c.lookback_days);
  if (days === null || days < 1 || days > CARE_GAP_MAX_LOOKBACK_DAYS)
    return `lookback_days must be an integer from 1 to ${CARE_GAP_MAX_LOOKBACK_DAYS}`;
  if (int(c.rule_order) === null) return "rule_order must be an integer";
  if (
    c.condition_scope !== undefined &&
    !(CONDITION_SCOPES as readonly unknown[]).includes(c.condition_scope)
  )
    return 'condition_scope must be "active" or "encounter"';
  return null;
}

/** Why one order-set item is malformed, or null. */
function orderSetItemProblem(it: unknown): string | null {
  if (!isObj(it)) return "must be an object";
  if (!(ORDER_SET_ITEM_KINDS as readonly unknown[]).includes(it.kind))
    return 'kind must be "lab", "med", "imaging" or "nursing"';
  if (!text(it.display, 120)) return "display must be 1-120 characters";
  if (it.kind === "nursing" ? it.code !== undefined && !isCode(it.code) : !isCode(it.code))
    return "code must be a code";
  for (const f of ORDER_SET_ITEM_DEFAULT_FIELDS)
    if (it[f] !== undefined && !text(it[f], 60)) return `${f} must be 1-60 characters`;
  return null;
}
const isCode = (v: unknown) => typeof v === "string" && CODE.test(v);

/** A two-set rule row belongs to one of the drug sets it names. Null when fine. */
function validateOwnership(type: UseType, name: string, c: Record<string, unknown>): string | null {
  const same = (v: unknown) => typeof v === "string" && v.trim() === name.trim();
  if (type === "drug_pair_alert" && !same(c.a_set) && !same(c.b_set))
    return "drug_pair_alert row must belong to its a_set or b_set (value_set_name)";
  if (type === "drug_condition_alert" && !same(c.drug_set))
    return "drug_condition_alert row must belong to its drug_set (value_set_name)";
  if (type === "care_gap" && !same(c.condition_set) && !same(c.expected_set))
    return "care_gap row must belong to its condition_set or expected_set (value_set_name)";
  if (type === "care_gap" && Array.isArray(c.gaps))
    for (let i = 0; i < c.gaps.length; i++) {
      const g = isObj(c.gaps[i]) ? (c.gaps[i] as Record<string, unknown>) : {};
      if (!same(g.condition_set) && !same(g.expected_set))
        return `care_gap.gaps[${i}] must name the row's set (value_set_name) as its condition_set or expected_set`;
    }
  return null;
}

/** Validate one row (from the table or a packet). Never throws. */
export function validateValueSetUse(row: unknown): UseValidation {
  try {
    if (!isObj(row)) return { ok: false, reason: "not an object" };
    const consumer = text(row.consumer, 200);
    const name = text(row.value_set_name, 300);
    if (!consumer) return { ok: false, reason: "consumer is required" };
    if (!name) return { ok: false, reason: "value_set_name is required" };
    const type = row.use_type;
    if (typeof type !== "string" || !(USE_TYPES as readonly string[]).includes(type))
      return { ok: false, reason: `unknown use_type ${JSON.stringify(type)}` };
    if (!isObj(row.config)) return { ok: false, reason: "config must be an object" };
    const why =
      validateConfig(type as UseType, row.config) ??
      validateOwnership(type as UseType, name, row.config);
    if (why) return { ok: false, reason: why };
    const enabled = row.enabled === undefined ? true : row.enabled;
    if (typeof enabled !== "boolean") return { ok: false, reason: "enabled must be true or false" };
    return {
      ok: true,
      use: {
        consumer,
        value_set_name: name,
        use_type: type as UseType,
        config: row.config,
        enabled,
      } as ValueSetUse,
    };
  } catch (e) {
    return { ok: false, reason: String((e as Error)?.message ?? e) };
  }
}

/**
 * A packet's `use` spec (from its `consumer_ref.use`), checked; null (with the reason) when it is absent or malformed.
 * Also exported as `useSpecFromRequirement` (not a React hook despite the name).
 */
export function readUseSpec(consumerRef: unknown): {
  spec: UseSpec | null;
  reason: string | null;
} {
  const raw = isObj(consumerRef) ? consumerRef.use : undefined;
  if (raw === undefined || raw === null) return { spec: null, reason: null };
  const v = validateValueSetUse(isObj(raw) ? { ...raw, enabled: true } : raw);
  if (!v.ok) return { spec: null, reason: v.reason };
  const { consumer, value_set_name, use_type, config } = v.use;
  return { spec: { consumer, value_set_name, use_type, config: { ...config } }, reason: null };
}

/** Build a packet's `use` spec (for the authoring side). Returns null when it would not validate. */
export function makeUseSpec<T extends UseType>(
  use_type: T,
  consumer: string,
  value_set_name: string,
  config: UseConfigByType[T],
): UseSpec | null {
  return readUseSpec({ use: { use_type, consumer, value_set_name, config } }).spec;
}

/**
 * A short plain phrase for what a use spec drives, for the board: `chart chip "HF"`,
 * `HIGH condition alert (rule7-hyperglycaemic-crisis)`. Pure; assumes a spec that passed `readUseSpec`.
 */
export function describeUseSpec(spec: UseSpec): string {
  const c = spec.config as Record<string, unknown>;
  switch (spec.use_type) {
    case "chart_chip":
      return `chart chip "${String(c.label)}"`;
    case "condition_alert":
      return `${String(c.severity)} condition alert (${String(c.rule_key)})`;
    case "order_set_trigger":
      return `order-set trigger "${String(c.order_set_id)}"`;
    case "cohort_tile":
      return `cohort tile "${String(c.label)}"`;
    case "coding_lookup":
      return `admission coding lookup (${String(c.target_code)})`;
    case "drug_pair_alert":
      return `${String(c.severity)} drug pair alert (${String(c.rule_key)}: ${String(c.a_set)} x ${String(c.b_set)})`;
    case "drug_condition_alert":
      return `${String(c.severity)} drug-condition alert (${String(c.rule_key)}: ${String(c.drug_set)} x ${String(c.condition_set)})`;
    case "order_panel":
      return `lab order panel "${String(c.label)}"`;
    case "care_gap": {
      const one = `${String(c.severity)} care gap (${String(c.gap_key)}: ${String(c.condition_set)} without ${String(c.expected_set)} in ${String(c.lookback_days)} d)`;
      const more = Array.isArray(c.gaps) ? (c.gaps as Array<Record<string, unknown>>) : [];
      if (more.length === 0) return one;
      return `${one} + ${more.length} more (${more.map((g) => `${String(g.gap_key)}: ${String(g.condition_set)} without ${String(g.expected_set)}`).join("; ")})`;
    }
    case "order_set_suggestion": {
      const n = Array.isArray(c.items) ? c.items.length : 0;
      return `order set "${String(c.order_set_id)}" (${n} item${n === 1 ? "" : "s"})`;
    }
    case "follow_up_rule":
      return `${String(c.severity)} discharge follow-up (${String(c.rule_key)}: ${String(c.specialty)} within ${String(c.within_days)} d)`;
    case "discharge_instruction":
      return `discharge instruction "${String(c.title)}" (${String(c.audience).replace(/_/g, " ")})`;
    case "nursing_task":
      return `nursing board task "${String(c.label)}" (${String(c.due_hint)})`;
    case "board_alert":
      return `${String(c.severity)} nursing board pill "${String(c.label)}"`;
  }
}

/** Alias of `readUseSpec` (the name the authoring side asked for); a plain function, not a React hook. */
export const useSpecFromRequirement = readUseSpec;

/* ------------------------------------------------------------------ */
/*  Loading                                                            */
/* ------------------------------------------------------------------ */

/** The part of a Supabase client the loader needs. */
export type UsesClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

export type UsesSnapshot = {
  /** "table": read OK (may be empty). "unavailable": missing or unreadable; consumers use their defaults. */
  source: "table" | "unavailable";
  /** Every row read, valid or not, as `consumer|value_set_name|use_type` keys (for "has this key any row"). */
  keys: Set<string>;
  valid: ValueSetUse[];
  invalid: Array<{ key: string; reason: string }>;
  error?: string;
};

export const usesKey = (consumer: string, valueSetName: string, type: string) =>
  `${consumer}|${valueSetName}|${type}`;

/** Read and validate every uses row. Never throws. */
export async function readValueSetUses(client: UsesClient): Promise<UsesSnapshot> {
  const empty = (error: string): UsesSnapshot => ({
    source: "unavailable",
    keys: new Set(),
    valid: [],
    invalid: [],
    error,
  });
  try {
    const res = await client
      .from("value_set_uses")
      .select("consumer, value_set_name, use_type, config, enabled");
    const data = (res as { data?: unknown } | null)?.data;
    const error = (res as { error?: { message?: string } | null } | null)?.error;
    if (error) return empty(error.message ?? "read failed");
    if (!Array.isArray(data)) return empty("no data");
    const snap: UsesSnapshot = { source: "table", keys: new Set(), valid: [], invalid: [] };
    for (const row of data) {
      const r = isObj(row) ? row : {};
      const key = usesKey(
        String(r.consumer ?? ""),
        String(r.value_set_name ?? ""),
        String(r.use_type ?? ""),
      );
      snap.keys.add(key);
      const v = validateValueSetUse(row);
      if (v.ok) snap.valid.push(v.use);
      else snap.invalid.push({ key, reason: v.reason });
    }
    return snap;
  } catch (e) {
    return empty(String((e as Error)?.message ?? e));
  }
}

const warned = new Set<string>();
function warnOnce(key: string, msg: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[value-set-uses] ${msg}`);
}

/**
 * The enabled uses of one type for one consumer, or the defaults when the table cannot speak for them:
 *   - table unavailable, or no row at all (enabled or not) for this consumer and type -> `defaults`;
 *   - an invalid row -> the default with the same key if there is one, otherwise it is dropped;
 *   - a disabled row -> off (no fallback: that is a deliberate choice).
 */
export function resolveUses<T extends UseType>(
  snap: UsesSnapshot | null,
  type: T,
  consumer: string,
  defaults: ValueSetUseOf<T>[],
): ValueSetUseOf<T>[] {
  try {
    const prefix = `${consumer}|`;
    const suffix = `|${type}`;
    const mine = (k: string) => k.startsWith(prefix) && k.endsWith(suffix);
    if (!snap || snap.source !== "table") {
      warnOnce(
        `unavailable|${type}|${consumer}`,
        `value_set_uses unavailable (${snap?.error ?? "not loaded"}); ${consumer} uses its built-in ${type} defaults`,
      );
      return defaults;
    }
    if (![...snap.keys].some(mine)) {
      if (defaults.length > 0)
        warnOnce(
          `empty|${type}|${consumer}`,
          `no ${type} rows for ${consumer} in value_set_uses; using built-in defaults`,
        );
      return defaults;
    }
    const out: ValueSetUseOf<T>[] = [];
    for (const u of snap.valid)
      if (u.use_type === type && u.consumer === consumer && u.enabled)
        out.push(u as ValueSetUseOf<T>);
    for (const bad of snap.invalid) {
      if (!mine(bad.key)) continue;
      const fallback = defaults.find(
        (d) => usesKey(d.consumer, d.value_set_name, d.use_type) === bad.key,
      );
      warnOnce(
        `invalid|${bad.key}`,
        `invalid value_set_uses row ${bad.key}: ${bad.reason}; ${fallback ? "using the built-in default" : "ignored"}`,
      );
      if (fallback) out.push(fallback);
    }
    return out;
  } catch {
    return defaults;
  }
}

/** `resolveUses` for every consumer that has (or by default would have) uses of `type`. */
export function resolveUsesOfType<T extends UseType>(
  snap: UsesSnapshot | null,
  type: T,
  defaults: ValueSetUseOf<T>[],
): ValueSetUseOf<T>[] {
  const consumers: string[] = [];
  const add = (c: string) => {
    if (c && !consumers.includes(c)) consumers.push(c);
  };
  for (const d of defaults) add(d.consumer);
  if (snap?.source === "table")
    for (const k of snap.keys) {
      const parts = k.split("|");
      if (parts.length >= 3 && parts[parts.length - 1] === type) add(parts[0]);
    }
  return consumers.flatMap((c) =>
    resolveUses(
      snap,
      type,
      c,
      defaults.filter((d) => d.consumer === c),
    ),
  );
}

/** A cached reader (one per client), TTL like the other value-set caches. */
export function createUsesCache(ttlMs = VALUE_SET_USES_TTL_MS) {
  const cache = new WeakMap<object, { at: number; snap: Promise<UsesSnapshot> }>();
  return {
    load(client: UsesClient): Promise<UsesSnapshot> {
      const hit = cache.get(client);
      if (hit && Date.now() - hit.at < ttlMs) return hit.snap;
      const snap = readValueSetUses(client);
      cache.set(client, { at: Date.now(), snap });
      return snap;
    },
    clear(client?: UsesClient) {
      if (client) cache.delete(client);
    },
  };
}

/** Test helper: forget which warnings were printed. */
export function resetUseWarnings() {
  warned.clear();
}

/* ------------------------------------------------------------------ */
/*  Pure evaluators shared by the converted consumers                  */
/* ------------------------------------------------------------------ */

const byOrder = <T>(arr: T[], key: (t: T) => number): T[] =>
  arr
    .map((t, i) => ({ t, i }))
    .sort((a, b) => key(a.t) - key(b.t) || a.i - b.i)
    .map((x) => x.t);

export const sortChips = (uses: ValueSetUseOf<"chart_chip">[]) =>
  byOrder(uses, (u) => u.config.order);
export const sortTiles = (uses: ValueSetUseOf<"cohort_tile">[]) =>
  byOrder(uses, (u) => u.config.order);
export const sortCodingRules = (uses: ValueSetUseOf<"coding_lookup">[]) =>
  byOrder(uses, (u) => u.config.order);
export const sortOrderPanels = (uses: ValueSetUseOf<"order_panel">[]) =>
  byOrder(uses, (u) => u.config.order);

/** Condition-alert rules: rows grouped by rule_key, rules in rule_order, the sets of a rule in set_order. */
export type ConditionAlertRule = {
  ruleKey: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Clinical-Acuity";
  /** Dependency names, in the order that names the alert when several match. */
  sets: string[];
};

export function conditionAlertRules(
  uses: ValueSetUseOf<"condition_alert">[],
): ConditionAlertRule[] {
  const groups = new Map<string, ValueSetUseOf<"condition_alert">[]>();
  for (const u of byOrder(uses, (x) => x.config.rule_order)) {
    const g = groups.get(u.config.rule_key) ?? [];
    g.push(u);
    groups.set(u.config.rule_key, g);
  }
  const out: ConditionAlertRule[] = [];
  for (const [ruleKey, g] of groups) {
    const sorted = byOrder(g, (x) => x.config.set_order);
    const head = sorted[0].config;
    out.push({
      ruleKey,
      message: head.message,
      severity: head.severity,
      kind: head.kind,
      sets: [...new Set(sorted.map((x) => x.value_set_name))],
    });
  }
  return out;
}

/** Trigger codes of one set: all of them, or only SNOMED "(finding)" concepts. */
export function triggerCodesOf(row: unknown, findingsOnly: boolean): string[] {
  const raw = isObj(row) ? row.codes : undefined;
  const out: string[] = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!isObj(c)) continue;
    const code = String(c.code ?? "").trim();
    if (!code) continue;
    if (findingsOnly && !/\(finding\)\s*$/i.test(String(c.display ?? ""))) continue;
    out.push(code);
  }
  return out;
}

/** A drug-pair rule: rows grouped by rule_key, in rule_order. The row of set A (else the first) supplies the rule. */
export type DrugPairAlertRule = {
  ruleKey: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Drug-Drug";
  aSet: string;
  bSet: string;
};

/** A drug-condition rule, likewise (the row of its drug set supplies it). */
export type DrugConditionAlertRule = {
  ruleKey: string;
  message: string;
  severity: "HIGH" | "CRITICAL";
  kind: "Clinical-Acuity";
  drugSet: string;
  conditionSet: string;
  conditionScope: ConditionScope;
};

function groupRules<T extends "drug_pair_alert" | "drug_condition_alert">(
  uses: ValueSetUseOf<T>[],
  headName: (c: UseConfigByType[T]) => string,
): ValueSetUseOf<T>[] {
  const groups = new Map<string, ValueSetUseOf<T>[]>();
  for (const u of byOrder(uses, (x) => x.config.rule_order)) {
    const g = groups.get(u.config.rule_key) ?? [];
    g.push(u);
    groups.set(u.config.rule_key, g);
  }
  return [...groups.values()].map(
    (g) => g.find((u) => u.value_set_name === headName(u.config)) ?? g[0],
  );
}

export function drugPairAlertRules(uses: ValueSetUseOf<"drug_pair_alert">[]): DrugPairAlertRule[] {
  return groupRules(uses, (c) => c.a_set).map((u) => ({
    ruleKey: u.config.rule_key,
    message: u.config.message,
    severity: u.config.severity,
    kind: u.config.kind,
    aSet: u.config.a_set,
    bSet: u.config.b_set,
  }));
}

export function drugConditionAlertRules(
  uses: ValueSetUseOf<"drug_condition_alert">[],
): DrugConditionAlertRule[] {
  return groupRules(uses, (c) => c.drug_set).map((u) => ({
    ruleKey: u.config.rule_key,
    message: u.config.message,
    severity: u.config.severity,
    kind: u.config.kind,
    drugSet: u.config.drug_set,
    conditionSet: u.config.condition_set,
    conditionScope: u.config.condition_scope ?? "active",
  }));
}

/**
 * A care-gap rule: every gap of every row (the row's own and those in `gaps`) in rule_order, one per gap_key (the first
 * in rule order wins; ties keep row order).
 */
export type CareGapRule = {
  gapKey: string;
  message: string;
  severity: CareGapSeverity;
  conditionSet: string;
  expectedSet: string;
  lookbackDays: number;
  conditionScope: ConditionScope;
};

/** The gaps one care_gap config carries: its own, then those in `gaps`. Pure. */
export function careGapEntriesOf(config: CareGapConfig): CareGapEntry[] {
  const { gaps, ...own } = config;
  return [own, ...(Array.isArray(gaps) ? gaps : [])];
}

export function careGapRules(uses: ValueSetUseOf<"care_gap">[]): CareGapRule[] {
  const out: CareGapRule[] = [];
  const entries = uses.flatMap((u) => careGapEntriesOf(u.config));
  for (const g of byOrder(entries, (x) => x.rule_order)) {
    if (out.some((r) => r.gapKey === g.gap_key)) continue;
    out.push({
      gapKey: g.gap_key,
      message: g.message,
      severity: g.severity,
      conditionSet: g.condition_set,
      expectedSet: g.expected_set,
      lookbackDays: g.lookback_days,
      conditionScope: g.condition_scope ?? "active",
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Operations kinds (wave 3, step 2)                                  */
/*  follow_up_rule, discharge_instruction, nursing_task, board_alert   */
/* ------------------------------------------------------------------ */

/** One row of an operations kind: the set it matches on and its config. Every row is kept (one key may sit on several sets). */
export type SetRule<C> = { setName: string; config: C };

const asRules = <T extends UseType>(uses: ValueSetUseOf<T>[]): SetRule<UseConfigByType[T]>[] =>
  uses.map((u) => ({ setName: u.value_set_name, config: u.config }));

export const followUpRules = (uses: ValueSetUseOf<"follow_up_rule">[]) => asRules(uses);
export const dischargeInstructionRules = (uses: ValueSetUseOf<"discharge_instruction">[]) =>
  byOrder(asRules(uses), (r) => r.config.order ?? 10_001);
export const nursingTaskRules = (uses: ValueSetUseOf<"nursing_task">[]) =>
  byOrder(asRules(uses), (r) => r.config.order ?? 10_001);
export const boardAlertRules = (uses: ValueSetUseOf<"board_alert">[]) =>
  byOrder(
    asRules(uses),
    (r) => (r.config.severity === "critical" ? 0 : 20_000) + (r.config.order ?? 10_001),
  );
