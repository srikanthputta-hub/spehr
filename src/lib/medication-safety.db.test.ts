// @vitest-environment node
/** Runs the real medication safety migration in PGlite: no path may give a drug the chart says must not be given. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ALLERGEN_CLASSES } from "../../supabase/functions/_shared/allergen-class-definitions";
import { classTokensWithAliases } from "../../supabase/functions/_shared/safety-alerts-matching";
import { PATIENT_COMPLAINTS } from "./chief-complaints";
import { CLINICAL_SCENARIOS } from "./clinical-scenarios";
import { FACILITIES, STAFF_BY_FACILITY } from "./facility-context";
import { AUTO_DECIDER } from "./safety-alert-resolution";
import {
  ctShowsHaemorrhage,
  isAcuteStrokeComplaint,
  isAntithrombotic,
  STROKE_CT_RULE,
} from "./stroke-safety";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261222160000_medication_safety.sql"),
  "utf8",
);

const SCHEMA = `
  create role anon; create role authenticated;
  create type provenance_origin as enum ('human','automation','system','unknown');
  create table system_settings(id int primary key, automation_enabled boolean);
  create table patients(id uuid primary key default gen_random_uuid(), mrn text unique, name text, facility_name text,
    chief_complaint text, status text, admission_time timestamptz, allergies text, snomed_codes text[],
    unread_labs_alert boolean);
  create table allergies(id uuid primary key default gen_random_uuid(), mrn text, substance text not null,
    substance_rxcui text, substance_snomed text, status text);
  create table conditions(mrn text, snomed_code text, category text, clinical_status text);
  create table custom_value_sets(id uuid primary key default gen_random_uuid(), name text, status text, codes jsonb);
  create table value_set_dependencies(consumer text, value_set_id uuid, lookup_mode text, purpose text);
  create table staff_roster(name text, facility text, role text, active boolean);
  create table formulary_catalog(rxnorm_code text, drug_name text, strength text, dose_form text, full_display text,
    drug_class text, typical_route text, typical_frequency text);
  create table radiology_orders(patient_mrn text, exam_type text, modality text, body_part text, status text,
    impression text, report_text text, ordered_at timestamptz default now(), resulted_at timestamptz);
  create table lab_orders(id uuid, patient_mrn text, test_type text, status text, collected_at timestamptz,
    resulted_at timestamptz, result_value text, loinc_code text, loinc_display text, coding_source text,
    coded_at timestamptz, results_data jsonb, created_at timestamptz default now());
  create type lab_sim as (loinc_code text, loinc_display text, analyte text, value_num numeric, unit text, flag text,
    reference_range text);
  create function resolve_simulated_lab_result(t text) returns lab_sim language sql as $$ select null::lab_sim $$;
  create table medication_orders(id uuid primary key default gen_random_uuid(), mrn text, patient_mrn text,
    patient_name text, facility_name text, drug text, drug_name text, medication text, medication_name text, name text,
    dose text, route text, frequency text, status text, rxnorm_code text, rxnorm_display text, rxnorm_tty text,
    ingredient_rxcui text, coding_source text, coded_at timestamptz, term_status text, ordering_physician text,
    ordered_by text, created_by_type provenance_origin not null default 'human', approved_at timestamptz,
    dispensed_at timestamptz, administered_at timestamptz, administered_by text, verified_by text,
    created_at timestamptz not null default now(), updated_at timestamptz default now());
  create unique index medication_orders_inflight_unique on medication_orders
    (patient_mrn, coalesce(medication_name, drug_name)) where patient_mrn is not null and status is distinct from 'Administered';
  create table clinical_safety_alerts(id uuid primary key default gen_random_uuid(), mrn text not null,
    patient_name text, facility_name text, kind text not null check (kind in ('Drug-Allergy','Drug-Drug','Clinical-Acuity')),
    drug text not null, drug_b text, allergy_name text, family text not null, severity text,
    status text not null default 'Pending Review' check (status in ('Pending Review','Overridden','Rejected')),
    decided_by text, decided_at timestamptz, rationale text, created_at timestamptz not null default now(),
    created_by_type provenance_origin not null default 'unknown', updated_at timestamptz not null default now(),
    risk_score int, medication_order_id uuid, rule_id text, auto_resolve_at timestamptz);
  create unique index clinical_safety_alerts_med_order_rule_uniq on clinical_safety_alerts(medication_order_id, rule_id)
    where medication_order_id is not null and rule_id is not null;
  create table auto_doc_logs(mrn text, stage text, level text, message text, meta jsonb,
    created_by_type provenance_origin);
  create table cds_overrides(mrn text, alert_type text, severity text, drug_name text, condition_name text,
    reason text, physician_name text, fired_at timestamptz, decision text, patient_name text, facility_name text,
    risk_score int);
`;

type Row = Record<string, unknown>;
let db: PGlite;
const q = async (sql: string, params?: unknown[]) => (await db.query<Row>(sql, params)).rows;
const one = async (sql: string, params?: unknown[]) => (await q(sql, params))[0];

const admit = (mrn: string, complaint = "Cough", headerAllergies = "NKDA") =>
  q(
    `insert into patients(mrn,name,facility_name,chief_complaint,status,admission_time,allergies)
     values ($1,'Pat','Srik Health Clinic',$2,'Admitted',now() - interval '1 hour',$3)`,
    [mrn, complaint, headerAllergies],
  );
const allergy = (mrn: string, substance: string, snomed: string | null = null, status = "active") =>
  q("insert into allergies(mrn,substance,substance_snomed,status) values ($1,$2,$3,$4)", [
    mrn,
    substance,
    snomed,
    status,
  ]);
const order = async (mrn: string, name: string, code: string | null, status = "ORDERED") =>
  (
    await one(
      `insert into medication_orders(mrn,patient_mrn,drug_name,medication_name,rxnorm_code,status,facility_name,
         ordering_physician) values ($1,$1,$2,$2,$3,$4,'Srik Health Clinic','Dr. Real') returning id`,
      [mrn, name, code, status],
    )
  ).id as string;
const get = (id: string) => one("select * from medication_orders where id = $1", [id]);
const setStatus = async (id: string, status: string) => {
  await q("update medication_orders set status = $2 where id = $1", [id, status]);
  return (await get(id)).status;
};
const alerts = (mrn: string) =>
  q("select * from clinical_safety_alerts where mrn = $1 order by created_at", [mrn]);
const ct = (mrn: string, impression: string) =>
  q(
    `insert into radiology_orders(patient_mrn,exam_type,modality,body_part,status,impression,resulted_at)
     values ($1,'CT Head','CT','Head','Reported',$2,now())`,
    [mrn, impression],
  );
/** One minute-by-minute run of the live cron job, with the clock moved on. */
const sweep = async (times = 1) => {
  for (let i = 0; i < times; i++) {
    await db.exec(`update medication_orders set created_at = created_at - interval '2 minutes';
      update clinical_safety_alerts set created_at = created_at - interval '2 minutes',
        auto_resolve_at = auto_resolve_at - interval '2 minutes';
      select sweep_stalled_clinical_orders();`);
  }
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run more than once
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`truncate patients, allergies, conditions, custom_value_sets, value_set_dependencies, staff_roster,
    radiology_orders, medication_orders, clinical_safety_alerts, auto_doc_logs, cds_overrides, system_settings;
    insert into system_settings values (1, true);
    insert into custom_value_sets(name,status,codes) values
      ('Penicillin Class Drugs','published','[{"code":"723","display":"amoxicillin"},{"code":"133008","display":"amoxicillin trihydrate"}]'),
      ('SPEHR Penicillin and Beta Lactam Allergens','published','[{"code":"764146007","display":"Substance with penicillin structure (substance)"},{"code":"387170002","display":"Ampicillin (substance)"}]'),
      ('Sulfonamide Antibacterial Drugs','draft','[{"code":"10180","display":"sulfamethoxazole"}]'),
      ('NSAIDs','published','[{"code":"1191","display":"aspirin"},{"code":"5640","display":"ibuprofen"}]'),
      ('Anticoagulants','published','[{"code":"1364430","display":"apixaban"}]'),
      ('SPEHR Ischemic Stroke','published','[{"code":"422504002","display":"Ischemic stroke"}]');
    insert into value_set_dependencies select 'Safety Alerts Engine · Drug-Allergy', id,
      case when name like 'Pen%' then 'drug' else 'allergen' end, 'penicillin'
      from custom_value_sets where name ilike '%penicillin%';`);
});

