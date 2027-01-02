import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/common/StatusBadge";
import { formatDob } from "@/components/chart/patient-fields";
import { formatDateTime } from "@/lib/format";
import { loadIntakeFor, type IntakeRecord } from "@/lib/intake-record";
import type { PatientRecord } from "@/components/chart/types";

/* ============================================================ */
/* Admission Case History — hospital-style intake recap          */
/* Reads the structured IntakeRecord saved by the Admit modal    */
/* and renders it as a real-world EHR case-history widget.        */
/* ============================================================ */
export function AdmissionCaseHistory({ patient }: { patient: PatientRecord }) {
  const [rec, setRec] = useState<IntakeRecord | null>(null);
  useEffect(() => {
    setRec(loadIntakeFor(patient));
  }, [patient]);
  if (!rec) return null;

  const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <>
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-foreground">{v || "—"}</dd>
    </>
  );
  const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section className="h-full overflow-hidden rounded-md border border-slate-300 bg-white">
      <div className="flex items-center px-3 py-1.5 border-b border-slate-300 bg-[#eef5ff] text-[max(0.75rem,11px)] font-semibold text-blue-900">
        <span className="h-1.5 w-1.5 rounded-full bg-blue-600 inline-block mr-1.5" />
        {title}
      </div>
      <div className="px-3 py-2 text-[max(0.75rem,11px)]">{children}</div>
    </section>
  );

  return (
    <div className="px-2 pb-2">
      <div className="overflow-hidden rounded-md border border-blue-300 bg-[#f5faff]">
        <div className="flex flex-wrap items-center justify-between gap-x-3 px-3 py-1.5 border-b border-blue-300 bg-[#e6f1ff]">
          <div className="flex items-center gap-2 text-[max(0.8125rem,11px)] font-semibold text-blue-900">
            <FileText className="h-4 w-4" /> Admission Case History
          </div>
          <span className="text-[11px] font-mono text-blue-800">
            Captured {formatDateTime(rec.capturedAt)}
          </span>
        </div>
        <div className="grid grid-cols-12 gap-2 p-2">
          <div className="col-span-12 lg:col-span-6">
            <Box title="1 · Demographics & Administrative">
              <dl className="grid grid-cols-[140px_1fr] gap-y-1">
                <Row k="Full Name" v={`${rec.firstName} ${rec.lastName}`} />
                <Row
                  k="Age / DOB"
                  v={`${rec.age || "—"} · ${rec.dob ? formatDob(rec.dob) : "—"}`}
                />
                <Row k="Sex / Gender" v={`${rec.sex || "—"} · ${rec.genderIdentity || "—"}`} />
                <Row k="Phone" v={rec.phone} />
                <Row k="Address" v={rec.address} />
                <Row k="Occupation" v={rec.occupation} />
                <Row
                  k="Emergency"
                  v={
                    rec.emergencyName
                      ? `${rec.emergencyName} (${rec.emergencyRelationship}) · ${rec.emergencyPhone}`
                      : "—"
                  }
                />
                <Row
                  k="Insurance"
                  v={
                    rec.insuranceProvider
                      ? `${rec.insuranceProvider} · ${rec.insurancePolicy}`
                      : "—"
                  }
                />
                <Row k="PCP" v={rec.pcp} />
                <Row k="Guarantor" v={rec.guarantor} />
              </dl>
            </Box>
          </div>
          <div className="col-span-12 flex flex-col gap-2 lg:col-span-6 [&>:first-child]:h-auto [&>:last-child]:flex-1">
            <Box title="2 · Chief Complaint (Patient's Own Words)">
              <p className="italic text-foreground">"{rec.chiefComplaint || "—"}"</p>
            </Box>
            <Box title="3 · History of Present Illness (HPI)">
              <dl className="grid grid-cols-[110px_1fr] gap-y-1">
                <Row k="Onset" v={rec.hpiOnset} />
                <Row k="Location" v={rec.hpiLocation} />
                <Row k="Duration" v={rec.hpiDuration} />
                <Row k="Character" v={rec.hpiCharacter.join(", ")} />
                <Row k="Aggravating" v={rec.hpiAggravating} />
                <Row k="Alleviating" v={rec.hpiAlleviating} />
                <Row k="Severity" v={`${rec.hpiSeverity}/10`} />
              </dl>
            </Box>
          </div>
          <div className="col-span-12 lg:col-span-6">
            <Box title="4 · Past Medical & Surgical History">
              <dl className="grid grid-cols-[140px_1fr] gap-y-1">
                <Row k="Chronic Illnesses" v={rec.chronicIllnesses.join(", ") || "None reported"} />
                <Row k="Prior Surgeries" v={rec.priorSurgeries} />
                <Row k="Past Hospitalizations" v={rec.pastHospitalizations} />
              </dl>
            </Box>
          </div>
          <div className="col-span-12 lg:col-span-6">
            <Box title="5 · Allergies & Current Medications">
              <div className="space-y-1.5">
                <div>
                  <span className="font-semibold text-foreground">Drug Allergies: </span>
                  {rec.drugAllergies.length === 0 ? (
                    <span className="text-muted-foreground">
                      {rec.noDrugAllergies ? "None (NKDA)" : "Not recorded"}
                    </span>
                  ) : (
                    rec.drugAllergies.map((a, i) => (
                      <span key={i} className="inline-block mr-1.5">
                        <StatusBadge
                          status="critical"
                          label={`${a.name}${a.reaction ? ` (${a.reaction})` : ""}`}
                        />
                      </span>
                    ))
                  )}
                </div>
                {rec.envAllergies.length > 0 && (
                  <div>
                    <span className="font-semibold text-foreground">Environmental/Food: </span>
                    {rec.envAllergies.join(", ")}
                  </div>
                )}
                <div>
                  <span className="font-semibold text-foreground">Current Meds: </span>
                  {rec.currentMeds.length === 0 ? (
                    <span className="text-muted-foreground">None</span>
                  ) : (
                    <ul className="list-disc list-inside text-foreground">
                      {rec.currentMeds.map((m, i) => (
                        <li key={i}>
                          {m.name} {m.dose}{" "}
                          <span className="text-muted-foreground">· {m.freq}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </Box>
          </div>
          <div className="col-span-12">
            <Box title="6 · Family History">
              <div>
                <span className="font-semibold text-foreground">Conditions: </span>
                {rec.familyConditions.length ? rec.familyConditions.join(", ") : "None recorded"}
              </div>
              {rec.familyNotes && <div className="mt-1 text-foreground">{rec.familyNotes}</div>}
            </Box>
          </div>
        </div>
      </div>
    </div>
  );
}
