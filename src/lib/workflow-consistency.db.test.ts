// @vitest-environment node
/** Runs migration 20261222180000 in PGlite and checks its LOINC list against src/lib/lab-loinc-map.ts. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LAB_LOINC, lookupLabLoinc } from "./lab-loinc-map";
import { LAB_CATALOG } from "@/constants/clinical-catalog";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261222180000_workflow_consistency.sql"),
  "utf8",
);

let db: PGlite;
const q = async (sql: string, params?: unknown[]) =>
  (await db.query<Record<string, unknown>>(sql, params)).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create table lab_orders(id serial primary key, test_type text, loinc_code text, loinc_display text,
      coding_source text, coded_at timestamptz);
    create table lab_results(id serial primary key, test_name text, loinc_code text, loinc_display text);
    insert into lab_orders(test_type, loinc_code) values ('BUN', null), ('Lactate', ''), ('Mystery', null),
      ('INR', '34714-6');
    insert into lab_results(test_name) values ('Magnesium');
  `);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run more than once
}, 60_000);
afterAll(() => db.close());

describe("lab LOINC migration", () => {
  it("holds the same ordered list as the app", () => {
    const rows = [...MIGRATION.matchAll(/^\s*\((\d+), '([^']*)', '([^']*)', '([^']*)'\)/gm)];
    expect(rows.map((r) => [Number(r[1]), r[2], r[3], r[4]])).toEqual(
      LAB_LOINC.map((l, i) => [i + 1, l.pattern.source.replace(/\\b/g, "\\y"), l.code, l.display]),
    );
  });

  it("resolves names as the app does", async () => {
    const names = [
      ...LAB_CATALOG.map((l) => l.name),
      ...LAB_LOINC.map((l) => l.display),
      "PT/INR",
      "CBC Pack",
      "Metabolic Panel CMP",
      "Serum Lactate",
      "LDH",
      "Mystery",
    ];
    for (const name of names) {
      const [hit] = await q("select * from resolve_lab_loinc($1)", [name]);
      expect(hit?.loinc_code ?? null, name).toBe(lookupLabLoinc(name)?.code ?? null);
    }
  });

  it("fills uncoded rows and leaves coded and unknown ones alone", async () => {
    expect(
      await q("select test_type, loinc_code, coding_source from lab_orders order by id"),
    ).toEqual([
      { test_type: "BUN", loinc_code: "3094-0", coding_source: "protocol" },
      { test_type: "Lactate", loinc_code: "2524-7", coding_source: "protocol" },
      { test_type: "Mystery", loinc_code: null, coding_source: null },
      { test_type: "INR", loinc_code: "34714-6", coding_source: null },
    ]);
    expect(await q("select loinc_code, loinc_display from lab_results")).toEqual([
      { loinc_code: "19123-9", loinc_display: "Magnesium" },
    ]);
  });

  it("codes new rows and keeps a code the writer gave", async () => {
    expect(
      await q(
        `insert into lab_orders(test_type, loinc_code) values ('TSH', null), ('TSH', '1-8')
           returning loinc_code`,
      ),
    ).toEqual([{ loinc_code: "3016-3" }, { loinc_code: "1-8" }]);
    expect(
      await q("insert into lab_results(test_name) values ('INR') returning loinc_code"),
    ).toEqual([{ loinc_code: "6301-6" }]);
  });
});
