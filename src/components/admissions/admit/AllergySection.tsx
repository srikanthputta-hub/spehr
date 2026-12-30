import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ENV_ALLERGY_OPTIONS,
  type CodedConcept,
  type IntakeAllergy,
  type IntakeMed,
} from "@/lib/intake-record";
import { Checks, FieldGroup, FormSection } from "../fields";
import { TerminologyCombobox } from "../TerminologyCombobox";
import { Choice, type SectionProps } from "./PatientSections";

const FREQUENCIES = [
  "PO Daily",
  "PO BID",
  "PO TID",
  "PO QID",
  "PO QHS",
  "PO Q6H",
  "PO Q8H",
  "PRN",
  "IV Daily",
];

/** The row with this change; a code is kept only as long as the name is the one it was chosen for. */
function renamed<T extends { name: string; code?: CodedConcept }>(row: T, name: string): T {
  return { ...row, name, code: row.code?.display === name ? row.code : undefined };
}
const changed = <T,>(rows: T[], at: number, row: T): T[] =>
  rows.map((r, i) => (i === at ? row : r));
const without = <T,>(rows: T[], at: number): T[] => rows.filter((_, i) => i !== at);

function Remove({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="px-1.5"
      aria-label={`Remove ${what}`}
      onClick={onClick}
    >
      <X aria-hidden />
    </Button>
  );
}

/** What the patient does not tolerate, and what the patient takes at home. */
export function AllergySection({ intake, patch }: SectionProps) {
  const setAllergy = (i: number, row: IntakeAllergy) =>
    patch({ drugAllergies: changed(intake.drugAllergies, i, row) });
  const setMed = (i: number, row: IntakeMed) =>
    patch({ currentMeds: changed(intake.currentMeds, i, row) });

  return (
    <FormSection id="admit-allergies" title="Allergies and home medicines">
      <FieldGroup label="Drug allergies" className="col-span-2 md:col-span-4">
        {intake.drugAllergies.length === 0 && (
          <div className="flex flex-wrap items-center gap-x-4 text-sm">
            <span className="text-ink">
              {intake.noDrugAllergies ? "No known drug allergies (NKDA)" : "Not recorded"}
            </span>
            <label className="flex min-h-6 items-center gap-1.5 text-ink">
              <input
                type="checkbox"
                checked={!!intake.noDrugAllergies}
                onChange={(e) => patch({ noDrugAllergies: e.target.checked })}
                className="size-4 accent-[var(--teal)]"
              />
              Patient was asked: no known drug allergies
            </label>
          </div>
        )}
        {intake.drugAllergies.map((a, i) => (
          <div key={i} className="mb-1 grid grid-cols-[1fr_1fr_auto] items-center gap-2">
            <TerminologyCombobox
              label={`Drug ${i + 1}`}
              value={a.name}
              onChange={(name) => setAllergy(i, renamed(a, name))}
              onSelect={(hit) => setAllergy(i, { ...a, name: hit.display, code: hit })}
              sabs="RXNORM"
              placeholder="Drug"
            />
            <Input
              aria-label={`Reaction ${i + 1}`}
              value={a.reaction}
              onChange={(e) => setAllergy(i, { ...a, reaction: e.target.value })}
              placeholder="Reaction"
            />
            <Remove
              what={a.name || "this allergy"}
              onClick={() => patch({ drugAllergies: without(intake.drugAllergies, i) })}
            />
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-1"
          onClick={() =>
            patch({
              noDrugAllergies: false,
              drugAllergies: [...intake.drugAllergies, { name: "", reaction: "" }],
            })
          }
        >
          Add drug allergy
        </Button>
      </FieldGroup>
      <FieldGroup label="Environmental and food allergies" className="col-span-2 md:col-span-4">
        <Checks
          options={ENV_ALLERGY_OPTIONS}
          value={intake.envAllergies}
          onChange={(envAllergies) => patch({ envAllergies })}
        />
      </FieldGroup>
      <FieldGroup
        label="Medicines at home, with those bought without a prescription"
        className="col-span-2 md:col-span-4"
      >
        {intake.currentMeds.length === 0 && <p className="text-sm text-ink">Not recorded</p>}
        {intake.currentMeds.map((m, i) => (
          <div
            key={i}
            className="mb-1 grid grid-cols-[1fr_1fr_auto] items-center gap-2 md:grid-cols-[2fr_1fr_1fr_auto]"
          >
            <TerminologyCombobox
              className="col-span-3 md:col-span-1"
              label={`Medicine ${i + 1}`}
              value={m.name}
              onChange={(name) => setMed(i, renamed(m, name))}
              onSelect={(hit) => setMed(i, { ...m, name: hit.display, code: hit })}
              sabs="RXNORM"
              placeholder="Medicine"
            />
            <Input
              aria-label={`Dose ${i + 1}`}
              value={m.dose}
              onChange={(e) => setMed(i, { ...m, dose: e.target.value })}
              placeholder="Dose"
            />
            <Choice
              label={`How often ${i + 1}`}
              value={m.freq}
              // The sample data has other frequencies than the list; the one that is set stays a choice.
              options={
                !m.freq || FREQUENCIES.includes(m.freq) ? FREQUENCIES : [m.freq, ...FREQUENCIES]
              }
              onChange={(freq) => setMed(i, { ...m, freq })}
            />
            <Remove
              what={m.name || "this medicine"}
              onClick={() => patch({ currentMeds: without(intake.currentMeds, i) })}
            />
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-1"
          onClick={() =>
            patch({ currentMeds: [...intake.currentMeds, { name: "", dose: "", freq: "" }] })
          }
        >
          Add medicine
        </Button>
      </FieldGroup>
    </FormSection>
  );
}
