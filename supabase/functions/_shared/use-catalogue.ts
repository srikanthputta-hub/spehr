/**
 * The use catalogue: value sets the platform will actually USE, as orders the Auto Terminologist places.
 *
 * Each entry names a set, the consumer that will read it, and the behaviour it drives (a `UseSpec`, the same shape
 * `value_set_uses` and `packet_link_use` take). The cycle places an order for it (catalogue-orders.ts): a waiting
 * `value_set_dependencies` row the requirement pass turns into a brief, with the use carried in the packet's
 * `consumer_ref.use`, so "Finish in SPEHR" wires the use on import and the set works on arrival.
 *
 * `search` is the search plan the content author follows (merged into SEARCH_PLAN_REGISTRY in requirement-content.ts,
 * keyed by the normalised set name). The terms are starting points; the author checks every one against UMLS at run
 * time and records the ones that did not match.
 *
 * `adopts`: slugs of existing draft packets for the same concept. Where one is still open and editable the order
 * advances it (attaches the requirement and the use) instead of creating a duplicate.
 *
 * Data only (plus two pure lookups). Source: docs/use-catalogue/wave1.md, STRONG items that work on import with an
 * existing use kind and still need authoring. Sets that are already published are bound by migration instead
 * (20261215160000_wave1_bind_published.sql).
 */

import type { UseSpec } from "./value-set-uses.ts";

export type CatalogueSearch = { terms: string[]; shape: "one_root" | "members" };

export type CatalogueOrder = {
  /** The dependency name the consumer binds (also the brief's title). Equal to `use.value_set_name`. */
  name: string;
  wave: number;
  /** Rank within the wave (lower is placed first). */
  rank: number;
  vocabulary: "SNOMED CT" | "RxNorm" | "LOINC";
  /** Human label of the consumer (as on the board). */
  consumer_label: string;
  consumer_file: string;
  /** The dependency row's purpose (a sentence: what the consumer does with it). */
  purpose: string;
  use: UseSpec;
  search: CatalogueSearch;
  adopts?: string[];
};

const CHIPS = "Patient Condition Flags";
const CHIPS_FILE = "src/lib/condition-flags.ts";
const ALERTS = "Safety Alerts Engine";
const ALERTS_FILE = "src/lib/safety-alerts-engine.ts";

const chip = (name: string, label: string, title: string, order: number): UseSpec => ({
  use_type: "chart_chip",
  consumer: CHIPS,
  value_set_name: name,
  config: { label, title, order },
});

