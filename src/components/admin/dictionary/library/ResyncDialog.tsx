import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { DISABLED_MESSAGE, useRolePermissions } from "@/hooks/useRolePermissions";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { VsacExpansionResult } from "@/lib/value-set-registry";
import { fetchVsacExpansion } from "@/lib/vsac-import";
import { logActivity } from "../activity-log";
import { LIBRARY_ACTOR, typeLabel, vocabularyOf, type ValueSet } from "./value-set";
import { CodeTable } from "./VsacImportDialog";

const codeOf = (c: { code?: string }) => String(c.code ?? "").trim();

/** Compares a set with what VSAC holds now, and takes over VSAC's codes once a person agrees. */
export function ResyncDialog({
  set,
  onClose,
  onDone,
}: {
  set: ValueSet;
  onClose: () => void;
  onDone: () => void;
}) {
  const { can, gate } = useRolePermissions();
  const allowed = can("dictionary.steward_approve");
  const [fresh, setFresh] = useState<VsacExpansionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    fetchVsacExpansion(set.oid ?? "").then(
      (r) => current && setFresh(r),
      (e) => current && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      current = false;
    };
  }, [set.oid]);

  const now = new Set(set.codes.map(codeOf));
  const next = new Set((fresh?.codes ?? []).map(codeOf));
  const added = (fresh?.codes ?? []).filter((c) => !now.has(codeOf(c)));
  const removed = set.codes
    .filter((c) => codeOf(c) && !next.has(codeOf(c)))
    .map((c) => ({ code: c.code, display: c.display, vocabulary: vocabularyOf(c, set) }));

  const apply = async () => {
    if (!fresh) return;
    setBusy(true);
    const at = new Date().toISOString();
    const [count, was] = [fresh.codes.length, set.codes.length];
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        codes: fresh.codes.map((c) => ({ code: c.code, display: c.display, system: c.vocabulary })),
        type: fresh.type,
        change_history: [
          ...set.change_history,
          {
            at,
            actor: LIBRARY_ACTOR,
            change: `Re-synced from VSAC — ${count} codes, was ${was} (${added.length} added, ${removed.length} removed)`,
          },
        ] as unknown as Json,
        updated_at: at,
      })
      .eq("id", set.id);
    setBusy(false);
    if (error) {
      toast.error("Re-sync failed", { description: error.message });
      return;
    }
    toast.success(`Re-synced "${set.name}" from VSAC: ${count} codes, was ${was}`);
    logActivity(
      "library",
      "resynced_from_vsac",
      `Re-synced "${set.name}" from VSAC (OID ${set.oid}) — ${count} codes, was ${was}`,
      set.id,
    );
    onDone();
    onClose();
  };

  return (
    <ModalDialog
      size="xl"
      title={`Re-sync "${set.name}" from VSAC`}
      description={`Reads OID ${set.oid} again and shows what changed since the set was imported.`}
      onClose={onClose}
      bodyClassName="space-y-3 text-sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            {...gate("dictionary.steward_approve", () => void apply())}
            disabled={!allowed || !fresh || busy}
          >
            {busy ? "Applying…" : "Apply Re-sync"}
          </Button>
        </>
      }
    >
      {error ? (
        <p role="alert" className="text-critical">
          {error}
        </p>
      ) : !fresh ? (
        <p role="status" className="text-ink-3">
          Reading the set from VSAC…
        </p>
      ) : (
        <>
          <p>
            {set.codes.length} codes now, {fresh.codes.length} after the re-sync: {added.length}{" "}
            added, {removed.length} removed. Type {typeLabel(fresh.type)}
            {fresh.type !== set.type && `, was ${typeLabel(set.type)}`}.
          </p>
          {added.length + removed.length === 0 ? (
            <p>No changes. The set is up to date with VSAC.</p>
          ) : (
            <>
              <CodeTable caption={`Added (${added.length})`} codes={added} />
              <CodeTable caption={`Removed (${removed.length})`} codes={removed} />
            </>
          )}
        </>
      )}
      {!allowed && <p className="text-xs text-ink-2">{DISABLED_MESSAGE}</p>}
    </ModalDialog>
  );
}
