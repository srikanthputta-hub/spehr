/** Hemoglobin reference ranges by sex (g/dL). Other tests keep the range of their template. */
export type LabFlag = "L" | "H" | "N" | "C";

const HGB_BASE = { lo: 12, hi: 17 };
const HGB = { male: { lo: 13.5, hi: 17.5 }, female: { lo: 12, hi: 15.5 } } as const;

const isHemoglobin = (test: { loinc?: string | null; name?: string | null }) =>
  test.loinc === "718-7" || /^\s*(?:h(?:a)?emoglobin|hgb)\s*$/i.test(test.name ?? "");

const sexKey = (sex: string | null | undefined): "male" | "female" | null => {
  const s = (sex ?? "").trim().toLowerCase();
  return s === "male" || s === "m" ? "male" : s === "female" || s === "f" ? "female" : null;
};

/** The range for a test and sex, or null when the test is not sex-specific or the sex is not recorded. */
export function sexSpecificRange(
  test: { loinc?: string | null; name?: string | null },
  sex: string | null | undefined,
): { lo: number; hi: number; ref: string } | null {
  const k = sexKey(sex);
  if (!k || !isHemoglobin(test)) return null;
  const r = HGB[k];
  return { ...r, ref: `${r.lo.toFixed(1)}–${r.hi.toFixed(1)}` };
}

const flagFor = (v: number, r: { lo: number; hi: number }): LabFlag =>
  v < r.lo ? "L" : v > r.hi ? "H" : "N";

/** Moves a generated sample onto the patient's own range: a normal result stays normal, the rest are re-flagged. */
export function sampleForSex(
  test: { loinc?: string | null; name?: string | null; ref: string },
  sample: { value: number; flag: LabFlag },
  sex: string | null | undefined,
): { value: number; flag: LabFlag; ref: string } {
  const r = sexSpecificRange(test, sex);
  if (!r) return { ...sample, ref: test.ref };
  if (sample.flag === "N") {
    const share = (sample.value - HGB_BASE.lo) / (HGB_BASE.hi - HGB_BASE.lo);
    const value = Math.round((r.lo + share * (r.hi - r.lo)) * 10) / 10;
    return { value, flag: "N", ref: r.ref };
  }
  return {
    value: sample.value,
    flag: sample.flag === "C" ? "C" : flagFor(sample.value, r),
    ref: r.ref,
  };
}

const WORD: Record<LabFlag, string> = { L: "LOW", H: "HIGH", N: "NORMAL", C: "CRITICAL" };

/**
 * Shows a stored hemoglobin result against the patient's own range. Results reported before the range became
 * sex-specific carry 12.0–17.0; the value is never changed, only the range and the flag. Other results pass through.
 */
export function resultForSex(
  testType: string | null | undefined,
  result: string | null,
  sex: string | null | undefined,
): string | null {
  const r = sexSpecificRange({ name: testType }, sex);
  if (!result || !r || !/12(?:\.0)?\s*[–-]\s*17(?:\.0)?/.test(result)) return result;
  const value = Number(result.match(/:\s*([\d.]+)/)?.[1] ?? result.match(/^\s*([\d.]+)/)?.[1]);
  if (!Number.isFinite(value)) return result;
  const flag = flagFor(value, r);
  return result
    .replace(/12(?:\.0)?\s*[–-]\s*17(?:\.0)?/g, r.ref)
    .replace(/\[(?:LOW|HIGH|NORMAL|L|H|N)\]/, `[${WORD[flag]}]`)
    .replace(/^Interpretation:.*$/m, () =>
      flag === "N"
        ? `Interpretation: Result is within the reference interval (${r.ref}).`
        : `Interpretation: Result is ${flag === "L" ? "BELOW" : "ABOVE"} the reference interval (${r.ref}); clinical correlation recommended.`,
    );
}
