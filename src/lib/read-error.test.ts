import { expect, it } from "vitest";
import { countError, readFailed, readFailureReason } from "./read-error";

it.each([
  [
    "Service for this project is restricted due to the following violations: exceed_egress_quota.",
    /data limit/,
  ],
  ["TypeError: Failed to fetch", /no connection/],
  ["canceling statement due to statement timeout", /too long/],
  ["the database did not answer in time", /too long/],
  ['relation "x" does not exist', /did not answer as expected/],
])("explains %s", (message, reason) => {
  expect(readFailureReason({ message })).toMatch(reason);
});

it("never shows the database's own text", () => {
  expect(readFailed("The invoices", { message: "PGRST301 secret_table" })).toBe(
    "The invoices could not be loaded. The database did not answer as expected.",
  );
  expect(readFailed("The invoices", null)).toMatch(/^The invoices could not be loaded\./);
});

it("explains a failed count, whose error has no text", () => {
  expect(readFailureReason(countError({ error: { message: "" }, status: 402 }))).toMatch(
    /data limit/,
  );
  expect(countError({ error: null, status: 200 })).toBeNull();
});
