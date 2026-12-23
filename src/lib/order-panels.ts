/**
 * Physician order panels: which published LOINC sets the order-panel picker offers, and what ordering one does.
 *
 * A panel is a published LOINC (or Mixed) value set. Two kinds are listed:
 *   - "use": the set has an enabled `order_panel` use for "Physician Order Panels" (value_set_uses). The use gives its
 *     label, description, category, display order and member cap. The set is found by the use's name as bound to the
 *     consumer (value_set_dependencies), else by its library name.
 *   - "library": a published LOINC/Mixed set with no `order_panel` row at all, listed as it always was (by its own
 *     name), with the default member cap.
 * A set that has an `order_panel` row that is disabled or invalid is not listed (a deliberate off), nor is a set that
 * carries a `care_gap` row (a test list for a gap, not a panel). When the uses table
 * cannot be read, every set is listed as "library" (today's behaviour).
 *
 * A panel adds one lab per member to the order basket (panelLines in order-search.ts), pre-coded with its LOINC code,
 * for at most `maxMembers` members (the picker shows "showing first N of M"). Members the patient already has an active
 * order for are left out there. Pure.
 */
import {
  ORDER_PANEL_DEFAULT_MAX_MEMBERS,
  resolveUses,
  sortOrderPanels,
  usesKey,
  type UsesSnapshot,
} from "../../supabase/functions/_shared/value-set-uses";
import { lookupLabLoinc } from "./lab-loinc-map";

export const ORDER_PANEL_CONSUMER = "Physician Order Panels";
export const ORDER_PANEL_CONSUMER_FILE = "src/components/physician/OrderPanelPicker.tsx";

export type PanelCode = { code: string; display: string };

/** A value set as the library list (custom_value_sets) or a consumer binding returns it. */
export type PanelSetRow = {
  id: string;
  name: string;
  status: string;
  system?: string | null;
  vocabulary?: string | null;
  description?: string | null;
  codes: unknown;
};

export type OrderPanel = {
  setId: string;
  setName: string;
  source: "use" | "library" | "builtin";
  label: string;
  description: string;
  category: string | null;
  order: number;
  maxMembers: number;
  system: string;
  /** Every distinct code of the set, in set order. */
  codes: PanelCode[];
  /** The codes that will be ordered: the first `maxMembers`. */
  members: PanelCode[];
  truncated: boolean;
};

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Distinct codes of a set row, in order. Pure. */
export function panelCodes(row: Pick<PanelSetRow, "codes">): PanelCode[] {
  const out: PanelCode[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(row.codes) ? row.codes : []) {
    if (!c || typeof c !== "object") continue;
    const code = String((c as { code?: unknown }).code ?? "").trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const display = String((c as { display?: unknown }).display ?? "").trim() || code;
    out.push({ code, display });
  }
  return out;
}

/** The set's code system label, from `system` (library rows) or `vocabulary` (binding rows). */
const systemOf = (row: PanelSetRow) => String(row.system ?? row.vocabulary ?? "").trim();

/** A published LOINC or Mixed set with at least one code: what the picker can order. Pure. */
export function isOrderableLabSet(row: PanelSetRow): boolean {
  const sys = systemOf(row);
  return (
    row.status === "published" &&
    (sys === "LOINC" || sys === "Mixed" || String(row.vocabulary ?? "") === "LOINC") &&
    panelCodes(row).length > 0
  );
}

function panelOf(
  row: PanelSetRow,
  p: Omit<OrderPanel, "setId" | "setName" | "system" | "codes" | "members" | "truncated">,
): OrderPanel {
  const codes = panelCodes(row);
  const members = codes.slice(0, p.maxMembers);
  return {
    ...p,
    setId: row.id,
    setName: row.name,
    system: systemOf(row) || "LOINC",
    codes,
    members,
    truncated: members.length < codes.length,
  };
}

/**
 * The panels the picker lists: "use" panels first (in their `order`), then the "library" sets (in library order).
 * `bound`: the consumer's published sets by dependency name. Pure.
 */
