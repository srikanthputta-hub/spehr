import { useEffect, useMemo, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";
import { withRecordedAllergies } from "@/lib/allergies";
import { useFacility } from "@/lib/facility-context";
import { readFailed } from "@/lib/read-error";
import { presentingComplaint, scenarioForPatient } from "@/lib/clinical-scenarios";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { PrintDocument } from "@/components/print/PrintDocument";
import { PrintMenu } from "@/components/print/PrintMenu";
import { Printer, FileText, Brain } from "lucide-react";
import {
  buildDischargeMarkdown,
  DEFAULT_FOLLOW_UP_DAYS,
  parseFollowUpDays,
  type MatchableValueSet,
  type NarrativeImaging,
  type NarrativeProcedure,
  type NarrativeVitals,
} from "@/lib/discharge-narrative";
import { InfoHint } from "@/components/ui/info-hint";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { CardSkeleton, LoadingValue } from "@/components/common/LoadingSkeleton";
import { EmptyState } from "@/components/common/EmptyState";
import { StatusBadge } from "@/components/common/StatusBadge";
import {
  followUpDaysFor,
  loadDischargeExtras,
  NO_DISCHARGE_EXTRAS,
  type DischargeExtras,
} from "../../supabase/functions/_shared/operations-uses";

interface PatientRow {
  id: string;
  mrn: string | null;
  first_name: string | null;
  last_name: string | null;
  name: string | null;
  chief_complaint: string | null;
  status: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  discharge_summary: string | null;
  dob: string | null;
  allergies: string | null;
  environmental_allergies: string | null;
  age: number | null;
  gender: string | null;
  icd10_codes: string[] | null;
  snomed_codes: string[] | null;
  diagnosis: string | null;
  past_medical_history: string | null;
  past_surgical_history: string | null;
  primary_care_physician: string | null;
}

interface DischargeNote {
  id: string;
  content: string | null;
  author: string | null;
  created_at: string | null;
}

interface MedAdminRow {
  medication_name: string | null;
  drug_name: string | null;
  dose: string | null;
  route: string | null;
  status: string | null;
  ordered_by: string | null;
  administered_at: string | null;
  created_at?: string | null;
  rxnorm_code?: string | null;
  display_name?: string | null;
  frequency?: string | null;
}

interface LabResultRow {
  test_type: string | null;
  status: string | null;
  result_value: string | null;
  requested_by: string | null;
  ordered_by: string | null;
  collected_at: string | null;
  created_at: string | null;
  loinc_code?: string | null;
  display_name?: string | null;
  value_numeric?: number | null;
  unit?: string | null;
  abnormal_flag?: string | null;
}

interface AllergyRow {
  substance: string | null;
  reaction: string | null;
  severity: string | null;
  status: string | null;
  category?: string | null;
  substance_rxcui?: string | null;
  substance_snomed?: string | null;
}

interface RadiologyOrderRow {
  exam_type: string | null;
  modality: string | null;
  body_part: string | null;
  status: string | null;
  report_text: string | null;
  impression: string | null;
  ordered_at: string | null;
  resulted_at: string | null;
  snomed_display?: string | null;
}

interface ProcedureRow {
  display_text: string | null;
  status: string | null;
  performed_at: string | null;
  cpt_code: string | null;
  cpt_display: string | null;
  snomed_display: string | null;
  performed_by: string | null;
}

const fmtTs = (ts: string | null) => formatDateTime(ts, { seconds: true, empty: "-- Active --" });

function durationHrs(a: string | null, b: string | null): string {
  if (!a || !b) return "—";
  const ms = new Date(b).getTime() - new Date(a).getTime();
  if (!isFinite(ms) || ms < 0) return "—";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `${h}h ${m}m`;
}

function fullName(p: PatientRow): string {
  return p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown";
}

function DischargeSummaryModal({
  patient,
  facility,
  onClose,
}: {
  patient: PatientRow;
  facility: string;
  onClose: () => void;
}) {
  // H7 fix: the discharging clinician's own free-text note has to be read
  // back from here so it can be woven into the rendered narrative below
  // (never discarded) — so the latest DISCHARGE_SUMMARY note is now always
  // fetched (not skipped just because `patients.discharge_summary` is set;
  // that field holds the SAME text, this is just how we learn who authored
  // it and can tell a clinician-typed note apart from an auto-generated one).
  const [note, setNote] = useState<DischargeNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [meds, setMeds] = useState<MedAdminRow[]>([]);
  const [labs, setLabs] = useState<LabResultRow[]>([]);
  const [allergies, setAllergies] = useState<AllergyRow[]>([]);
  const [allergiesRead, setAllergiesRead] = useState(false);
  const [imaging, setImaging] = useState<RadiologyOrderRow[]>([]);
  const [procedures, setProcedures] = useState<ProcedureRow[]>([]);
  const [vitals, setVitals] = useState<NarrativeVitals | null>(null);
  const [valueSets, setValueSets] = useState<MatchableValueSet[]>([]);
  const [chartLoading, setChartLoading] = useState(true);
  // Coded follow-up rule and instruction blocks (the same loader the discharge worker uses), so this rebuilt
  // narrative says what the stored one says. None: the narrative is exactly as before.
  const [extras, setExtras] = useState<DischargeExtras>(NO_DISCHARGE_EXTRAS);

  useEffect(() => {
    if (!patient.mrn) return;
    let cancelled = false;
    void loadDischargeExtras(supabase, { mrn: patient.mrn, patient }).then((x) => {
      if (!cancelled) setExtras(x);
    });
    return () => {
      cancelled = true;
    };
  }, [patient]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const { data } = await supabase
        .from("clinical_notes")
        .select("id, content, author, created_at")
        .eq("mrn", patient.mrn ?? "")
        .eq("note_type", "DISCHARGE_SUMMARY")
        .order("created_at", { ascending: false })
        .limit(1);
      if (cancelled) return;
      setNote(data && data[0] ? (data[0] as DischargeNote) : null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [patient.mrn]);

  useEffect(() => {
    if (!patient.mrn) {
      setChartLoading(false);
      return;
    }
    let cancelled = false;
    setChartLoading(true);
    const mrn = patient.mrn;
    (async () => {
      // Read the structured FHIR-aligned tables FIRST (the canonical source
      // of truth post-refactor). Fall back to the legacy `lab_orders` /
      // `medication_orders` rows only when no structured rows exist (older
      // encounters that ran before the relational refactor).
      const [
        obsRes,
        medReqRes,
        legacyMedsRes,
        legacyLabsRes,
        allergiesRes,
        radiologyRes,
        proceduresRes,
        vitalsRes,
        valueSetsRes,
      ] = await Promise.all([
        supabase
          .from("observations")
          .select(
            "loinc_code, display_name, value, value_numeric, unit, abnormal_flag, status, recorded_at",
          )
          .eq("patient_mrn", mrn)
          .order("recorded_at", { ascending: true }),
        supabase
          .from("medication_requests")
          .select(
            "rxnorm_code, display_name, dosage, route, frequency, status, intent, ordered_at, requester",
          )
          .eq("patient_mrn", mrn)
          .order("ordered_at", { ascending: true }),
        supabase
          .from("medication_orders")
          .select(
            "medication_name, drug_name, dose, route, status, ordered_by, administered_at, created_at",
          )
          .eq("patient_mrn", mrn)
          .order("administered_at", { ascending: true }),
        supabase
          .from("lab_orders")
          .select(
            "test_type, status, result_value, requested_by, ordered_by, collected_at, created_at",
          )
          .eq("patient_mrn", mrn)
          .order("collected_at", { ascending: true }),
        supabase
          .from("allergies")
          .select("substance, reaction, severity, status, substance_rxcui, substance_snomed")
          .eq("mrn", mrn),
        // Reported imaging (radiology_orders) — real on-file studies for
        // this patient must be able to show up in "Laboratory & Imaging
        // Findings"; this table was never queried here before.
        supabase
          .from("radiology_orders")
          .select(
            "exam_type, modality, body_part, status, report_text, impression, ordered_at, resulted_at, snomed_display",
          )
          .eq("patient_mrn", mrn)
          .order("ordered_at", { ascending: true }),
        // Real procedures (distinct from imaging/labs) — drives "Procedures
        // Performed" instead of a hardcoded negative claim.
        supabase
          .from("procedures")
          .select(
            "display_text, status, performed_at, cpt_code, cpt_display, snomed_display, performed_by",
          )
          .eq("mrn", mrn)
          .order("performed_at", { ascending: true }),
        // C4: the only real signal "Physical Examination on Admission" may
        // cite — this table was never queried here before, so that section
        // fell back to a fully hardcoded (fabricated) organ-system exam.
        supabase
          .from("vitals")
          .select("hr, bp_systolic, bp_diastolic, spo2, temp_c, rr, recorded_at")
          .eq("mrn", mrn)
          .order("recorded_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        // C3: published value sets, for the Rule-1-style discharge
        // medication vs. documented allergy conflict check (reuses Safety
        // Alerts Engine's own matching helpers, never reimplemented).
        supabase.from("custom_value_sets").select("name, codes").eq("status", "published"),
      ]);
      if (cancelled) return;

      const obsRows = (obsRes.data ?? []) as Array<{
        loinc_code: string | null;
        display_name: string | null;
        value: string | null;
        value_numeric: number | null;
        unit: string | null;
        abnormal_flag: string | null;
        status: string | null;
        recorded_at: string | null;
      }>;
      const mappedLabs: LabResultRow[] =
        obsRows.length > 0
          ? obsRows.map((o) => ({
              test_type: o.display_name,
              status: o.status === "final" ? "Resulted" : o.status,
              result_value: o.value ?? (o.value_numeric != null ? String(o.value_numeric) : null),
              requested_by: null,
              ordered_by: "Auto Doc",
              collected_at: o.recorded_at,
              created_at: o.recorded_at,
              loinc_code: o.loinc_code,
              display_name: o.display_name,
              value_numeric: o.value_numeric,
              unit: o.unit,
              abnormal_flag: o.abnormal_flag,
            }))
          : ((legacyLabsRes.data ?? []) as LabResultRow[]);

      const mrRows = (medReqRes.data ?? []) as Array<{
        rxnorm_code: string | null;
        display_name: string | null;
        dosage: string | null;
        route: string | null;
        frequency: string | null;
        status: string | null;
        ordered_at: string | null;
        requester: string | null;
      }>;
      const mappedMeds: MedAdminRow[] =
        mrRows.length > 0
          ? mrRows.map((m) => ({
              medication_name: m.display_name,
              drug_name: m.display_name,
              dose: m.dosage,
              route: m.route,
              status:
                (m.status ?? "").toLowerCase() === "completed"
                  ? "Administered"
                  : (m.status ?? "active"),
              ordered_by: m.requester ?? "Auto Doc",
              administered_at: m.ordered_at,
              created_at: m.ordered_at,
              rxnorm_code: m.rxnorm_code,
              display_name: m.display_name,
              frequency: m.frequency,
            }))
          : ((legacyMedsRes.data ?? []) as MedAdminRow[]);

      setMeds(mappedMeds);
      setLabs(mappedLabs);
      setAllergies((allergiesRes.data ?? []) as AllergyRow[]);
      setAllergiesRead(!allergiesRes.error);
      setImaging((radiologyRes.data ?? []) as RadiologyOrderRow[]);
      setProcedures((proceduresRes.data ?? []) as ProcedureRow[]);
      setVitals((vitalsRes.data ?? null) as NarrativeVitals | null);
      setValueSets((valueSetsRes.data ?? []) as MatchableValueSet[]);
      setChartLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [patient.mrn]);

  // H7 fix: this used to `void note` and rebuild the narrative purely from
  // the structured chart, which silently threw away whatever the
  // discharging clinician actually typed in the "Confirm Discharge" dialog
  // — the note was persisted to `clinical_notes` / `patients.discharge_summary`
  // by the worker, but never read back here. It is now passed into
  // `buildDischargeMarkdown` as its own verbatim "Clinician's Discharge
  // Note" section instead (never silently replacing the real structured
  // sections built from the chart below it).
  const clinicianNote =
    note?.author === "Clinician - Manual Discharge" ? (note.content ?? null) : null;
  const summaryAuthor = clinicianNote
    ? "Clinician-Authored + AI-Compiled Chart Data"
    : "AI-Generated Draft";
  const los = durationHrs(patient.admission_time, patient.discharge_time);
  // The header and the narrative name the same allergies, from the allergy rows and the patient record together.
  const allAllergies: AllergyRow[] = withRecordedAllergies(allergies, patient);
  const isDischarged = !!patient.discharge_time;

  // The document only earns "official"/discharge framing once the patient
  // has actually been discharged. For a still-admitted patient this is a
  // draft/preview built from the chart as it stands right now, and the
  // print action must say so rather than let a draft be printed as if it
  // were the official discharge document.
  const handlePrint = () => window.print();

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-5xl" bodyClassName="block p-0 sm:p-0">
        <DialogTitle className="sr-only">
          {isDischarged ? "Discharge Summary" : "Draft Clinical Summary"} for {fullName(patient)}
        </DialogTitle>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white/95 backdrop-blur px-4 py-3 pr-12 sm:px-6 sm:pr-12 print:hidden">
          <span className="text-[11px] font-mono uppercase tracking-widest text-slate-500">
            Document ID · DS-{patient.mrn ?? "—"}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={handlePrint}
            disabled={loading || chartLoading}
            className="gap-1.5"
            title={
              isDischarged
                ? "Print official discharge summary to PDF"
                : "Patient is still admitted — this prints a draft/preview only, not the official discharge document"
            }
          >
            <Printer className="h-3.5 w-3.5" />
            {isDischarged ? "Print to PDF" : "Print Draft (Not Official)"}
          </Button>
        </div>

        <div
          className="px-4 py-6 text-slate-800 sm:px-10 sm:py-8 print:p-0"
          style={{ fontFamily: '"Times New Roman", Times, serif' }}
        >
          <PrintDocument
            title={
              isDischarged
                ? "Clinical Discharge Summary"
                : "Draft Clinical Summary — Patient Still Admitted"
            }
            patient={{
              ...patient,
              name: fullName(patient),
              facility_name: facility,
              charted_allergies: allergiesRead ? allergies : null,
            }}
            notice={
              isDischarged
                ? undefined
                : "Not an official discharge document. Generated from the chart as it stands now and will change before discharge."
            }
          >
            <p className="mb-4 text-sm">
              <span className="text-ink-3">Chief complaint:</span> {patient.chief_complaint ?? "—"}
            </p>
            {/* AI Discharge Summary */}
            <section className="mb-6">
              <div className="flex items-center justify-between mb-2">
                <h2 className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
                  {isDischarged ? "Clinical Discharge Summary" : "Draft Clinical Summary"}
                </h2>
                {summaryAuthor && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-purple-700 ring-1 ring-purple-300">
                    <Brain className="h-2.5 w-2.5" />
                    {summaryAuthor}
                  </span>
                )}
              </div>
              {loading || chartLoading ? (
                <CardSkeleton lines={8} className="border-0 p-0" />
              ) : (
                <ClinicalNarrative
                  patient={patient}
                  meds={meds}
                  labs={labs}
                  allergies={allAllergies}
                  imaging={imaging}
                  procedures={procedures}
                  vitals={vitals}
                  valueSets={valueSets}
                  extras={extras}
                  clinicianNote={clinicianNote}
                  isDischarged={isDischarged}
                  los={los}
                />
              )}
            </section>

            {/* Footer */}
            <div className="mt-10 pt-4 border-t border-slate-300 text-center text-[11px] text-slate-500">
              {/* C4 fix: nobody actually verifies this document today — it must
                never claim otherwise. */}
              <p className="font-medium">AI-generated draft — pending clinician verification</p>
              <p className="font-mono mt-1">Compiled {fmtTs(new Date().toISOString())}</p>
            </div>
          </PrintDocument>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Clinical narrative — 6-part discharge structure with safety flags. */
/* ------------------------------------------------------------------ */

function renderInline(text: string): React.ReactNode {
  // Bold **...** and italic _..._ ; everything else verbatim.
  const parts: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|_[^_]+_)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else {
      parts.push(
        <em key={key++} className="text-slate-700">
          {tok.slice(1, -1)}
        </em>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function MarkdownBlock({ md }: { md: string }) {
  const lines = md.split("\n");
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  let quote: string[] = [];
  const flushBullets = () => {
    if (bullets.length === 0) return;
    out.push(
      <ul
        key={`u-${out.length}`}
        className="list-disc pl-6 space-y-1.5 text-[0.90625rem] leading-[1.7] text-slate-800"
      >
        {bullets.map((b, i) => (
          <li key={i}>{renderInline(b)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  const flushQuote = () => {
    if (quote.length === 0) return;
    out.push(
      <div
        key={`q-${out.length}`}
        className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-[max(0.78125rem,11px)] text-amber-900 space-y-1"
      >
        {quote.map((q, i) => (
          <div key={i} className="flex items-start gap-2">
            <span className={i === 0 ? "font-semibold" : "pl-5"}>{renderInline(q)}</span>
          </div>
        ))}
      </div>,
    );
    quote = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith("> ")) {
      flushBullets();
      quote.push(line.slice(2).replace(/^-\s*/, ""));
      continue;
    }
    flushQuote();
    if (line.startsWith("- ")) {
      bullets.push(line.slice(2));
      continue;
    }
    flushBullets();
    if (line === "") continue;
    // Section header like **1. Foo**
    const head = line.match(/^\*\*(.+)\*\*$/);
    if (head) {
      out.push(
        <h3
          key={`h-${out.length}`}
          className="text-[0.9375rem] font-bold text-slate-900 mt-5 mb-2 border-b border-slate-300 pb-1"
        >
          {head[1]}
        </h3>,
      );
      continue;
    }
    out.push(
      <p
        key={`p-${out.length}`}
        className="text-[0.90625rem] leading-[1.8] text-slate-800 text-justify"
      >
        {renderInline(line)}
      </p>,
    );
  }
  flushBullets();
  flushQuote();
  return <div className="space-y-2">{out}</div>;
}

function ClinicalNarrative({
  patient,
  meds,
  labs,
  allergies,
  imaging,
  procedures,
  vitals,
  valueSets,
  extras,
  clinicianNote,
  isDischarged,
  los,
}: {
  patient: PatientRow;
  meds: MedAdminRow[];
  labs: LabResultRow[];
  allergies: AllergyRow[];
  imaging: RadiologyOrderRow[];
  procedures: ProcedureRow[];
  vitals: NarrativeVitals | null;
  valueSets: MatchableValueSet[];
  extras: DischargeExtras;
  clinicianNote: string | null;
  isDischarged: boolean;
  los: string;
}) {
  const administered = meds.filter((m) => (m.status ?? "").toLowerCase() === "administered");
  const resulted = labs.filter((l) => {
    const s = (l.status ?? "").toLowerCase();
    return s === "resulted" || s === "reported";
  });
  const md = buildDischargeMarkdown(
    patient,
    administered,
    resulted,
    allergies.map((a) => ({
      substance: a.substance,
      reaction: a.reaction,
      severity: a.severity,
      category: null,
      substance_rxcui: a.substance_rxcui ?? null,
      substance_snomed: a.substance_snomed ?? null,
    })),
    imaging.map((i): NarrativeImaging => ({
      exam_type: i.exam_type,
      modality: i.modality,
      body_part: i.body_part,
      status: i.status,
      report_text: i.report_text,
      impression: i.impression,
      ordered_at: i.ordered_at,
      resulted_at: i.resulted_at,
      snomed_display: i.snomed_display,
    })),
    procedures.map((p): NarrativeProcedure => ({
      display_text: p.display_text,
      status: p.status,
      performed_at: p.performed_at,
      cpt_code: p.cpt_code,
      cpt_display: p.cpt_display,
      snomed_display: p.snomed_display,
      performed_by: p.performed_by,
    })),
    clinicianNote,
    vitals,
    valueSets,
    // Only a matching follow-up rule changes the interval (as in the worker); otherwise the default, as before.
    extras.followUp
      ? followUpDaysFor(extras.followUp, parseFollowUpDays(clinicianNote), DEFAULT_FOLLOW_UP_DAYS)
      : DEFAULT_FOLLOW_UP_DAYS,
    extras,
  );
  // Real data for the signature block — never a fabricated name, but not a
  // blank unlabeled line either: the most recent ordering clinician on
  // record is who should actually be signing this.
  const physicianOfRecord =
    [...meds]
      .reverse()
      .map((m) => m.ordered_by)
      .find((v) => v && v.trim() && v.trim().toLowerCase() !== "auto doc") ??
    patient.primary_care_physician ??
    null;
  return (
    <div
      className="rounded-sm border border-slate-300 bg-white px-4 py-6 sm:px-10 sm:py-8 print:border-0 print:p-0"
      style={{ fontFamily: '"Times New Roman", Times, serif' }}
    >
      <MarkdownBlock md={md} />
      <div className="mt-6 pt-3 border-t border-slate-300 text-[max(0.75rem,11px)] text-slate-600">
        Disposition:{" "}
        {isDischarged ? (
          <>
            Discharged · Length of stay <span className="font-mono">{los}</span>
          </>
        ) : (
          <>Active inpatient — disposition pending clinical reassessment.</>
        )}
      </div>
      <div
        data-keep-together=""
        className="mt-8 grid grid-cols-2 gap-8 text-[max(0.78125rem,11px)] text-slate-700"
      >
        <div>
          <div className="pt-1">{physicianOfRecord ?? "Attending physician not on file"}</div>
          <div className="border-t border-slate-400 pt-1 mt-10">
            Attending Physician — Signature &amp; Date
          </div>
        </div>
        <div>
          <div className="pt-1">{fullName(patient)}</div>
          <div className="border-t border-slate-400 pt-1 mt-10">
            Patient / Authorized Representative — Signature &amp; Date
          </div>
        </div>
      </div>
    </div>
  );
}

/** The discharge column of a patient without a discharge time: still here, or discharged at a time nobody wrote down. */
const notDischarged = (p: PatientRow) =>
  p.status === "Admitted" ? "Still admitted" : "Not recorded";

const flowColumns = (openSummary: (p: PatientRow) => void): DataTableColumn<PatientRow>[] => [
  {
    id: "mrn",
    header: "MRN",
    value: (p) => p.mrn,
    className: "whitespace-nowrap font-mono",
  },
  {
    id: "name",
    header: "Patient Name",
    value: fullName,
    className: "font-medium text-ink",
  },
  {
    id: "complaint",
    header: "Chief Complaint",
    value: (p) => presentingComplaint(p.chief_complaint) || null,
    cell: (p) => (
      <div className="flex flex-col items-start gap-0.5">
        <span>{presentingComplaint(p.chief_complaint) || "—"}</span>
        <span className="inline-flex items-center gap-1 text-[11px] text-ink-3">
          <Brain className="h-3 w-3" aria-hidden />
          {scenarioForPatient(p) ? "Differential available" : "No differential on file"}
        </span>
      </div>
    ),
  },
  {
    id: "status",
    header: "Status",
    value: (p) => (p.status === "Admitted" ? "Active" : "Discharged"),
    cell: (p) =>
      p.status === "Admitted" ? (
        <StatusBadge status="success" label="Active" />
      ) : (
        <StatusBadge status="neutral" label="Discharged" />
      ),
  },
  {
    id: "admitted",
    header: "Admission Time",
    value: (p) => p.admission_time,
    text: (p) => fmtTs(p.admission_time),
    cell: (p) => fmtTs(p.admission_time),
    className: "whitespace-nowrap",
  },
  {
    id: "discharged",
    header: "Discharge Time",
    value: (p) => p.discharge_time,
    text: (p) => (p.discharge_time ? fmtTs(p.discharge_time) : notDischarged(p)),
    cell: (p) => (p.discharge_time ? fmtTs(p.discharge_time) : notDischarged(p)),
    className: "whitespace-nowrap",
  },
  {
    id: "documents",
    header: "Documentation",
    cell: (p) => (
      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2"
          onClick={() => openSummary(p)}
          aria-label={`View summary for ${fullName(p)}`}
        >
          <FileText /> View Summary
        </Button>
        {p.mrn && <PrintMenu mrn={p.mrn} name={fullName(p)} />}
      </div>
    ),
  },
];

const NO_ROWS: PatientRow[] = [];

export function PatientFlowCensusLog() {
  const { facility } = useFacility();
  const [allRows, setRows] = useState<PatientRow[]>([]);
  /** The facility `allRows` belongs to. */
  const [readFor, setReadFor] = useState<string | null>(null);
  const rows = readFor === facility ? allRows : NO_ROWS;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<PatientRow | null>(null);
  const columns = useMemo(() => flowColumns(setSelected), []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data, error } = await supabase
        .from("patients")
        .select(
          "id, mrn, first_name, last_name, name, chief_complaint, status, admission_time, discharge_time, discharge_summary, dob, allergies, environmental_allergies, age, gender, icd10_codes, snomed_codes, diagnosis, past_medical_history, past_surgical_history, primary_care_physician",
        )
        .eq("facility_name", facility)
        .order("admission_time", { ascending: false })
        .limit(150);
      if (!cancelled && !error && data) {
        setRows(data as PatientRow[]);
        setReadFor(facility);
      }
      if (!cancelled) {
        setLoadError(error ? error.message : null);
        setLoading(false);
      }
    };
    setLoading(true);
    load();
    const ch = supabase
      .channel(`patient-flow-${facility}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "patients" }, () => load())
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
    };
  }, [facility, attempt]);

  const admittedCount = rows.filter((r) => r.status === "Admitted").length;
  const dischargedCount = rows.filter((r) => r.status === "Discharged").length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
            🛏️ Patient Flow & Census Log
            <InfoHint
              className="ml-1"
              text={`The last 150 admissions at ${facility}, newest first, with their discharges. Other facilities are not included.`}
            />
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Last 150 admissions · {facility} · Realtime
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 font-medium tabular-nums text-emerald-700">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <LoadingValue loading={loading} failed={!!loadError && readFor !== facility}>
              {admittedCount}
            </LoadingValue>{" "}
            Active
          </span>
          <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 font-medium tabular-nums text-slate-600">
            <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
            <LoadingValue loading={loading} failed={!!loadError && readFor !== facility}>
              {dischargedCount}
            </LoadingValue>{" "}
            Discharged
          </span>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <DataTable
          id="patient-flow"
          label="Patient flow and census log"
          columns={columns}
          rows={rows}
          rowKey={(p) => p.id}
          loading={loading}
          error={
            loadError &&
            readFailed("The census", loadError) +
              (rows.length > 0 ? " What is shown may be out of date." : "")
          }
          onRetry={() => setAttempt((n) => n + 1)}
          empty={
            <EmptyState className="border-0" description={`No patient records for ${facility}.`} />
          }
        />
      </div>

      {selected && (
        <DischargeSummaryModal
          patient={selected}
          facility={facility}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
