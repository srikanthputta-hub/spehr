import { useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AdmitInput, AdmitResult } from "@/lib/admit-patient";
import { autoFillIntake, blankIntake, type IntakeRecord } from "@/lib/intake-record";
import type { CodeStatus } from "@/lib/patients";
import { PatientSearch } from "../PatientSearch";
import { Field, FieldGroup, FormSection, Select } from "../fields";
import { TerminologyCombobox } from "../TerminologyCombobox";
import { AllergySection } from "./AllergySection";
import { IllnessSection, PastHistorySection } from "./HistorySections";
import { ContactSection, PatientSection } from "./PatientSections";

const SECTIONS = [
  ["admit-patient", "Patient"],
  ["admit-visit", "Visit"],
  ["admit-allergies", "Allergies and home medicines"],
  ["admit-contact", "Contact and coverage"],
  ["admit-illness", "History of present illness"],
  ["admit-history", "Past medical and family history"],
];
const CODE_STATUSES: CodeStatus[] = ["Full Code", "DNR", "DNI", "Comfort"];

/** What stops an admission, with the name of the field to go to. Null when everything required is there. */
function problemOf(intake: IntakeRecord, mrn: string): [field: string, message: string] | null {
  if (!intake.lastName.trim()) return ["lastName", "Last name is required."];
  if (!intake.firstName.trim()) return ["firstName", "First name is required."];
  if (!intake.age && !intake.dob) return ["age", "Age or date of birth is required."];
  if (!Number.isFinite(intake.age) || intake.age < 0 || intake.age > 120)
    return ["age", "Age must be 0 to 120."];
  if (!intake.sex) return ["sex", "Biological sex is required."];
  if (mrn && !/^MRN-[A-Za-z0-9-]{3,20}$/.test(mrn))
    return ["mrn", "The MRN must look like MRN-XXXXXX."];
  if (intake.chiefComplaint.trim().length < 2)
    return ["chiefComplaint", "Chief complaint is required."];
  return null;
}

