/**
 * Search inside one patient's chart. Pure: the caller loads the rows, this turns them into entries and matches them, so
 * the rules are testable. Every word of the query must appear, in any order and any case.
 */

export type ChartSection =
  "Results" | "Imaging" | "Notes" | "Medications" | "Problems" | "Allergies" | "History";

/** The chart tab an entry opens. */
export type ChartSearchTab = "diagnostics" | "providernotes" | "medications" | "history";

export interface ChartEntry {
  id: string;
  section: ChartSection;
  tab: ChartSearchTab;
  title: string;
  detail: string;
  at: string | null;
}

export interface ChartRows {
  patient: {
    chief_complaint: string | null;
    diagnosis: string | null;
    allergies: string | null;
    environmental_allergies: string | null;
    past_medical_history: string | null;
    past_surgical_history: string | null;
    family_history: string | null;
    current_medications: string | null;
    admission_time: string | null;
  };
  labs: {
    id: string;
    test_type: string | null;
    result_value: string | null;
    created_at: string | null;
  }[];
  meds: {
    id: string;
    medication_name: string | null;
    drug_name: string | null;
    medication: string | null;
    dose: string | null;
    route: string | null;
    status: string | null;
    administered_at: string | null;
    created_at: string | null;
  }[];
  notes: {
    id: string;
    note_type: string | null;
    author_name: string | null;
    content: string | null;
    signed_at: string | null;
  }[];
  imaging: {
    id: string;
    exam_type: string | null;
    impression: string | null;
    report_text: string | null;
    status: string | null;
    resulted_at: string | null;
    ordered_at: string | null;
  }[];
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

export function chartEntries(rows: ChartRows): ChartEntry[] {
  const out: ChartEntry[] = [];
  const p = rows.patient;
  const problem = (id: string, title: string | null, detail: string) => {
    if (title?.trim())
      out.push({
        id,
        section: "Problems",
        tab: "history",
        title: title.trim(),
        detail,
        at: p.admission_time,
      });
  };
  problem("p-dx", p.diagnosis, "Diagnosis");
  if (p.chief_complaint !== p.diagnosis) problem("p-cc", p.chief_complaint, "Chief complaint");

  const field = (section: ChartSection, id: string, text: string | null, detail: string) => {
    if (text?.trim())
      out.push({ id, section, tab: "history", title: text.trim(), detail, at: null });
  };
  field("Allergies", "a-drug", p.allergies, "Drug allergies");
  field("Allergies", "a-env", p.environmental_allergies, "Environmental and food allergies");
  field("History", "h-pmh", p.past_medical_history, "Past medical history");
  field("History", "h-psh", p.past_surgical_history, "Surgical history");
  field("History", "h-fam", p.family_history, "Family history");
  field("Medications", "h-home", p.current_medications, "Home medications");

  for (const l of rows.labs)
    out.push({
      id: `l-${l.id}`,
      section: "Results",
      tab: "diagnostics",
      title: l.test_type ?? "Lab result",
      detail: l.result_value ?? "",
      at: l.created_at,
    });
  for (const i of rows.imaging)
    out.push({
      id: `i-${i.id}`,
      section: "Imaging",
      tab: "diagnostics",
      title: i.exam_type ?? "Imaging",
      detail: join(i.impression ?? i.status, i.report_text),
      at: i.resulted_at ?? i.ordered_at,
    });
  for (const m of rows.meds)
    out.push({
      id: `m-${m.id}`,
      section: "Medications",
      tab: "medications",
      title: m.medication_name ?? m.drug_name ?? m.medication ?? "Medication",
      detail: join(m.dose, m.route, m.status),
      at: m.administered_at ?? m.created_at,
    });
  for (const n of rows.notes)
    out.push({
      id: `n-${n.id}`,
      section: "Notes",
      tab: "providernotes",
      title: join(n.note_type ?? "Note", n.author_name),
      detail: n.content ?? "",
      at: n.signed_at,
    });
  return out;
}

export function searchChart(entries: ChartEntry[], query: string): ChartEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return entries.filter((e) => {
    const text = `${e.section} ${e.title} ${e.detail}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The part of a long text around the first word found, for one line in the results list. */
export function excerpt(text: string, query: string, max = 110): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const lower = flat.toLowerCase();
  const hits = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => lower.indexOf(w))
    .filter((i) => i >= 0);
  const start = Math.max(0, (hits.length ? Math.min(...hits) : 0) - 30);
  const end = Math.min(flat.length, start + max);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}