describe("parity with the browser's TypeScript", () => {
  it("names the same class words for every value set name", async () => {
    const names = [
      ...ALLERGEN_CLASSES.flatMap((c) => [
        c.title,
        `${c.title} RXNORM`,
        `SPEHR ${c.title} (RxNorm)`,
      ]),
      "Penicillin Class Drugs",
      "Penicillin Allergy RXNORM(optum)",
      "NSAIDs",
      "Iodine/Contrast Allergens",
      "Drugs of the Class",
      "",
    ];
    for (const n of names) {
      const sql = (await one("select allergy_class_terms($1) t", [n])).t as string[];
      expect([...new Set(sql)].sort(), n).toEqual([...classTokensWithAliases(n)].sort());
    }
  });

  it("reads complaints, drugs and CT impressions the same way", async () => {
    const complaints = [
      ...PATIENT_COMPLAINTS.map((c) => c.text),
      ...CLINICAL_SCENARIOS.flatMap((s) => s.complaints),
      "Heat stroke",
      "History of stroke, now cough",
      "Left-sided weakness",
      "Stroke",
      "CVA",
    ].flatMap((c) => [c, `Post-discharge follow-up for ${c}`]);
    for (const c of complaints)
      expect((await one("select is_acute_stroke_complaint($1) r", [c])).r, c).toBe(
        isAcuteStrokeComplaint(c),
      );
    expect(isAcuteStrokeComplaint("Acute onset slurred speech and facial droop")).toBe(true);
    expect(isAcuteStrokeComplaint("Sudden onset right-sided weakness")).toBe(true);
    expect(isAcuteStrokeComplaint("Heat stroke")).toBe(false);
    expect(isAcuteStrokeComplaint("History of stroke, now cough")).toBe(false);
    for (const [code, name] of [
      ["1191", "x"],
      ["236991", "Clopidogrel"],
      ["83367", "Atorvastatin"],
      ["6185", "Labetalol"],
    ])
      expect((await one("select is_antithrombotic(array[$1], $2) r", [code, name])).r).toBe(
        isAntithrombotic(code, name),
      );
    expect(ctShowsHaemorrhage("Acute left basal ganglia hemorrhage with mass effect.")).toBe(true);
    expect(ctShowsHaemorrhage("Acute MCA infarct. No hemorrhage.")).toBe(false);
  });

  it("knows the same pharmacist for every facility", async () => {
    for (const f of FACILITIES)
      expect((await one("select facility_pharmacist($1) n", [f])).n).toBe(
        STAFF_BY_FACILITY[f].PharmD.name,
      );
  });
});

