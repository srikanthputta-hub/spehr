/**
 * The chart's Preventive / Screening list. Where care gaps (value_set_uses, use_type care_gap) apply to the patient
 * it lists them, open ("Due") first; otherwise, and while loading or if they cannot be read, the fixed rows it always
 * showed.
 */
import { useEffect, useState } from "react";
import { warningText } from "@/components/chart/styles";
import { supabase } from "@/integrations/supabase/client";
import { loadValueSetUses } from "@/lib/value-set-uses";
import {
  CARE_GAPS_CONSUMER,
  loadCareGapsForMrn,
  screeningRows,
  type CareGapResult,
} from "@/lib/care-gaps";
import { setResolverFor } from "@/hooks/useCdsSuggestionsWatcher";

export function PreventiveScreeningList({ mrn }: { mrn: string }) {
  const [gaps, setGaps] = useState<CareGapResult[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setGaps(null);
    void loadCareGapsForMrn(mrn, {
      client: supabase,
      loadUses: () => loadValueSetUses(),
      resolveSets: () => setResolverFor(CARE_GAPS_CONSUMER),
    }).then((g) => {
      if (!cancelled) setGaps(g);
    });
    return () => {
      cancelled = true;
    };
  }, [mrn]);
  const { source, rows } = screeningRows(gaps);
  return (
    <ul className="divide-y divide-border text-[max(0.75rem,11px)]" data-source={source}>
      {rows.map((r) => (
        <li key={r.label} className="px-3 py-2 flex justify-between gap-2" title={r.title}>
          <span>{r.label}</span>
          <span
            className={
              r.tone === "due"
                ? `${warningText} whitespace-nowrap`
                : "text-muted-foreground font-semibold whitespace-nowrap"
            }
          >
            {r.status}
          </span>
        </li>
      ))}
    </ul>
  );
}
