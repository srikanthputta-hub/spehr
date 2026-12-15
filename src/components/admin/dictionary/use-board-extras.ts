import { useCallback, useEffect, useState } from "react";
import { listAuditFindings, type AuditFinding } from "@/lib/value-set-audit";
import { listRetirementProposals, type RetirementProposal } from "@/lib/value-set-retirement";

/** Loads a list once and again on `reload`; `rows` is null until the first answer. */
function useList<T>(fetcher: () => Promise<T[]>) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setRows(await fetcher());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [fetcher]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { rows, error, reload: () => void reload() };
}

/** The "To wire" findings. */
export function useWireFindings() {
  return useList<AuditFinding>(listAuditFindings);
}

/** The "To retire" proposals. */
export function useRetirements() {
  return useList<RetirementProposal>(listRetirementProposals);
}
