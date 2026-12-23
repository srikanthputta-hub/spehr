// @vitest-environment node
/** Runs the real order-basket migration in PGlite, on top of the indexes it replaces. */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261223110000_order_favorites.sql"),
  "utf8",
);
const db = new PGlite();

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table medication_orders(id serial primary key, patient_mrn text, medication_name text, drug_name text,
      status text, administered_at timestamptz);
    create table lab_orders(id serial primary key, patient_mrn text, test_type text, status text, result_value text);
    create table radiology_orders(id serial primary key, patient_mrn text, exam_type text, status text);
    create unique index medication_orders_inflight_unique on medication_orders
      (patient_mrn, coalesce(medication_name, drug_name)) where status is distinct from 'Administered';
    -- stands in for the safety gate, which must never see an update to a cancelled order
    create function gate() returns trigger language plpgsql as $$ begin
      if old.status = 'Cancelled' and new.status <> 'Cancelled' then raise exception 'gate reached'; end if;
      return new; end $$;
    create trigger trg_medication_safety_gate before update on medication_orders
      for each row execute function gate();`);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run again
}, 60_000);
afterAll(() => db.close());
beforeEach(() =>
  db.exec("reset role; truncate medication_orders, lab_orders, radiology_orders, order_favorites"),
);

const rows = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;

describe("order basket migration", () => {
  it("keeps one favourite per clinician and order, open to the app's role", async () => {
    await db.exec("set role anon");
    const add = (who: string) =>
      db.query(
        `insert into order_favorites(clinician_name, item_key, label, item) values ($1, 'lab|cbc', 'CBC', '{"kind":"lab"}')`,
        [who],
      );
    await add("Dr. A");
    await add("Dr. B");
    await expect(add("Dr. A")).rejects.toThrow(/duplicate key/);
    await db.exec("delete from order_favorites where clinician_name = 'Dr. A'");
    expect(await rows("select clinician_name from order_favorites")).toEqual([
      { clinician_name: "Dr. B" },
    ]);
  });

  it("lets a discontinued drug or test be ordered again, and still refuses a second open order", async () => {
    const med = (status: string) =>
      db.query(
        "insert into medication_orders(patient_mrn, medication_name, status) values ('P', 'Aspirin', $1)",
        [status],
      );
    const lab = (status: string) =>
      db.query("insert into lab_orders(patient_mrn, test_type, status) values ('P', 'WBC', $1)", [
        status,
      ]);
    for (const add of [med, lab]) {
      await add("Cancelled");
      await add("Ordered");
      await expect(add("Ordered")).rejects.toThrow(/duplicate key/);
    }
  });

  it("never moves a cancelled order on, nor writes a result to it", async () => {
    await db.exec(`
      insert into medication_orders(patient_mrn, medication_name, status) values ('P', 'A', 'Cancelled'), ('P', 'B', 'Ordered');
      insert into lab_orders(patient_mrn, test_type, status) values ('P', 'WBC', 'Cancelled');
      insert into radiology_orders(patient_mrn, exam_type, status) values ('P', 'CT Head', 'Cancelled');
      update medication_orders set status = 'Administered', administered_at = now();
      update lab_orders set status = 'Reported', result_value = '9';
      update radiology_orders set status = 'Reported';`);
    expect(
      await rows(
        "select medication_name n, status, administered_at is null as t from medication_orders order by 1",
      ),
    ).toEqual([
      { n: "A", status: "Cancelled", t: true },
      { n: "B", status: "Administered", t: false },
    ]);
    expect(await rows("select status, result_value from lab_orders")).toEqual([
      { status: "Cancelled", result_value: null },
    ]);
    expect(await rows("select status from radiology_orders")).toEqual([{ status: "Cancelled" }]);
  });
});
