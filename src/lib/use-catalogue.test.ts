/**
 * The use catalogue (data), catalogue orders (WIP cap, rank order, adoption, no duplicates), the requirement pass
 * carrying the use onto briefs, and the wave 1 bind-published migration as the consumers will read it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  USE_CATALOGUE,
  catalogueOrderFor,
  catalogueUseFor,
  type CatalogueOrder,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  CATALOGUE_WIP_CAP,
  adoptedConsumerRef,
  catalogueDependencyRow,
  countOpenOrders,
  planCatalogueOrders,
  runCatalogueOrderPass,
} from "../../supabase/functions/_shared/catalogue-orders";
import {
  SEARCH_PLAN_REGISTRY,
  normText,
  planSearch,
} from "../../supabase/functions/_shared/requirement-content";
import {
  contentRequirementOf,
  readRequirement,
  runRequirementPacketPass,
} from "../../supabase/functions/_shared/requirement-packets";
import {
  describeUseSpec,
  readUseSpec,
  resetUseWarnings,
  validateValueSetUse,
  type ValueSetUse,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  DEFAULT_CONDITION_ALERT_USES,
  evaluateConditionAlertsFromUses,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import { DEFAULT_CHART_CHIP_USES, chipDefsFromUses, conditionFlagsFor } from "./condition-flags";
import { makeFakeDb, type Row } from "./test-support/fake-supabase";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(), from: () => ({}) },
}));

afterEach(() => {
  vi.restoreAllMocks();
  resetUseWarnings();
});

const byName = (name: string) => USE_CATALOGUE.find((o) => o.name === name)!;
/** The first half of wave 1 (the six chip / condition orders); the planning tests below were written for it. */
const FIRST: readonly CatalogueOrder[] = USE_CATALOGUE.filter((o) => o.rank <= 8);

/* ------------------------------------------------------------------ */
/*  The catalogue                                                      */
/* ------------------------------------------------------------------ */

