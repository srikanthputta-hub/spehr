import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { FHIR_SYSTEM_URI } from "@/lib/fhir-bundle";
import { listName } from "@/lib/patient-name";
import { entriesNamed, type DictEntry } from "./code-systems";

const LIMIT = 15;
/** Codes shown for one patient in one column. */
const PER_CELL = 6;
const SYSTEMS = ["SNOMED CT", "ICD-10", "CPT", "LOINC", "RxNorm"] as const;
type System = (typeof SYSTEMS)[number];

interface Code {
  code: string;
  display: string;
  /** Where the code comes from, in words. */
  source: string;
  description?: string | null;
}

interface PatientCodes {
  mrn: string;
  name: string;
  /** The text the codes were read from; null when nobody has approved it. */
  text: string | null;
  approved: boolean;
  codes: Record<System, { list: Code[]; more: number }>;
}

/** Reads the latest admissions and every coded row of theirs. Throws when any part cannot be read. */
async function readMatrix(facility: string, dict: DictEntry[]): Promise<PatientCodes[]> {
  const q = supabase
    .from("patients")
    .select("mrn, first_name, last_name, chief_complaint, icd10_codes, snomed_codes")
    .order("admission_time", { ascending: false })
    .limit(LIMIT);
  const patients = await (facility === "all" ? q : q.eq("facility_name", facility));
  if (patients.error) throw patients.error;
  const mrns = patients.data.map((p) => p.mrn).filter(Boolean);
  const [approved, labs, meds, conditions, procedures] = await Promise.all([
    supabase
      .from("nlp_audit_logs")
      .select("patient_mrn, raw_text")
      .in("patient_mrn", mrns)
      .eq("status", "approved")
      .order("updated_at", { ascending: false }),
    supabase
      .from("lab_orders")
      .select("patient_mrn, test_type, loinc_code, loinc_display")
      .in("patient_mrn", mrns),
    supabase
      .from("medication_orders")
      .select("patient_mrn, medication_name, drug_name, rxnorm_code, rxnorm_display")
      .in("patient_mrn", mrns),
    supabase
      .from("conditions")
      .select("mrn, snomed_code, snomed_display, icd10_code, icd10_display, display_text")
      .in("mrn", mrns),
    supabase
      .from("procedures")
      .select("mrn, cpt_code, cpt_display, display_text")
      .in("mrn", mrns)
      .not("cpt_code", "is", null),
  ]);
  for (const r of [approved, labs, meds, conditions, procedures]) if (r.error) throw r.error;

  const named = (system: System, names: (string | null)[]): Code[] =>
    entriesNamed(
      dict.filter((d) => d.code_system === system),
      names.filter((n): n is string => !!n),
    ).map((d) => ({
      code: d.code,
      display: d.display,
      description: d.description,
      source: "Matched by name in the dictionary",
    }));
  const listed = (system: System, codes: string[] | null): Code[] =>
    (codes ?? []).map((code) => {
      const d = dict.find((e) => e.code_system === system && e.code === code);
      return {
        code,
        display: d?.display ?? "Not in the dictionary",
        description: d?.description,
        source: "Coded on the patient",
      };
    });
  const coded = (rows: [code: string | null, display: string | null | undefined][]): Code[] =>
    rows.flatMap(([code, display]) =>
      code ? [{ code, display: display ?? code, source: "Coded on the record" }] : [],
    );
  /** The first of these that has any codes: those on the record are better than a match by name. */
  const first = (...lists: Code[][]) => {
    const list = lists.find((l) => l.length > 0) ?? [];
    const unique = [...new Map(list.map((c) => [c.code, c])).values()];
    return { list: unique.slice(0, PER_CELL), more: Math.max(0, unique.length - PER_CELL) };
  };

  return patients.data.map((p) => {
    const conds = conditions.data!.filter((c) => c.mrn === p.mrn);
    const orders = meds.data!.filter((m) => m.patient_mrn === p.mrn);
    const tests = labs.data!.filter((l) => l.patient_mrn === p.mrn);
    const log = approved.data!.find((l) => l.patient_mrn === p.mrn);
    return {
      mrn: p.mrn,
      name: listName(p),
      text: log?.raw_text ?? null,
      approved: !!log,
      codes: {
        "SNOMED CT": first(
          coded(conds.map((c) => [c.snomed_code, c.snomed_display ?? c.display_text])),
          listed("SNOMED CT", p.snomed_codes),
          named("SNOMED CT", [p.chief_complaint]),
        ),
        "ICD-10": first(
          coded(conds.map((c) => [c.icd10_code, c.icd10_display ?? c.display_text])),
          listed("ICD-10", p.icd10_codes),
          named("ICD-10", [p.chief_complaint]),
        ),
        CPT: first(
          coded(
            procedures
              .data!.filter((r) => r.mrn === p.mrn)
              .map((r) => [r.cpt_code, r.cpt_display ?? r.display_text]),
          ),
        ),
        LOINC: first(
          coded(tests.map((t) => [t.loinc_code, t.loinc_display])),
          named(
            "LOINC",
            tests.map((t) => t.test_type),
          ),
        ),
        RxNorm: first(
          coded(orders.map((m) => [m.rxnorm_code, m.rxnorm_display])),
          named(
            "RxNorm",
            orders.map((m) => m.medication_name || m.drug_name),
          ),
        ),
      },
    };
  });
}

