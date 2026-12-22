/**
 * Wave 2, step 2: LOINC lab order panels (docs/use-catalogue/wave2.md).
 *   - the `order_panel` use kind (TS validation, the migration's SQL, Finish in SPEHR's allowed list);
 *   - the six catalogue panels (LOINC code terms, every live code included, lookup_mode "lab");
 *   - the content author resolves LOINC code terms as exact codes (one member each) and counts lab_results too;
 *   - the order-panel picker's list (use panels, then published LOINC sets without a row) and ordering (member cap,
 *     active orders skipped) against a fake client;
 *   - lab-loinc-map aligned to the live codes, old codes kept as aliases;
 *   - a VSAC import of a LOINC expansion is stored with system "LOINC" (what the picker filters on).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  describeUseSpec,
  validateValueSetUse,
  type UsesSnapshot,
  type ValueSetUse,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  LAB_PANEL_LIVE_CODES,
  PANELS,
  USE_CATALOGUE,
} from "../../supabase/functions/_shared/use-catalogue";
import {
  catalogueDependencyRow,
  planCatalogueOrders,
} from "../../supabase/functions/_shared/catalogue-orders";
import {
  SEARCH_PLAN_REGISTRY,
  isLoincCodeTerm,
  liveMatchColumns,
  normText,
  planSearch,
} from "../../supabase/functions/_shared/requirement-content";
import {
  authorRequirementContent,
  type ContentPort,
  type LiveCounts,
} from "../../supabase/functions/_shared/requirement-content-io";
import { contentRequirementOf } from "../../supabase/functions/_shared/requirement-packets";
import { buildVsacImportInsert } from "../../supabase/functions/_shared/value-set-registry";
import {
  ORDER_PANEL_CONSUMER,
  buildOrderPanels,
  isActiveLabOrder,
  planPanelOrder,
  submitOrderPanel,
  truncationNote,
  type PanelSetRow,
} from "./order-panels";
import { LAB_LOINC, labLoincAliases, lookupLabLoinc, sameLabLoinc } from "./lab-loinc-map";
import { makeFakeDb } from "./test-support/fake-supabase";

const BMP_CONFIG = {
  label: "Basic Metabolic Panel",
  description: "Sodium, potassium, chloride",
  category: "Chemistry",
  order: 10,
  max_members: 25,
};
const row = (config: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  consumer: ORDER_PANEL_CONSUMER,
  value_set_name: "SPEHR Basic Metabolic Panel",
  use_type: "order_panel",
  config,
  enabled: true,
  ...extra,
});

/** LOINC's mod-10 check digit (Luhn on the code number). */
function loincCheckDigitOk(code: string): boolean {
  const m = /^([0-9]{1,7})-([0-9])$/.exec(code);
  if (!m) return false;
  let sum = 0;
  const digits = m[1].split("").reverse().map(Number);
  digits.forEach((d, i) => {
    const v = i % 2 === 0 ? d * 2 : d;
    sum += v > 9 ? v - 9 : v;
  });
  return (10 - (sum % 10)) % 10 === Number(m[2]);
}

/* ------------------------------------------------------------------ */
/*  The use kind                                                       */
/* ------------------------------------------------------------------ */