describe("the use catalogue", () => {
  it("holds the wave 1 then wave 2 orders, ranked, each with a valid use under its own name", () => {
    expect(USE_CATALOGUE.map((o) => o.name)).toEqual([
      "SPEHR Heart Failure",
      "SPEHR Chronic Kidney Disease",
      "SPEHR Fall Risk Conditions",
      "SPEHR Malignant Neoplastic Disease",
      "SPEHR Hyperglycemic Crisis",
      "SPEHR Asthma",
      "SPEHR QT Prolonging Drugs",
      "SPEHR ACE Inhibitors and ARBs",
      "SPEHR Potassium Supplements and Potassium-Sparing Diuretics",
      "SPEHR Renally Cleared Drugs Requiring Dose Adjustment",
      "SPEHR Nephrotoxic Drugs",
      "SPEHR Acute Coronary Syndrome",
      "SPEHR Febrile Neutropenia",
      "SPEHR Acute Pulmonary Embolism",
      "SPEHR Inhaled Anticholinergic Bronchodilators",
      "SPEHR Urinary Tract Infection",
      "SPEHR Non-Aspirin NSAIDs",
      "SPEHR Basic Metabolic Panel",
      "SPEHR Complete Blood Count",
      "SPEHR Cardiac Markers",
      "SPEHR Lactate and Inflammatory Markers",
      "SPEHR Coagulation Panel",
      "SPEHR Arterial Blood Gas",
      "SPEHR Statins",
      "SPEHR Hemoglobin A1c Tests",
      "SPEHR Cardiac Troponin Tests",
      "SPEHR Serum Lactate Tests",
      "SPEHR Atrial Fibrillation with Rapid Ventricular Response",
      "SPEHR Acute Exacerbation of COPD",
      "SPEHR Gastrointestinal Hemorrhage",
      "SPEHR Anaphylaxis",
      "SPEHR Readmission Risk Conditions (HRRP)",
      "SPEHR VTE Risk Conditions",
      "SPEHR Beta Blockers",
      "SPEHR Antiplatelet Agents",
      "SPEHR P2Y12 Inhibitors",
      "SPEHR Mineralocorticoid Receptor Antagonists",
      "SPEHR Systemic Antibiotics",
      "SPEHR Blood Culture Procedures",
    ]);
    expect(FIRST).toHaveLength(6);
    const ranks = USE_CATALOGUE.map((o) => o.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
    for (const o of USE_CATALOGUE) {
      const { spec, reason } = readUseSpec({ use: o.use });
      expect(reason, o.name).toBeNull();
      expect(spec).toEqual(o.use);
      expect(o.use.value_set_name).toBe(o.name);
      expect(o.wave).toBe(o.rank <= 17 ? 1 : o.rank <= 34 ? 2 : o.rank <= 40 ? 3 : 4);
      expect(o.search.terms.length).toBeGreaterThan(0);
    }
  });

  it("uses chips and alert rules that do not collide with the built-in ones", () => {
    const chips = USE_CATALOGUE.filter((o) => o.use.use_type === "chart_chip");
    const labels = new Set(DEFAULT_CHART_CHIP_USES.map((u) => u.config.label));
    const orders = new Set(DEFAULT_CHART_CHIP_USES.map((u) => u.config.order));
    for (const o of chips) {
      expect(labels.has(String(o.use.config.label)), o.name).toBe(false);
      expect(orders.has(Number(o.use.config.order)), o.name).toBe(false);
    }
    expect(chips.map((o) => o.use.config.label)).toEqual([
      "HF",
      "CKD",
      "Fall risk",
      "Cancer",
      "Asthma",
    ]);
    const rules = new Set(DEFAULT_CONDITION_ALERT_USES.map((u) => u.config.rule_key));
    const alert = byName("SPEHR Hyperglycemic Crisis").use;
    expect(alert).toMatchObject({ use_type: "condition_alert", consumer: "Safety Alerts Engine" });
    expect(alert.config).toMatchObject({
      rule_key: "rule7-hyperglycaemic-crisis",
      rule_order: 7,
      severity: "HIGH",
    });
    expect(rules.has(String(alert.config.rule_key))).toBe(false);
  });

  it("every order has a search plan in SEARCH_PLAN_REGISTRY the content author follows", () => {
    for (const o of USE_CATALOGUE) {
      expect(SEARCH_PLAN_REGISTRY[normText(o.name)], o.name).toEqual(o.search);
      const dep = catalogueDependencyRow(o, "d1");
      const plan = planSearch(contentRequirementOf(dep));
      const drug = o.vocabulary === "RxNorm";
      const lab = o.vocabulary === "LOINC";
      const cpt = o.vocabulary === "CPT";
      expect(dep.lookup_mode, o.name).toBe(drug ? "drug" : lab ? "lab" : cpt ? "cpt" : "by_name");
      expect(plan, o.name).toMatchObject({
        source: "registry",
        shape: o.search.shape,
        vocabulary: o.vocabulary,
        kind: drug ? "drug" : lab ? "observation" : cpt ? "procedure" : "condition",
        // drug sets are searched as SNOMED CT substances, then crosswalked to RxNorm; lab and CPT sets in their own
        // vocabulary
        searchVocabulary: lab ? "LOINC" : cpt ? "CPT" : "SNOMED CT",
        rootKind: drug ? "substance" : lab ? "observation" : cpt ? "procedure" : "condition",
      });
      expect(plan.terms).toEqual(o.search.terms);
    }
  });

  it("asks for the cancer set per site, not one rule over VSAC's 5,000-concept limit", () => {
    const c = byName("SPEHR Malignant Neoplastic Disease");
    expect(c.search.shape).toBe("members");
    expect(c.search.terms.map(normText)).not.toContain("malignant neoplastic disease");
    const fall = byName("SPEHR Fall Risk Conditions").search;
    expect(fall.shape).toBe("members");
    for (const t of [
      "Fall",
      "Osteoporosis",
      "Confusional state",
      "Syncope",
      "Fracture of neck of femur",
      "Hemiparesis",
    ])
      expect(fall.terms).toContain(t);
  });

  it("adopts the live heart failure and CKD drafts", () => {
    expect(byName("SPEHR Heart Failure").adopts).toEqual(["heart-failure-b1a5bd5f"]);
    expect(byName("SPEHR Chronic Kidney Disease").adopts).toEqual([
      "chronic-kidney-disease-3aef3f7e",
    ]);
  });

  it("finds an order and its use from a dependency row (consumer and normalised name)", () => {
    expect(catalogueOrderFor("Patient Condition Flags", "spehr  heart-failure")?.name).toBe(
      "SPEHR Heart Failure",
    );
    expect(catalogueOrderFor("Safety Alerts Engine", "SPEHR Heart Failure")).toBeNull();
    const use = catalogueUseFor({
      consumer: "Patient Condition Flags",
      value_set_name: "SPEHR Asthma",
    })!;
    expect(use.config).toEqual({ label: "Asthma", title: "Asthma", order: 110 });
    use.config.label = "changed";
    expect(byName("SPEHR Asthma").use.config.label).toBe("Asthma"); // a copy
    expect(catalogueUseFor({ consumer: "X", value_set_name: "Y" })).toBeNull();
  });

  it("describes a use in a short phrase for the board", () => {
    expect(describeUseSpec(byName("SPEHR Heart Failure").use)).toBe('chart chip "HF"');
    expect(describeUseSpec(byName("SPEHR Hyperglycemic Crisis").use)).toBe(
      "HIGH condition alert (rule7-hyperglycaemic-crisis)",
    );
  });
});

/* ------------------------------------------------------------------ */
/*  Planning orders                                                    */
/* ------------------------------------------------------------------ */

const draft = (slug: string, title: string, over: Row = {}): Row => ({
  id: `pk-${slug}`,
  slug,
  title,
  status: "draft",
  consumer: "Auto Terminologist · Proactive Sweep",
  consumer_ref: { dependency_ids: [], dependency_names: [], files: [] },
  ...over,
});
const brief = (i: number, status = "authoring_in_vsac"): Row => ({
  id: `b${i}`,
  slug: `req-other-${i}`,
  title: `Other ${i}`,
  status,
  consumer_ref: { requirement: { dependency_id: `od${i}` }, dependency_ids: [`od${i}`] },
});
const HF = draft("heart-failure-b1a5bd5f", "Heart failure");
const CKD = draft("chronic-kidney-disease-3aef3f7e", "Chronic kidney disease");

describe("planCatalogueOrders", () => {
  it("adopts the two drafts and places the rest in rank order", () => {
    const plan = planCatalogueOrders({
      deps: [],
      packets: [HF, CKD],
      publishedNames: new Set(),
      catalogue: FIRST,
    });
    expect(plan.actions.map((a) => [a.kind, a.order.name])).toEqual([
      ["adopt", "SPEHR Heart Failure"],
      ["adopt", "SPEHR Chronic Kidney Disease"],
      ["place", "SPEHR Fall Risk Conditions"],
      ["place", "SPEHR Malignant Neoplastic Disease"],
      ["place", "SPEHR Hyperglycemic Crisis"],
      ["place", "SPEHR Asthma"],
    ]);
    expect(plan.open).toBe(0);
  });

  it("respects the work-in-progress cap across every open order, best rank first", () => {
    const seven = Array.from({ length: 7 }, (_, i) => brief(i));
    const plan = planCatalogueOrders({
      deps: [],
      packets: [...seven, HF, CKD],
      publishedNames: new Set(),
      catalogue: FIRST,
    });
    expect(plan.open).toBe(7);
    expect(plan.cap).toBe(CATALOGUE_WIP_CAP);
    expect(plan.actions.map((a) => a.order.name)).toEqual([
      "SPEHR Heart Failure",
      "SPEHR Chronic Kidney Disease",
      "SPEHR Fall Risk Conditions",
    ]);
    expect(plan.skipped.map((s) => s.name)).toEqual([
      "SPEHR Malignant Neoplastic Disease",
      "SPEHR Hyperglycemic Crisis",
      "SPEHR Asthma",
    ]);
    expect(plan.skipped[0].reason).toMatch(/work-in-progress cap: 10 of 10/);
    // a full house places nothing
    const full = Array.from({ length: 10 }, (_, i) => brief(i, "ready_to_author"));
    expect(
      planCatalogueOrders({ deps: [], packets: full, publishedNames: new Set() }).actions,
    ).toEqual([]);
  });

  it("counts open orders: briefs and use-carrying packets before publication, and placed rows not yet briefed", () => {
    const deps = [
      {
        id: "w1",
        consumer: "Patient Condition Flags",
        value_set_name: "SPEHR Asthma",
        value_set_id: null,
      },
      { id: "w2", consumer: "Other", value_set_name: "Not in the catalogue", value_set_id: null },
      { id: "od1", consumer: "Other", value_set_name: "Other 1", value_set_id: null },
    ];
    const packets = [
      brief(1, "draft"),
      brief(2, "published"), // not open any more
      brief(3, "withdrawn"),
      HF, // a proactive draft is not an order
      draft("x", "X", { consumer_ref: { use: byName("SPEHR Asthma").use } }),
    ];
    expect(countOpenOrders(deps, packets)).toBe(3); // brief 1, the use packet, the placed asthma row
  });

  it("never places a set twice: an existing dependency, a published set, an open packet of that name", () => {
    const deps = [
      {
        id: "d1",
        consumer: "Patient Condition Flags",
        value_set_name: "SPEHR Heart Failure",
        value_set_id: null,
      },
      {
        id: "d2",
        consumer: "Patient Condition Flags",
        value_set_name: "SPEHR Asthma",
        value_set_id: "vs1",
      },
    ];
    const packets = [
      draft("req-x", "SPEHR Fall Risk Conditions", { status: "ready_to_author" }),
      draft("y", "Something", {
        status: "authoring_in_vsac",
        consumer_ref: { use: byName("SPEHR Chronic Kidney Disease").use },
      }),
    ];
    const plan = planCatalogueOrders({
      deps,
      packets,
      publishedNames: new Set(["spehr malignant neoplastic disease"]),
      catalogue: FIRST,
    });
    expect(plan.actions.map((a) => a.order.name)).toEqual(["SPEHR Hyperglycemic Crisis"]);
    const why = Object.fromEntries(plan.skipped.map((s) => [s.name, s.reason]));
    expect(why["SPEHR Heart Failure"]).toBe("already ordered");
    expect(why["SPEHR Asthma"]).toBe("already bound to its consumer");
    expect(why["SPEHR Fall Risk Conditions"]).toMatch(/packet req-x already has this name/);
    expect(why["SPEHR Chronic Kidney Disease"]).toMatch(/packet y already has this name/);
    expect(why["SPEHR Malignant Neoplastic Disease"]).toMatch(
      /published set already has this name/,
    );
  });

  it("does not duplicate a draft that has moved on, and places afresh when it was withdrawn", () => {
    const plan = planCatalogueOrders({
      deps: [],
      packets: [
        draft("heart-failure-b1a5bd5f", "Heart failure", { status: "authoring_in_vsac" }),
        draft("chronic-kidney-disease-3aef3f7e", "Chronic kidney disease", { status: "withdrawn" }),
      ],
      publishedNames: new Set(),
    });
    expect(plan.skipped.find((s) => s.name === "SPEHR Heart Failure")?.reason).toMatch(
      /heart-failure-b1a5bd5f\) is authoring_in_vsac/,
    );
    expect(plan.actions[0]).toMatchObject({
      kind: "place",
      order: { name: "SPEHR Chronic Kidney Disease" },
    });
  });

  it("repairs an adopted packet whose dependency row is missing, with the same id", () => {
    const adopted = {
      ...HF,
      consumer_ref: adoptedConsumerRef(HF, byName("SPEHR Heart Failure"), "dep-hf"),
    };
    const plan = planCatalogueOrders({
      deps: [],
      packets: [adopted, CKD],
      publishedNames: new Set(),
    });
    expect(plan.actions[0]).toMatchObject({ kind: "repair", dependencyId: "dep-hf" });
    // once the row exists, the order is simply open
    const again = planCatalogueOrders({
      deps: [
        {
          id: "dep-hf",
          consumer: "Patient Condition Flags",
          value_set_name: "SPEHR Heart Failure",
          value_set_id: null,
        },
      ],
      packets: [adopted, CKD],
      publishedNames: new Set(),
    });
    expect(again.actions.map((a) => a.kind)).not.toContain("repair");
    expect(again.open).toBe(1);
  });

  it("the whole catalogue: rank order under the unchanged 10-order cap, drug sets placed as drug lookups", () => {
    const plan = planCatalogueOrders({ deps: [], packets: [HF, CKD], publishedNames: new Set() });
    expect(plan.actions.map((a) => a.order.name)).toEqual([
      "SPEHR Heart Failure",
      "SPEHR Chronic Kidney Disease",
      "SPEHR Fall Risk Conditions",
      "SPEHR Malignant Neoplastic Disease",
      "SPEHR Hyperglycemic Crisis",
      "SPEHR Asthma",
      "SPEHR QT Prolonging Drugs",
      "SPEHR ACE Inhibitors and ARBs",
      "SPEHR Potassium Supplements and Potassium-Sparing Diuretics",
      "SPEHR Renally Cleared Drugs Requiring Dose Adjustment",
    ]);
    expect(plan.skipped.map((s) => s.name)).toEqual([
      "SPEHR Nephrotoxic Drugs",
      "SPEHR Acute Coronary Syndrome",
      "SPEHR Febrile Neutropenia",
      "SPEHR Acute Pulmonary Embolism",
      "SPEHR Inhaled Anticholinergic Bronchodilators",
      "SPEHR Urinary Tract Infection",
      "SPEHR Non-Aspirin NSAIDs",
      "SPEHR Basic Metabolic Panel",
      "SPEHR Complete Blood Count",
      "SPEHR Cardiac Markers",
      "SPEHR Lactate and Inflammatory Markers",
      "SPEHR Coagulation Panel",
      "SPEHR Arterial Blood Gas",
      "SPEHR Statins",
      "SPEHR Hemoglobin A1c Tests",
      "SPEHR Cardiac Troponin Tests",
      "SPEHR Serum Lactate Tests",
      "SPEHR Atrial Fibrillation with Rapid Ventricular Response",
      "SPEHR Acute Exacerbation of COPD",
      "SPEHR Gastrointestinal Hemorrhage",
      "SPEHR Anaphylaxis",
      "SPEHR Readmission Risk Conditions (HRRP)",
      "SPEHR VTE Risk Conditions",
      "SPEHR Beta Blockers",
      "SPEHR Antiplatelet Agents",
      "SPEHR P2Y12 Inhibitors",
      "SPEHR Mineralocorticoid Receptor Antagonists",
      "SPEHR Systemic Antibiotics",
      "SPEHR Blood Culture Procedures",
    ]);
    expect(plan.skipped.every((s) => /work-in-progress cap: 10 of 10/.test(s.reason))).toBe(true);
    expect(catalogueDependencyRow(byName("SPEHR QT Prolonging Drugs"))).toMatchObject({
      consumer: "Safety Alerts Engine",
      lookup_mode: "drug",
    });
    expect(adoptedConsumerRef(HF, byName("SPEHR Heart Failure"), "d").requirement.lookup_mode).toBe(
      "by_name",
    );
  });

  it("a test catalogue and cap can be passed in", () => {
    const one: CatalogueOrder[] = [{ ...byName("SPEHR Asthma"), rank: 1 }];
    const plan = planCatalogueOrders({
      deps: [],
      packets: [],
      publishedNames: new Set(),
      catalogue: one,
      cap: 0,
    });
    expect(plan.actions).toEqual([]);
    expect(plan.skipped[0].reason).toMatch(/0 of 0/);
  });
});

