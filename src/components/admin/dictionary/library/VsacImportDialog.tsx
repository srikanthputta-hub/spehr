import { useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/admin/admin-ui";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import type { TablesInsert } from "@/integrations/supabase/types";
import {
  buildVsacImportInsert,
  formatDependencyLinkedMessages,
  linkPendingDependencies,
  summarizeLinkedDependenciesForToast,
  type VsacExpansionResult,
} from "@/lib/value-set-registry";
import { fetchVsacExpansion } from "@/lib/vsac-import";
import { logActivity } from "../activity-log";
import { STATUS_LABEL, typeLabel, type ValueSet } from "./value-set";

const PREVIEW = 30;

/** Reads a set from VSAC by its OID, shows what it holds, and saves it to the library as a draft. */
export function VsacImportDialog({
  sets,
  onClose,
  onImported,
  onView,
  onResync,
}: {
  /** The library, to find a set that already has the OID. */
  sets: ValueSet[];
  onClose: () => void;
  onImported: () => void;
  onView: (set: ValueSet) => void;
  onResync: (set: ValueSet) => void;
}) {
  const [oid, setOid] = useState("");
  const [name, setName] = useState("");
  const [found, setFound] = useState<VsacExpansionResult | null>(null);
  const [duplicate, setDuplicate] = useState<ValueSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"fetch" | "import" | null>(null);

  const fetchSet = async () => {
    setDuplicate(null);
    setError(null);
    setFound(null);
    setBusy("fetch");
    try {
      const result = await fetchVsacExpansion(oid);
      setFound(result);
      setName(result.title || result.name || `VSAC ${oid.trim()}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const importSet = async (evenIfPresent: boolean) => {
    if (!found) return;
    const existing = sets.find((s) => s.oid === found.oid);
    if (existing && !evenIfPresent) {
      setDuplicate(existing);
      return;
    }
    setDuplicate(null);
    setBusy("import");
    try {
      const insert = buildVsacImportInsert(found, name);
      const { data, error } = await supabase
        .from("custom_value_sets")
        // A set without codes has no code system, which the generated type does not allow for.
        .insert(insert as unknown as TablesInsert<"custom_value_sets">)
        .select("id")
        .single();
      if (error) {
        setError(error.message);
        return;
      }
      // A part of the record that was waiting for a set of this name is bound to it now.
      const linked = await linkPendingDependencies(insert.name, data.id);
      toast.success(
        `Imported "${insert.name}" (${insert.codes.length} codes) as draft${summarizeLinkedDependenciesForToast(linked, false)}`,
      );
      logActivity(
        "library",
        "imported_from_vsac",
        `Imported "${insert.name}" from VSAC (${insert.codes.length} codes) — OID ${found.oid}`,
      );
      for (const message of formatDependencyLinkedMessages(insert.name, linked, false))
        logActivity("library", "dependency_linked", message, data.id);
      onImported();
      onClose();
    } finally {
      setBusy(null);
    }
  };

  const facts: [string, string | null][] = found
    ? [
        ["Name", found.name],
        ["Title", found.title],
        ["Codes", String(found.total)],
        ["Type", typeLabel(found.type)],
        ["Publisher", found.publisher],
      ]
    : [];

  return (
    <ModalDialog
      size="xl"
      title="Import Value Set from VSAC"
      description="Reads a published value set from the NLM Value Set Authority Center by its OID and saves it as a draft."
      onClose={onClose}
      bodyClassName="space-y-3"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => void importSet(false)}
            disabled={!found || busy !== null || !name.trim()}
          >
            {busy === "import" ? "Importing…" : "Import as Draft"}
          </Button>
        </>
      }
    >
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (oid.trim() && busy === null) void fetchSet();
        }}
      >
        <div className="min-w-0 flex-1">
          <Field label="VSAC OID">
            {(id) => (
              <Input
                id={id}
                value={oid}
                onChange={(e) => setOid(e.target.value)}
                placeholder="For example 2.16.840.1.113883.3.464.1003.103.12.1001"
              />
            )}
          </Field>
        </div>
        <Button type="submit" variant="outline" disabled={busy !== null || !oid.trim()}>
          {busy === "fetch" ? "Fetching…" : "Fetch from VSAC"}
        </Button>
      </form>

      {error && (
        <p role="alert" className="text-sm text-critical">
          {error}
        </p>
      )}

      {duplicate && (
        <div
          role="alert"
          className="space-y-2 border-l-2 border-warning bg-warning-soft px-3 py-2 text-sm text-ink"
        >
          <p>
            The library already has a set with this OID: <strong>{duplicate.name}</strong> (
            {STATUS_LABEL[duplicate.status].toLowerCase()}, {duplicate.codes.length} codes). A
            second import would make a duplicate.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" onClick={() => onView(duplicate)}>
              View it
            </Button>
            <Button size="sm" variant="outline" onClick={() => onResync(duplicate)}>
              Re-sync it
            </Button>
            <Button size="sm" variant="outline" onClick={() => void importSet(true)}>
              Import as a new version anyway
            </Button>
          </div>
        </div>
      )}

      {found && (
        <>
          <dl className="grid grid-cols-[5rem_1fr] gap-y-0.5 text-sm">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-ink-3">{label}</dt>
                <dd>{value ?? "Not given by VSAC"}</dd>
              </div>
            ))}
          </dl>
          <Field
            label="Value Set Name (editable)"
            hint={found.publisher && "The publisher is saved as the steward."}
          >
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <CodeTable
            caption={`Codes, first ${Math.min(PREVIEW, found.codes.length)} of ${found.codes.length}`}
            codes={found.codes.slice(0, PREVIEW)}
          />
        </>
      )}
    </ModalDialog>
  );
}

/** Codes in a box that scrolls by itself. */
export function CodeTable({
  caption,
  codes,
}: {
  caption: string;
  codes: { code: string; display: string; vocabulary?: string | null }[];
}) {
  return (
    <div tabIndex={0} className="max-h-64 overflow-auto border border-line">
      <table className="w-full text-left text-sm">
        <caption className="border-b border-line bg-surface-2 px-2 py-1 text-left text-xs font-semibold text-ink-2">
          {caption}
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Code</th>
            <th scope="col">Display</th>
            <th scope="col">Vocabulary</th>
          </tr>
        </thead>
        <tbody>
          {codes.map((c, i) => (
            <tr key={`${c.code}-${i}`} className="border-b border-line last:border-b-0">
              <td className="break-all px-2 py-0.5 tabular-nums text-ink">{c.code}</td>
              <td className="px-2 py-0.5">{c.display}</td>
              <td className="px-2 py-0.5 text-ink-3">{c.vocabulary}</td>
            </tr>
          ))}
          {codes.length === 0 && (
            <tr>
              <td colSpan={3} className="px-2 py-1 text-ink-3">
                None
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