describe("a drug the patient is allergic to is never given", () => {
  it.each(["ORDERED", "PENDING_VERIFICATION", "PENDING_PHARMACY", "Dispensed", "Administered"])(
    "an order inserted as %s is held with one alert, then rejected by the sweep",
    async (status) => {
      await admit("P");
      await allergy("P", "Penicillin", "764146007");
      const id = await order("P", "amoxicillin trihydrate", "133008", status);
      expect((await get(id)).status).toBe("HELD_SAFETY_REVIEW");
      const [a, ...rest] = await alerts("P");
      expect(rest).toEqual([]);
      expect(a).toMatchObject({
        rule_id: "rule1-drug-allergy",
        kind: "Drug-Allergy",
        status: "Pending Review",
        severity: "high",
        allergy_name: "Penicillin",
        medication_order_id: id,
        facility_name: "Srik Health Clinic",
      });
      expect(a.family).toContain("[rule1-drug-allergy:133008]"); // the engine's own duplicate marker
      await sweep(4);
      expect((await get(id)).status).toBe("REJECTED_SAFETY_ALERT");
      expect(await alerts("P")).toHaveLength(1);
      expect(await q("select * from auto_doc_logs")).toHaveLength(1);
    },
  );

  it("blocks every client shortcut to Administered", async () => {
    await admit("P");
    await allergy("P", "Penicillin", "764146007");
    const id = await order("P", "amoxicillin", "723");
    for (const s of ["Pending Verification", "Approved", "Dispensed", "Administered"])
      expect(await setStatus(id, s)).toBe("HELD_SAFETY_REVIEW");
    await sweep(2);
    expect(await setStatus(id, "Administered")).toBe("REJECTED_SAFETY_ALERT");
  });

  it("finds an allergy only on the patient header, an uncoded drug, and one added after the order", async () => {
    await admit("H", "Cough", "Penicillin (Rash, hives)");
    expect((await get(await order("H", "Amoxicillin 500 mg", null))).status).toBe(
      "HELD_SAFETY_REVIEW",
    );
    await admit("L");
    const id = await order("L", "amoxicillin", "723");
    expect((await get(id)).status).toBe("ORDERED");
    await allergy("L", "Penicillin");
    expect(await setStatus(id, "Administered")).toBe("HELD_SAFETY_REVIEW");
  });

  it("matches by allergen pair and by class alias, and leaves everything else alone", async () => {
    await admit("A");
    await allergy("A", "Ampicillin", "387170002");
    expect((await get(await order("A", "amoxicillin", "723"))).status).toBe("HELD_SAFETY_REVIEW");
    await admit("N");
    await allergy("N", "Aspirin");
    expect((await get(await order("N", "ibuprofen", "5640"))).status).toBe("HELD_SAFETY_REVIEW");
    await admit("OK", "Cough", "Penicillin (Rash)");
    await allergy("OK", "Penicillin", "764146007", "inactive");
    const ok = await order("OK", "amoxicillin", "723");
    const other = await order("OK", "Metoprolol", "6918");
    await sweep(3);
    expect((await get(ok)).status).toBe("Administered");
    expect((await get(other)).status).toBe("Administered");
    expect(await alerts("OK")).toEqual([]);
  });

  it("goes ahead only when a person overrode this order's alert with a reason", async () => {
    await admit("P");
    await allergy("P", "Penicillin", "764146007");
    const id = await order("P", "amoxicillin", "723");
    const decide = (by: string, why: string) =>
      q(
        "update clinical_safety_alerts set status='Overridden', decided_by=$1, rationale=$2 where medication_order_id=$3",
        [by, why, id],
      );
    await decide(AUTO_DECIDER, "score");
    expect(await setStatus(id, "PENDING_PHARMACY")).toBe("REJECTED_SAFETY_ALERT");
    await decide("Dr. Real", " ");
    expect(await setStatus(id, "PENDING_PHARMACY")).toBe("REJECTED_SAFETY_ALERT");
    await decide("Dr. Autumn Real", "Tolerated twice, desensitised");
    expect(await setStatus(id, "PENDING_PHARMACY")).toBe("PENDING_PHARMACY");
    await sweep(3);
    expect((await get(id)).status).toBe("Administered");
    // and only for that order
    expect((await get(await order("P", "amoxicillin", "723"))).status).toBe("HELD_SAFETY_REVIEW");
  });

  it("accepts an override recorded together with a new order (order entry)", async () => {
    await admit("P");
    await allergy("P", "Penicillin", "764146007");
    const id = "11111111-1111-4111-8111-111111111111";
    await q(
      `insert into clinical_safety_alerts(mrn,kind,drug,family,status,decided_by,rationale,medication_order_id,rule_id)
       values ('P','Drug-Allergy','amoxicillin','x [rule1-drug-allergy:723]','Overridden','Dr. Real','why',$1,'rule1-drug-allergy')`,
      [id],
    );
    await q(
      `insert into medication_orders(id,patient_mrn,mrn,medication_name,rxnorm_code,status)
       values ($1,'P','P','amoxicillin','723','Ordered')`,
      [id],
    );
    expect((await get(id)).status).toBe("Ordered");
    expect(await alerts("P")).toHaveLength(1);
  });

  it("adopts an alert the browser raised without naming the order", async () => {
    await admit("P");
    await allergy("P", "Penicillin", "764146007");
    await q(`insert into clinical_safety_alerts(mrn,kind,drug,family,rule_id)
      values ('P','Drug-Allergy','amoxicillin','x [rule1-drug-allergy:723] (amoxicillin)','rule1-drug-allergy')`);
    const id = await order("P", "amoxicillin", "723");
    expect((await alerts("P")).map((a) => a.medication_order_id)).toEqual([id]);
  });

  it("signs automatic decisions as the simulation and never overrides an allergy alert", async () => {
    await admit("P");
    await allergy("P", "Penicillin", "764146007");
    await order("P", "amoxicillin", "723");
    await db.exec("update clinical_safety_alerts set risk_score = 10");
    await sweep();
    const [a] = await alerts("P");
    expect(a).toMatchObject({ status: "Rejected", decided_by: AUTO_DECIDER });
    expect(a.rationale).not.toContain("Dr. Real");
    expect(await one("select physician_name, decision from cds_overrides")).toEqual({
      physician_name: AUTO_DECIDER,
      decision: "Rejected",
    });
    const sub = await one("select * from medication_orders where drug_name = 'Azithromycin'");
    expect(sub.ordering_physician).toBe(AUTO_DECIDER);
  });
});

