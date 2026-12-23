// @vitest-environment node
/**
 * Runs the medication safety, worklist and order-details migrations and then the hardening one (twice) in PGlite, and
 * tries to get past them as the browser's role. The IDs are those of docs/review/order-safety-review.md.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PATIENT_COMPLAINTS } from "./chief-complaints";
import { drugDefaultNames } from "./drug-defaults";
import { isReason } from "./order-basket";
import { ctShowsHaemorrhage, isAntithrombotic } from "./stroke-safety";
import { parseFrequency } from "./worklists";

const file = (f: string) =>
  readFileSync(resolve(__dirname, "../../supabase/migrations", f), "utf8");
const HARDENING = file("20261223150000_order_safety_hardening.sql");

const SCHEMA = `
  create role anon; create role authenticated; create role service_role; create role powerbi_reader;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create type provenance_origin as enum ('human','automation','system','unknown');
  create publication supabase_realtime;
  create table data_retention_policies(table_name text primary key, mode text, ts_column text, mrn_column text,
    purge_order int, guard_active_patient boolean, enabled boolean, extra_predicate text);
  create table system_settings(id int primary key, automation_enabled boolean);
  create table patients(id uuid primary key default gen_random_uuid(), mrn text unique, name text, first_name text,
    last_name text, room text, assigned_department text, facility_name text, chief_complaint text, status text,
    admission_time timestamptz, allergies text, environmental_allergies text, snomed_codes text[], unread_labs_alert boolean);
  create table allergies(id uuid primary key default gen_random_uuid(), mrn text, substance text not null,
    substance_rxcui text, substance_snomed text, status text);
  create table conditions(mrn text, snomed_code text, category text, clinical_status text);
  create table custom_value_sets(id uuid primary key default gen_random_uuid(), name text, status text, codes jsonb);
  create table value_set_dependencies(consumer text, value_set_id uuid, lookup_mode text, purpose text);
  create table staff_roster(name text, facility text, role text, active boolean);
  create table formulary_catalog(rxnorm_code text, drug_name text, strength text, dose_form text, full_display text,
    drug_class text, typical_route text, typical_frequency text);
  create table radiology_orders(id uuid primary key default gen_random_uuid(), patient_mrn text, facility_name text,
    exam_type text, modality text, body_part text, status text, impression text, report_text text, pending_critical boolean,
    ordered_at timestamptz default now(), resulted_at timestamptz, updated_at timestamptz default now());
  create table lab_orders(id uuid primary key default gen_random_uuid(), patient_mrn text, test_type text, status text,
    collected_at timestamptz, resulted_at timestamptz, result_value text, loinc_code text, loinc_display text,
    coding_source text, coded_at timestamptz, results_data jsonb, created_at timestamptz default now(),
    updated_at timestamptz default now());
  create table lab_results(id uuid primary key default gen_random_uuid(), mrn text, test_name text, panel_name text,
    result_value text, unit text, reference_range text, flag text, created_at timestamptz default now());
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
  create table mar_logs(id uuid primary key default gen_random_uuid(), mrn text, patient_mrn text,
    medication_name text, given_by text, given_at timestamptz, administered_by text, administered_at timestamptz,
    created_at timestamptz default now());
  create table clinical_safety_alerts(id uuid primary key default gen_random_uuid(), mrn text not null,
    patient_name text, facility_name text, kind text not null check (kind in ('Drug-Allergy','Drug-Drug','Clinical-Acuity')),
    drug text not null, drug_b text, allergy_name text, family text not null, severity text,
    status text not null default 'Pending Review' check (status in ('Pending Review','Overridden','Rejected')),
    decided_by text, decided_at timestamptz, rationale text, created_at timestamptz not null default now(),
    created_by_type provenance_origin not null default 'unknown', updated_at timestamptz not null default now(),
    risk_score int, medication_order_id uuid, rule_id text, auto_resolve_at timestamptz);
  create unique index clinical_safety_alerts_med_order_rule_uniq on clinical_safety_alerts(medication_order_id, rule_id)
    where medication_order_id is not null and rule_id is not null;
  create table auto_doc_logs(id uuid default gen_random_uuid(), mrn text, stage text, level text, message text, meta jsonb,
    created_by_type provenance_origin);
  alter table auto_doc_logs enable row level security;
  create policy "auto_doc_logs read" on auto_doc_logs for select using (true);
  create table audit_events(id uuid primary key default gen_random_uuid(), data_context text not null,
    operation text not null check (operation in ('created','status_changed','decision_recorded')), actor text not null,
    notes text, detail jsonb not null default '{}', at timestamptz not null default now());
  revoke all on audit_events from anon, authenticated;
  create table cds_overrides(mrn text, alert_type text, severity text, drug_name text, condition_name text,
    reason text, physician_name text, fired_at timestamptz, decision text, patient_name text, facility_name text,
    risk_score int);
`;

type Row = Record<string, unknown>;
let db: PGlite;
const q = async (sql: string, params?: unknown[]) => (await db.query<Row>(sql, params)).rows;
const one = async (sql: string, params?: unknown[]) => (await q(sql, params))[0];
const asOwner = async (sql: string) => {
  await db.exec(`reset role; ${sql}; set role anon;`);
};

const admit = (mrn: string, allergies = "NKDA", complaint = "Cough", other: string | null = null) =>
  q(
    `insert into patients(mrn,name,facility_name,chief_complaint,status,admission_time,allergies,environmental_allergies)
     values ($1,'Pat','Srik Health Clinic',$2,'Admitted',now() - interval '1 hour',$3,$4)`,
    [mrn, complaint, allergies, other],
  );
const order = async (mrn: string, name: string | null, over: Row = {}) => {
  const row: Row = {
    patient_mrn: mrn,
    mrn,
    medication_name: name,
    drug_name: name,
    status: "Ordered",
    ...over,
  };
  const cols = Object.keys(row);
  return (
    await one(
      `insert into medication_orders(${cols}) values (${cols.map((_, i) => `$${i + 1}`)}) returning *`,
      Object.values(row),
    )
  ).id as string;
};
const get = (id: string) => one("select * from medication_orders where id = $1", [id]);
const status = async (id: string) => (await get(id)).status;
const setStatus = async (id: string, s: string) => {
  await q("update medication_orders set status = $2 where id = $1", [id, s]);
  return status(id);
};
const STROKE = "Acute onset slurred speech and facial droop";
const ct = (mrn: string, impression: string | null, over: Row = {}) => {
  const row: Row = {
    patient_mrn: mrn,
    exam_type: "CT Head",
    modality: "CT",
    status: "Reported",
    impression,
    resulted_at: new Date().toISOString(),
    ...over,
  };
  const cols = Object.keys(row);
  return q(
    `insert into radiology_orders(${cols}) values (${cols.map((_, i) => `$${i + 1}`)})`,
    Object.values(row),
  );
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  for (const f of [
    "20261222160000_medication_safety.sql",
    "20261223100000_clinical_worklists.sql",
    "20261223110000_order_favorites.sql",
  ])
    await db.exec(file(f));
  await db.exec(HARDENING);
  await db.exec(HARDENING); // safe to run more than once
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`reset role; truncate patients, allergies, conditions, custom_value_sets, value_set_dependencies,
    radiology_orders, lab_orders, lab_results, medication_orders, mar_logs, clinical_safety_alerts, auto_doc_logs,
    audit_events, cds_overrides, critical_result_acks, system_settings, formulary_catalog;
    insert into system_settings values (1, true);
    insert into formulary_catalog(rxnorm_code, drug_name) values ('2180','Cefazolin');
    -- as live on 2026-12-23: no published set for sulfonamides, opioids or cefazolin
    insert into custom_value_sets(name,status,codes) values
      ('Penicillin Class Drugs','published','[{"code":"723","display":"amoxicillin"},{"code":"74169","display":"piperacillin / tazobactam"}]'),
      ('NSAIDs','published','[{"code":"1191","display":"aspirin"},{"code":"5640","display":"ibuprofen"}]'),
      ('Anticoagulants','published','[{"code":"1364430","display":"apixaban"}]'),
      ('SPEHR Ischemic Stroke','published','[{"code":"422504002","display":"Ischemic stroke"}]');
    set role anon;`);
});

describe("B1: an allergy is honoured whatever is in the value-set library", () => {
  it.each([
    ["Cefazolin", "Cefazolin"],
    ["Cefazolin", "Ancef"],
    ["Morphine", "Morphine"],
    ["Morphine", "MS Contin"],
    ["Codeine", "Hydromorphone"],
    ["Codeine", "Tylenol #3"],
    ["Codeine", "Acetaminophen / Oxycodone"],
    ["Morphine", "Percocet"],
    ["Sulfa", "Sulfamethoxazole-Trimethoprim"],
    ["Sulfa", "Bactrim DS"],
    ["Sulfa", "Celecoxib"],
    ["Penicillin", "Augmentin"],
    ["Penicillin", "Zosyn"],
    ["Penicillin", "Unasyn"],
    ["Penicillin", "Pen VK"],
    ["Penicillin", "Clavulanate / Ticarcillin"],
    ["PCN", "Amoxicillin"],
    ["Ceftriaxone", "Cefepime"],
    ["Cephalosporins", "Keflex"],
    ["Aspirin", "Toradol"],
    ["ASA", "Advil"],
    ["Vancomycin", "Vancomycin hydrochloride"],
    ["Tylenol", "Acetaminophen"],
    ["Lisinopril (Angioedema)", "Enalapril"],
    ["Heparin", "Enoxaparin sodium"],
    ["Contrast Dye", "Omnipaque 350"],
  ])("%s allergy holds %s", async (allergy, drug) => {
    await admit("P", allergy);
    expect(await status(await order("P", drug, { status: "Administered" }))).toBe(
      "HELD_SAFETY_REVIEW",
    );
    expect(await q("select * from clinical_safety_alerts")).toMatchObject([
      { rule_id: "rule1-drug-allergy", status: "Pending Review" },
    ]);
  });

  it.each([
    ["Penicillin", "Ceftriaxone"],
    ["Penicillin", "Azithromycin"],
    ["Cefazolin", "Ceftriaxone"],
    ["Cefazolin", "Amoxicillin"],
    ["Sulfa", "Furosemide"],
    ["Sulfa", "Magnesium Sulfate"],
    ["Sulfa", "Morphine sulfate"],
    ["Morphine sulfate", "Magnesium Sulfate"],
    ["Morphine", "Naloxone"],
    ["Codeine", "Acetaminophen"],
    ["Potassium iodide", "Potassium Chloride"],
    ["NKDA", "Amoxicillin"],
    ["No known drug allergies", "Aspirin"],
    ["Latex; Shellfish", "Heparin"],
  ])("%s allergy does not hold %s", async (allergy, drug) => {
    await admit("P", allergy);
    expect(await status(await order("P", drug))).toBe("Ordered");
  });

  it("reads every name on the order, the code's own name, and the other-allergies field", async () => {
    await admit("P", "Penicillin; Cefazolin", "Cough", "Peanuts, Iodine");
    const held = async (name: string | null, over: Row = {}) =>
      expect(await status(await order("P", name, over)), JSON.stringify([name, over])).toBe(
        "HELD_SAFETY_REVIEW",
      );
    await held("Antibiotic", { drug_name: "amoxicillin" });
    await held("IV antibiotic", { rxnorm_code: "2180" });
    await held(null, { drug_name: null, name: "Zosyn" });
    await held("Omnipaque 350");
  });

  it("does not take the rejected drug in an automatic substitute's name for the drug", async () => {
    await admit("P", "Penicillin");
    const id = await order("P", "Vancomycin (auto-substitute for rejected amoxicillin)");
    expect(await status(id)).toBe("Ordered");
  });
});

describe("B2: an override needs a named person and a reason, at the database", () => {
  const forge = (over: Row = {}) => {
    const row: Row = {
      mrn: "P",
      kind: "Drug-Allergy",
      drug: "Amoxicillin",
      family: "x",
      rule_id: "rule1-drug-allergy",
      medication_order_id: "11111111-1111-4111-8111-111111111111",
      status: "Overridden",
      decided_by: "Dr. Real",
      rationale: "Tolerated before",
      ...over,
    };
    const cols = Object.keys(row);
    return q(
      `insert into clinical_safety_alerts(${cols}) values (${cols.map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  };

  it("refuses one without a name, without words, or signed by a machine or a role", async () => {
    await admit("P", "Penicillin");
    for (const bad of [
      { decided_by: null },
      { decided_by: " " },
      { decided_by: "Human Clinician" },
      { decided_by: "Auto (simulation)" },
      { decided_by: "AI Safety Engine (Auto-SLA)" },
      { rationale: null },
      { rationale: "." },
      { rationale: "ok" },
      { rationale: "12345678" },
    ])
      await expect(forge(bad), JSON.stringify(bad)).rejects.toThrow(/clinician/);
    expect(await q("select 1 from clinical_safety_alerts")).toEqual([]);
  });

  it("accepts and audits a real one, with the database's own time, for that drug only", async () => {
    await admit("P", "Penicillin");
    await forge({ decided_at: "2000-01-01" });
    const [a] = await q("select * from clinical_safety_alerts");
    expect(Date.now() - (a.decided_at as Date).getTime()).toBeLessThan(60_000);
    const id = await order("P", "Amoxicillin", { id: a.medication_order_id });
    expect(await status(id)).toBe("Ordered");
    // another drug written into the same order is not covered
    await q("update medication_orders set medication_name='Zosyn', drug_name='Zosyn' where id=$1", [
      id,
    ]);
    expect(await status(id)).toBe("REJECTED_SAFETY_ALERT");
    await db.exec("reset role");
    expect(await q("select * from audit_events")).toMatchObject([
      { actor: "Dr. Real", notes: "Tolerated before", detail: { drug: "Amoxicillin", mrn: "P" } },
    ]);
  });

  it("lets nobody rewrite a decision, detach an alert or change what it is about", async () => {
    await admit("P", "Penicillin");
    const id = await order("P", "Amoxicillin");
    const set = (sql: string) =>
      q(`update clinical_safety_alerts set ${sql} where medication_order_id = '${id}'`);
    for (const s of [
      "medication_order_id = null",
      "rule_id = 'x'",
      "risk_score = 1",
      "kind = 'Drug-Drug'",
      "mrn = 'Q'",
    ])
      await expect(set(s), s).rejects.toThrow(/cannot be changed/);
    await set("status='Rejected', decided_by='Dr. Real', rationale='Allergy confirmed'");
    await expect(
      set("status='Overridden', decided_by='Dr. Other', rationale='Changed my mind'"),
    ).rejects.toThrow(/already decided/);
    await expect(set("rationale='something else'")).rejects.toThrow(/rewritten/);
    expect(await setStatus(id, "Administered")).toBe("REJECTED_SAFETY_ALERT");
  });

  it("still lets the simulation settle low scores and CT holds, but no allergy", async () => {
    await admit("P", "Penicillin", STROKE);
    const amox = await order("P", "Amoxicillin");
    const asp = await order("P", "Aspirin");
    await ct("P", "No acute intracranial abnormality.");
    await q(
      `insert into clinical_safety_alerts(mrn,kind,drug,family,rule_id,risk_score,medication_order_id)
       values ('P','Drug-Drug','Statin','x','rule99',20,$1)`,
      [await order("P", "Statin")],
    );
    await asOwner(`update medication_orders set created_at = created_at - interval '5 minutes';
      update clinical_safety_alerts set auto_resolve_at = now() - interval '1 minute',
        created_at = now() - interval '5 minutes';
      select sweep_stalled_clinical_orders()`);
    expect(await q("select drug, status from clinical_safety_alerts order by drug")).toEqual([
      { drug: "Amoxicillin", status: "Rejected" },
      { drug: "Aspirin", status: "Overridden" },
      { drug: "Statin", status: "Overridden" },
    ]);
    expect(await status(amox)).toBe("REJECTED_SAFETY_ALERT");
    expect(await status(asp)).toMatch(/PENDING_PHARMACY|Dispensed|Administered/);
  });
});

describe("the gate", () => {
  it("M1: an upheld alert of any rule stops the order while it is still held", async () => {
    await admit("P");
    const id = await order("P", "Ibuprofen");
    await q(
      `insert into clinical_safety_alerts(mrn,kind,drug,family,rule_id,medication_order_id)
       values ('P','Drug-Drug','Ibuprofen','bleeding','rule2-anticoag-bleed',$1)`,
      [id],
    );
    expect(await setStatus(id, "Dispensed")).toBe("HELD_SAFETY_REVIEW");
    await q(
      "update clinical_safety_alerts set status='Rejected', decided_by='Dr. Real', rationale='Bleeding'",
    );
    expect(await setStatus(id, "Administered")).toBe("REJECTED_SAFETY_ALERT");
  });

  it("M6: a dose on record is not rewritten or sent round again, and can be stopped", async () => {
    await admit("P");
    const id = await order("P", "Metoprolol", {
      status: "Administered",
      dose: "25 mg",
      administered_at: "2026-01-01T00:00:00Z",
      administered_by: "Sarah",
    });
    await q(
      `update medication_orders set status='Dispensed', dose='250 mg', administered_at=now(), administered_by='X'
        where id=$1`,
      [id],
    );
    expect(await get(id)).toMatchObject({
      status: "Administered",
      dose: "25 mg",
      administered_by: "Sarah",
      administered_at: new Date("2026-01-01T00:00:00Z"),
    });
    await expect(
      q("update medication_orders set medication_name='Morphine' where id=$1", [id]),
    ).rejects.toThrow(/already given/);
    await expect(
      q("update medication_orders set patient_mrn='Q', mrn='Q' where id=$1", [id]),
    ).rejects.toThrow(/already given/);
    // the code is found after the dose was given: that is not a rewrite
    await q("update medication_orders set rxnorm_code='6918', stopped_at=now() where id=$1", [id]);
    expect((await get(id)).rxnorm_code).toBe("6918");
  });

  it("M6: an order names one patient, and a changed dose is verified again", async () => {
    await admit("P");
    await expect(order("P", "Metoprolol", { mrn: "Q" })).rejects.toThrow(/two patients/);
    await expect(order("P", "Metoprolol", { mrn: null, patient_mrn: null })).rejects.toThrow(
      /needs a patient/,
    );
    const id = await order("P", "Metoprolol", { patient_mrn: null, dose: "25 mg" });
    expect((await get(id)).patient_mrn).toBe("P");
    await q(
      "update medication_orders set status='Approved', verified_by='Real, PharmD' where id=$1",
      [id],
    );
    await q("update medication_orders set dose='250 mg', status='Dispensed' where id=$1", [id]);
    expect(await get(id)).toMatchObject({ status: "PENDING_VERIFICATION", verified_by: null });
  });

  it("one open order per drug, whatever the capitals; a rejected one is not quietly replaced", async () => {
    await admit("P", "Penicillin");
    await order("P", "Amoxicillin");
    await expect(order("P", " amoxicillin ")).rejects.toThrow(/unique/);
    await q("update medication_orders set status='Cancelled'");
    // discontinued and ordered again: the allergy is checked again
    expect(await status(await order("P", "amoxicillin"))).toBe("HELD_SAFETY_REVIEW");
  });
});

describe("M4, M5: stroke and head CT", () => {
  it("knows a bleed in a sentence that starts with a no, as the browser does", async () => {
    const cases: Array<[string, boolean]> = [
      ["No midline shift, acute hemorrhage in the left thalamus.", true],
      ["No mass effect but a small subdural hematoma.", true],
      ["No midline shift with acute hemorrhage.", true],
      ["Small SAH in the left sylvian fissure.", true],
      ["Acute left basal ganglia hemorrhage with mass effect. Critical result.", true],
      ["No hemorrhage, mass or midline shift.", false],
      ["No SAH.", false],
      [
        "Findings consistent with an acute to early subacute left MCA territory infarct. No hemorrhage.",
        false,
      ],
      [
        "No acute intracranial hemorrhage. Early ischemia is not excluded by CT; MRI is more sensitive.",
        false,
      ],
      ["No acute intracranial abnormality. Chronic microvascular change.", false],
      ["", false],
    ];
    for (const [text, bleed] of cases) {
      expect(ctShowsHaemorrhage(text), text).toBe(bleed);
      expect((await one("select ct_shows_haemorrhage($1) r", [text])).r, text).toBe(bleed);
    }
  });

  it("knows the brand names, as the browser does", async () => {
    for (const n of [
      "Plavix",
      "Eliquis",
      "Xarelto",
      "Coumadin",
      "Lovenox",
      "Brilinta",
      "Activase",
      "ASA 81 mg",
      "Tirofiban",
      "Atorvastatin",
      "Asacol",
      "Labetalol",
      "Metoprolol",
      ...drugDefaultNames,
    ])
      expect((await one("select is_antithrombotic('{}', $1) r", [n])).r, n).toBe(
        isAntithrombotic("", n),
      );
    expect(isAntithrombotic("", "Plavix")).toBe(true);
    expect(isAntithrombotic("", "Asacol")).toBe(false);
  });

  it("a CT without a report, a cancelled one, or one that says 'See report' clears nobody by itself", async () => {
    await admit("P", "NKDA", STROKE);
    const id = await order("P", "Eliquis");
    const release = () => asOwner("select release_stroke_ct_holds()");
    for (const [impression, over] of [
      [null, {}],
      ["", { status: "Completed" }],
      ["No hemorrhage.", { status: "Cancelled" }],
      [
        "See report.",
        { report_text: "INDICATION: stroke\nFINDINGS: large intracranial hemorrhage." },
      ],
    ] as Array<[string | null, Row]>) {
      await ct("P", impression, over);
      await release();
      expect(await status(id), String(impression)).toBe("HELD_SAFETY_REVIEW");
      await asOwner("truncate radiology_orders");
    }
    await ct("P", "See report.", {
      report_text: "CLINICAL INDICATION: rule out hemorrhage\nFINDINGS: No hemorrhage.",
    });
    await release();
    expect(await status(id)).toBe("PENDING_PHARMACY");
  });
});

describe("M2, M3: later doses", () => {
  const HOUR = 3_600_000;
  const given = (over: Row = {}) =>
    order("P", (over.medication_name as string) ?? "Heparin", {
      status: "Administered",
      frequency: "Q8H",
      administered_at: new Date(Date.now() - 8 * HOUR).toISOString(),
      ...over,
    });
  const give = (id: string | null, over: Row = {}) => {
    const row: Row = {
      medication_order_id: id,
      due_at: new Date().toISOString(),
      given_by: "Sarah",
      ...over,
    };
    const cols = Object.keys(row);
    return q(
      `insert into mar_logs(${cols}) values (${cols.map((_, i) => `$${i + 1}`)}) returning *`,
      Object.values(row),
    );
  };

  it("gives one when it is due, and not a second one minutes later under another due time", async () => {
    await admit("P");
    const id = await given();
    await give(id);
    await expect(give(id, { due_at: new Date(Date.now() + 1000).toISOString() })).rejects.toThrow(
      /Too early/,
    );
  });

  it("refuses a dose after the order was stopped, ran its course, or was for one dose", async () => {
    await admit("P");
    const id = await given();
    await q("update medication_orders set stopped_at=now(), stopped_by='Dr. Real' where id=$1", [
      id,
    ]);
    await expect(give(id)).rejects.toThrow(/discontinued by Dr. Real/);
    const day = await given({
      medication_name: "Cefepime",
      duration: "24 hours",
      administered_at: new Date(Date.now() - 25 * HOUR).toISOString(),
    });
    await expect(give(day)).rejects.toThrow(/has ended/);
    const two = await given({ medication_name: "Ketorolac", duration: "2 doses" });
    await give(two);
    await asOwner("update mar_logs set given_at = given_at - interval '9 hours'");
    await expect(give(two)).rejects.toThrow(/has ended/);
    const once = await given({ medication_name: "Labetalol", frequency: "Once" });
    await expect(give(once)).rejects.toThrow(/given once/);
  });

  it("stops an antithrombotic when a later CT shows a bleed", async () => {
    await admit("P", "NKDA", STROKE);
    await ct("P", "No hemorrhage.", { resulted_at: new Date(Date.now() - 9 * HOUR).toISOString() });
    const id = await given();
    expect(await status(id)).toBe("Administered");
    await ct("P", "Haemorrhagic transformation of the infarct.");
    await expect(give(id)).rejects.toThrow(/head CT/);
  });

  it("a dose without an order is still checked against the chart", async () => {
    await admit("P", "Penicillin");
    await expect(give(null, { mrn: "P", medication_name: "Amoxicillin" })).rejects.toThrow(
      /allergy/,
    );
    await give(null, { mrn: "P", medication_name: "Acetaminophen" });
  });

  it("times a frequency as the worklist does", async () => {
    for (const f of [
      "Q8H",
      "Q12H",
      "every 6 hours",
      "Daily",
      "QHS",
      "BID",
      "TID",
      "QID",
      "Weekly",
      "Once",
      "Bolus",
      "per protocol",
    ]) {
      const p = parseFrequency(f);
      const sql = (await one("select dose_interval_hours($1)::float h", [f])).h;
      expect(sql, f).toBe(p?.kind === "interval" ? p.hours : p?.kind === "once" ? 0 : null);
    }
    expect((await one("select dose_interval_hours('Q4H PRN')::float h")).h).toBe(4);
  });
});

describe("M7: a cancelled order", () => {
  it("takes no status and no result, in any spelling, and closes its alert", async () => {
    await q(
      "insert into lab_orders(patient_mrn,test_type,status) values ('P','Sodium','cancelled')",
    );
    await q("update lab_orders set result_value = '180', resulted_at = now()");
    await q("update lab_orders set status = 'Reported'");
    expect(await one("select status, result_value from lab_orders")).toEqual({
      status: "cancelled",
      result_value: null,
    });
    await q("update lab_orders set loinc_code = '2951-2'"); // coding it is no harm
    expect((await one("select loinc_code from lab_orders")).loinc_code).toBe("2951-2");
    await ct("P", null, { status: "Cancelled", resulted_at: null });
    await q("update radiology_orders set impression = 'x'");
    expect((await one("select impression from radiology_orders")).impression).toBeNull();

    await admit("P", "Penicillin");
    const id = await order("P", "Amoxicillin");
    expect(await setStatus(id, "Cancelled")).toBe("Cancelled");
    expect(await setStatus(id, "Administered")).toBe("Cancelled");
    expect((await one("select status from clinical_safety_alerts")).status).toBe("Rejected");
    await asOwner("select sweep_stalled_clinical_orders()");
    expect(await q("select 1 from medication_orders where drug_name = 'Azithromycin'")).toEqual([]);
  });
});

describe("M8: critical results", () => {
  const CRITICAL = JSON.stringify([
    { test: "Potassium", value: 7.1, unit: "mmol/L", flag: "CRITICAL" },
    { test: "Sodium", value: 140, unit: "mmol/L", flag: "NORMAL" },
  ]);
  it("lists one entered on the laboratory board once, and it can be acknowledged", async () => {
    await admit("P");
    await q(
      `insert into lab_orders(patient_mrn,test_type,status,results_data,resulted_at,created_at) values
       ('P','BMP','Reported',$1,now() - interval '5 minutes',now() - interval '9 minutes'),
       ('P','Potassium','Reported',$1,now() - interval '5 minutes',now() - interval '9 minutes')`,
      [CRITICAL],
    );
    await q(
      "insert into lab_results(mrn,test_name,result_value,flag) values ('P','Potassium','7.1','CRITICAL')",
    );
    const open = () => q("select * from open_critical_results(null, 'P') order by test_name");
    const rows = await open();
    expect(rows.map((r) => [r.test_name, r.result_text])).toEqual([
      ["BMP", "Potassium 7.1 mmol/L"],
      ["Potassium", "7.1"],
    ]);
    const ack = (kind: string, id: unknown) =>
      q(
        `insert into critical_result_acks(result_kind,result_id,mrn,result_summary,acknowledged_by,read_back_text,action_taken)
         values ($1,$2,'x','x','Sarah','7.1','called') returning mrn, result_summary`,
        [kind, id],
      );
    expect(await ack("lab", rows[0].result_id)).toEqual([
      { mrn: "P", result_summary: "BMP: Potassium 7.1 mmol/L" },
    ]);
    expect(await open()).toHaveLength(1);
    await ct("P", "No acute intracranial abnormality.");
    const [{ id }] = await q("select id from radiology_orders");
    await expect(ack("imaging", id)).rejects.toThrow(/no longer exists/);
  });
});

describe("what the browser may write", () => {
  it("logs care tasks, and cannot delete or truncate clinical records", async () => {
    await q(
      "insert into auto_doc_logs(mrn,stage,level,message) values ('P','cds-order-set','info','2 care tasks')",
    );
    await expect(
      q("insert into auto_doc_logs(mrn,stage,level,message) values ('P','complete','info','x')"),
    ).rejects.toThrow(/row-level security/);
    for (const t of ["medication_orders", "clinical_safety_alerts", "mar_logs"]) {
      await expect(q(`truncate ${t}`)).rejects.toThrow(/permission denied/);
      await expect(q(`delete from ${t}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("agrees with the browser on what a reason is", async () => {
    for (const r of [
      "",
      " ",
      ".",
      "ok",
      "12345678",
      "Tolerated before",
      "fine!",
      "Gut verträglich",
    ])
      expect(
        (await one("select alert_override_counts('Overridden','Dr. Real',$1) r", [r])).r,
        r,
      ).toBe(isReason(r));
  });
});

it("holds nothing for the ordinary complaints and drugs", async () => {
  await admit("P");
  for (const c of PATIENT_COMPLAINTS.slice(0, 3)) expect(c.text).toBeTruthy();
  for (const n of drugDefaultNames) expect(await status(await order("P", n)), n).toBe("Ordered");
});