describe("order_panel use kind", () => {
  it("accepts a well-formed row and describes it for the board", () => {
    const v = validateValueSetUse(row(BMP_CONFIG));
    expect(v.ok).toBe(true);
    expect(validateValueSetUse(row({ ...BMP_CONFIG, description: "" })).ok).toBe(true);
    expect(
      describeUseSpec({
        use_type: "order_panel",
        consumer: ORDER_PANEL_CONSUMER,
        value_set_name: "SPEHR Basic Metabolic Panel",
        config: BMP_CONFIG,
      }),
    ).toBe('lab order panel "Basic Metabolic Panel"');
  });

  it.each([
    [{ label: "x".repeat(41) }, /label must be 1-40/],
    [{ label: "  " }, /label must be 1-40/],
    [{ description: "x".repeat(201) }, /description/],
    [{ description: undefined }, /description/],
    [{ category: "" }, /category/],
    [{ order: -1 }, /order must be/],
    [{ max_members: 0 }, /max_members/],
    [{ max_members: 101 }, /max_members/],
    [{ max_members: 2.5 }, /max_members/],
    [{ max_members: "25" }, /max_members/],
  ])("rejects %o", (patch, why) => {
    const v = validateValueSetUse(row({ ...BMP_CONFIG, ...patch }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(why);
  });
});

describe("migration 20261216140000_value_set_uses_order_panel.sql", () => {
  const sql = readFileSync(
    resolve(__dirname, "../../supabase/migrations/20261216140000_value_set_uses_order_panel.sql"),
    "utf8",
  );
  const base = readFileSync(
    resolve(__dirname, "../../supabase/migrations/20261216100000_value_set_uses_drug_rules.sql"),
    "utf8",
  );
  const fn = (src: string, name: string) => {
    const at = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    return src.slice(at, src.indexOf("$$;", at) + 3);
  };

  it("widens the type check, validates the config, and lets Finish in SPEHR wire it", () => {
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS value_set_uses_use_type_check/);
    expect(sql).toMatch(
      /'chart_chip', 'condition_alert', 'order_set_trigger', 'cohort_tile', 'coding_lookup',\s*'drug_pair_alert', 'drug_condition_alert', 'order_panel'\)\);/,
    );
    const cfg = fn(sql, "value_set_use_config_valid");
    expect(cfg).toMatch(/WHEN 'order_panel' THEN[\s\S]*_vsu_text\(c->'label', 40\)/);
    expect(cfg).toMatch(
      /coalesce\(jsonb_typeof\(c->'description'\) = 'string' AND length\(c->>'description'\) <= 200, false\)/,
    );
    expect(cfg).toMatch(/_vsu_text\(c->'category', 40\)/);
    expect(cfg).toMatch(/BETWEEN 1 AND 100/);
    expect(fn(sql, "packet_link_use")).toMatch(
      /'drug_pair_alert', 'drug_condition_alert', 'order_panel'\) THEN/,
    );
  });

  it("keeps every existing kind and the rest of both functions exactly as in the drug-rules migration", () => {
    const strip = (s: string) =>
      s
        .replace(/\n {4}WHEN 'order_panel' THEN[\s\S]*?ELSE false END;/, "")
        .replace(", 'order_panel')", ")");
    expect(strip(fn(sql, "value_set_use_config_valid"))).toBe(
      fn(base, "value_set_use_config_valid"),
    );
    expect(strip(fn(sql, "packet_link_use"))).toBe(fn(base, "packet_link_use"));
    // the owner check is untouched (an order_panel row is owned by its own set) and stays installed
    expect(sql).not.toMatch(/FUNCTION public\.value_set_use_owner_valid/);
    expect(sql).not.toMatch(/DROP CONSTRAINT IF EXISTS value_set_uses_owner_chk/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.packet_link_use/);
  });

  it("writes no data", () => {
    expect(sql).not.toMatch(
      /INSERT INTO public\.value_set_uses \(consumer, value_set_name, use_type, config, enabled, notes\)/,
    );
    expect(sql).not.toMatch(/\bUPDATE public\./);
    expect(sql).not.toMatch(/DELETE FROM/);
  });
});

/* ------------------------------------------------------------------ */
/*  The catalogue panels                                               */
/* ------------------------------------------------------------------ */

const PANEL_ORDERS = USE_CATALOGUE.filter((o) => o.use.use_type === "order_panel");

