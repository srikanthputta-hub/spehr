import { describe, expect, it } from "vitest";
import {
  describeVsacUnsafeText,
  findVsacUnsafeChar,
  isVsacSafe,
  VSAC_NAME_REJECTED_CHARS,
  vsacSafeName,
  vsacSafeText,
  vsacSafeTextPatch,
} from "../../supabase/functions/_shared/vsac-safe-text";

/** The exact text VSAC refused on all nine To-author items (2026-12-04). */
const INCIDENT =
  'The purpose of this value set is to represent SNOMED CT concepts for "Condition coverage for "Hypertension"" for CDS use flagged by Auto Terminologist · Proactive Sweep. A human steward should refine this description with the specific clinical protocol or use case before publishing in VSAC.';

describe("vsacSafeText", () => {
  const table: Array<[string, string, string]> = [
    [
      "middle dot between words",
      "Auto Terminologist · Proactive Sweep",
      "Auto Terminologist, Proactive Sweep",
    ],
    ["middle dot without spaces", "A·B", "A, B"],
    ["bullet between words", "one • two", "one, two"],
    ["bullet list on one line", "• one • two", "one, two"],
    ["trailing separator is dropped", "one ·", "one"],
    ["en dash", "2020–2024", "2020-2024"],
    ["em dash with spaces", "yes — no", "yes - no"],
    ["non-breaking hyphen", "Non‑breaking", "Non-breaking"],
    ["curly single quotes", "‘hello’ and it’s", "'hello' and it's"],
    ["curly double quotes", "“hello”", '"hello"'],
    ["ellipsis", "wait…", "wait..."],
    ["greater-or-equal / less-or-equal", "≥18 and ≤65", ">=18 and <=65"],
    ["multiplication sign", "2 × daily", "2 x daily"],
    ["degree sign", "38°C", "38 degrees C"],
    ["micro sign and Greek mu", "5 µg and 5 μg", "5 ug and 5 ug"],
    ["non-breaking space", "a b", "a b"],
    ["zero-width and soft hyphen vanish", "a​b­c", "abc"],
    ["accents are stripped (NFD)", "café naïve São", "cafe naive Sao"],
    ["decomposed accents are stripped", "é", "e"],
    ["letters NFD does not split", "Straße Øre", "Strasse Ore"],
    ["non-Latin text is dropped", "heart 心臟 failure", "heart failure"],
    ["emoji is dropped", "ok 😀", "ok"],
    ["tabs and newlines collapse to one space", "a\tb\r\nc\n\nd", "a b c d"],
    ["repeated spaces collapse and the ends are trimmed", "  a   b  ", "a b"],
    ["nested double quotes collapse", '"A "B""', '"A B"'],
    [
      "nested quotes inside a sentence",
      'concepts for "Condition coverage for "Hypertension"" for CDS',
      'concepts for "Condition coverage for Hypertension" for CDS',
    ],
    ["separate quoted phrases are left alone", 'Use "A" and "B".', 'Use "A" and "B".'],
    ["an unbalanced quote is left alone", 'a 5" pipe', 'a 5" pipe'],
    ["empty", "", ""],
    ["only whitespace", " \t\n ", ""],
  ];
  for (const [label, input, expected] of table)
    it(label, () => {
      expect(vsacSafeText(input)).toBe(expected);
    });

  it("leaves ASCII punctuation alone: ' & / ( ) , ; : % + = < > and the ordinary hyphen", () => {
    const s = "Type 2 diabetes (non-insulin) & A/B; 5% + 3 = 8, <10 >2: it's";
    expect(vsacSafeText(s)).toBe(s);
  });

  it("repairs the real incident text: no dot, no nested quotes, ASCII only", () => {
    const out = vsacSafeText(INCIDENT);
    expect(out).not.toContain("·");
    expect(out).toContain("flagged by Auto Terminologist, Proactive Sweep.");
    expect(out).toContain('"Condition coverage for Hypertension"');
    expect(out).not.toContain('""');
    expect(isVsacSafe(out)).toBe(true);
    expect(isVsacSafe(INCIDENT)).toBe(false);
  });

  it("is idempotent, including on awkward input", () => {
    const inputs = [
      INCIDENT,
      '"A "B""',
      '""A"" "" "',
      "·· x ··",
      "café — “q” …",
      'a "b "c "d"" e" f',
    ];
    // plus a deterministic sweep of short strings over a small awkward alphabet
    const alphabet = ["a", " ", '"', "·", "“", ",", "("];
    for (let n = 0; n < 6; n++) {
      const stack = [""];
      for (let i = 0; i < alphabet.length ** n && n <= 5; i++) {
        let x = i;
        let s = "";
        for (let k = 0; k < n; k++) {
          s += alphabet[x % alphabet.length];
          x = Math.floor(x / alphabet.length);
        }
        stack.push(s);
      }
      inputs.push(...stack);
    }
    for (const s of inputs) {
      const once = vsacSafeText(s);
      expect(vsacSafeText(once)).toBe(once);
      expect(isVsacSafe(once)).toBe(true);
    }
  });
});

