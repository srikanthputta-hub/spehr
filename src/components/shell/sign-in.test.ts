import { describe, expect, it } from "vitest";
import { SIGN_INS, signInForPath, signInFromStored, signInOf } from "./sign-in";

describe("who is signed in", () => {
  it("is one person per department of the ancillary services", () => {
    expect(["/pharmacy-queue", "/lab-board", "/radiology-board"].map(signInForPath)).toEqual([
      "PharmD",
      "Lab",
      "Rad",
    ]);
    for (const id of ["PharmD", "Lab", "Rad"] as const) {
      expect(signInOf(id).staff).toBe(id);
      expect(signInOf(id).role.role).toBe("Ancillary");
    }
    expect(new Set(SIGN_INS.map((s) => s.id)).size).toBe(SIGN_INS.length);
  });

  it("understands the ancillary sign-in saved before the split", () => {
    expect(signInFromStored("Ancillary")).toBe("PharmD");
    expect(signInFromStored("Rad")).toBe("Rad");
    expect(signInFromStored("Finance")).toBe("Finance");
    expect(signInFromStored(null)).toBeNull();
  });
});