describe("catalogue lab panels", () => {
  it("are the six of the inventory, ranked after every other order, each with a valid use", () => {
    expect(PANEL_ORDERS.map((o) => [o.rank, o.name])).toEqual([
      [21, "SPEHR Basic Metabolic Panel"],
      [22, "SPEHR Complete Blood Count"],
      [23, "SPEHR Cardiac Markers"],
      [24, "SPEHR Lactate and Inflammatory Markers"],
      [25, "SPEHR Coagulation Panel"],
      [26, "SPEHR Arterial Blood Gas"],
    ]);
    // every earlier order (the step 3 care gaps and order sets, ranks 27+, come after the panels)
    const others = USE_CATALOGUE.filter((o) => o.use.use_type !== "order_panel" && o.rank < 27);
    expect(Math.min(...PANEL_ORDERS.map((o) => o.rank))).toBeGreaterThan(
      Math.max(...others.map((o) => o.rank)),
    );
    const labels = new Set<string>();
    for (const o of PANEL_ORDERS) {
      expect(o.wave).toBe(2);
      expect(o.vocabulary).toBe("LOINC");
      expect(o.use.consumer).toBe(PANELS);
      expect(PANELS).toBe(ORDER_PANEL_CONSUMER);
      expect(validateValueSetUse({ ...o.use, enabled: true }).ok, o.name).toBe(true);
      expect(o.use.config.max_members).toBe(25);
      labels.add(String(o.use.config.label));
      expect(o.search.terms.length).toBeLessThanOrEqual(Number(o.use.config.max_members));
    }
    expect(labels.size).toBe(6);
  });

  it("list one LOINC code per analyte, every live code included, all with a valid check digit", () => {
    for (const o of PANEL_ORDERS) {
      expect(o.search.shape).toBe("members");
      expect(new Set(o.search.terms).size).toBe(o.search.terms.length);
      for (const t of o.search.terms) {
        expect(isLoincCodeTerm(t), t).toBe(true);
        expect(loincCheckDigitOk(t), `${o.name} ${t}`).toBe(true);
      }
      expect(o.search.terms, o.name).toEqual(expect.arrayContaining(LAB_PANEL_LIVE_CODES[o.name]));
    }
    // the three codes lab-loinc-map used to get wrong are the live ones
    const all = PANEL_ORDERS.flatMap((o) => o.search.terms);
    expect(all).toEqual(expect.arrayContaining(["2524-7", "30934-4", "48065-7", "6301-6"]));
    expect(all).not.toEqual(expect.arrayContaining(["2519-9"]));
  });

  it("are placed as lab lookups, so the content author writes LOINC from the code terms", () => {
    for (const o of PANEL_ORDERS) {
      const dep = catalogueDependencyRow(o, "d1");
      expect(dep.lookup_mode).toBe("lab");
      const req = contentRequirementOf(dep);
      expect(req.vocabulary_hint).toBe("LOINC");
      expect(planSearch(req)).toMatchObject({
        vocabulary: "LOINC",
        searchVocabulary: "LOINC",
        kind: "observation",
        shape: "members",
        source: "registry",
        terms: o.search.terms,
      });
      expect(SEARCH_PLAN_REGISTRY[normText(o.name)]).toEqual(o.search);
    }
  });

  it("go behind every earlier order under the unchanged 10-order cap", () => {
    const earlier = new Set(
      USE_CATALOGUE.filter((o) => o.use.use_type !== "order_panel").map((o) => o.name),
    );
    expect(
      planCatalogueOrders({ deps: [], packets: [], publishedNames: new Set() }).actions.some(
        (a) => a.order.use.use_type === "order_panel",
      ),
    ).toBe(false);
    const next = planCatalogueOrders({ deps: [], packets: [], publishedNames: earlier });
    expect(next.actions.map((a) => a.order.name)).toEqual(PANEL_ORDERS.map((o) => o.name));
  });
});

/* ------------------------------------------------------------------ */
/*  Content authoring with LOINC code terms                            */
/* ------------------------------------------------------------------ */

function fakePort(over: Partial<ContentPort> & { live?: LiveCounts } = {}): ContentPort {
  return {
    search: async () => {
      throw new Error("a LOINC code term is not word-searched");
    },
    isA: async () => true,
    expand: async () => {
      throw new Error("LOINC has no hierarchy here");
    },
    crosswalk: async () => [],
    rxProperties: async () => "unknown",
    rxRelated: async () => [],
    verify: async (_v, code) => ({ outcome: "active", display: `LOINC ${code}` }),
    version: async () => "UMLS 2026AB",
    liveCounts: async (columns) =>
      Object.fromEntries(columns.map((c) => [c, over.live?.[c] ?? {}])) as LiveCounts,
    ...over,
  };
}