describe("vsacSafeName", () => {
  it("also drops hyphens, which VSAC refused in a value set name", () => {
    expect(vsacSafeName("High-Acuity ED Presentations")).toBe("High Acuity ED Presentations");
    expect(vsacSafeName("High–Acuity · ED")).toBe("High Acuity, ED");
  });

  it("lists exactly the characters VSAC rejects in a name", () => {
    expect([...VSAC_NAME_REJECTED_CHARS].sort()).toEqual([...'+*?:-|!";%'].sort());
    expect(VSAC_NAME_REJECTED_CHARS).toHaveLength(10);
  });

  it.each([
    ["plus", "Pain + fever", "Pain fever"],
    ["asterisk", "Pain * fever", "Pain fever"],
    ["question mark", "Fever?", "Fever"],
    ["colon", "Chest pain: acute", "Chest pain acute"],
    ["hyphen", "Low-grade fever", "Low grade fever"],
    ["pipe", "Cough | cold", "Cough cold"],
    ["exclamation mark", "Urgent!", "Urgent"],
    ["double quote", 'The "big" one', "The big one"],
    ["semicolon", "Pain; chest", "Pain chest"],
    ["percent", "Oxygen 95% saturation", "Oxygen 95 saturation"],
    ["curly quotes", "The “big” one", "The big one"],
    ["en dash (becomes a hyphen first)", "Chest–pain", "Chest pain"],
    ["two in a row", "A: - B", "A B"],
    ["at the ends", "- Pain! ", "Pain"],
    ["tight on both sides", "Pain-fever:chills", "Pain fever chills"],
  ])("replaces %s with a space and collapses the spaces", (_label, input, expected) => {
    expect(vsacSafeName(input)).toBe(expected);
  });

  it.each([...VSAC_NAME_REJECTED_CHARS])("never lets %j through", (ch) => {
    const out = vsacSafeName(`Alpha${ch}Beta ${ch} Gamma${ch}`);
    expect(out).toBe("Alpha Beta Gamma");
    expect(out).not.toContain(ch);
  });

  it("keeps parentheses, commas, apostrophes, ampersands, slashes, periods, digits and letters", () => {
    expect(vsacSafeName("Crohn's disease (Regional enteritis), A/B & C. Type 2")).toBe(
      "Crohn's disease (Regional enteritis), A/B & C. Type 2",
    );
    expect(vsacSafeName("Pain (finding)")).toBe("Pain (finding)");
  });

  it("is idempotent, ASCII-safe, and leaves the other fields to vsacSafeText (a hyphen is fine there)", () => {
    for (const input of ["High-Acuity: ED | Chest pain!", "Sepsis (disorder); 100%", "A — B"]) {
      const once = vsacSafeName(input);
      expect(vsacSafeName(once)).toBe(once);
      expect(isVsacSafe(once)).toBe(true);
    }
    expect(vsacSafeText("Low-grade fever: 38%; see note")).toBe("Low-grade fever: 38%; see note");
  });

  it("is a no-op for a name that already has none of the characters", () => {
    expect(vsacSafeName("Chest pain")).toBe("Chest pain");
    expect(vsacSafeName("")).toBe("");
  });
});

describe("isVsacSafe / findVsacUnsafeChar", () => {
  it("accepts printable ASCII, tab and line breaks; rejects everything else", () => {
    expect(isVsacSafe("")).toBe(true);
    expect(isVsacSafe("Plain text, with (punctuation) & 'quotes'.")).toBe(true);
    expect(isVsacSafe("a\tb\nc")).toBe(true);
    expect(isVsacSafe("a·b")).toBe(false);
    expect(isVsacSafe("café")).toBe(false);
    expect(isVsacSafe("a b")).toBe(false);
    expect(isVsacSafe("“q”")).toBe(false);
    expect(isVsacSafe("a\u0000b")).toBe(false);
  });
  it("locates the first bad character", () => {
    expect(findVsacUnsafeChar("abc · d")).toEqual({ char: "·", index: 4 });
    expect(findVsacUnsafeChar("abc")).toBeNull();
  });
});

describe("describeVsacUnsafeText", () => {
  it("names the field, the character and its 1-based position", () => {
    const focus = `${"x".repeat(186)}· tail`;
    expect(describeVsacUnsafeText({ title: "Fine", purpose: { clinical_focus: focus } })).toEqual([
      "Clinical focus contains a character VSAC rejects: '·' (U+00B7) at position 187.",
    ]);
  });
  it("checks the title and all four purpose fields, after trimming", () => {
    const out = describeVsacUnsafeText({
      title: "T–x",
      purpose: {
        clinical_focus: "ok",
        data_element_scope: "sé",
        inclusion_criteria: "    ok  ",
        exclusion_criteria: "…",
      },
    });
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(
      /^Title contains a character VSAC rejects: '–' \(U\+2013\) at position 2\./,
    );
    expect(out[1]).toMatch(/^Data element scope /);
    expect(out[2]).toMatch(/^Exclusion criteria /);
  });
  it("is empty for safe text and for missing fields", () => {
    expect(describeVsacUnsafeText({})).toEqual([]);
    expect(describeVsacUnsafeText({ title: "A", purpose: { clinical_focus: "b" } })).toEqual([]);
  });
});

describe("vsacSafeTextPatch", () => {
  it("returns only what changes, and nothing for text that is already safe", () => {
    expect(vsacSafeTextPatch({ title: "Fine", purpose: { clinical_focus: "ok" } })).toEqual({});
    expect(
      vsacSafeTextPatch({
        title: "A · B",
        purpose: { clinical_focus: "x · y", data_element_scope: "ok" },
      }),
    ).toEqual({
      title: "A, B",
      purpose: { clinical_focus: "x, y", data_element_scope: "ok" },
    });
  });
});