export function buildOrderPanels(input: {
  library: PanelSetRow[];
  bound?: Map<string, PanelSetRow>;
  snap: UsesSnapshot | null;
}): OrderPanel[] {
  const bound = input.bound ?? new Map<string, PanelSetRow>();
  const library = input.library.filter((r) => r && typeof r === "object");
  const findSet = (name: string): PanelSetRow | undefined =>
    bound.get(name) ?? library.find((r) => r.status === "published" && norm(r.name) === norm(name));

  const governedIds = new Set<string>();
  const governedNames = new Set<string>();
  if (input.snap?.source === "table") {
    const prefix = `${ORDER_PANEL_CONSUMER}|`;
    const suffix = "|order_panel";
    for (const k of input.snap.keys) {
      // A LOINC set that carries a care gap (an HbA1c or troponin test list) is a monitoring list, not a panel: it is
      // kept off the picker, so it never orders every test variant it holds.
      if (k.endsWith("|care_gap")) {
        governedNames.add(norm(k.split("|").slice(1, -1).join("|")));
        continue;
      }
      if (!k.startsWith(prefix) || !k.endsWith(suffix)) continue;
      const name = k.slice(prefix.length, k.length - suffix.length);
      governedNames.add(norm(name));
      const set = bound.get(name);
      if (set) governedIds.add(set.id);
    }
  }

  const out: OrderPanel[] = [];
  const uses = sortOrderPanels(resolveUses(input.snap, "order_panel", ORDER_PANEL_CONSUMER, []));
  for (const u of uses) {
    const set = findSet(u.value_set_name);
    if (!set || !isOrderableLabSet(set) || out.some((p) => p.setId === set.id)) continue;
    governedIds.add(set.id);
    out.push(
      panelOf(set, {
        source: "use",
        label: u.config.label,
        description: u.config.description,
        category: u.config.category,
        order: u.config.order,
        maxMembers: u.config.max_members,
      }),
    );
  }
  for (const row of library) {
    if (!isOrderableLabSet(row)) continue;
    if (governedIds.has(row.id) || governedNames.has(norm(row.name))) continue;
    if (out.some((p) => p.setId === row.id)) continue;
    out.push(
      panelOf(row, {
        source: "library",
        label: row.name,
        description: String(row.description ?? ""),
        category: null,
        order: Number.MAX_SAFE_INTEGER,
        maxMembers: ORDER_PANEL_DEFAULT_MAX_MEMBERS,
      }),
    );
  }
  return out;
}

const builtin = (
  id: string,
  label: string,
  category: string,
  description: string,
  tests: string[],
): OrderPanel => {
  // The test names are the ones the lab simulation knows, so an ordered member gets a real result.
  const members = tests.flatMap((display) => {
    const hit = lookupLabLoinc(display);
    return hit ? [{ code: hit.code, display }] : [];
  });
  return {
    setId: `builtin:${id}`,
    setName: label,
    source: "builtin",
    label,
    description,
    category,
    order: 0,
    maxMembers: ORDER_PANEL_DEFAULT_MAX_MEMBERS,
    system: "LOINC",
    codes: members,
    members,
    truncated: false,
  };
};

const BMP = [
  "Sodium",
  "Potassium",
  "Chloride",
  "Bicarbonate",
  "BUN",
  "Creatinine",
  "Glucose",
  "Calcium",
];

/** Common panels offered while no panel is published in the value set library. */
export const DEFAULT_ORDER_PANELS: OrderPanel[] = [
  builtin("cbc", "Complete Blood Count (CBC)", "Hematology", "Anemia, infection, bleeding", [
    "WBC",
    "Hemoglobin",
    "Hematocrit",
    "Platelets",
    "Neutrophils, absolute",
  ]),
  builtin("bmp", "Basic Metabolic Panel (BMP)", "Chemistry", "Electrolytes, kidney, glucose", BMP),
  builtin(
    "cmp",
    "Comprehensive Metabolic Panel (CMP)",
    "Chemistry",
    "The basic panel plus liver tests and proteins",
    [...BMP, "ALT", "AST", "Alkaline Phosphatase", "Total Bilirubin", "Albumin", "Total Protein"],
  ),
  builtin("troponin", "Troponin Series", "Cardiac", "Three draws for suspected ACS", [
    "Troponin I (0 h)",
    "Troponin I (3 h)",
    "Troponin I (6 h)",
  ]),
  builtin(
    "sepsis",
    "Sepsis Bundle Labs",
    "Sepsis",
    "Lactate, two blood cultures and organ function; antibiotics and fluids are ordered separately",
    [
      "Lactate",
      "Blood Culture (set 1)",
      "Blood Culture (set 2)",
      "Procalcitonin",
      "WBC",
      "Platelets",
      "Creatinine",
      "Total Bilirubin",
      "INR",
    ],
  ),
  builtin("coag", "Coagulation Panel", "Coagulation", "Bleeding or anticoagulation", [
    "Prothrombin Time",
    "INR",
    "aPTT",
    "Fibrinogen",
    "D-dimer",
  ]),
  builtin("abg", "Arterial Blood Gas (ABG)", "Blood Gas", "Oxygenation and acid-base", [
    "Arterial pH",
    "Arterial pCO2",
    "Arterial pO2",
    "Arterial Bicarbonate",
  ]),
];

/** The published panels, or the built-in ones when none is published. Pure. */
export function panelsToOffer(published: OrderPanel[]): OrderPanel[] {
  return published.length > 0 ? published : DEFAULT_ORDER_PANELS;
}

/** "Showing first 25 of 40 codes" when a panel orders fewer codes than its set holds, else null. Pure. */
export function truncationNote(panel: Pick<OrderPanel, "truncated" | "members" | "codes">) {
  return panel.truncated
    ? `Showing first ${panel.members.length} of ${panel.codes.length} codes: only these are ordered.`
    : null;
}

/** Key of an order_panel row for the consumer (for tests and callers). */
export const orderPanelKey = (valueSetName: string) =>
  usesKey(ORDER_PANEL_CONSUMER, valueSetName, "order_panel");