/** The latest admissions with their codes in each code system. A code opens its name, its source and a translation. */
export function LiveTerminologyMatrix({
  entries,
  facility,
}: {
  entries: DictEntry[];
  facility: string;
}) {
  const [rows, setRows] = useState<PatientCodes[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    void fetchWithTimeout<{ rows: PatientCodes[] | null; error: string | null }>(
      () =>
        readMatrix(facility, entries).then(
          (rows) => ({ rows, error: null }),
          (e: { message?: string }) => ({ rows: null, error: e?.message ?? String(e) }),
        ),
      { rows: null, error: DATABASE_TIMEOUT.message },
      10_000,
    ).then((r) => {
      if (!current) return;
      setError(r.error);
      if (r.rows) setRows(r.rows);
    });
    return () => {
      current = false;
    };
  }, [facility, entries, attempt]);

  // Codes approved in the NLP Audit Logs appear here at once.
  useEffect(() => {
    const again = () => setAttempt((n) => n + 1);
    window.addEventListener("spehr:matrix-refresh", again);
    return () => window.removeEventListener("spehr:matrix-refresh", again);
  }, []);

  const columns = useMemo(
    (): DataTableColumn<PatientCodes>[] => [
      {
        id: "patient",
        header: "Patient",
        value: (r) => r.name,
        text: (r) => `${r.name} ${r.mrn}`,
        cell: (r) => (
          <>
            <span className="block font-semibold text-ink">{r.name}</span>
            <Link
              to="/patient/$mrn"
              params={{ mrn: r.mrn }}
              className="text-xs text-teal hover:underline"
            >
              {r.mrn}
            </Link>
          </>
        ),
        hideable: false,
        className: "whitespace-nowrap",
      },
      {
        id: "coding",
        header: "Coding",
        value: (r) => (r.approved ? "Approved" : "To review"),
        className: "whitespace-nowrap",
      },
      ...SYSTEMS.map((system) => ({
        id: system,
        header: system,
        value: (r: PatientCodes) => r.codes[system].list.map((c) => c.code).join(", "),
        text: (r: PatientCodes) =>
          r.codes[system].list.map((c) => `${c.code} ${c.display}`).join("; "),
        cell: (r: PatientCodes) => <CodeList system={system} text={r.text} {...r.codes[system]} />,
      })),
    ],
    [],
  );

  return (
    <DataTable
      id="terminology-matrix"
      label="Codes of the latest admissions"
      columns={columns}
      rows={rows ?? []}
      rowKey={(r) => r.mrn}
      loading={!rows}
      error={error ? `Could not load the matrix: ${error}.` : null}
      onRetry={() => setAttempt((n) => n + 1)}
      filter="Find patient, code or name"
      csvName="terminology-matrix"
      scrollClassName="max-h-none"
      toolbar={<span className="text-xs text-ink-2">Latest {LIMIT} admissions</span>}
      empty={<EmptyState className="border-0" description="No admissions at this facility." />}
    />
  );
}

function CodeList({
  system,
  list,
  more,
  text,
}: {
  system: System;
  list: Code[];
  more: number;
  text: string | null;
}) {
  if (list.length === 0) return <span className="text-ink-3">None</span>;
  return (
    <span className="flex flex-wrap gap-x-2.5 gap-y-0.5">
      {list.map((c) => (
        <Popover key={c.code}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title={c.display}
              className="cursor-pointer whitespace-nowrap text-teal underline-offset-2 hover:underline"
            >
              {c.code}
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" className="w-80 space-y-2 p-3 text-xs text-ink-2">
            <p className="text-sm font-semibold text-ink">{c.display}</p>
            <dl className="grid grid-cols-[4.5rem_1fr] gap-y-0.5">
              <dt className="text-ink-3">Code</dt>
              <dd>
                {system} {c.code}
              </dd>
              <dt className="text-ink-3">System</dt>
              <dd className="break-all">{FHIR_SYSTEM_URI[system] ?? "Not recorded"}</dd>
              <dt className="text-ink-3">Source</dt>
              <dd>{c.source}</dd>
              {c.description && (
                <>
                  <dt className="text-ink-3">Use</dt>
                  <dd>{c.description}</dd>
                </>
              )}
              {text && (
                <>
                  <dt className="text-ink-3">Read from</dt>
                  <dd>{text}</dd>
                </>
              )}
            </dl>
            {system !== "ICD-10" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("spehr:dict-switch-tab", {
                      detail: {
                        tab: "crossmap",
                        prefillEvent: "spehr:crossmap-prefill",
                        prefillDetail: {
                          code: c.code,
                          sourceVocab: system,
                          targetVocab: "ICD-10-CM",
                        },
                      },
                    }),
                  )
                }
              >
                Translate to ICD-10
              </Button>
            )}
          </PopoverContent>
        </Popover>
      ))}
      {more > 0 && <span className="text-ink-3">and {more} more</span>}
    </span>
  );
}
