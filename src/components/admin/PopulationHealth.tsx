import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { getCodedKeywordSuggestions, runPopulationQuery } from "@/lib/auto-api.functions";
import { FACILITY_NAMES, facilityOptionLabel } from "@/lib/facility-specialties";
import { formatCellTime, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Field, NativeSelect } from "./admin-ui";

const WINDOWS = [
  { label: "Last 6h", hours: 6 },
  { label: "Last 12h", hours: 12 },
  { label: "Last 24h", hours: 24 },
  { label: "Last 7 days", hours: 24 * 7 },
];

type CodeSystem = "SNOMED" | "ICD10" | "LOINC" | "RXNORM";
const CODE_SYSTEMS: { value: CodeSystem; label: string; example: string }[] = [
  { value: "SNOMED", label: "SNOMED CT", example: "chest pain, sepsis" },
  { value: "ICD10", label: "ICD-10", example: "pneumonia" },
  { value: "LOINC", label: "LOINC", example: "lactate, troponin" },
  { value: "RXNORM", label: "RxNorm", example: "aspirin, metformin" },
];
/** Without a keyword or a value set the query reads this many admissions at most. */
const OPEN_LIMIT = 500;

type Result = Awaited<ReturnType<typeof runPopulationQuery>>;
type Suggestion = { code: string; display: string; count: number };
type CohortRow = {
  mrn: string;
  name: string | null;
  age: number | null;
  gender: string | null;
  facility_name: string | null;
  chief_complaint: string | null;
  admission_time: string | null;
};

const COLUMNS: DataTableColumn<CohortRow>[] = [
  {
    id: "mrn",
    header: "MRN",
    value: (r) => r.mrn,
    cell: (r) => (
      <Link to="/patient/$mrn" params={{ mrn: r.mrn }} className="text-teal hover:underline">
        {r.mrn}
      </Link>
    ),
    className: "whitespace-nowrap",
  },
  {
    id: "name",
    header: "Patient",
    value: (r) => r.name ?? "Name not recorded",
    className: "font-semibold text-ink",
  },
  { id: "age", header: "Age", align: "right", value: (r) => r.age, text: ageText, cell: ageText },
  { id: "gender", header: "Sex", value: (r) => r.gender ?? "Not recorded" },
  { id: "facility", header: "Facility", value: (r) => r.facility_name ?? "Not recorded" },
  {
    id: "complaint",
    header: "Reason for admission",
    value: (r) => r.chief_complaint ?? "Not recorded",
    className: "min-w-56",
  },
  {
    id: "admitted",
    header: "Admitted",
    value: (r) => r.admission_time,
    text: (r) => formatDateTime(r.admission_time),
    cell: (r) => formatCellTime(r.admission_time),
    className: "whitespace-nowrap",
  },
];

function ageText(r: CohortRow) {
  return r.age == null ? "Not recorded" : String(r.age);
}

const chip = (on: boolean) =>
  cn(
    "h-7 rounded-md border border-input bg-surface px-2 text-xs text-ink-2 hover:bg-surface-3",
    on && "border-teal bg-teal-soft font-semibold text-ink",
  );

