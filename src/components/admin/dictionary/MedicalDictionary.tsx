import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FacilitySelect, NativeSelect } from "@/components/admin/admin-ui";
import { AutoApiManualBanner } from "@/components/admin/AutoApiManualBanner";
import { BoardHeader } from "@/components/BoardShell";
import { InlineError } from "@/components/common/InlineError";
import { WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import type { DictionarySubtabId } from "@/lib/system-admin-search";
import { toFhirCodeSystem } from "@/lib/terminology-lookup";
import { CODE_SYSTEMS } from "./code-systems";
import { CrossMapStudio } from "./CrossMapStudio";
import { LibraryTabs } from "./LibraryTabs";
import { LiveTerminologyMatrix } from "./LiveTerminologyMatrix";
import NlpApprovalTrail from "./NlpApprovalTrail";
import NlpAuditLogsPanel from "./NlpAuditLogsPanel";
import { SafetyAlerts } from "./SafetyAlerts";
import { SearchTerminologyDialog } from "./SearchTerminologyDialog";
import { TaxonomyTree } from "./TaxonomyTree";
import { TerminologyStatusStrip } from "./TerminologyStatusStrip";
import { countRecordsUsing, useDictionary, useRecentCodes } from "./use-dictionary";
import { VsacAuthoringWorkspace } from "./VsacAuthoringWorkspace";

const SECTIONS: { id: DictionarySubtabId; label: string }[] = [
  { id: "library", label: "Value Set Library" },
  { id: "crossmap", label: "Cross-Map Studio" },
  { id: "audits", label: "NLP Audit Logs" },
  { id: "safety", label: "Safety Alerts" },
  { id: "matrix", label: "Live Terminology Matrix" },
  { id: "autoterm", label: "Auto Terminologist" },
  { id: "taxonomy", label: "Taxonomy Tree" },
];

function downloadCodeSystem(system: string, fhir: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(fhir, null, 2)], { type: "application/fhir+json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `CodeSystem-${system.replace(/\s+/g, "_")}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Value sets and code systems: the library, its authoring, and where the codes are used in the record. */
export function MedicalDictionary({
  urlSubtab,
  packetSlug,
  view,
  onSubtabChange,
}: {
  urlSubtab?: DictionarySubtabId;
  packetSlug?: string;
  view?: "attention";
  onSubtabChange: (subtab: DictionarySubtabId) => void;
}) {
  // The address names the section when it is opened by a link; a panel can also ask for another one.
  const [subtab, setSubtab] = useState<DictionarySubtabId>(urlSubtab ?? "library");
  useEffect(() => setSubtab(urlSubtab ?? "library"), [urlSubtab]);
  const [facility, setFacility] = useState("all");
  const [system, setSystem] = useState<string>(CODE_SYSTEMS[0]);
  const [searching, setSearching] = useState(false);
  const { rows, setRows, error, load } = useDictionary();
  const { recent, failed, retry } = useRecentCodes(facility, rows);

  useEffect(() => {
    const onSwitch = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      if (d.tab) setSubtab(d.tab);
      // The section it opens hears the event only once it is on the page.
      if (d.prefillEvent && d.prefillDetail)
        setTimeout(
          () => window.dispatchEvent(new CustomEvent(d.prefillEvent, { detail: d.prefillDetail })),
          50,
        );
    };
    window.addEventListener("spehr:dict-switch-tab", onSwitch);
    window.addEventListener("spehr:switch-tab", onSwitch);
    return () => {
      window.removeEventListener("spehr:dict-switch-tab", onSwitch);
      window.removeEventListener("spehr:switch-tab", onSwitch);
    };
  }, []);

  const exportFhir = () => {
    const entries = (rows ?? []).filter((r) => r.code_system === system);
    downloadCodeSystem(system, toFhirCodeSystem(system, entries));
    toast.success("FHIR CodeSystem exported", {
      description: `${system}, ${entries.length} concepts`,
    });
  };

  /** A code on a patient's record is never removed, nor one whose use could not be checked. */
  const removeEntry = async (id: string) => {
    const entry = rows?.find((r) => r.id === id);
    if (!entry) return;
    const name = `${entry.code_system} ${entry.code}`;
    const used = await countRecordsUsing(entry);
    if (used === null) {
      toast.error("Not removed", {
        description: `Could not check whether ${name} is used on patient records. Try again.`,
      });
      return;
    }
    if (used > 0) {
      toast.error("Not removed: the code is in use", {
        description: `${name} is on ${used} patient record${used === 1 ? "" : "s"}. Recode those first.`,
      });
      return;
    }
    if (
      !window.confirm(
        `Remove ${name} — "${entry.display}" from the dictionary? This cannot be undone.`,
      )
    )
      return;
    setRows((all) => all?.filter((r) => r.id !== id) ?? null);
    const { error } = await supabase.from("medical_terminology").delete().eq("id", id);
    if (error) {
      setRows((all) => all && [...all, entry]);
      toast.error("Could not remove entry", { description: error.message });
      return;
    }
    toast.success("Entry removed");
  };

  const section = SECTIONS.find((s) => s.id === subtab);
  return (
    <>
      <BoardHeader
        title={subtab === "library" ? "Medical Dictionary" : (section?.label ?? "")}
        actions={
          <>
            {subtab === "library" && (
              <span className="flex items-center gap-1.5 max-md:hidden">
                <NativeSelect
                  value={system}
                  onChange={(e) => setSystem(e.target.value)}
                  title="Code system to export"
                  aria-label="Code system to export"
                >
                  {CODE_SYSTEMS.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </NativeSelect>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!rows}
                  onClick={exportFhir}
                  title={`Download ${system} as a FHIR CodeSystem JSON`}
                >
                  Export FHIR
                </Button>
              </span>
            )}
            <FacilitySelect all value={facility} onChange={setFacility} />
            <Button size="sm" variant="outline" onClick={() => setSearching(true)}>
              Search Terminology
            </Button>
          </>
        }
      />
      <WorkQueue
        label="Parts of the medical dictionary"
        tabs={SECTIONS}
        tab={subtab}
        onTab={(id) => {
          setSubtab(id as DictionarySubtabId);
          onSubtabChange(id as DictionarySubtabId);
        }}
        detailLabel="Details"
      >
        <TerminologyStatusStrip />
        <AutoApiManualBanner />
        {(error || failed) && (
          <div className="p-2">
            <InlineError
              message={
                error
                  ? `Could not load the dictionary: ${error}.`
                  : "Could not read which codes recent admissions use."
              }
              onRetry={() => {
                if (error) void load();
                if (failed) retry();
              }}
            />
          </div>
        )}
        {subtab === "library" && <LibraryTabs />}
        {subtab === "crossmap" && <CrossMapStudio />}
        {subtab === "audits" && (
          <>
            <NlpAuditLogsPanel />
            <NlpApprovalTrail />
          </>
        )}
        {subtab === "matrix" && <LiveTerminologyMatrix entries={rows ?? []} facility={facility} />}
        {subtab === "safety" && <SafetyAlerts facility={facility} />}
        {subtab === "autoterm" && <VsacAuthoringWorkspace packetSlug={packetSlug} view={view} />}
        {subtab === "taxonomy" && (
          <TaxonomyTree rows={rows} recent={recent} onDelete={(id) => void removeEntry(id)} />
        )}
      </WorkQueue>
      <SearchTerminologyDialog
        open={searching}
        system={system}
        onOpenChange={setSearching}
        onSaved={(entry) => {
          setRows((all) =>
            [...(all ?? []).filter((r) => r.id !== entry.id), entry].sort(
              (a, b) => a.code_system.localeCompare(b.code_system) || a.code.localeCompare(b.code),
            ),
          );
          setSystem(entry.code_system);
        }}
      />
    </>
  );
}