describe("acute stroke", () => {
  const CC = "Acute onset slurred speech and facial droop";

  it("holds an antithrombotic until a head CT without haemorrhage, then gives it", async () => {
    await admit("S", CC);
    const id = await order("S", "Aspirin", "1191");
    const statin = await order("S", "Atorvastatin", "83367");
    await sweep(5);
    expect((await get(id)).status).toBe("HELD_SAFETY_REVIEW");
    expect((await get(statin)).status).toBe("Administered");
    expect(await alerts("S")).toHaveLength(1);
    await ct("S", "Acute left MCA infarct. No hemorrhage.");
    await sweep(3);
    expect((await get(id)).status).toBe("Administered");
    expect((await alerts("S"))[0]).toMatchObject({
      rule_id: STROKE_CT_RULE,
      decided_by: AUTO_DECIDER,
    });
  });

  it("rejects it when the CT shows a haemorrhage", async () => {
    await admit("S", CC);
    const id = await order("S", "Apixaban", "1364430");
    await ct("S", "Acute left basal ganglia hemorrhage with mass effect.");
    await sweep(2);
    expect((await get(id)).status).toBe("REJECTED_SAFETY_ALERT");
    expect((await alerts("S"))[0].status).toBe("Rejected");
  });

  it("knows a stroke by its coded diagnosis; a follow-up visit or another complaint is not held", async () => {
    await admit("C", "Found on the floor");
    await db.exec("insert into conditions values ('C','422504002','encounter-diagnosis','active')");
    expect((await get(await order("C", "Heparin", "5224"))).status).toBe("HELD_SAFETY_REVIEW");
    await admit("F", `Post-discharge follow-up for ${CC}`);
    await db.exec("update patients set snomed_codes = '{422504002}' where mrn = 'F'");
    expect((await get(await order("F", "Clopidogrel", "236991"))).status).toBe("ORDERED");
    await admit("X", "Chest pain");
    expect((await get(await order("X", "Aspirin", "1191"))).status).toBe("ORDERED");
  });
});