/** Finds the patients who have a code: by keyword in one code system, or by any code of a published value set. */
export function PopulationHealth() {
  const run = useServerFn(runPopulationQuery);
  const [codeSystem, setCodeSystem] = useState<CodeSystem>("SNOMED");
  const [keyword, setKeyword] = useState("");
  const [facilities, setFacilities] = useState<string[]>([]);
  const [windowHours, setWindowHours] = useState(24 * 7);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [valueSetId, setValueSetId] = useState("");
  const { sets, failed: setsFailed } = usePublishedSets();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<(Result & { capped: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ranged = Boolean(fromDate || toDate);

  const submit = async () => {
    setLoading(true);
    setError(null);
    const since = ranged
      ? fromDate && new Date(`${fromDate}T00:00:00.000Z`).toISOString()
      : new Date(Date.now() - windowHours * 3_600_000).toISOString();
    const until = toDate && new Date(`${toDate}T23:59:59.999Z`).toISOString();
    try {
      const r = await run({
        data: {
          code_system: keyword.trim() ? codeSystem : undefined,
          keyword: keyword.trim() || undefined,
          facilities: facilities.length > 0 ? facilities : undefined,
          since_iso: since || undefined,
          until_iso: until || undefined,
          value_set_id: valueSetId || undefined,
        },
      });
      setResult({ ...r, capped: !keyword.trim() && !valueSetId && r.total >= OPEN_LIMIT });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResult(null);
    } finally {
      setLoading(false);
    }
  };
  const clearDates = () => {
    setFromDate("");
    setToDate("");
  };

  return (
    <section aria-labelledby="cohort-query" className="border-t border-line-strong bg-surface">
      <div className="flex items-center gap-1 border-b border-line bg-surface-3 px-3 py-1">
        <h2 id="cohort-query" className="text-sm font-semibold text-ink">
          Cohort query
        </h2>
        <InfoHint text="Choose a code system and type a keyword: the list offers the terms that patients here really have, each with its code and number of records. Or choose a published value set, which finds every patient with any of its codes. The result keeps to the chosen facilities and times." />
      </div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2 px-3 py-2">
        <Field label="Code system">
          {(id) => (
            <NativeSelect
              id={id}
              value={codeSystem}
              onChange={(e) => setCodeSystem(e.target.value as CodeSystem)}
            >
              {CODE_SYSTEMS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label="Keyword">
          {(id) => (
            <KeywordInput id={id} system={codeSystem} value={keyword} onChange={setKeyword} />
          )}
        </Field>
        <Field
          label="Filter by published value set"
          hint={setsFailed ? "The value sets could not be read." : undefined}
        >
          {(id) => (
            <NativeSelect
              id={id}
              className="w-72"
              value={valueSetId}
              onChange={(e) => setValueSetId(e.target.value)}
            >
              <option value="">None, use the keyword</option>
              {sets.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.codes} codes)
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <div role="group" aria-label="Facilities" className="flex flex-wrap gap-1">
          {FACILITY_NAMES.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={facilities.includes(f)}
              title={facilityOptionLabel(f)}
              onClick={() =>
                setFacilities((all) => (all.includes(f) ? all.filter((x) => x !== f) : [...all, f]))
              }
              className={chip(facilities.includes(f))}
            >
              {f}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Time window" className="flex flex-wrap items-center gap-1">
          {WINDOWS.map((w) => (
            <button
              key={w.hours}
              type="button"
              aria-pressed={!ranged && windowHours === w.hours}
              onClick={() => {
                setWindowHours(w.hours);
                clearDates();
              }}
              className={chip(!ranged && windowHours === w.hours)}
            >
              {w.label}
            </button>
          ))}
          <DateField label="From" value={fromDate} onChange={setFromDate} />
          <DateField label="To" value={toDate} onChange={setToDate} />
          {ranged && (
            <Button size="sm" variant="ghost" onClick={clearDates}>
              Clear
            </Button>
          )}
        </div>
        <Button size="sm" disabled={loading} onClick={() => void submit()}>
          {loading ? "Running…" : "Run cohort query"}
        </Button>
      </div>
      {error && (
        <div className="px-3 pb-2">
          <InlineError message={`Query failed: ${error}`} />
        </div>
      )}
      {result && <CohortResult result={result} />}
    </section>
  );
}

function CohortResult({ result }: { result: Result & { capped: boolean } }) {
  const top = [
    ["Laboratory tests (LOINC)", result.top_loinc],
    ["Conditions (SNOMED CT or ICD-10)", result.top_snomed],
    ["Medications (RxNorm)", result.top_rxnorm],
  ] as const;
  return (
    <div className="border-t border-line">
      {result.incomplete && (
        <p role="alert" className="border-l-2 border-warning bg-warning-soft px-3 py-1.5 text-sm">
          Part of the record could not be read, so patients may be missing from this result.
        </p>
      )}
      <dl className="flex flex-wrap gap-x-6 px-3 py-1.5 text-sm [&_dd]:inline [&_dd]:font-semibold [&_dd]:text-ink [&_dt]:mr-1 [&_dt]:inline [&_dt]:text-ink-2">
        <div>
          <dt>Patients</dt>
          <dd>
            {result.total}
            {result.capped && ", the newest only"}
          </dd>
        </div>
        <div>
          <dt>Mean age</dt>
          <dd>{result.avg_age || "Not known"}</dd>
        </div>
        <div>
          <dt>Sex</dt>
          <dd>
            {Object.entries(result.gender_distribution)
              .map(([g, n]) => `${n} ${g}`)
              .join(", ") || "Not known"}
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap border-t border-line empty:hidden">
        {top
          .filter(([, codes]) => codes.length > 0)
          .map(([title, codes]) => (
            <div
              key={title}
              className="min-w-72 flex-1 border-r border-line px-3 py-1.5 last:border-r-0"
            >
              <h3 className="text-xs font-semibold text-ink-2">{title}</h3>
              <ul className="text-sm">
                {codes.map((c) => (
                  <li key={c.label} className="flex justify-between gap-2">
                    <span className="min-w-0 break-words">{c.label}</span>
                    <span className="tabular-nums text-ink-2">{c.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </div>
      <DataTable
        id="population-cohort"
        label="Patients in the cohort"
        columns={COLUMNS}
        rows={result.rows as CohortRow[]}
        rowKey={(r) => r.mrn}
        csvName="population-cohort"
        toolbar={
          result.total > result.rows.length && (
            <span className="text-xs text-ink-2">
              First {result.rows.length} of {result.total}
            </span>
          )
        }
        empty={<EmptyState className="border-0" description="No patient matches this query." />}
        scrollClassName="max-h-96"
      />
    </div>
  );
}

function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="ml-1 inline-flex items-center gap-1 text-xs text-ink-2">
      {label}
      <Input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 w-34 px-1.5 text-xs"
      />
    </label>
  );
}

/** A keyword field that offers the coded terms patients really have. */
function KeywordInput({
  id,
  system,
  value,
  onChange,
}: {
  id: string;
  system: CodeSystem;
  value: string;
  onChange: (v: string) => void;
}) {
  const suggest = useServerFn(getCodedKeywordSuggestions);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const term = value.trim();
    const mine = ++request.current;
    setItems([]);
    if (term.length < 2) return setOpen(false);
    const timer = window.setTimeout(() => {
      suggest({ data: { system, query: term } })
        .then((r) => {
          if (mine !== request.current) return;
          setItems(r.items);
          setOpen(true);
        })
        .catch((e) => console.error("[PopulationHealth] no suggestions:", e));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [value, system, suggest]);

  return (
    <div
      className="relative"
      onKeyDown={(e: KeyboardEvent) => e.key === "Escape" && setOpen(false)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(items.length > 0)}
        placeholder={`For example ${CODE_SYSTEMS.find((s) => s.value === system)!.example}`}
        autoComplete="off"
        className="h-7 w-72 max-w-full"
      />
      {open && items.length > 0 && (
        <ul
          aria-label="Terms in the record"
          className="absolute z-30 max-h-64 w-96 max-w-[80vw] overflow-auto rounded border border-line-strong bg-surface shadow-md"
        >
          {items.map((s) => (
            <li key={s.code + s.display}>
              <button
                type="button"
                onClick={() => {
                  onChange(s.display);
                  setOpen(false);
                }}
                className="flex w-full gap-2 px-2 py-1 text-left text-sm hover:bg-teal-soft"
              >
                <span className="shrink-0 tabular-nums text-ink-2">{s.code}</span>
                <span className="min-w-0 flex-1 break-words">{s.display}</span>
                <span className="shrink-0 tabular-nums text-ink-3">
                  {s.count.toLocaleString("en-US")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function usePublishedSets() {
  const [sets, setSets] = useState<{ id: string; name: string; codes: number }[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let left = false;
    void supabase
      .from("custom_value_sets")
      .select("id, name, codes")
      .eq("status", "published")
      .order("name", { ascending: true })
      .then(({ data, error }) => {
        if (left) return;
        setFailed(!!error);
        setSets(
          (data ?? []).map((v) => ({
            id: v.id,
            name: v.name,
            codes: Array.isArray(v.codes) ? v.codes.length : 0,
          })),
        );
      });
    return () => {
      left = true;
    };
  }, []);
  return { sets, failed };
}
