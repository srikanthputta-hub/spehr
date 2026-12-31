import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { allergyStatus, type AllergySource, type AllergyStatus } from "@/lib/allergies";

/** The active rows of the allergies table for one patient. A failed read throws: it must not look like "none". */
export async function loadChartedAllergies(mrn: string) {
  const { data, error } = await supabase
    .from("allergies")
    .select("substance, reaction")
    .eq("mrn", mrn)
    .eq("status", "active");
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** The allergies of one patient, from the patient record and the charted rows, read once for every view of it. */
export function useAllergyStatus(
  p: AllergySource & { mrn: string },
): AllergyStatus & { incomplete?: boolean } {
  const { data, isError } = useQuery({
    queryKey: ["charted-allergies", p.mrn],
    queryFn: () => loadChartedAllergies(p.mrn),
    refetchInterval: 60_000,
  });
  const status = allergyStatus(p, data ?? null);
  if (data) return status;
  if (status.state !== "recorded")
    return { ...status, text: isError ? "Could not be read" : "Checking…" };
  return isError
    ? { ...status, text: `${status.text} (the list may be incomplete)`, incomplete: true }
    : status;
}
