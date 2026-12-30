import type { ReactNode } from "react";
import {
  buildDischargeMarkdown,
  DEFAULT_FOLLOW_UP_DAYS,
  parseFollowUpDays,
} from "@/lib/discharge-narrative";
import { formatLengthOfStay } from "@/lib/invoices";
import { followUpDaysFor } from "../../../supabase/functions/_shared/operations-uses";
import type { AllergyRow, CensusPatient, DischargeChart } from "./useDischargeChart";

const is = (status: string | null, ...words: string[]) =>
  words.includes((status ?? "").toLowerCase());

/** The text of the summary, built from the chart by the same rules as the one the discharge stores. */
function narrativeOf(
  patient: CensusPatient,
  chart: DischargeChart,
  allergies: AllergyRow[],
): string {
  const { clinicianNote, extras } = chart;
  const text = buildDischargeMarkdown(
    patient,
    chart.meds.filter((m) => is(m.status, "administered")),
    chart.labs.filter((l) => is(l.status, "resulted", "reported")),
    allergies.map((a) => ({
      substance: a.substance,
      reaction: a.reaction,
      severity: a.severity,
      category: null,
      substance_rxcui: a.substance_rxcui ?? null,
      substance_snomed: a.substance_snomed ?? null,
    })),
    chart.imaging,
    chart.procedures,
    clinicianNote,
    chart.vitals,
    chart.valueSets,
    // Only a follow-up rule that matches changes the interval.
    extras.followUp
      ? followUpDaysFor(extras.followUp, parseFollowUpDays(clinicianNote), DEFAULT_FOLLOW_UP_DAYS)
      : DEFAULT_FOLLOW_UP_DAYS,
    extras,
  );
  // The document says itself, above and below the text, that it is a draft nobody reviewed.
  return text.replace(/^_AI-generated draft.*_$/m, "");
}

/** The discharge summary of a stay with its disposition and the lines to sign on. */
export function DischargeNarrative({
  patient,
  name,
  chart,
  allergies,
}: {
  patient: CensusPatient;
  name: string;
  chart: DischargeChart;
  allergies: AllergyRow[];
}) {
  // Who ordered last signs; the simulation's own orders name nobody.
  const physician =
    chart.meds
      .map((m) => m.ordered_by?.trim())
      .filter((by) => by && by.toLowerCase() !== "auto doc")
      .at(-1) ?? patient.primary_care_physician;
  return (
    <>
      <Markdown text={narrativeOf(patient, chart, allergies)} />
      <p className="mt-4 border-t border-line pt-2">
        <span className="text-ink-2">Disposition: </span>
        {patient.discharge_time
          ? `Discharged. Length of stay ${formatLengthOfStay(patient.admission_time, patient.discharge_time)}`
          : "Still admitted"}
      </p>
      <div data-keep-together="" className="mt-6 grid grid-cols-2 gap-8">
        {[
          [
            physician ?? "Attending physician not recorded",
            "Attending physician, signature and date",
          ],
          [name, "Patient or representative, signature and date"],
        ].map(([who, line]) => (
          <div key={line}>
            <p>{who}</p>
            <p className="mt-8 border-t border-line-strong pt-1 text-xs text-ink-2">{line}</p>
          </div>
        ))}
      </div>
    </>
  );
}

/** Bold and italic inside a line; everything else as it is written. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|_[^_]+_)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^_[^_]+_$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

/** The little Markdown the summary uses: headings, lists, warnings and paragraphs. */
function Markdown({ text }: { text: string }) {
  const kindOf = (line: string) =>
    line.startsWith("> ") ? "warning" : line.startsWith("- ") ? "list" : "text";
  // Neighbouring list or warning lines belong together.
  const blocks: { kind: string; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const kind = line ? kindOf(line) : "gap";
    const last = blocks.at(-1);
    if (kind !== "text" && last?.kind === kind) last.lines.push(line);
    else blocks.push({ kind, lines: [line] });
  }
  return (
    <div className="space-y-1.5">
      {blocks.map(({ kind, lines }, i) => {
        if (kind === "gap") return null;
        if (kind === "list")
          return (
            <ul key={i} className="list-disc space-y-0.5 pl-5">
              {lines.map((l, k) => (
                <li key={k}>{inline(l.slice(2))}</li>
              ))}
            </ul>
          );
        if (kind === "warning")
          return (
            <div key={i} className="border-l-4 border-warning bg-warning-soft px-3 py-1.5">
              {lines.map((l, k) => (
                <p key={k} className={k === 0 ? "font-semibold" : "pl-3"}>
                  {inline(l.slice(2).replace(/^-\s*/, ""))}
                </p>
              ))}
            </div>
          );
        const heading = lines[0].match(/^\*\*(.+)\*\*$/);
        return heading ? (
          <h2 key={i} className="border-b border-line pt-3 text-base font-semibold">
            {heading[1]}
          </h2>
        ) : (
          <p key={i}>{inline(lines[0])}</p>
        );
      })}
    </div>
  );
}