export const USE_CATALOGUE: readonly CatalogueOrder[] = [
  {
    name: "SPEHR Heart Failure",
    wave: 1,
    rank: 1,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "HF": heart failure on the patient\'s problem list',
    use: chip("SPEHR Heart Failure", "HF", "Heart failure", 90),
    search: { shape: "one_root", terms: ["Heart failure", "Cardiac failure"] },
    adopts: ["heart-failure-b1a5bd5f"],
  },
  {
    name: "SPEHR Chronic Kidney Disease",
    wave: 1,
    rank: 2,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "CKD": chronic kidney disease, any stage',
    use: chip("SPEHR Chronic Kidney Disease", "CKD", "Chronic kidney disease", 100),
    search: { shape: "one_root", terms: ["Chronic kidney disease", "Chronic renal disease"] },
    adopts: ["chronic-kidney-disease-3aef3f7e"],
  },
  {
    name: "SPEHR Fall Risk Conditions",
    wave: 1,
    rank: 3,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose:
      'Chart chip "Fall risk": a fall, hip fracture, syncope, acute confusion, osteoporosis or hemiparesis on record',
    use: chip(
      "SPEHR Fall Risk Conditions",
      "Fall risk",
      "Fall risk: fall, fracture, syncope, delirium or osteoporosis on record",
      130,
    ),
    search: {
      shape: "members",
      terms: [
        "Fall",
        "Syncope",
        "Confusional state",
        "Delirium",
        "Osteoporosis",
        "Fracture of neck of femur",
        "Fracture of hip",
        "Hemiparesis",
        "Hemiplegia",
      ],
    },
  },
  {
    // One root (363346000) would be far above VSAC's 5,000-concept rule limit and its descendants include "in
    // remission" concepts a rule cannot leave out, so the set is a list built per site (the author trims it to 400,
    // keeping codes in live use first). Supersedes the three per-site drafts.
    name: "SPEHR Malignant Neoplastic Disease",
    wave: 1,
    rank: 5,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "Cancer": an active malignant neoplasm, any site',
    use: chip("SPEHR Malignant Neoplastic Disease", "Cancer", "Malignant neoplastic disease", 120),
    search: {
      shape: "members",
      terms: [
        "Malignant neoplasm of breast",
        "Malignant tumor of breast",
        "Malignant neoplasm of prostate",
        "Malignant tumor of prostate",
        "Malignant neoplasm of colon",
        "Malignant tumor of colon",
        "Malignant neoplasm of lung",
        "Malignant tumor of lung",
        "Malignant neoplasm of rectum",
        "Malignant neoplasm of pancreas",
        "Malignant neoplasm of ovary",
        "Malignant neoplasm of urinary bladder",
        "Malignant melanoma",
        "Leukemia",
        "Lymphoma",
        "Multiple myeloma",
      ],
    },
  },
  {
    name: "SPEHR Hyperglycemic Crisis",
    wave: 1,
    rank: 7,
    vocabulary: "SNOMED CT",
    consumer_label: "Safety alert: condition rule 7",
    consumer_file: ALERTS_FILE,
    purpose:
      "Condition alert rule 7: DKA or hyperosmolar hyperglycaemic state as a current diagnosis starts the insulin-infusion protocol",
    use: {
      use_type: "condition_alert",
      consumer: ALERTS,
      value_set_name: "SPEHR Hyperglycemic Crisis",
      config: {
        rule_key: "rule7-hyperglycaemic-crisis",
        message:
          "⚠ Hyperglycaemic Crisis — DKA/HHS protocol: insulin infusion, hourly glucose, potassium before insulin, ketones and ABG",
        severity: "HIGH",
        kind: "Clinical-Acuity",
        rule_order: 7,
        set_order: 1,
      },
    },
    search: {
      shape: "members",
      terms: [
        "Diabetic ketoacidosis",
        "Ketoacidosis due to diabetes mellitus",
        "Hyperosmolar hyperglycemic state",
        "Hyperosmolar non-ketotic state",
        "Hyperglycemic crisis due to diabetes mellitus",
        "Hyperglycemic crisis",
      ],
    },
  },
  {
    name: "SPEHR Asthma",
    wave: 1,
    rank: 8,
    vocabulary: "SNOMED CT",
    consumer_label: "Patient chart: condition chip",
    consumer_file: CHIPS_FILE,
    purpose: 'Chart chip "Asthma": asthma, including an acute exacerbation',
    use: chip("SPEHR Asthma", "Asthma", "Asthma", 110),
    search: { shape: "one_root", terms: ["Asthma", "Bronchial asthma"] },
  },
];

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The catalogue order a dependency row stands for (same consumer and name), or null. Pure. */
export function catalogueOrderFor(
  consumer: unknown,
  valueSetName: unknown,
  catalogue: readonly CatalogueOrder[] = USE_CATALOGUE,
): CatalogueOrder | null {
  const c = String(consumer ?? "");
  const n = norm(valueSetName);
  return catalogue.find((o) => o.use.consumer === c && norm(o.name) === n) ?? null;
}

/** The use a dependency row should carry on its brief (from the catalogue), or null. Pure. */
export function catalogueUseFor(
  dep: { consumer?: unknown; value_set_name?: unknown },
  catalogue: readonly CatalogueOrder[] = USE_CATALOGUE,
): UseSpec | null {
  const o = catalogueOrderFor(dep.consumer, dep.value_set_name, catalogue);
  return o ? { ...o.use, config: { ...o.use.config } } : null;
}