describe("authoring a lab panel", () => {
  const bmp = PANEL_ORDERS[0];
  const req = contentRequirementOf(catalogueDependencyRow(bmp, "d1"));

  it("each code term is looked up as that exact code: one member per analyte, counted in orders and results", async () => {
    const verified: string[] = [];
    const port = fakePort({
      verify: async (vocab, code) => {
        verified.push(`${vocab} ${code}`);
        return { outcome: "active", display: `LOINC ${code}` };
      },
      live: {
        "lab_orders.loinc_code": { "2160-0": 105, "2345-7": 80 },
        "lab_results.loinc_code": { "2160-0": 105 },
      },
    });
    const out = await authorRequirementContent(req, port, { nowIso: () => "2026-12-16T00:00:00Z" });
    expect(out.kind).toBe("content");
    if (out.kind !== "content") return;
    const c = out.content;
    expect(c.status).toBe("authored");
    expect(c.vocabulary).toBe("LOINC");
    expect(c.definition).toBe("extensional");
    expect(c.codes.map((x) => x.code)).toEqual(bmp.search.terms);
    expect(c.codes[0].display).toBe("LOINC 2951-2");
    expect(c.live.by_table).toEqual({
      "lab_orders.loinc_code": 185,
      "lab_results.loinc_code": 105,
    });
    // every code checked once (not again in the activity pass)
    expect(verified).toEqual(bmp.search.terms.map((t) => `LOINC ${t}`));
  });

  it("an inactive code is left out; no UMLS key holds the set; a lookup failure retries", async () => {
    const out = await authorRequirementContent(
      req,
      fakePort({
        verify: async (_v, code) =>
          code === "2075-0"
            ? { outcome: "invalid", reason: "not found" }
            : { outcome: "active", display: code },
        live: { "lab_orders.loinc_code": { "2160-0": 1 } },
      }),
      { nowIso: () => "2026-12-16T00:00:00Z" },
    );
    expect(out.kind === "content" && out.content.codes.map((c) => c.code)).not.toContain("2075-0");
    expect(out.kind === "content" && out.content.rationale.join(" ")).toMatch(/"2075-0"/);

    const held = await authorRequirementContent(
      req,
      fakePort({ verify: async () => ({ outcome: "unavailable", reason: "no UMLS key" }) }),
      { nowIso: () => "2026-12-16T00:00:00Z" },
    );
    expect(held.kind === "content" && held.content.status).toBe("held");

    const retry = await authorRequirementContent(
      req,
      fakePort({ verify: async () => ({ outcome: "inconclusive", error: "429" }) }),
      { nowIso: () => "2026-12-16T00:00:00Z" },
    );
    expect(retry.kind).toBe("retry");
  });

  it("LOINC live matches read lab orders and lab results; code terms are recognised", () => {
    expect(liveMatchColumns("LOINC", "observation")).toEqual([
      "lab_orders.loinc_code",
      "lab_results.loinc_code",
    ]);
    expect(isLoincCodeTerm("2524-7")).toBe(true);
    expect(isLoincCodeTerm(" 30934-4 ")).toBe(true);
    expect(isLoincCodeTerm("Sodium")).toBe(false);
    expect(isLoincCodeTerm("2524")).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/*  The picker: list and order                                         */
/* ------------------------------------------------------------------ */

const codes = (...c: string[]) => c.map((code) => ({ code, display: `Test ${code}` }));
const set = (id: string, name: string, extra: Partial<PanelSetRow> = {}): PanelSetRow => ({
  id,
  name,
  status: "published",
  system: "LOINC",
  codes: codes("2951-2", "2823-3"),
  ...extra,
});
const snap = (rows: unknown[]): UsesSnapshot => {
  const s: UsesSnapshot = { source: "table", keys: new Set(), valid: [], invalid: [] };
  for (const r of rows as Array<Record<string, unknown>>) {
    const key = `${r.consumer}|${r.value_set_name}|${r.use_type}`;
    s.keys.add(key);
    const v = validateValueSetUse(r);
    if (v.ok) s.valid.push(v.use as ValueSetUse);
    else s.invalid.push({ key, reason: v.reason });
  }
  return s;
};

describe("order panel list", () => {
  it("lists use panels first (label, category, order, cap), then published LOINC sets without a row", () => {
    const library = [
      set("s-old", "Legacy Renal Panel", { description: "old one" }),
      set("s-bmp", "SPEHR Basic Metabolic Panel"),
      set("s-cbc", "SPEHR Complete Blood Count", { system: "Mixed" }),
      set("s-snomed", "Some Conditions", { system: "SNOMED-CT" }),
      set("s-draft", "Draft Lab Set", { status: "draft" }),
      set("s-empty", "Empty Lab Set", { codes: [] }),
    ];
    const panels = buildOrderPanels({
      library,
      snap: snap([
        row({ ...BMP_CONFIG, order: 20 }),
        row(
          { ...BMP_CONFIG, label: "CBC", category: "Hematology", order: 5, max_members: 1 },
          { value_set_name: "SPEHR Complete Blood Count" },
        ),
      ]),
    });
    expect(panels.map((p) => [p.setId, p.source, p.label, p.category])).toEqual([
      ["s-cbc", "use", "CBC", "Hematology"],
      ["s-bmp", "use", "Basic Metabolic Panel", "Chemistry"],
      ["s-old", "library", "Legacy Renal Panel", null],
    ]);
    const cbc = panels[0];
    expect(cbc.members.map((m) => m.code)).toEqual(["2951-2"]);
    expect(cbc.truncated).toBe(true);
    expect(truncationNote(cbc)).toBe("Showing first 1 of 2 codes: only these are ordered.");
    expect(truncationNote(panels[1])).toBeNull();
    expect(panels[2]).toMatchObject({ description: "old one", maxMembers: 25 });
  });

  it("without the uses table every published LOINC set is listed as before", () => {
    const library = [set("a", "Panel A"), set("b", "Panel B", { system: "Mixed" })];
    for (const s of [null, { ...snap([]), source: "unavailable" as const }, snap([])]) {
      const panels = buildOrderPanels({ library, snap: s });
      expect(panels.map((p) => [p.setId, p.source, p.label])).toEqual([
        ["a", "library", "Panel A"],
        ["b", "library", "Panel B"],
      ]);
    }
  });

  it("a disabled or invalid row takes the set off the picker; a use for another consumer does not", () => {
    const library = [set("s-bmp", "SPEHR Basic Metabolic Panel"), set("s-x", "Panel X")];
    expect(
      buildOrderPanels({ library, snap: snap([row(BMP_CONFIG, { enabled: false })]) }).map(
        (p) => p.setId,
      ),
    ).toEqual(["s-x"]);
    expect(
      buildOrderPanels({ library, snap: snap([row({ ...BMP_CONFIG, label: "" })]) }).map(
        (p) => p.setId,
      ),
    ).toEqual(["s-x"]);
    expect(
      buildOrderPanels({
        library,
        snap: snap([row(BMP_CONFIG, { consumer: "Someone Else" })]),
      }).map((p) => [p.setId, p.source]),
    ).toEqual([
      ["s-bmp", "library"],
      ["s-x", "library"],
    ]);
  });

  it("finds the set by its binding to the consumer when the library name differs", () => {
    const imported = set("s-imp", "Basic Metabolic Panel (VSAC import)");
    const panels = buildOrderPanels({
      library: [imported],
      bound: new Map([["SPEHR Basic Metabolic Panel", imported]]),
      snap: snap([row(BMP_CONFIG)]),
    });
    expect(panels.map((p) => [p.setId, p.source, p.label])).toEqual([
      ["s-imp", "use", "Basic Metabolic Panel"],
    ]);
    // a binding row (vocabulary, no system) is still a LOINC set
    const viaBinding = buildOrderPanels({
      library: [],
      bound: new Map([
        ["SPEHR Basic Metabolic Panel", { ...imported, system: undefined, vocabulary: "LOINC" }],
      ]),
      snap: snap([row(BMP_CONFIG)]),
    });
    expect(viaBinding.map((p) => p.setId)).toEqual(["s-imp"]);
  });

  it("dedupes codes and caps a set without a row at the default 25", () => {
    const many = Array.from({ length: 30 }, (_, i) => `${1000 + i}-0`);
    const [p] = buildOrderPanels({
      library: [set("big", "Big Lab Set", { codes: [...codes(...many), ...codes(many[0])] })],
      snap: null,
    });
    expect(p.codes).toHaveLength(30);
    expect(p.members).toHaveLength(25);
    expect(truncationNote(p)).toMatch(/first 25 of 30/);
  });
});

describe("ordering a panel", () => {
  const [panel] = buildOrderPanels({
    library: [
      set("s-bmp", "SPEHR Basic Metabolic Panel", {
        codes: codes("2951-2", "2823-3", "2524-7", "9999-1"),
      }),
    ],
    snap: snap([row({ ...BMP_CONFIG, max_members: 3 })]),
  });
  const ctx = {
    mrn: "MRN1",
    patientName: "Pat",
    facility: null,
    diagnosis: "Sepsis",
    physicianName: "Dr A",
    nowIso: () => "2026-12-16T10:00:00Z",
  };

  it("active orders are open ones; finished ones are ordered again", () => {
    for (const s of ["Pending Collection", "Ordered", "Collected", "Processing", "In Progress", ""])
      expect(isActiveLabOrder(s), s).toBe(true);
    for (const s of ["Reported", "Resulted", "Completed", "Cancelled", "canceled"])
      expect(isActiveLabOrder(s), s).toBe(false);
  });

  it("skips members with an active order (also under an older code of the same test)", () => {
    const plan = planPanelOrder(panel, [
      { loinc_code: "2951-2", status: "Pending Collection" },
      { loinc_code: "2823-3", status: "Reported" },
      { loinc_code: "2519-9", status: "Collected" }, // old lactate code
    ]);
    expect(plan.toOrder.map((c) => c.code)).toEqual(["2823-3"]);
    expect(plan.skipped.map((c) => c.code)).toEqual(["2951-2", "2524-7"]);
  });

  it("inserts one pre-coded lab order per member to order, within the cap, for this patient only", async () => {
    const db = makeFakeDb({
      lab_orders: [
        { id: "o1", patient_mrn: "MRN1", loinc_code: "2951-2", status: "Pending Collection" },
        { id: "o2", patient_mrn: "OTHER", loinc_code: "2823-3", status: "Pending Collection" },
      ],
    });
    const r = await submitOrderPanel(db as never, panel, ctx);
    expect(r).toMatchObject({ ordered: 2, notOrdered: 1 });
    expect(r.skipped.map((c) => c.code)).toEqual(["2951-2"]);
    const inserted = db.writes.filter((w) => w.table === "lab_orders" && w.op === "insert");
    expect(inserted).toHaveLength(1);
    const rows = inserted[0].payload as Array<Record<string, unknown>>;
    expect(rows.map((x) => x.loinc_code)).toEqual(["2823-3", "2524-7"]);
    expect(rows[0]).toEqual({
      patient_mrn: "MRN1",
      patient_name: "Pat",
      facility_name: "Memorial Hospital",
      requested_by: "Dr A",
      test_type: "Test 2823-3",
      clinical_condition: "Sepsis",
      status: "Pending Collection",
      loinc_code: "2823-3",
      loinc_display: "Test 2823-3",
      coding_source: "value-set:SPEHR Basic Metabolic Panel",
      coded_at: "2026-12-16T10:00:00Z",
      source: "physician-order-panel",
    });
  });

  it("inserts nothing when every member is already on order, and refuses to order blind", async () => {
    const db = makeFakeDb({
      lab_orders: ["2951-2", "2823-3", "2524-7"].map((c, i) => ({
        id: `o${i}`,
        patient_mrn: "MRN1",
        loinc_code: c,
        status: "Ordered",
      })),
    });
    const r = await submitOrderPanel(db as never, panel, ctx);
    expect(r.ordered).toBe(0);
    expect(db.writes.filter((w) => w.op === "insert")).toHaveLength(0);

    const failing = {
      from: () => ({
        select: () => ({ eq: async () => ({ data: null, error: { message: "denied" } }) }),
        insert: () => {
          throw new Error("must not insert");
        },
      }),
    };
    await expect(submitOrderPanel(failing, panel, ctx)).rejects.toThrow(/denied/);
  });
});

/* ------------------------------------------------------------------ */
/*  lab-loinc-map and VSAC imports                                     */
/* ------------------------------------------------------------------ */

describe("lab-loinc-map aligned to the live codes", () => {
  it("maps lactate, BNP, D-dimer and INR to the codes the lab orders carry", () => {
    expect(lookupLabLoinc("Lactate")?.code).toBe("2524-7");
    expect(lookupLabLoinc("lactic acid")?.code).toBe("2524-7");
    expect(lookupLabLoinc("BNP")?.code).toBe("30934-4");
    expect(lookupLabLoinc("D-dimer")?.code).toBe("48065-7");
    expect(lookupLabLoinc("INR")?.code).toBe("6301-6");
    expect(lookupLabLoinc("Lactate Dehydrogenase")?.code).toBe("14804-9");
    // unchanged ones
    expect(lookupLabLoinc("Troponin I")?.code).toBe("10839-9");
    expect(lookupLabLoinc("Creatinine")?.code).toBe("2160-0");
    expect(lookupLabLoinc("")).toBeNull();
  });

  it("keeps the old codes as aliases, so whatever matched an old code still matches", () => {
    for (const [now, old] of [
      ["2524-7", "2519-9"],
      ["30934-4", "42637-9"],
      ["48065-7", "48066-5"],
      ["6301-6", "34714-6"],
    ]) {
      expect(sameLabLoinc(now, old)).toBe(true);
      expect(sameLabLoinc(old, now)).toBe(true);
      expect(labLoincAliases(old)).toEqual(expect.arrayContaining([now, old]));
    }
    expect(sameLabLoinc("2160-0", "2160-0")).toBe(true);
    expect(sameLabLoinc("2160-0", "2345-7")).toBe(false);
    expect(labLoincAliases("1234-5")).toEqual(["1234-5"]);
    // every code the map hands out is a well-formed LOINC code; the old lactate code 2519-9 is not (its check
    // digit would be 7), which is one more reason it is only an alias now
    for (const m of LAB_LOINC) expect(loincCheckDigitOk(m.code), m.code).toBe(true);
    expect(loincCheckDigitOk("2519-9")).toBe(false);
  });
});

describe("every lab name to LOINC mapping agrees", () => {
  const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");

  it("tells apart tests whose names contain another test's name", () => {
    expect(lookupLabLoinc("Hemoglobin A1c")?.code).toBe("4548-4");
    expect(lookupLabLoinc("Hemoglobin")?.code).toBe("718-7");
    expect(lookupLabLoinc("Urine WBC")?.code).toBe("5821-4");
    expect(lookupLabLoinc("Synovial Fluid WBC")?.code).toBe("26469-7");
    expect(lookupLabLoinc("WBC")?.code).toBe("6690-2");
    expect(lookupLabLoinc("Creatine Kinase MB")?.code).toBe("13969-1");
    expect(lookupLabLoinc("Creatine Kinase")?.code).toBe("2157-6");
    expect(lookupLabLoinc("PT/INR")?.code).toBe("6301-6");
  });

  it("the order templates, scenarios and result profiles use the map's codes", () => {
    const pairs: Array<[string, string]> = [];
    const collect = (src: string, re: RegExp, name: number, code: number) => {
      const found = [...src.matchAll(re)].map((m) => [m[name], m[code]] as [string, string]);
      expect(found.length).toBeGreaterThan(5);
      pairs.push(...found);
    };
    collect(read("src/lib/auto-doc-catalog.ts"), /loinc: "([^"]+)",\s*name: "([^"]+)"/g, 2, 1);
    collect(
      read("src/hooks/useAIAutomation.ts"),
      /^ {2}"?([^"\n]+?)"?: \{\n {4}specimen:[^}]*?loinc: "([^"]+)"/gm,
      1,
      2,
    );
    collect(
      read("src/data/clinical-scenarios.json"),
      /"loinc":\s*"([^"]+)",\s*"name":\s*"([^"]+)"/g,
      2,
      1,
    );
    for (const [name, code] of pairs) {
      expect(loincCheckDigitOk(code), `${name} ${code}`).toBe(true);
      const mapped = lookupLabLoinc(name);
      if (mapped) expect(`${name} ${code}`).toBe(`${name} ${mapped.code}`);
    }
  });

  it("the simulated lab resolver returns the same codes", () => {
    const sql = read("supabase/migrations/20261222140000_lab_loinc_fixes.sql");
    const codes = Object.fromEntries(
      [...sql.matchAll(/p_test_type = '([^']+)' THEN\s+RETURN QUERY SELECT '([^']+)'/g)].map(
        (m) => [m[1], m[2]],
      ),
    );
    expect(codes).toEqual({
      "CBC Pack": lookupLabLoinc("WBC")?.code,
      "Metabolic Panel CMP": lookupLabLoinc("Glucose")?.code,
      "Arterial Blood Gas": "2744-1",
      "Cardiac Troponin": lookupLabLoinc("Troponin I")?.code,
      "Serum Lactate": lookupLabLoinc("Lactate")?.code,
    });
  });
});

describe("a VSAC import of a LOINC panel", () => {
  it("is stored with system LOINC, which the picker lists", () => {
    const ins = buildVsacImportInsert(
      {
        oid: "2.16.840.1.113762.1.4.1",
        name: "BMP",
        title: "BMP",
        total: 2,
        type: "extensional",
        codes: [
          { code: "2951-2", display: "Sodium", vocabulary: "LOINC" },
          { code: "2823-3", display: "Potassium", vocabulary: "LOINC" },
        ],
      } as never,
      "SPEHR Basic Metabolic Panel",
    );
    expect(ins.system).toBe("LOINC");
    expect(ins.vocabulary).toBe("LOINC");
    const [p] = buildOrderPanels({
      library: [{ ...(ins as unknown as PanelSetRow), id: "x", status: "published" }],
      snap: null,
    });
    expect(p.members.map((m) => m.code)).toEqual(["2951-2", "2823-3"]);
  });
});