describe("home medications and verification", () => {
  it("records a home medication without ever giving it; only a clinician can continue it", async () => {
    await admit("M");
    await q(`select _ghost_insert_med_from_class('M','Pat','Srik Health Clinic','Dr. Real',
      array['Anticoagulant'],'Apixaban','5 mg','PO','BID','1364430')`);
    const home = await one("select * from medication_orders");
    expect(home.status).toBe("Home Medication");
    await sweep(5);
    for (const s of ["Administered", "PENDING_PHARMACY", "HELD_SAFETY_REVIEW"])
      expect(await setStatus(home.id as string, s)).toBe("Home Medication");
    // the same drug can still be ordered for the stay
    const id = await order("M", "Apixaban", "1364430");
    await sweep(3);
    expect((await get(id)).status).toBe("Administered");
    expect((await get(home.id as string)).administered_at).toBeNull();
    await q("update medication_orders set status = 'Administered' where id = $1", [home.id]);
    expect(await setStatus(home.id as string, "Ordered")).toBe("Ordered");
  });

  it("records a pharmacist and a time before a dose is given, and keeps a real one", async () => {
    await admit("V");
    const auto = await order("V", "Metoprolol", "6918");
    await sweep(3);
    expect(await get(auto)).toMatchObject({
      status: "Administered",
      verified_by: "Xavier Dupont, PharmD (simulated)",
      approved_at: expect.any(Date),
    });
    const real = await order("V", "Furosemide", "4603");
    await q(
      "update medication_orders set status='Approved', verified_by='Real, PharmD' where id=$1",
      [real],
    );
    await setStatus(real, "Administered");
    expect((await get(real)).verified_by).toBe("Real, PharmD");
    // a dose on record stays on record
    expect(await setStatus(real, "HELD_SAFETY_REVIEW")).toBe("Administered");
  });

  it("does not move an order past any pending or rejected alert", async () => {
    await admit("D");
    const id = await order("D", "Ibuprofen", "5640");
    await q(
      `insert into clinical_safety_alerts(mrn,kind,drug,family,medication_order_id,rule_id,risk_score)
       values ('D','Drug-Drug','Ibuprofen','bleeding',$1,'rule2-anticoag-bleed',70)`,
      [id],
    );
    expect(await setStatus(id, "Administered")).toBe("HELD_SAFETY_REVIEW");
    await db.exec("update clinical_safety_alerts set auto_resolve_at = now()");
    await sweep();
    expect(await setStatus(id, "Dispensed")).toBe("REJECTED_SAFETY_ALERT");
  });
});
