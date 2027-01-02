import { useEffect, useRef, useState } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { AlertTriangle, ChevronDown, Loader2, Plus, UserPlus, Wand2, X } from "lucide-react";
import { toast } from "sonner";
import { type CodeStatus } from "@/lib/patients";
import { analyzeNarrative, loadDictionary, type NlpResult } from "@/lib/nlp-engine";
import {
  autoFillIntake,
  blankIntake,
  CHARACTER_OPTIONS,
  CHRONIC_OPTIONS,
  DURATION_OPTIONS,
  ENV_ALLERGY_OPTIONS,
  FAMILY_OPTIONS,
  GENDER_IDENTITY_OPTIONS,
  RELATIONSHIP_OPTIONS,
  SEX_OPTIONS,
  type IntakeRecord,
} from "@/lib/intake-record";
import { ageFromDob } from "@/lib/synthetic-person";
import type { AdmitInput, AdmitResult } from "@/lib/admit-patient";
import { TerminologyCombobox } from "@/components/admissions/TerminologyCombobox";
import type { TerminologyHit } from "@/lib/terminology-search";

export type { AdmitInput };

export function AdmitPatientModal({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (input: AdmitInput) => Promise<AdmitResult>;
}) {
  const [intake, setIntake] = useState<IntakeRecord>(() => blankIntake());
  const [code, setCode] = useState<CodeStatus>("Full Code");
  const [room, setRoom] = useState("");
  const [mrn, setMrn] = useState("");
  const [freeBeds, setFreeBeds] = useState<string[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const errRef = useRef<HTMLDivElement>(null);
  const bedsRef = useRef<HTMLDivElement>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [nlp, setNlp] = useState<NlpResult | null>(null);
  const [, setSuggestedLabs] = useState<string[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({
    demo: true,
    cc: true,
    hpi: false,
    pmh: false,
    allergies: false,
    family: false,
  });

  void analyzing;

  // The form is longer than the dialog: a refusal at its end must not stay out of sight below the footer.
  useEffect(() => {
    if (err) showInDialog(errRef.current);
  }, [err, attempt]);
  useEffect(() => {
    if (freeBeds) showInDialog(bedsRef.current);
  }, [freeBeds]);

  const patch = (p: Partial<IntakeRecord>) => setIntake((s) => ({ ...s, ...p }));
  const toggleSection = (k: string) => setOpen((s) => ({ ...s, [k]: !s[k] }));
  const toggleInArray = (arr: string[], v: string) =>
    arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];

  const handleAutoFill = () => {
    const filled = autoFillIntake({
      firstName: intake.firstName || undefined,
      lastName: intake.lastName || undefined,
      age: intake.age || undefined,
      dob: intake.dob || undefined,
      sex: intake.sex || undefined,
      chiefComplaint: intake.chiefComplaint || undefined,
      narrative: intake.narrative || undefined,
    });
    setIntake(filled);
    setOpen({ demo: true, cc: true, hpi: true, pmh: true, allergies: true, family: true });
    toast.success("Intake auto-filled", {
      description: "Review fields, then click Admit Patient.",
    });
  };

  const runAnalyze = async () => {
    const text = intake.narrative.trim();
    if (text.length < 6) {
      toast.error("Enter a longer narrative to analyze");
      return;
    }
    setAnalyzing(true);
    try {
      const dict = await loadDictionary();
      const result = analyzeNarrative(text, dict);
      setNlp(result);
      if (!intake.chiefComplaint.trim() && result.chiefComplaint)
        patch({ chiefComplaint: result.chiefComplaint });
      setSuggestedLabs(result.suggestedLabs.map((l) => `${l.display} (LOINC ${l.code})`));
      toast.success("NLP analysis complete", {
        description: `${result.matches.length} concept${result.matches.length === 1 ? "" : "s"} extracted`,
      });
    } catch (e) {
      toast.error("NLP analysis failed", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setAnalyzing(false);
    }
  };
  void runAnalyze;

  const handle = async (e: React.FormEvent) => {
    e.preventDefault();
    setAttempt((n) => n + 1);
    setErr(null);
    const first = intake.firstName.trim();
    const last = intake.lastName.trim();
    if (first.length < 1) {
      setErr("First name is required.");
      setOpen((s) => ({ ...s, demo: true }));
      return;
    }
    if (last.length < 1) {
      setErr("Last name is required.");
      setOpen((s) => ({ ...s, demo: true }));
      return;
    }
    const ageNum = Number(intake.age);
    if (!intake.age && !intake.dob) {
      setErr("Age or date of birth is required.");
      setOpen((s) => ({ ...s, demo: true }));
      return;
    }
    if (!Number.isFinite(ageNum) || ageNum < 0 || ageNum > 120) {
      setErr("Age must be 0–120.");
      setOpen((s) => ({ ...s, demo: true }));
      return;
    }
    if (!intake.sex) {
      setErr("Biological sex is required.");
      setOpen((s) => ({ ...s, demo: true }));
      return;
    }
    if (intake.chiefComplaint.trim().length < 2) {
      setErr("Chief complaint is required.");
      setOpen((s) => ({ ...s, cc: true }));
      return;
    }
    if (mrn && !/^MRN-[A-Za-z0-9-]{3,20}$/.test(mrn.trim())) {
      setErr("MRN must look like 'MRN-XXXXXX'.");
      return;
    }
    setSubmitting(true);
    setFreeBeds(null);
    const result = await onSubmit({
      name: `${first} ${last}`,
      age: Math.floor(ageNum),
      gender: intake.sex === "Female" ? "F" : "M",
      room,
      code_status: code,
      diagnosis: intake.chiefComplaint.trim(),
      mrn: mrn.trim() || undefined,
      nlp: nlp ?? undefined,
      intake: { ...intake, age: Math.floor(ageNum) },
    });
    setSubmitting(false);
    if (result.ok) return onClose();
    setErr(result.error ?? "The patient was not admitted.");
    if (result.freeBeds) {
      setFreeBeds(result.freeBeds);
      setOpen((s) => ({ ...s, demo: true }));
    }
  };

  return (
    <ModalDialog
      title="Admission Case History: New Patient"
      icon={<UserPlus className="h-4 w-4 text-teal" />}
      size="4xl"
      onClose={onClose}
      onSubmit={handle}
      bodyClassName="space-y-3 pb-3"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border bg-background px-3 h-9 text-xs font-medium hover:bg-secondary transition"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleAutoFill}
            className="inline-flex items-center gap-1.5 rounded-md border border-teal/40 bg-[var(--teal-soft)] text-teal hover:bg-[var(--teal)]/10 px-3 h-9 text-xs font-semibold transition"
            title="Populate plausible mock data into every field"
          >
            <Wand2 className="h-3.5 w-3.5" /> Auto-Fill
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-md bg-teal-fill hover:bg-teal-fill/90 text-white px-4 h-9 text-xs font-semibold shadow-sm transition disabled:opacity-60"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <UserPlus className="h-3.5 w-3.5" />
            )}
            Admit Patient
          </button>
        </>
      }
    >
      <p className="text-xs text-muted-foreground">
        <span className="font-bold text-red-600">*</span> Required. Grey text is an example, not a
        value.
      </p>
      <Section
        title="1 · Patient Demographics (Administrative & Identity)"
        open={open.demo}
        onToggle={() => toggleSection("demo")}
      >
        <div className="grid grid-cols-12 gap-3">
          <Field label="First Name" required className="col-span-6 sm:col-span-4">
            <Input
              value={intake.firstName}
              onChange={(v) => patch({ firstName: v })}
              placeholder="e.g. John"
            />
          </Field>
          <Field label="Last Name" required className="col-span-6 sm:col-span-4">
            <Input
              value={intake.lastName}
              onChange={(v) => patch({ lastName: v })}
              placeholder="e.g. Doe"
            />
          </Field>
          <Field label="Age" required className="col-span-6 sm:col-span-2">
            <Input
              value={String(intake.age || "")}
              onChange={(v) => {
                const age = Number(v.replace(/[^\d]/g, "")) || 0;
                // A date of birth that no longer agrees with the typed age is cleared, not kept.
                patch({ age, dob: ageFromDob(intake.dob) === age ? intake.dob : "" });
              }}
              placeholder="e.g. 65"
            />
          </Field>
          <Field label="Date of Birth" className="col-span-6 sm:col-span-2">
            <input
              type="date"
              value={intake.dob}
              onChange={(e) => {
                const dob = e.target.value;
                patch({ dob, age: ageFromDob(dob) ?? intake.age });
              }}
              className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal"
            />
          </Field>
          <Field label="Biological Sex" required className="col-span-6 sm:col-span-3">
            <Select
              value={intake.sex}
              onChange={(v) => patch({ sex: v as IntakeRecord["sex"] })}
              options={["", ...SEX_OPTIONS]}
              placeholder="Select…"
            />
          </Field>
          <Field label="Gender Identity" className="col-span-6 sm:col-span-3">
            <Select
              value={intake.genderIdentity}
              onChange={(v) => patch({ genderIdentity: v as IntakeRecord["genderIdentity"] })}
              options={["", ...GENDER_IDENTITY_OPTIONS]}
              placeholder="Select…"
            />
          </Field>
          <Field label="Phone" className="col-span-6 sm:col-span-3">
            <Input
              value={intake.phone}
              onChange={(v) => patch({ phone: v })}
              placeholder="e.g. (555) 123-4567"
            />
          </Field>
          <Field label="Occupation" className="col-span-6 sm:col-span-3">
            <Input
              value={intake.occupation}
              onChange={(v) => patch({ occupation: v })}
              placeholder="e.g. Teacher"
            />
          </Field>
          <Field label="Address" className="col-span-12">
            <Input
              value={intake.address}
              onChange={(v) => patch({ address: v })}
              placeholder="e.g. 123 Main St, Springfield"
            />
          </Field>
          <Field label="Emergency Contact Name" className="col-span-6 sm:col-span-4">
            <Input
              value={intake.emergencyName}
              onChange={(v) => patch({ emergencyName: v })}
              placeholder="e.g. Jane Doe"
            />
          </Field>
          <Field label="Relationship" className="col-span-6 sm:col-span-3">
            <Select
              value={intake.emergencyRelationship}
              onChange={(v) =>
                patch({ emergencyRelationship: v as IntakeRecord["emergencyRelationship"] })
              }
              options={["", ...RELATIONSHIP_OPTIONS]}
              placeholder="Select…"
            />
          </Field>
          <Field label="Emergency Phone" className="col-span-12 sm:col-span-5">
            <Input
              value={intake.emergencyPhone}
              onChange={(v) => patch({ emergencyPhone: v })}
              placeholder="e.g. (555) 987-6543"
            />
          </Field>
          <Field label="Insurance Provider" className="col-span-6 sm:col-span-4">
            <Select
              value={intake.insuranceProvider}
              onChange={(v) => patch({ insuranceProvider: v })}
              options={[
                "",
                "Blue Cross Blue Shield",
                "Aetna",
                "UnitedHealthcare",
                "Cigna",
                "Humana",
                "Kaiser Permanente",
                "Medicare",
                "Medicaid",
                "Self-Pay",
                "Other",
              ]}
              placeholder="Select…"
            />
          </Field>
          <Field label="Policy #" className="col-span-6 sm:col-span-3">
            <Input
              value={intake.insurancePolicy}
              onChange={(v) => patch({ insurancePolicy: v })}
              placeholder="e.g. POL-123456"
            />
          </Field>
          <Field label="Primary Care Physician" className="col-span-6 sm:col-span-3">
            <Input
              value={intake.pcp}
              onChange={(v) => patch({ pcp: v })}
              placeholder="e.g. Dr. Reyes, MD"
            />
          </Field>
          <Field label="Guarantor" className="col-span-6 sm:col-span-2">
            <Input
              value={intake.guarantor}
              onChange={(v) => patch({ guarantor: v })}
              placeholder="e.g. Self"
            />
          </Field>
          <Field label="Room / Bed" className="col-span-6 sm:col-span-3">
            <Input value={room} onChange={(v) => setRoom(v)} placeholder="Any free bed" />
          </Field>
          {freeBeds && (
            <div ref={bedsRef} className="col-span-12">
              <FieldGroup label="Choose a free bed">
                {freeBeds.length === 0 ? (
                  <p className="text-xs">No bed is free right now.</p>
                ) : (
                  <ChipGroup options={freeBeds} value={[room]} onToggle={setRoom} />
                )}
              </FieldGroup>
            </div>
          )}
          <Field label="Code Status" className="col-span-6 sm:col-span-3">
            <Select
              value={code}
              onChange={(v) => setCode(v as CodeStatus)}
              options={["Full Code", "DNR", "DNI", "Comfort"]}
            />
          </Field>
          <Field label="MRN (optional)" className="col-span-12 sm:col-span-6">
            <Input
              value={mrn}
              onChange={(v) => setMrn(v)}
              placeholder="Assigned automatically if blank"
            />
          </Field>
        </div>
      </Section>

      <Section
        title="2 · Chief Complaint (CC) — Patient's Own Words"
        required
        open={open.cc}
        onToggle={() => toggleSection("cc")}
      >
        <TerminologyCombobox
          value={intake.chiefComplaint}
          onChange={(v) =>
            patch({
              chiefComplaint: v,
              chiefComplaintCode:
                intake.chiefComplaintCode && v === intake.chiefComplaintCode.display
                  ? intake.chiefComplaintCode
                  : undefined,
            })
          }
          onSelect={(hit: TerminologyHit) =>
            patch({ chiefComplaint: hit.display, chiefComplaintCode: hit })
          }
          sabs="SNOMEDCT_US"
          placeholder={'e.g. "Severe chest pain for the last two hours"'}
        />
        {intake.chiefComplaintCode && (
          <p className="mt-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            Coded: {intake.chiefComplaintCode.system} · {intake.chiefComplaintCode.code}
          </p>
        )}
      </Section>

      <Section
        title="3 · History of Present Illness (HPI)"
        open={open.hpi}
        onToggle={() => toggleSection("hpi")}
      >
        <div className="grid grid-cols-12 gap-3">
          <Field label="Onset" className="col-span-6 sm:col-span-4">
            <Input
              value={intake.hpiOnset}
              onChange={(v) => patch({ hpiOnset: v })}
              placeholder="e.g. 2 hours ago"
            />
          </Field>
          <Field label="Location / Radiation" className="col-span-12 sm:col-span-5">
            <Input
              value={intake.hpiLocation}
              onChange={(v) => patch({ hpiLocation: v })}
              placeholder="e.g. Substernal, radiates to left arm"
            />
          </Field>
          <Field label="Duration / Frequency" className="col-span-6 sm:col-span-3">
            <Select
              value={intake.hpiDuration}
              onChange={(v) => patch({ hpiDuration: v as IntakeRecord["hpiDuration"] })}
              options={["", ...DURATION_OPTIONS]}
              placeholder="Select…"
            />
          </Field>
          <FieldGroup label="Character" className="col-span-12">
            <ChipGroup
              options={CHARACTER_OPTIONS as unknown as string[]}
              value={intake.hpiCharacter}
              onToggle={(v) => patch({ hpiCharacter: toggleInArray(intake.hpiCharacter, v) })}
            />
          </FieldGroup>
          <Field label="Aggravating Factors" className="col-span-12 sm:col-span-6">
            <Input
              value={intake.hpiAggravating}
              onChange={(v) => patch({ hpiAggravating: v })}
              placeholder="e.g. Exertion, deep breathing"
            />
          </Field>
          <Field label="Alleviating Factors" className="col-span-12 sm:col-span-6">
            <Input
              value={intake.hpiAlleviating}
              onChange={(v) => patch({ hpiAlleviating: v })}
              placeholder="e.g. Rest, nitroglycerin"
            />
          </Field>
          <Field label={`Severity: ${intake.hpiSeverity}/10`} className="col-span-12">
            <input
              type="range"
              min={0}
              max={10}
              value={intake.hpiSeverity}
              onChange={(e) => patch({ hpiSeverity: Number(e.target.value) })}
              className="w-full accent-[var(--teal)]"
            />
          </Field>
        </div>
      </Section>

      <Section
        title="4 · Past Medical & Surgical History (PMH/PSH)"
        open={open.pmh}
        onToggle={() => toggleSection("pmh")}
      >
        <div className="space-y-3">
          <FieldGroup label="Chronic Illnesses">
            <div className="space-y-2">
              <TerminologyCombobox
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
                placeholder="Search SNOMED — e.g. Type 2 diabetes"
                clearOnSelect
              />
              <ChipGroup
                options={Array.from(
                  new Set([
                    ...(CHRONIC_OPTIONS as unknown as string[]),
                    ...intake.chronicIllnesses,
                  ]),
                )}
                value={intake.chronicIllnesses}
                onToggle={(v) => {
                  const next = toggleInArray(intake.chronicIllnesses, v);
                  const codes = (intake.chronicIllnessCodes ?? []).filter((c) =>
                    next.includes(c.display),
                  );
                  patch({ chronicIllnesses: next, chronicIllnessCodes: codes });
                }}
              />
            </div>
          </FieldGroup>
          <Field label="Previous Surgeries (procedure, year, complications)">
            <textarea
              value={intake.priorSurgeries}
              onChange={(e) => patch({ priorSurgeries: e.target.value })}
              rows={2}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal transition placeholder:italic placeholder:text-slate-400"
            />
          </Field>
          <Field label="Past Hospitalizations">
            <textarea
              value={intake.pastHospitalizations}
              onChange={(e) => patch({ pastHospitalizations: e.target.value })}
              rows={2}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal transition placeholder:italic placeholder:text-slate-400"
            />
          </Field>
        </div>
      </Section>

      <Section
        title="5 · Allergies & Current Medications"
        open={open.allergies}
        onToggle={() => toggleSection("allergies")}
      >
        <div className="space-y-3">
          <FieldGroup label="Drug Allergies (name + reaction)">
            <div className="space-y-1.5">
              {intake.drugAllergies.length === 0 && (
                <>
                  <p className="text-xs text-muted-foreground italic">
                    {intake.noDrugAllergies ? "No known drug allergies (NKDA)" : "Not recorded"}
                  </p>
                  <label className="flex w-fit items-center gap-2 py-1 text-xs">
                    <input
                      type="checkbox"
                      checked={!!intake.noDrugAllergies}
                      onChange={(e) => patch({ noDrugAllergies: e.target.checked })}
                      className="h-4 w-4 accent-[var(--teal)]"
                    />
                    Patient was asked: no known drug allergies
                  </label>
                </>
              )}
              {intake.drugAllergies.map((a, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                  <TerminologyCombobox
                    value={a.name}
                    onChange={(v) =>
                      patch({
                        drugAllergies: intake.drugAllergies.map((x, i) =>
                          i === idx
                            ? {
                                ...x,
                                name: v,
                                code: x.code && v === x.code.display ? x.code : undefined,
                              }
                            : x,
                        ),
                      })
                    }
                    onSelect={(hit) =>
                      patch({
                        drugAllergies: intake.drugAllergies.map((x, i) =>
                          i === idx ? { ...x, name: hit.display, code: hit } : x,
                        ),
                      })
                    }
                    sabs="RXNORM"
                    placeholder="e.g. Penicillin"
                  />
                  <Input
                    value={a.reaction}
                    onChange={(v) =>
                      patch({
                        drugAllergies: intake.drugAllergies.map((x, i) =>
                          i === idx ? { ...x, reaction: v } : x,
                        ),
                      })
                    }
                    placeholder="e.g. Hives"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      patch({ drugAllergies: intake.drugAllergies.filter((_, i) => i !== idx) })
                    }
                    aria-label={`Remove ${a.name || "this allergy"}`}
                    className="grid place-items-center h-9 w-9 rounded-md border border-border hover:bg-red-50 hover:text-red-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  patch({
                    noDrugAllergies: false,
                    drugAllergies: [...intake.drugAllergies, { name: "", reaction: "" }],
                  })
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-teal hover:underline"
              >
                <Plus className="h-3 w-3" /> Add drug allergy
              </button>
            </div>
          </FieldGroup>
          <FieldGroup label="Environmental / Food Allergies">
            <ChipGroup
              options={ENV_ALLERGY_OPTIONS as unknown as string[]}
              value={intake.envAllergies}
              onToggle={(v) => patch({ envAllergies: toggleInArray(intake.envAllergies, v) })}
            />
          </FieldGroup>
          <FieldGroup label="Current Medications (Rx, OTC, supplements)">
            <div className="space-y-1.5">
              {intake.currentMeds.length === 0 && (
                <p className="text-xs text-muted-foreground italic">None reported</p>
              )}
              {intake.currentMeds.map((m, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-[1fr_1fr_auto] items-center gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]"
                >
                  <div className="col-span-3 sm:col-span-1">
                    <TerminologyCombobox
                      value={m.name}
                      onChange={(v) =>
                        patch({
                          currentMeds: intake.currentMeds.map((x, i) =>
                            i === idx
                              ? {
                                  ...x,
                                  name: v,
                                  code: x.code && v === x.code.display ? x.code : undefined,
                                }
                              : x,
                          ),
                        })
                      }
                      onSelect={(hit) =>
                        patch({
                          currentMeds: intake.currentMeds.map((x, i) =>
                            i === idx ? { ...x, name: hit.display, code: hit } : x,
                          ),
                        })
                      }
                      sabs="RXNORM"
                      placeholder="e.g. Lisinopril"
                    />
                  </div>
                  <div>
                    <Input
                      value={m.dose}
                      onChange={(v) =>
                        patch({
                          currentMeds: intake.currentMeds.map((x, i) =>
                            i === idx ? { ...x, dose: v } : x,
                          ),
                        })
                      }
                      placeholder="e.g. 10 mg"
                    />
                  </div>
                  <div>
                    <Select
                      value={m.freq}
                      onChange={(v) =>
                        patch({
                          currentMeds: intake.currentMeds.map((x, i) =>
                            i === idx ? { ...x, freq: v } : x,
                          ),
                        })
                      }
                      options={[
                        "",
                        "PO Daily",
                        "PO BID",
                        "PO TID",
                        "PO QID",
                        "PO QHS",
                        "PO Q6H",
                        "PO Q8H",
                        "PRN",
                        "IV Daily",
                      ]}
                      placeholder="Freq"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patch({ currentMeds: intake.currentMeds.filter((_, i) => i !== idx) })
                    }
                    aria-label={`Remove ${m.name || "this medication"}`}
                    className="grid h-9 w-9 place-items-center rounded-md border border-border hover:bg-red-50 hover:text-red-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  patch({
                    currentMeds: [...intake.currentMeds, { name: "", dose: "", freq: "" }],
                  })
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-teal hover:underline"
              >
                <Plus className="h-3 w-3" /> Add medication
              </button>
            </div>
          </FieldGroup>
        </div>
      </Section>

      <Section
        title="6 · Family History"
        open={open.family}
        onToggle={() => toggleSection("family")}
      >
        <div className="space-y-3">
          <FieldGroup label="Conditions in Immediate Blood Relatives">
            <ChipGroup
              options={FAMILY_OPTIONS as unknown as string[]}
              value={intake.familyConditions}
              onToggle={(v) =>
                patch({ familyConditions: toggleInArray(intake.familyConditions, v) })
              }
            />
          </FieldGroup>
          <Field label="Notes (relationship, age, condition)">
            <textarea
              value={intake.familyNotes}
              onChange={(e) => patch({ familyNotes: e.target.value })}
              rows={2}
              placeholder="e.g. Father died at 68 of myocardial infarction"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal transition placeholder:italic placeholder:text-slate-400"
            />
          </Field>
        </div>
      </Section>

      {err && (
        <div
          ref={errRef}
          role="alert"
          className="flex items-center gap-2 rounded-md border border-critical/30 bg-critical-soft px-3 py-2 text-[max(0.8125rem,11px)] font-medium text-critical"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {err}
        </div>
      )}
    </ModalDialog>
  );
}

