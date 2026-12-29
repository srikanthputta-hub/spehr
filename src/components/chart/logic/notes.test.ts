import { expect, it } from "vitest";
import { signatureOf } from "./notes";

const note = { author_name: "A. Patel", author_role: "MD", signed_at: "2026-12-22T10:00:00Z" };

it("calls a note signed only when its author and time are on file", () => {
  expect(signatureOf(note)).toEqual({ signed: true, author: "A. Patel" });
  expect(signatureOf({ ...note, signed_at: null })).toEqual({ signed: false, author: "A. Patel" });
  expect(signatureOf({ ...note, author_name: " " })).toEqual({
    signed: false,
    author: "Author not recorded",
  });
});
