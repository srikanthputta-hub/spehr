import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  CHARACTER_OPTIONS,
  CHRONIC_OPTIONS,
  DURATION_OPTIONS,
  FAMILY_OPTIONS,
} from "@/lib/intake-record";
import { Checks, Field, FieldGroup, FormSection, Select } from "../fields";
import { TerminologyCombobox } from "../TerminologyCombobox";
import { Choice, type SectionProps } from "./PatientSections";

const SEVERITY = Array.from({ length: 11 }, (_, i) => i);

/** How the present illness began and what it is like. */
export function IllnessSection({ intake, patch }: SectionProps) {
  return (
    <FormSection id="admit-illness" title="History of present illness">
      <Field label="Onset">
        <Input
          value={intake.hpiOnset}
          onChange={(e) => patch({ hpiOnset: e.target.value })}
          placeholder="e.g. 2 hours ago"
        />
      </Field>
      <Field label="Location and radiation">
        <Input
          value={intake.hpiLocation}
          onChange={(e) => patch({ hpiLocation: e.target.value })}
        />
      </Field>
      <Field label="Course">
        <Choice
          value={intake.hpiDuration}
          options={DURATION_OPTIONS}
          onChange={(hpiDuration) => patch({ hpiDuration })}
        />
      </Field>
      <Field label="Severity, 0 to 10">
        <Select
          value={intake.hpiSeverity ?? ""}
          onChange={(e) =>
            patch({ hpiSeverity: e.target.value === "" ? null : Number(e.target.value) })
          }
        >
          <option value="">Not recorded</option>
          {SEVERITY.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
      </Field>
      <Field label="Worse with" className="col-span-2">
        <Input
          value={intake.hpiAggravating}
          onChange={(e) => patch({ hpiAggravating: e.target.value })}
        />
      </Field>
      <Field label="Better with" className="col-span-2">
        <Input
          value={intake.hpiAlleviating}
          onChange={(e) => patch({ hpiAlleviating: e.target.value })}
        />
      </Field>
      <FieldGroup label="Character" className="col-span-2 md:col-span-4">
        <Checks
          options={CHARACTER_OPTIONS}
          value={intake.hpiCharacter}
          onChange={(hpiCharacter) => patch({ hpiCharacter })}
        />
      </FieldGroup>
    </FormSection>
  );
}

/** Earlier illnesses and operations, and what runs in the family. */
export function PastHistorySection({ intake, patch }: SectionProps) {
  const added = intake.chronicIllnesses.filter(
    (c) => !(CHRONIC_OPTIONS as readonly string[]).includes(c),
  );
  return (
    <FormSection id="admit-history" title="Past medical and family history">
      <FieldGroup label="Chronic illnesses" className="col-span-2 md:col-span-4">
        <Checks
          options={[...CHRONIC_OPTIONS, ...added]}
          value={intake.chronicIllnesses}
          onChange={(chronicIllnesses) =>
            patch({
              chronicIllnesses,
              chronicIllnessCodes: (intake.chronicIllnessCodes ?? []).filter((c) =>
                chronicIllnesses.includes(c.display),
              ),
            })
          }
        />
        <TerminologyCombobox
          className="mt-1 max-w-md"
          label="Add another chronic illness"
          value=""
          onChange={() => {}}
          onSelect={(hit) => {
            if (intake.chronicIllnesses.includes(hit.display)) return;
            patch({
              chronicIllnesses: [...intake.chronicIllnesses, hit.display],
              chronicIllnessCodes: [...(intake.chronicIllnessCodes ?? []), hit],
            });
          }}
          sabs="SNOMEDCT_US"
          placeholder="Add another illness by name"
          clearOnSelect
        />
      </FieldGroup>
      <Field label="Operations, with year and complications" className="col-span-2">
        <Textarea
          rows={2}
          className="bg-surface"
          value={intake.priorSurgeries}
          onChange={(e) => patch({ priorSurgeries: e.target.value })}
        />
      </Field>
      <Field label="Earlier hospital stays" className="col-span-2">
        <Textarea
          rows={2}
          className="bg-surface"
          value={intake.pastHospitalizations}
          onChange={(e) => patch({ pastHospitalizations: e.target.value })}
        />
      </Field>
      <FieldGroup label="Illnesses of parents and siblings" className="col-span-2 md:col-span-4">
        <Checks
          options={FAMILY_OPTIONS}
          value={intake.familyConditions}
          onChange={(familyConditions) => patch({ familyConditions })}
        />
      </FieldGroup>
      <Field label="Family history, notes" className="col-span-2 md:col-span-4">
        <Textarea
          rows={2}
          className="bg-surface"
          value={intake.familyNotes}
          onChange={(e) => patch({ familyNotes: e.target.value })}
          placeholder="Relationship, age and illness"
        />
      </Field>
    </FormSection>
  );
}
