// @vitest-environment node
/** Runs migration 20261222190000 in PGlite and checks its SQL copies of the principal-diagnosis rules. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLINICAL_SCENARIOS } from "./clinical-scenarios";
import { BILLABLE_FOR_HEADER, toBillableIcd10 } from "./icd10-billable";
import {
  COMPLAINT_SYMPTOMS,
  DIAGNOSIS_CODES,
  principalDiagnosis,
  type PrincipalCondition,
} from "./principal-diagnosis";

const sql = (name: string) =>
  readFileSync(resolve(__dirname, "../../supabase/migrations", name), "utf8");
const MIGRATION = sql("20261222190000_principal_diagnosis.sql");
const PRESENTING_COMPLAINT =
  /CREATE OR REPLACE FUNCTION public\.presenting_complaint[\s\S]*?\$function\$;/.exec(
    sql("20261222170000_data_realism.sql").replace(/\$function\$\s*;/g, "$function$;"),
  )![0];
const TAG = "[r69-principal-diagnosis-2026-12-22]";

type Chart = {
  diagnosis?: string;
  chief_complaint?: string;
  icd10_codes?: string[];
  conditions?: PrincipalCondition[];
};
const enc = (icd10_code: string, clinical_status = "active"): PrincipalCondition => ({
  icd10_code,
  icd10_display: `title of ${icd10_code}`,
  category: "encounter-diagnosis",
  clinical_status,
});
const chronic = (icd10_code: string): PrincipalCondition => ({
  ...enc(icd10_code),
  category: "problem-list-item",
});

const CHARTS: Chart[] = [
  ...CLINICAL_SCENARIOS.flatMap((s): Chart[] => [
    { diagnosis: s.condition, chief_complaint: s.complaints[0], conditions: [enc("R69")] },
    ...s.complaints.map((c) => ({ chief_complaint: c, conditions: [enc("R69"), chronic("I10")] })),
    { chief_complaint: `Post-discharge follow-up for ${s.complaints[0]}` },
  ]),
  { diagnosis: " Severe\n SEPSIS " },
  { diagnosis: "Undifferentiated Acute Presentation", icd10_codes: ["R69", "R53.83"] },
  { diagnosis: "Unlisted disease", icd10_codes: ["Q21.0"] },
  { chief_complaint: "Chest pain", icd10_codes: ["K35.8"] },
  { chief_complaint: "Chest pain", conditions: [chronic("I10"), enc("R52"), enc("K37")] },
  { chief_complaint: "Unwell", conditions: [chronic("I10"), enc("R06.0"), enc("R30")] },
  { chief_complaint: "Unwell", conditions: [enc("K37", "resolved"), enc("W19"), enc("R65.21")] },
  { chief_complaint: "Unwell", conditions: [enc("R69"), chronic("J44.9"), chronic("I10")] },
  {},
];

let db: PGlite;
const q = async (text: string, params?: unknown[]) =>
  (await db.query<Record<string, unknown>>(text, params)).rows;
const mrn = (i: number) => `MRN-${i}`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table patients(mrn text, diagnosis text, chief_complaint text, icd10_codes text[]);
    create table conditions(id serial primary key, mrn text, icd10_code text, icd10_display text, category text,
      clinical_status text, onset_date timestamptz, created_at timestamptz default now());
    create table fhir_invoices(id serial primary key, mrn text, status text, paid_at timestamptz, total numeric,
      primary_diagnosis_icd10 text, primary_diagnosis_display text);
    create table data_fix_log(table_name text, row_key text, column_name text, old_value text, new_value text,
      reason text);
    ${PRESENTING_COMPLAINT}
  `);
  for (const [i, c] of CHARTS.entries()) {
    await q("insert into patients values ($1,$2,$3,$4)", [
      mrn(i),
      c.diagnosis ?? null,
      c.chief_complaint ?? null,
      c.icd10_codes ?? null,
    ]);
    for (const x of c.conditions ?? [])
      await q(
        "insert into conditions(mrn, icd10_code, icd10_display, category, clinical_status) values ($1,$2,$3,$4,$5)",
        [mrn(i), x.icd10_code, x.icd10_display, x.category, x.clinical_status],
      );
  }
  await db.exec(`
    insert into fhir_invoices(mrn, status, paid_at, total, primary_diagnosis_icd10, primary_diagnosis_display) values
      ('MRN-0', 'issued', null, 100, 'R69', 'Illness, unspecified'),
      ('MRN-0', 'balanced', now(), 200, 'R69', 'Illness, unspecified'),
      ('MRN-0', 'issued', null, 300, 'I10', 'Essential hypertension'),
      ('MRN-gone', 'issued', null, 400, 'R69', 'Illness, unspecified');
  `);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run more than once
}, 60_000);
afterAll(() => db.close());

describe("principal diagnosis migration", () => {
  it("holds the same names and symptoms as the app", async () => {
    const names = await q("select * from principal_dx_names()");
    expect(names).toEqual([...DIAGNOSIS_CODES].map(([name, d]) => ({ name, ...d })));
    const symptoms = await q("select * from principal_dx_symptoms()");
    expect(symptoms).toEqual(
      COMPLAINT_SYMPTOMS.map((s, i) => ({
        ord: i + 1,
        pattern: s.pattern.source.replace(/\\b/g, "\\y"),
        code: s.code,
        display: s.display,
      })),
    );
  });

  it("picks the same diagnosis as the app for every chart", async () => {
    for (const [i, c] of CHARTS.entries()) {
      const [row] = await q("select * from principal_diagnosis($1)", [mrn(i)]);
      expect(row, JSON.stringify(c)).toEqual(principalDiagnosis(c, c.conditions ?? []));
    }
  });

  it("agrees with toBillableIcd10", async () => {
    const codes = [
      ...Object.keys(BILLABLE_FOR_HEADER),
      ...Object.values(BILLABLE_FOR_HEADER),
      ...[...DIAGNOSIS_CODES.values(), ...COMPLAINT_SYMPTOMS].map((d) => d.code),
      ..."I10 E11.65 S06.2X S06.2X0 S72.009A T80.5 T31.0 T86.11 T36.0X1A W01 Y92.230 Y04 M80.0 M84.459S Z03.89 R05.4".split(
        " ",
      ),
      " m54.5 ",
      "",
    ];
    const rows = await q("select c, icd10_billable(c) b from unnest($1::text[]) c", [codes]);
    for (const r of rows) expect(r.b, String(r.c)).toBe(toBillableIcd10(String(r.c)));
  });

  it("recodes only unpaid R69 invoices and logs each change once", async () => {
    const rows = await q(
      "select primary_diagnosis_icd10 code, total::int total from fhir_invoices order by id",
    );
    expect(rows).toEqual([
      { code: "I24.9", total: 100 },
      { code: "R69", total: 200 },
      { code: "I10", total: 300 },
      { code: "R69", total: 400 },
    ]);
    expect(await q("select * from data_fix_log order by column_name desc")).toEqual([
      {
        table_name: "fhir_invoices",
        row_key: "1",
        column_name: "primary_diagnosis_icd10",
        old_value: "R69",
        new_value: "I24.9",
        reason: TAG,
      },
      {
        table_name: "fhir_invoices",
        row_key: "1",
        column_name: "primary_diagnosis_display",
        old_value: "Illness, unspecified",
        new_value: "Acute ischemic heart disease, unspecified",
        reason: TAG,
      },
    ]);
  });
});
