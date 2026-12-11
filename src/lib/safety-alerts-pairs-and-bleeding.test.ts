import { describe, expect, it } from "vitest";
import {
  classTokensWithAliases,
  findBleedingConflict,
  isInactiveOrderStatus,
  pairAllergyMatch,
  substanceMatchesClass,
  type AllergyPair,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";

const set = (name: string, ...codes: Array<[string, string?]>): MatchableValueSet => ({
  name,
  codes: codes.map(([code, display]) => ({ code, display })),
});

describe("pairAllergyMatch: allergen set + drug set", () => {
  const pairs: AllergyPair[] = [
    {
      purpose: "penicillin",
      allergenSets: [
        set(
          "SPEHR Penicillin and Beta Lactam Allergens",
          ["764146007", "Penicillin (substance)"],
          ["372687004", "Amoxicillin (substance)"],
        ),
      ],
      drugSets: [set("Penicillin Class Drugs", ["723"], ["203115"])],
    },
  ];

  it("fires for an allergy coded only by its SNOMED substance, against an RxNorm drug in the paired drug set", () => {
    const m = pairAllergyMatch(pairs, [{ substance: "Penicillin", snomed: "764146007" }], "203115");
    expect(m?.drugSet.name).toBe("Penicillin Class Drugs");
    expect(m?.allergenSet.name).toBe("SPEHR Penicillin and Beta Lactam Allergens");
  });

  it("fires when the allergy has no code but its name appears in the allergen set's displays", () => {
    const m = pairAllergyMatch(pairs, [{ substance: "Amoxicillin" }], "203115");
    expect(m).not.toBeNull();
  });

  it("does not fire when the drug is not in the drug set", () => {
    expect(
      pairAllergyMatch(pairs, [{ substance: "Penicillin", snomed: "764146007" }], "1364430"),
    ).toBeNull();
  });

  it("does not fire when the allergy is not in the allergen set", () => {
    expect(
      pairAllergyMatch(pairs, [{ substance: "Latex", snomed: "111088007" }], "203115"),
    ).toBeNull();
  });

  it("ignores very short substance words (no accidental display matches)", () => {
    expect(pairAllergyMatch(pairs, [{ substance: "pen" }], "203115")).toBeNull();
  });
});

describe("NSAID class alias", () => {
  it("lets a charted ibuprofen or aspirin allergy find the NSAIDs class set", () => {
    const tokens = classTokensWithAliases("NSAIDs");
    expect(substanceMatchesClass("Ibuprofen", tokens)).toBe(true);
    expect(substanceMatchesClass("Aspirin", tokens)).toBe(true);
    expect(substanceMatchesClass("Penicillin", tokens)).toBe(false);
  });
});

describe("findBleedingConflict: symmetric, ignoring rejected orders", () => {
  const anticoags = set("Anticoagulants", ["1364430"], ["67108"], ["5224"], ["235473"]);
  const nsaids = set("NSAIDs", ["5640"], ["41493"]);

  it("a new anticoagulant conflicts with an existing NSAID", () => {
    const c = findBleedingConflict({
      code: "1364430",
      name: "Apixaban",
      anticoags,
      nsaids,
      meds: [{ code: "5640", name: "Ibuprofen", status: "Administered" }],
    });
    expect(c).toEqual({ name: "Ibuprofen", code: "5640", kind: "nsaid" });
  });

  it("a new NSAID conflicts with an existing anticoagulant (this used to raise no alert)", () => {
    const c = findBleedingConflict({
      code: "5640",
      name: "Ibuprofen",
      anticoags,
      nsaids,
      meds: [{ code: "1364430", name: "Apixaban", status: "Administered" }],
    });
    expect(c).toEqual({ name: "Apixaban", code: "1364430", kind: "anticoag" });
  });

  it("a new NSAID does not conflict with another NSAID", () => {
    expect(
      findBleedingConflict({
        code: "5640",
        name: "Ibuprofen",
        anticoags,
        nsaids,
        meds: [{ code: "41493", name: "Meloxicam", status: "Administered" }],
      }),
    ).toBeNull();
  });

  it("ignores a rejected order", () => {
    expect(
      findBleedingConflict({
        code: "5640",
        name: "Ibuprofen",
        anticoags,
        nsaids,
        meds: [{ code: "1364430", name: "Apixaban", status: "REJECTED_SAFETY_ALERT" }],
      }),
    ).toBeNull();
  });

  it("does not treat heparin under two codes as two different anticoagulants", () => {
    expect(
      findBleedingConflict({
        code: "5224",
        name: "Heparin",
        anticoags,
        nsaids,
        meds: [{ code: "235473", name: "heparin", status: "Administered" }],
      }),
    ).toBeNull();
  });

  it("two different anticoagulants still conflict", () => {
    const c = findBleedingConflict({
      code: "1364430",
      name: "Apixaban",
      anticoags,
      nsaids,
      meds: [{ code: "67108", name: "Enoxaparin", status: "Administered" }],
    });
    expect(c?.kind).toBe("anticoag");
  });

  it("does nothing for a drug that is neither", () => {
    expect(
      findBleedingConflict({ code: "161", name: "Acetaminophen", anticoags, nsaids, meds: [] }),
    ).toBeNull();
  });
});

describe("isInactiveOrderStatus", () => {
  it("treats rejected, cancelled and stopped orders as inactive", () => {
    for (const s of ["REJECTED_SAFETY_ALERT", "Cancelled", "discontinued", "Denied"]) {
      expect(isInactiveOrderStatus(s)).toBe(true);
    }
  });
  it("treats administered and pending orders as active", () => {
    for (const s of ["Administered", "PENDING_PHARMACY", "Dispensed", null]) {
      expect(isInactiveOrderStatus(s)).toBe(false);
    }
  });
});
