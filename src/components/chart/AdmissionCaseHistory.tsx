import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import { EmptyLine } from "@/components/chart/DataGate";
import { Facts } from "@/components/chart/Facts";
import { NOT_RECORDED } from "@/components/chart/patient-fields";
import { Columns, Section } from "@/components/chart/WidgetHeader";
import type { PatientRecord } from "@/components/chart/types";

const joined = (parts: (string | null | undefined)[], by = ", ") =>
  parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(by) || NOT_RECORDED;

/** The history taken at admission, as the admission form on this device saved it. */
export function AdmissionCaseHistory({ patient }: { patient: PatientRecord }) {
  const [rec, setRec] = useState<IntakeRecord | null>(null);
  useEffect(() => {
    setRec(loadIntakeFor(patient));
  }, [patient]);
  if (!rec)
    return (
      <Section id="case-history" title="Admission case history">
        <EmptyLine>No admission form is on file for this admission.</EmptyLine>
      </Section>
    );
  return (
    <Section
      id="case-history"
      title="Admission case history"
      actions={<span className="text-xs">Recorded {formatDateTime(rec.capturedAt)}</span>}
    >
      <Columns className="[&_section:nth-last-child(-n+2)]:border-b-0">
        <Section title="Present illness">
          <Facts
            rows={[
              ["Chief complaint", joined([rec.chiefComplaint])],
              ["Onset", joined([rec.hpiOnset])],
              ["Location", joined([rec.hpiLocation])],
              ["Duration", joined([rec.hpiDuration])],
              ["Character", joined(rec.hpiCharacter)],
              ["Worse with", joined([rec.hpiAggravating])],
              ["Better with", joined([rec.hpiAlleviating])],
              ["Severity", rec.hpiSeverity == null ? null : `${rec.hpiSeverity} of 10`],
            ]}
          />
        </Section>
        <Section title="Past history">
          <Facts
            rows={[
              ["Chronic illnesses", joined(rec.chronicIllnesses)],
              ["Surgery", joined([rec.priorSurgeries])],
              ["Hospital stays", joined([rec.pastHospitalizations])],
              [
                "Drug allergies",
                rec.drugAllergies.length > 0
                  ? joined(
                      rec.drugAllergies.map((a) => a.name + (a.reaction ? ` (${a.reaction})` : "")),
                    )
                  : rec.noDrugAllergies
                    ? "None (NKDA)"
                    : NOT_RECORDED,
              ],
              ["Other allergies", joined(rec.envAllergies)],
              [
                "Medications",
                joined(
                  rec.currentMeds.map((m) => [m.name, m.dose, m.freq].filter(Boolean).join(" ")),
                ),
              ],
              ["Family history", joined([...rec.familyConditions, rec.familyNotes])],
            ]}
          />
        </Section>
        <Section title="Person">
          <Facts
            rows={[
              ["Name", joined([rec.firstName, rec.lastName], " ")],
              ["Age", joined([String(rec.age || "")])],
              ["Date of birth", joined([rec.dob])],
              ["Sex", joined([rec.sex])],
              ["Gender identity", joined([rec.genderIdentity])],
              ["Occupation", joined([rec.occupation])],
            ]}
          />
        </Section>
        <Section title="Contact and cover">
          <Facts
            rows={[
              ["Phone", joined([rec.phone])],
              ["Address", joined([rec.address])],
              [
                "Emergency contact",
                rec.emergencyName
                  ? joined([rec.emergencyName, rec.emergencyRelationship, rec.emergencyPhone])
                  : NOT_RECORDED,
              ],
              ["Insurance", joined([rec.insuranceProvider, rec.insurancePolicy])],
              ["PCP", joined([rec.pcp])],
              ["Guarantor", joined([rec.guarantor])],
            ]}
          />
        </Section>
      </Columns>
    </Section>
  );
}