/* ------------------------------------------------------------------ */
/*  The pass, then the requirement pass, on a fake database            */
/* ------------------------------------------------------------------ */

/** packet_update_fields as the database does it (editable statuses only), and nothing else. */
function withRpc(db: ReturnType<typeof makeFakeDb>) {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "packet_update_fields") return { data: null, error: null };
    const p = db.tables.vsac_authoring_packets.find((r) => r.id === args.p_packet_id);
    if (!p) return { data: null, error: { message: "not found" } };
    if (!["draft", "needs_clinical_decision", "ready_to_author"].includes(p.status))
      return { data: null, error: { message: `packet ${p.slug} is ${p.status}` } };
    Object.assign(p, args.p_patch, { verification_status: "pending" });
    return { data: p, error: null };
  });
  (db as unknown as { rpc: unknown }).rpc = rpc;
  return rpc;
}

describe("runCatalogueOrderPass then runRequirementPacketPass", () => {
  const setup = () => {
    const db = makeFakeDb({
      value_set_dependencies: [],
      vsac_authoring_packets: [
        { ...HF, request_id: "r-hf", verification_status: "passed" },
        { ...CKD, request_id: "r-ckd", verification_status: "passed" },
      ],
      custom_value_sets: [{ name: "Fall", status: "published" }],
      terminology_requests: [],
    });
    const rpc = withRpc(db);
    let n = 0;
    const newId = () => `dep-new-${++n}`;
    return { db, rpc, newId };
  };

  it("adopts the drafts, places the rest as waiting dependencies, and every brief carries its use", async () => {
    const { db, newId } = setup();
    const r = await runCatalogueOrderPass(db as never, { newId, catalogue: FIRST });
    expect(r).toMatchObject({ adopted: 2, placed: 4, repaired: 0, errors: 0, open: 6 });

    const deps = db.tables.value_set_dependencies;
    expect(deps.map((d) => d.value_set_name)).toEqual([
      "SPEHR Heart Failure",
      "SPEHR Chronic Kidney Disease",
      "SPEHR Fall Risk Conditions",
      "SPEHR Malignant Neoplastic Disease",
      "SPEHR Hyperglycemic Crisis",
      "SPEHR Asthma",
    ]);
    expect(deps[0]).toMatchObject({
      id: "dep-new-1",
      consumer: "Patient Condition Flags",
      consumer_file: "src/lib/condition-flags.ts",
      value_set_id: null,
      lookup_mode: "by_name",
      required: false,
      created_by_type: "automation",
    });
    expect(deps[4]).toMatchObject({ consumer: "Safety Alerts Engine" });

    const hf = db.tables.vsac_authoring_packets.find((p) => p.slug === "heart-failure-b1a5bd5f")!;
    expect(hf.consumer).toBe("Patient Condition Flags");
    expect(readRequirement(hf.consumer_ref)?.dependency_id).toBe("dep-new-1");
    expect(hf.consumer_ref.dependency_ids).toEqual(["dep-new-1"]);
    expect(readUseSpec(hf.consumer_ref).spec).toEqual(byName("SPEHR Heart Failure").use);

    const pass = await runRequirementPacketPass(db as never, { useFor: catalogueUseFor });
    expect(pass.created).toBe(4); // the four placed orders; HF and CKD are not drafted again
    const packets = db.tables.vsac_authoring_packets;
    expect(packets).toHaveLength(6);
    for (const o of FIRST) {
      const p = packets.find(
        (x) => x.title === o.name || x.consumer_ref?.dependency_names?.includes(o.name),
      )!;
      expect(readUseSpec(p.consumer_ref).spec, o.name).toEqual(o.use);
    }

    // a second cycle places nothing new
    const again = await runCatalogueOrderPass(db as never, { newId, catalogue: FIRST });
    expect(again).toMatchObject({ placed: 0, adopted: 0, repaired: 0, open: 6 });
    expect(db.tables.value_set_dependencies).toHaveLength(6);
  });

  it("a failed adoption writes no dependency (so no duplicate brief); a failed row insert is repaired", async () => {
    const { db, rpc, newId } = setup();
    rpc.mockImplementationOnce(async () => ({ data: null, error: { message: "denied" } }));
    const r = await runCatalogueOrderPass(db as never, { newId, cap: 2 });
    expect(r).toMatchObject({ adopted: 1, errors: 1 });
    expect(db.tables.value_set_dependencies.map((d) => d.value_set_name)).toEqual([
      "SPEHR Chronic Kidney Disease",
    ]);

    // the CKD packet adopted, its row lost: the next cycle puts the row back under the same id
    db.tables.value_set_dependencies.length = 0;
    const fix = await runCatalogueOrderPass(db as never, { newId, cap: 2 });
    expect(fix).toMatchObject({ repaired: 1, adopted: 1 }); // and the heart failure adoption is retried
    const ckd = db.tables.vsac_authoring_packets.find(
      (p) => p.slug === "chronic-kidney-disease-3aef3f7e",
    )!;
    const row = db.tables.value_set_dependencies.find(
      (d) => d.value_set_name === "SPEHR Chronic Kidney Disease",
    )!;
    expect(row.id).toBe(ckd.consumer_ref.requirement.dependency_id);
  });

  it("a failed read places nothing", async () => {
    const db = makeFakeDb({});
    const from = db.from;
    (db as unknown as { from: unknown }).from = (t: string) =>
      t === "vsac_authoring_packets"
        ? { select: () => Promise.resolve({ data: null, error: { message: "down" } }) }
        : from(t);
    expect((await runCatalogueOrderPass(db as never)).stopped).toBe("packet-lookup-failed");
    expect(db.writes).toEqual([]);
  });
});