/** The registration form of an admission: one page in sections, with the actions always in reach. */
export function AdmitForm({
  facility,
  initialBed = "",
  openBeds,
  onOpenChart,
  onCancel,
  onSubmit,
}: {
  facility: string;
  initialBed?: string;
  /** The beds that were free when they were last read, offered while the bed is typed. */
  openBeds: string[];
  onOpenChart: (mrn: string) => void;
  onCancel: () => void;
  onSubmit: (input: AdmitInput) => Promise<AdmitResult>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [intake, setIntake] = useState<IntakeRecord>(blankIntake);
  const [code, setCode] = useState<CodeStatus>("Full Code");
  const [room, setRoom] = useState(initialBed);
  const [mrn, setMrn] = useState("");
  const [freeBeds, setFreeBeds] = useState<string[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (change: Partial<IntakeRecord>) => setIntake((old) => ({ ...old, ...change }));

  const fillSample = () => {
    setIntake(
      autoFillIntake({
        firstName: intake.firstName || undefined,
        lastName: intake.lastName || undefined,
        age: intake.age || undefined,
        dob: intake.dob || undefined,
        sex: intake.sex || undefined,
        chiefComplaint: intake.chiefComplaint || undefined,
      }),
    );
    toast.success("Sample data filled in", { description: "Made-up answers in every section." });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = problemOf(intake, mrn.trim());
    setError(problem?.[1] ?? null);
    if (problem) {
      const field = formRef.current?.elements.namedItem(problem[0]);
      if (field instanceof HTMLElement) field.focus();
      return;
    }
    setSubmitting(true);
    setFreeBeds(null);
    const age = Math.floor(intake.age);
    const result = await onSubmit({
      name: `${intake.firstName.trim()} ${intake.lastName.trim()}`,
      age,
      gender: intake.sex === "Female" ? "F" : "M",
      room,
      code_status: code,
      diagnosis: intake.chiefComplaint.trim(),
      mrn: mrn.trim() || undefined,
      intake: { ...intake, age },
    });
    setSubmitting(false);
    if (result.ok) return;
    setError(result.error ?? "The patient was not admitted.");
    if (result.freeBeds) {
      setFreeBeds(result.freeBeds);
      document.getElementById("admit-visit")?.scrollIntoView({ block: "start" });
    }
  };

  const section = { intake, patch };
  return (
    <>
      {/* Outside the form: Enter in the search must not admit anybody. */}
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-2">
        <div className="w-full max-w-md">
          <PatientSearch
            facility={facility}
            none="Register the patient below."
            onChoose={(p) => onOpenChart(p.mrn)}
          />
        </div>
        <p className="max-w-xl text-xs text-ink-2">
          Look first whether the patient is already on record. Choosing one opens the chart.
        </p>
      </div>
      <form
        ref={formRef}
        aria-label="Admit patient"
        noValidate
        onSubmit={submit}
        className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)]"
      >
        <nav aria-label="Sections of the form" className="hidden border-r border-line lg:block">
          <ul className="sticky top-[var(--sim-strip-h)] py-2 text-sm">
            {SECTIONS.map(([id, title]) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className="block px-3 py-1 text-ink hover:bg-surface-3"
                  onClick={(e) => {
                    // The address stays as it is: it holds the tab and the bed.
                    e.preventDefault();
                    document.getElementById(id)?.scrollIntoView({ block: "start" });
                  }}
                >
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="max-w-6xl min-w-0 border-r border-line">
          <PatientSection {...section} mrn={mrn} setMrn={setMrn} />
          <FormSection id="admit-visit" title="Visit">
            <Field
              label="Chief complaint, in the patient's own words"
              required
              htmlFor="admit-complaint"
              className="col-span-2"
              hint={
                intake.chiefComplaintCode &&
                `Coded as ${intake.chiefComplaintCode.system} ${intake.chiefComplaintCode.code}`
              }
            >
              <TerminologyCombobox
                id="admit-complaint"
                name="chiefComplaint"
                value={intake.chiefComplaint}
                onChange={(text) =>
                  patch({
                    chiefComplaint: text,
                    chiefComplaintCode:
                      text === intake.chiefComplaintCode?.display
                        ? intake.chiefComplaintCode
                        : undefined,
                  })
                }
                onSelect={(hit) => patch({ chiefComplaint: hit.display, chiefComplaintCode: hit })}
                sabs="SNOMEDCT_US"
                placeholder="e.g. Severe chest pain for the last two hours"
              />
            </Field>
            <Field
              label="Room and bed"
              hint={openBeds.length > 0 ? `${openBeds.length} free` : undefined}
            >
              <Input
                list="admit-open-beds"
                autoComplete="off"
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                placeholder="Any free bed"
              />
              <datalist id="admit-open-beds">
                {openBeds.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </Field>
            <Field label="Code status">
              <Select value={code} onChange={(e) => setCode(e.target.value as CodeStatus)}>
                {CODE_STATUSES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
            {freeBeds && (
              <FieldGroup label="Choose a free bed" className="col-span-2 md:col-span-4">
                {freeBeds.length === 0 && <p className="text-sm">No bed is free right now.</p>}
                <div className="flex flex-wrap gap-1">
                  {freeBeds.map((b) => (
                    <Button
                      type="button"
                      key={b}
                      size="sm"
                      variant={room === b ? "default" : "outline"}
                      aria-pressed={room === b}
                      onClick={() => setRoom(b)}
                    >
                      {b}
                    </Button>
                  ))}
                </div>
              </FieldGroup>
            )}
          </FormSection>
          <AllergySection {...section} />
          <ContactSection {...section} />
          <IllnessSection {...section} />
          <PastHistorySection {...section} />

          <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 md:bottom-0 flex flex-wrap items-center gap-2 border-t border-line-strong bg-surface px-3 py-2">
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? "Admitting…" : "Admit patient"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={fillSample}>
              Fill sample data
            </Button>
            {error ? (
              <p role="alert" className="text-sm font-semibold text-critical">
                {error}
              </p>
            ) : (
              <p className="text-xs text-ink-2">
                <span className="font-semibold text-critical">*</span> Required
              </p>
            )}
          </div>
        </div>
      </form>
    </>
  );
}
