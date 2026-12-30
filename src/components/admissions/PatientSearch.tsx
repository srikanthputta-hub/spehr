import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { patientSearchFilters } from "@/lib/appointment-booking";
import { formatDate } from "@/lib/format";
import { listName } from "@/lib/patient-name";
import { Field } from "./fields";

export interface PatientHit {
  mrn: string;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  dob: string | null;
}

/** Finds a patient of this facility by name or MRN while something is typed. */
export function PatientSearch({
  facility,
  none,
  onChoose,
}: {
  facility: string;
  /** What to do when nobody matches. */
  none: string;
  onChoose: (p: PatientHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ hits: PatientHit[]; error: string | null } | null>(null);

  useEffect(() => {
    const filters = patientSearchFilters(query);
    if (!filters) {
      setFound(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      let q = supabase
        .from("patients")
        .select("mrn, name, first_name, last_name, dob")
        .eq("facility_name", facility)
        .not("mrn", "is", null);
      for (const f of filters) q = q.or(f);
      const { data, error } = await q
        .order("admission_time", { ascending: false, nullsFirst: false })
        .limit(8);
      if (!cancelled) setFound({ hits: data ?? [], error: error?.message ?? null });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, facility]);

  return (
    <div>
      <Field label="Find patient by name or MRN">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Two letters or more"
        />
      </Field>
      {found?.error && (
        <p role="alert" className="mt-1 text-sm text-critical">
          The patients could not be searched: {found.error}
        </p>
      )}
      {found && !found.error && (
        <ul
          aria-label="Matching patients"
          className="mt-1 max-h-44 divide-y divide-line overflow-y-auto rounded-md border border-line bg-surface text-sm"
        >
          {found.hits.length === 0 && (
            <li className="px-2 py-1.5 text-ink-2">
              No patient at {facility} matches. {none}
            </li>
          )}
          {found.hits.map((p) => (
            <li key={p.mrn}>
              <button
                type="button"
                onClick={() => {
                  onChoose(p);
                  setQuery("");
                }}
                className="flex w-full flex-wrap gap-x-3 px-2 py-1.5 text-left hover:bg-teal-soft"
              >
                <span className="font-semibold text-ink">{listName(p, p.name ?? undefined)}</span>
                <span className="tabular-nums text-ink-2">{p.mrn}</span>
                <span className="text-ink-2">
                  {p.dob ? `Born ${formatDate(p.dob)}` : "Date of birth not recorded"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