describe("the requirement pass gives an open brief its catalogue use", () => {
  const dep = {
    id: "d-asthma",
    consumer: "Patient Condition Flags",
    consumer_file: "src/lib/condition-flags.ts",
    value_set_name: "SPEHR Asthma",
    lookup_mode: "by_name",
    required: false,
    purpose: "chip",
    value_set_id: null,
  };
  const reqBrief = (status: string): Row => ({
    id: "pk1",
    slug: "req-spehr-asthma-dasthma",
    title: "SPEHR Asthma",
    status,
    request_id: "r1",
    verification_status: "passed",
    reuse_candidates: [],
    notes: null,
    consumer_ref: {
      requirement: { dependency_id: "d-asthma", consumer: "Patient Condition Flags", brief_v: 3 },
      dependency_ids: ["d-asthma"],
      dependency_names: ["SPEHR Asthma"],
    },
  });
  const db = (status: string) =>
    makeFakeDb({
      value_set_dependencies: [dep],
      vsac_authoring_packets: [reqBrief(status)],
      custom_value_sets: [],
      terminology_requests: [],
    });

  it("through packet_update_fields while editable", async () => {
    const d = db("draft");
    const rpc = withRpc(d);
    const out = await runRequirementPacketPass(d as never, {
      useFor: catalogueUseFor,
      requireContent: false,
    });
    expect(out.usesAttached).toBe(1);
    expect(rpc.mock.calls[0][0]).toBe("packet_update_fields");
    expect(readUseSpec(d.tables.vsac_authoring_packets[0].consumer_ref).spec?.config.label).toBe(
      "Asthma",
    );
  });

  it("directly, with the status unchanged, while with the vs agent", async () => {
    const d = db("authoring_in_vsac");
    withRpc(d);
    const out = await runRequirementPacketPass(d as never, { useFor: catalogueUseFor });
    expect(out.usesAttached).toBe(1);
    const p = d.tables.vsac_authoring_packets[0];
    expect(p.status).toBe("authoring_in_vsac");
    expect(p.consumer_ref.use.use_type).toBe("chart_chip");
    expect(p.consumer_ref.requirement.dependency_id).toBe("d-asthma");
  });

  it("not without useFor, not twice, and not after publication", async () => {
    const d = db("draft");
    withRpc(d);
    expect((await runRequirementPacketPass(d as never, {})).usesAttached).toBeUndefined();
    await runRequirementPacketPass(d as never, { useFor: catalogueUseFor });
    expect(
      (await runRequirementPacketPass(d as never, { useFor: catalogueUseFor })).usesAttached,
    ).toBeUndefined();
    const pub = db("published");
    withRpc(pub);
    expect(
      (await runRequirementPacketPass(pub as never, { useFor: catalogueUseFor })).usesAttached,
    ).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/*  The wave 1 bind-published migration                                */
/* ------------------------------------------------------------------ */

const MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261215160000_wave1_bind_published.sql",
);
const migrationSql = () => readFileSync(MIGRATION, "utf8");
const migrationUses = (): ValueSetUse[] => {
  const m = migrationSql().match(/\$uses\$([\s\S]*?)\$uses\$/);
  if (!m) throw new Error("uses block not found");
  return (JSON.parse(m[1]) as unknown[]).map((r) => {
    const v = validateValueSetUse(r);
    if (!v.ok) throw new Error(v.reason);
    return v.use;
  });
};

describe("wave 1 bind-published migration", () => {
  it("is idempotent and never overwrites a tuned use", () => {
    const sql = migrationSql();
    expect(sql).toMatch(/ON CONFLICT \(consumer, value_set_name, use_type\) DO NOTHING/);
    expect(sql).toMatch(/WHERE NOT EXISTS/);
    expect(sql).toMatch(/d\.value_set_id IS NULL/);
    expect(sql).not.toMatch(/DO UPDATE/);
  });

  it("holds three valid uses for already-published sets", () => {
    expect(migrationUses().map((u) => [u.consumer, u.value_set_name, u.use_type])).toEqual([
      ["Patient Condition Flags", "Fall", "chart_chip"],
      ["Safety Alerts Engine", "Confusional state", "condition_alert"],
      ["Safety Alerts Engine", "SPEHR Ischemic Stroke", "condition_alert"],
    ]);
  });

  const vs = (name: string, ...codes: string[]): MatchableValueSet => ({
    name,
    codes: codes.map((code) => ({ code })),
  });
  const sets: Record<string, MatchableValueSet> = {
    "High-Acuity ED Presentations": vs("High-Acuity ED Presentations", "422504002"),
    "Slurred speech": vs("Slurred speech", "289195008"),
    "Confusional state": vs("Confusional state", "286933003"),
    "SPEHR Ischemic Stroke": vs("SPEHR Ischemic Stroke", "422504002"),
  };
  const alertUses = () =>
    [
      ...DEFAULT_CONDITION_ALERT_USES,
      ...migrationUses().filter((u) => u.use_type === "condition_alert"),
    ] as ValueSetUseOf<"condition_alert">[];

  it("the safety engine raises a HIGH delirium-screen alert for confusional state", () => {
    const drafts = evaluateConditionAlertsFromUses({
      conditions: [{ code: "286933003", display: "Confusional state" }],
      sets: (n) => sets[n],
      uses: alertUses(),
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      ruleKey: "rule6-acute-confusion",
      severity: "HIGH",
      kind: "Clinical-Acuity",
      valueSetNames: ["Confusional state"],
    });
    expect(drafts[0].message).toMatch(/delirium \(CAM\)/);
  });

  it("ischemic stroke now raises rule 5 (stroke pathway) as well as rule 3, and rule 5 keeps its message", () => {
    const drafts = evaluateConditionAlertsFromUses({
      conditions: [{ code: "422504002", display: "Ischemic stroke" }],
      sets: (n) => sets[n],
      uses: alertUses(),
    });
    expect(drafts.map((d) => d.ruleKey)).toEqual(["rule3-high-acuity", "rule5-stroke-signs"]);
    const r5 = drafts[1];
    const signs = DEFAULT_CONDITION_ALERT_USES.find((u) => u.value_set_name === "Slurred speech")!;
    expect(r5.message).toBe(signs.config.message);
    expect(r5.valueSetNames).toEqual(["SPEHR Ischemic Stroke"]);
    // a stroke sign still names its own set first
    const sign = evaluateConditionAlertsFromUses({
      conditions: [{ code: "289195008", display: "Slurred speech" }],
      sets: (n) => sets[n],
      uses: alertUses(),
    });
    expect(sign.map((d) => d.valueSetNames)).toEqual([["Slurred speech"]]);
  });

  it("the chart shows a Fall chip after the built-in ones", () => {
    const chips = chipDefsFromUses([
      ...DEFAULT_CHART_CHIP_USES,
      ...(migrationUses().filter(
        (u) => u.use_type === "chart_chip",
      ) as ValueSetUseOf<"chart_chip">[]),
    ]);
    expect(chips.at(-1)).toEqual({ valueSet: "Fall", label: "Fall", title: "Fall on record" });
    const flags = conditionFlagsFor(
      ["1912002"],
      [{ valueSet: "Fall", codes: new Set(["1912002"]) }],
      chips,
    );
    expect(flags).toEqual([{ label: "Fall", title: "Fall on record", matched: "1912002" }]);
  });
});