/** Scrolls the form to the element. Not scrollIntoView: that also scrolls the dialog around it, title and all. */
function showInDialog(el: HTMLElement | null) {
  let box = el?.parentElement;
  while (box && getComputedStyle(box).overflowY !== "auto") box = box.parentElement;
  if (!el || !box) return;
  const e = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  box.scrollTop += e.top - b.top - (b.height - e.height) / 2;
}

function Section({
  title,
  required,
  open,
  onToggle,
  children,
}: {
  title: string;
  required?: boolean;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border bg-background/60">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3 min-h-10 py-1.5 text-left text-[max(0.75rem,11px)] font-bold uppercase tracking-wider text-slate-700 hover:bg-secondary/40 transition rounded-t-lg"
      >
        <span>
          {title}
          {required && <RequiredMark />}
        </span>
        <ChevronDown
          aria-hidden
          className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && <div className="px-3 py-3 border-t border-border">{children}</div>}
    </section>
  );
}

function Input({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal transition placeholder:italic placeholder:text-slate-400"
    />
  );
}

function Select({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: readonly string[];
  placeholder?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-[var(--teal)]/40 focus:border-teal transition"
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {o === "" ? (placeholder ?? "—") : o}
        </option>
      ))}
    </select>
  );
}

function ChipGroup({
  options,
  value,
  onToggle,
}: {
  options: string[];
  value: string[];
  onToggle: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(o)}
            className={`rounded-full px-3 h-7 text-xs font-medium border transition ${on ? "bg-teal-fill text-white border-teal" : "bg-background text-slate-700 border-border hover:border-teal/60"}`}
          >
            {o}
          </button>
        );
      })}
    </div>
  );
}

function Field({
  label,
  required,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    // justify-end: beside a caption of two lines the fields still stand on one line.
    <label className={`flex flex-col justify-end gap-1.5 ${className ?? ""}`}>
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
        {label}
        {required && <RequiredMark />}
      </span>
      {children}
    </label>
  );
}

/**
 * A caption over several controls. Not a `<label>`: a click on a label presses the first control in it, so a click on
 * the words "Environmental / Food Allergies" recorded a latex allergy.
 */
function FieldGroup({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset className={`min-w-0 ${className ?? ""}`}>
      <legend className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">
        {label}
      </legend>
      {children}
    </fieldset>
  );
}

function RequiredMark() {
  return (
    <span className="ml-1 text-red-600">
      <span aria-hidden="true">*</span>
      <span className="sr-only"> (required)</span>
    </span>
  );
}
