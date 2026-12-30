import { useCallback, useEffect, useMemo, useState } from "react";
import { CloudUpload, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { downloadFhir } from "@/components/admin/download";
import { ModalDialog } from "@/components/common/ModalDialog";
import { StatusBadge } from "@/components/common/StatusBadge";
import { WorkQueue } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { DISABLED_MESSAGE, useRolePermissions } from "@/hooks/useRolePermissions";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { formatCellTime, formatDate, formatDateTime } from "@/lib/format";
import { requestTerminologyUpdate } from "@/lib/value-set-registry";
import { ActivityLog, logActivity } from "../activity-log";
import { ExpandOperation } from "../FhirOperations";
import { UsageHistoryPanel } from "../UsageHistoryPanel";
import { ResyncDialog } from "./ResyncDialog";
import {
  LIBRARY_ACTOR,
  STATUS_LABEL,
  isVsacOid,
  toFhirValueSet,
  toValueSet,
  typeLabel,
  type ValueSet,
  type ValueSetStatus,
} from "./value-set";
import { ValueSetPane } from "./ValueSetPane";
import { VsacImportDialog } from "./VsacImportDialog";

/** The library opens on what the record reads: the published sets. */
const STATUS_TABS: { id: string; label: string; holds: ValueSetStatus[] }[] = [
  { id: "published", label: "Published", holds: ["published"] },
  { id: "draft", label: "Draft", holds: ["draft"] },
  { id: "review", label: "Review", holds: ["review"] },
  { id: "retired", label: "Retired", holds: ["deprecated", "retired"] },
];
const STEWARD = "dictionary.steward_approve";

/** How many parts of the record refer to a set, or null when that could not be read. Nothing in the database stops a
 *  set that is in use from being deleted. */
async function countUses(id: string): Promise<number | null> {
  try {
    const answers = await Promise.all([
      supabase
        .from("value_set_dependencies")
        .select("id", { count: "exact", head: true })
        .eq("value_set_id", id),
      supabase
        .from("cross_reactivity_rules")
        .select("id", { count: "exact", head: true })
        .or(`allergy_value_set_id.eq.${id},drug_value_set_id.eq.${id}`),
      supabase
        .from("drug_interaction_rules")
        .select("id", { count: "exact", head: true })
        .or(`drug_a_value_set_id.eq.${id},drug_b_value_set_id.eq.${id}`),
    ]);
    if (answers.some((a) => a.error)) return null;
    return answers.reduce((sum, a) => sum + (a.count ?? 0), 0);
  } catch {
    return null;
  }
}

function useValueSets() {
  const [sets, setSets] = useState<ValueSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("custom_value_sets")
      .select("*")
      .order("status", { ascending: true })
      .order("name", { ascending: true });
    setError(error ? `Could not load the value sets: ${error.message}` : null);
    if (!error) setSets(data.map(toValueSet));
  }, []);
  useEffect(() => {
    void load();
    const channel = supabase
      .channel("value-sets-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "custom_value_sets" },
        () => void load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [load]);
  return { sets, error, load };
}

/** The library of value sets: every set by status, one set beside the list, and a log of where the sets are used. */
export function ValueSetLibrary() {
  const { can, gate } = useRolePermissions();
  const { sets, error, load } = useValueSets();
  const [tab, setTab] = useState("published");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [asking, setAsking] = useState<{
    what: "publish" | "deprecate" | "delete" | "resync";
    set: ValueSet;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [publishing, setPublishing] = useState<string | null>(null);

  const q = query.toLowerCase().trim();
  // A search looks through every status: a match hidden behind another tab would look like no match at all.
  const shown = useMemo(() => {
    if (!q) {
      const holds = STATUS_TABS.find((t) => t.id === tab)?.holds ?? [];
      return (sets ?? []).filter((s) => holds.includes(s.status));
    }
    return (sets ?? []).filter((s) =>
      [s.name, s.oid, s.vocabulary].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [sets, tab, q]);
  const open = sets?.find((s) => s.id === openId);

  const moveTo = async (set: ValueSet, status: ValueSetStatus, done: string) => {
    const at = new Date().toISOString();
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        status,
        ...(status === "published" ? { published_at: at } : {}),
        change_history: [
          ...set.change_history,
          { at, actor: LIBRARY_ACTOR, change: `Status: ${set.status} → ${status}` },
        ] as unknown as Json,
        updated_at: at,
      })
      .eq("id", set.id);
    if (error) {
      toast.error("Status not changed", { description: error.message });
      return;
    }
    toast.success(done);
    const action = {
      review: "submitted_review",
      published: "published",
      draft: "returned_to_draft",
    };
    logActivity(
      "library",
      action[status as keyof typeof action] ?? `status_${status}`,
      `"${set.name}" ${set.status} → ${status}`,
      set.id,
    );
    void load();
  };
  const submit = (set: ValueSet) => {
    if (window.confirm(`Submit "${set.name}" for review?`))
      void moveTo(set, "review", "Submitted for review");
  };

  const publishToFhir = async (set: ValueSet) => {
    setPublishing(set.id);
    try {
      const { data, error } = await supabase.functions.invoke("fhir-publish-valueset", {
        body: { id: set.id },
      });
      if (error) throw error;
      const result = Array.isArray(data?.results) ? data.results[0] : null;
      if (result && !result.ok) throw new Error(result.error ?? "unknown error");
      toast.success(`Published "${set.name}" to the FHIR server`);
      logActivity(
        "library",
        "published_to_fhir",
        `"${set.name}" pushed to FHIR server at ${result?.url ?? "upstream"}`,
        set.id,
      );
      await load();
    } catch (e) {
      toast.error("Not published to the FHIR server", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setPublishing(null);
    }
  };

  /** Files a request; the set itself changes only when someone retires it on the Auto Terminologist board. */
  const requestDeprecation = async (set: ValueSet) => {
    try {
      await requestTerminologyUpdate({
        requesting_consumer: "Value Set Library · Manual Deprecation Request",
        requested_name: set.name,
        justification: `Steward-initiated deprecation request for "${set.name}" via the Value Set Library's "Deprecate" action.`,
        priority: "normal",
        vocabulary: set.vocabulary ?? undefined,
        seed_codes: [],
        clinical_application: "Terminology Governance",
        request_type: "deprecate",
        target_value_set_id: set.id,
      });
      toast.success(`Deprecation requested for "${set.name}"`, {
        description: "It appears under To retire once the Auto Terminologist's next cycle has run.",
      });
      logActivity(
        "library",
        "deprecation_requested",
        `Deprecation requested for "${set.name}" — awaiting Auto Terminologist review`,
        set.id,
      );
    } catch (e) {
      toast.error("Request not sent", { description: e instanceof Error ? e.message : String(e) });
    }
  };

  const remove = async (set: ValueSet) => {
    const uses = await countUses(set.id);
    if (uses === null) {
      toast.error("Not deleted", {
        description: `Could not check whether "${set.name}" is in use. Try again.`,
      });
      return;
    }
    if (uses > 0) {
      toast.error("Not deleted: the set is in use", {
        description: `"${set.name}" is used in ${uses} place${uses === 1 ? "" : "s"} (value set bindings, cross-reactivity or drug interaction rules). Remove those first.`,
      });
      return;
    }
    const { error } = await supabase.from("custom_value_sets").delete().eq("id", set.id);
    if (error) {
      toast.error("Not deleted", { description: error.message });
      return;
    }
    toast.success(`Deleted "${set.name}"`);
    logActivity("library", "deleted", `Deleted "${set.name}"`, set.id);
    void load();
  };

  const steward = can(STEWARD);
  const columns: DataTableColumn<ValueSet>[] = [
    {
      id: "name",
      header: "Value Set Name",
      value: (r) => r.name,
      hideable: false,
      className: "min-w-44 font-semibold text-ink",
    },
    {
      id: "oid",
      header: "OID / Identifier",
      value: (r) => r.oid ?? "Not recorded",
      className: "text-xs",
    },
    { id: "vocabulary", header: "Vocabulary", value: (r) => r.vocabulary },
    { id: "type", header: "Type", value: (r) => typeLabel(r.type) },
    { id: "codes", header: "Codes", align: "right", value: (r) => r.codes.length },
    {
      id: "status",
      header: "Status",
      className: "whitespace-nowrap",
      value: (r) => STATUS_LABEL[r.status],
      cell: (r) => (
        <span className="flex items-center gap-1.5">
          {r.status === "review" ? (
            <StatusBadge status="warning" label="In review" />
          ) : (
            STATUS_LABEL[r.status]
          )}
          {r.status === "draft" && (
            <RowButton title="Submit for review" onClick={() => submit(r)}>
              Submit ▸
            </RowButton>
          )}
          {r.status === "review" && (
            <RowButton
              title="Approve and publish, or request changes"
              onClick={() => setAsking({ what: "publish", set: r })}
            >
              Decide ▸
            </RowButton>
          )}
          {r.status === "published" && (
            <RowButton
              title="Ask for this set to be retired. A person decides on the Auto Terminologist board."
              onClick={() => setAsking({ what: "deprecate", set: r })}
            >
              Request Deprecation ▸
            </RowButton>
          )}
        </span>
      ),
    },
    { id: "steward", header: "Steward", value: (r) => r.steward ?? "Not recorded" },
    {
      id: "fhir",
      header: "FHIR server",
      value: (r) => r.fhir_published_at,
      text: (r) => (r.fhir_published_at ? formatDateTime(r.fhir_published_at) : "No"),
      cell: (r) => (
        <span className="inline-flex items-center">
          {r.fhir_published_at ? formatDate(r.fhir_published_at) : "No"}
          {r.status === "published" && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5"
              disabled={publishing === r.id}
              title="Publish to FHIR server"
              aria-label={`Publish ${r.name} to the FHIR server`}
              onClick={() => void publishToFhir(r)}
            >
              <CloudUpload aria-hidden />
            </Button>
          )}
        </span>
      ),
      className: "whitespace-nowrap",
    },
    {
      id: "updated",
      header: "Last Updated",
      value: (r) => r.updated_at,
      text: (r) => formatDateTime(r.updated_at),
      cell: (r) => formatCellTime(r.updated_at),
      className: "whitespace-nowrap",
    },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      className: "whitespace-nowrap",
      cell: (r) => (
        <span className="inline-flex items-center">
          {isVsacOid(r.oid) && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5"
              {...gate(STEWARD, () => setAsking({ what: "resync", set: r }))}
              aria-label={`Re-sync ${r.name} from VSAC`}
              title={
                steward
                  ? "Re-sync from VSAC: read this OID again and see what changed"
                  : DISABLED_MESSAGE
              }
            >
              <RefreshCw aria-hidden />
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={() => setOpenId(r.id)}>
            Open
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5"
            title="Delete"
            aria-label={`Delete ${r.name}`}
            onClick={() => setAsking({ what: "delete", set: r })}
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      ),
    },
  ];

  const close = () => setAsking(null);
  const target = asking?.set;
  return (
    <>
      <WorkQueue
        label="Value set library"
        tabs={[
          ...STATUS_TABS.map(({ id, label, holds }) => ({
            id,
            label,
            count: sets && sets.filter((s) => holds.includes(s.status)).length,
          })),
          { id: "usage", label: "Usage History" },
        ]}
        tab={tab}
        onTab={(id) => {
          setTab(id);
          setQuery("");
          setOpenId(null);
        }}
        note={q && tab !== "usage" ? "The search looks through every status" : undefined}
        detailLabel={open ? `Value set ${open.name}` : "Value set"}
        onCloseDetail={() => setOpenId(null)}
        detail={
          open &&
          tab !== "usage" && (
            <ValueSetPane
              key={open.id}
              set={open}
              actions={
                open.status === "draft" ? (
                  <Button size="sm" onClick={() => submit(open)}>
                    Submit for review
                  </Button>
                ) : open.status === "review" ? (
                  <>
                    <Button size="sm" onClick={() => setAsking({ what: "publish", set: open })}>
                      Approve & Publish
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (window.confirm(`Send "${open.name}" back to draft?`))
                          void moveTo(open, "draft", "Returned to draft");
                      }}
                    >
                      Request Changes
                    </Button>
                  </>
                ) : (
                  open.status === "published" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setAsking({ what: "deprecate", set: open })}
                    >
                      Request Deprecation
                    </Button>
                  )
                )
              }
            />
          )
        }
      >
        {tab === "usage" ? (
          <UsageHistoryPanel />
        ) : (
          <DataTable
            id="value-sets"
            label="Value sets"
            columns={columns}
            rows={shown}
            rowKey={(r) => r.id}
            loading={!sets}
            error={error}
            onRetry={() => void load()}
            onRowActivate={(r) => setOpenId(r.id)}
            selectedKey={openId}
            csvName="value-sets"
            defaultDensity="compact"
            scrollClassName="max-h-[calc(100vh-15rem)]"
            toolbar={
              <>
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search value sets..."
                  aria-label="Search value sets by name, OID or vocabulary"
                  className="h-7 w-full text-xs sm:w-56"
                />
                <InfoHint text="Value sets in SNOMED CT, ICD-10-CM, LOINC and RxNorm. Safety alerts, clinical decision support, billing and population health read the published ones." />
                <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                  Import from VSAC
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!sets}
                  onClick={() => {
                    downloadFhir(`spehr-value-sets-${new Date().toISOString().slice(0, 10)}.json`, {
                      resourceType: "Bundle",
                      type: "collection",
                      entry: (sets ?? []).map((s) => ({ resource: toFhirValueSet(s) })),
                    });
                    toast.success(`Exported ${sets?.length} value sets`);
                  }}
                >
                  Export FHIR Bundle
                </Button>
              </>
            }
            empty={<p className="px-3 py-2 text-sm text-ink-3">No value sets match.</p>}
          />
        )}
      </WorkQueue>
      {tab !== "usage" && (
        <>
          <ActivityLog feature="library" title="Library Activity Log" />
          <details className="border-b border-line bg-surface">
            <summary className="cursor-pointer bg-surface-3 px-3 py-1 text-sm font-semibold text-ink">
              FHIR operation ValueSet/$expand
            </summary>
            <ExpandOperation sets={sets ?? []} />
          </details>
        </>
      )}

      {importing && (
        <VsacImportDialog
          sets={sets ?? []}
          onClose={() => setImporting(false)}
          onImported={() => void load()}
          onView={(set) => {
            setImporting(false);
            setOpenId(set.id);
          }}
          onResync={(set) => {
            setImporting(false);
            setAsking({ what: "resync", set });
          }}
        />
      )}
      {asking?.what === "resync" && (
        <ResyncDialog set={asking.set} onClose={close} onDone={() => void load()} />
      )}
      {target && asking.what === "publish" && (
        <ModalDialog
          title="Approve & Publish"
          onClose={close}
          footer={
            <>
              <Button
                variant="outline"
                {...gate(STEWARD, () => {
                  close();
                  void moveTo(target, "draft", "Returned to draft for changes");
                })}
              >
                Request Changes
              </Button>
              <Button
                {...gate(STEWARD, () => {
                  close();
                  void moveTo(target, "published", "Published successfully");
                })}
              >
                Approve & Publish
              </Button>
            </>
          }
        >
          <p className="text-sm">
            <strong>{target.name}</strong> becomes available to safety alerts, clinical decision
            support, billing and population health.
          </p>
          {!steward && <p className="mt-2 text-xs text-ink-2">{DISABLED_MESSAGE}</p>}
        </ModalDialog>
      )}
      {target && asking.what === "deprecate" && (
        <ModalDialog
          title="Request deprecation of this value set?"
          onClose={close}
          footer={
            <>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  close();
                  void requestDeprecation(target);
                }}
              >
                Submit Deprecation Request
              </Button>
            </>
          }
        >
          <p className="text-sm">
            <strong>{target.name}</strong> does not change yet. The request appears under “To
            retire” on the Auto Terminologist page after its next cycle, where the set is retired or
            kept.
          </p>
        </ModalDialog>
      )}
      {target && asking.what === "delete" && (
        <ModalDialog
          title="Delete value set?"
          onClose={close}
          footer={
            <>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  close();
                  void remove(target);
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p className="text-sm">
            <strong>{target.name}</strong> will be permanently removed. This cannot be undone.
          </p>
        </ModalDialog>
      )}
    </>
  );
}

function RowButton(props: { title: string; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      className="cursor-pointer text-xs text-teal underline-offset-2 hover:underline"
      {...props}
    />
  );
}
