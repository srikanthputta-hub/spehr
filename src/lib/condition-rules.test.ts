import { describe, expect, it } from "vitest";
import {
  evaluateConditionAlerts,
  type MatchableValueSet,
} from "../../supabase/functions/_shared/safety-alerts-matching";
import { getAcsCodes, matchTriggers, setAcsCodes, setInfectionCodes } from "./cds-order-sets";

const set = (name: string, ...codes: string[]): MatchableValueSet => ({
  name,
  codes: codes.map((code) => ({ code })),
});

const sets = {
  highAcuity: set("High-Acuity ED Presentations", "230690007", "29857009"),
  sepsis: set("Sepsis Indicators", "91302008"),
  slurredSpeech: set("Slurred speech", "289195008", "1234567"),
  faceWeakness: set("Weakness of face muscles", "95666008"),
};

describe("evaluateConditionAlerts", () => {
  it("fires the stroke warning rule for slurred speech or face weakness, either one alone", () => {
    const a = evaluateConditionAlerts({
      conditions: [{ code: "289195008", display: "Slurred speech" }],
      ...sets,
    });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      ruleKey: "rule5-stroke-signs",
      valueSetNames: ["Slurred speech"],
    });
    const b = evaluateConditionAlerts({
      conditions: [{ code: "95666008", display: "Facial droop" }],
      ...sets,
    });
    expect(b[0]).toMatchObject({
      ruleKey: "rule5-stroke-signs",
      valueSetNames: ["Weakness of face muscles"],
    });
  });

  it("fires high acuity and sepsis from the same findings, in rule order per code", () => {
    const a = evaluateConditionAlerts({
      conditions: [
        { code: "29857009", display: "Chest pain" },
        { code: "91302008", display: "Sepsis" },
      ],
      ...sets,
    });
    expect(a.map((x) => x.ruleKey)).toEqual(["rule3-high-acuity", "rule4-sepsis"]);
  });

  it("raises one alert per rule and code, however many times the code appears", () => {
    const a = evaluateConditionAlerts({
      conditions: [
        { code: "29857009", display: "Chest pain" },
        { code: "29857009", display: "Chest pain again" },
      ],
      ...sets,
    });
    expect(a).toHaveLength(1);
  });

  it("raises nothing for codes in none of the sets, or when no sets are loaded", () => {
    expect(
      evaluateConditionAlerts({ conditions: [{ code: "38341003", display: "HTN" }], ...sets }),
    ).toEqual([]);
    expect(
      evaluateConditionAlerts({ conditions: [{ code: "29857009", display: "Chest pain" }] }),
    ).toEqual([]);
  });
});

describe("CDS order-set triggers from published sets", () => {
  it("chest-pain findings trigger the ACS order set once they are loaded", () => {
    setAcsCodes([]);
    expect(matchTriggers(["29857009"], new Set(), new Set())).toEqual([]);
    setAcsCodes(["29857009"]);
    expect(getAcsCodes().has("29857009")).toBe(true);
    expect(matchTriggers(["29857009"], new Set(), new Set())).toEqual(["acs"]);
    setAcsCodes([]);
  });

  it("fever findings add to the infection-workup trigger and keep the base codes", () => {
    setInfectionCodes([]);
    expect(matchTriggers(["386661006"], new Set(), new Set())).toEqual([]);
    setInfectionCodes(["386661006"]);
    expect(matchTriggers(["386661006"], new Set(), new Set())).toEqual(["infection-workup"]);
    expect(matchTriggers(["5758002"], new Set(), new Set())).toEqual(["infection-workup"]);
    setInfectionCodes([]);
    expect(matchTriggers(["5758002"], new Set(), new Set())).toEqual(["infection-workup"]);
  });
});
