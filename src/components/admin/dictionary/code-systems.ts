/** A row of `medical_terminology`. */
export interface DictEntry {
  id: string;
  code_system: string;
  code: string;
  display: string;
  category: string | null;
  description: string | null;
  status: string;
}

export const CODE_SYSTEMS = ["ICD-10", "SNOMED CT", "LOINC", "RxNorm", "VSAC"] as const;

/** What each code system is for, in a few words. */
export const SYSTEM_USE: Record<string, string> = {
  "ICD-10": "Diagnoses and symptoms",
  "SNOMED CT": "Clinical findings and procedures",
  LOINC: "Laboratory tests and observations",
  RxNorm: "Medications and doses",
  CPT: "Procedures",
  VSAC: "Value sets",
};

/** Entries whose name matches one of the words, the way the record writes them: "Glucose" finds "Glucose, blood". */
export function entriesNamed(entries: DictEntry[], names: string[]): DictEntry[] {
  const wanted = names.filter(Boolean).map((n) => n.toLowerCase());
  return entries.filter((e) => {
    const display = e.display?.toLowerCase();
    return (
      !!display && wanted.some((n) => display.includes(n) || n.includes(display.split(" ")[0]))
    );
  });
}

/** The value sets named at the end of an alert's text: "… · Value Sets: Penicillin Class Drugs, NSAIDs [rule]". */
export function valueSetsIn(text: string | null | undefined): string[] {
  const m = /·\s*Value Sets:\s*([^[]+?)(?:\s*\[|$)/.exec(text ?? "");
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
}
