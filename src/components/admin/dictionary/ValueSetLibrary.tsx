import { useEffect, useMemo, useState } from "react";
import {
  Download,
  Upload,
  Loader2,
  FileJson,
  Copy,
  Play,
  Save,
  Check,
  Trash2,
  CloudUpload,
  RefreshCw,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { ExpandCard } from "@/components/admin/dictionary/FhirOpCards";
import { InfoHint } from "@/components/ui/info-hint";
import { useRolePermissions, DISABLED_MESSAGE } from "@/hooks/useRolePermissions";
import {
  buildVsacImportInsert,
  linkPendingDependencies,
  formatDependencyLinkedMessages,
  summarizeLinkedDependenciesForToast,
  requestTerminologyUpdate,
  isValidVsacOid,
  isSpehrLocalOid,
} from "@/lib/value-set-registry";
import { formatDate, formatDateTime } from "@/lib/format";
import { InlineError } from "@/components/common/InlineError";
import { TableSkeleton } from "@/components/common/LoadingSkeleton";

type ValueSet = {
  id: string;
  name: string;
  oid: string | null;
  vocabulary: string | null;
  type: "extensional" | "intensional" | "grouping";
  codes: any[];
  intensional_rule: any | null;
  grouping_members: Array<{ valueSetId: string; valueSetName: string; oid: string | null }> | null;
  status: "draft" | "review" | "published" | "deprecated" | "retired";
  clinical_application: string | null;
  fhir_url: string | null;
  steward: string | null;
  peer_reviewer: string | null;
  version: string | null;
  binding_strength: string | null;
  description: string | null;
  updated_at: string;
  fhir_published_at?: string | null;
  change_history?: Array<{ at: string; actor: string; change: string }> | null;
};

const STATUS_STYLES: Record<string, string> = {
  published: "bg-emerald-100 text-emerald-800 border-emerald-200",
  review: "bg-amber-100 text-amber-800 border-amber-200",
  draft: "bg-slate-100 text-slate-700 border-slate-200",
  deprecated: "bg-rose-100 text-rose-800 border-rose-200",
  retired: "bg-slate-50 text-slate-500 border-slate-200",
};

const TYPE_STYLES: Record<string, string> = {
  extensional: "bg-sky-100 text-sky-800 border-sky-200",
  intensional: "bg-violet-100 text-violet-800 border-violet-200",
  grouping: "bg-indigo-100 text-indigo-800 border-indigo-200",
};

// Status filter chips above the list, in the order they appear. Published
// defaults selected since that's what every real consumer queries against.
// "deprecated" has no chip of its own — it's a brief transitional state on
// the way to retired, not a place stewards spend time browsing.
const STATUS_FILTER_CHIPS: Array<{ key: ValueSet["status"]; label: string }> = [
  { key: "published", label: "Published" },
  { key: "draft", label: "Draft" },
  { key: "review", label: "Review" },
  { key: "retired", label: "Retired" },
];

export function ValueSetLibrary() {
  const { gate: stewardGate, can: stewardCan } = useRolePermissions();
  const stewardAllowed = stewardCan("dictionary.steward_approve");
  const [rows, setRows] = useState<ValueSet[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ValueSet["status"]>("published");
  const [selected, setSelected] = useState<ValueSet | null>(null);
  const [publishTarget, setPublishTarget] = useState<ValueSet | null>(null);
  const [deprecateTarget, setDeprecateTarget] = useState<ValueSet | null>(null);
  const [deprecateSubmitting, setDeprecateSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ValueSet | null>(null);
  const [fhirPublishing, setFhirPublishing] = useState<string | null>(null);
  const [vsacOpen, setVsacOpen] = useState(false);
  const [vsacOid, setVsacOid] = useState("");
  const [vsacLoading, setVsacLoading] = useState(false);
  const [vsacError, setVsacError] = useState<string | null>(null);
  const [vsacResult, setVsacResult] = useState<{
    oid: string;
    name: string | null;
    title: string | null;
    total: number;
    type: "grouping" | "intensional" | "extensional";
    codes: Array<{ code: string; display: string; vocabulary: string }>;
    publisher: string | null;
  } | null>(null);
  const [vsacName, setVsacName] = useState("");
  const [vsacImporting, setVsacImporting] = useState(false);
  // H16: "Import as Draft" used to insert unconditionally, so importing an
  // OID that already has a local value set either created a confusing
  // duplicate row or — once a human importer wires Ctrl/Cmd-double-clicked
  // it mid-insert — just looked like nothing happened, since no in-dialog
  // message ever explained why. Surface the conflicting row explicitly and
  // let the user choose what to do, instead of silently no-op'ing or
  // silently duplicating.
  const [vsacDuplicate, setVsacDuplicate] = useState<ValueSet | null>(null);
  const [log, setLog] = useState<
    Array<{ id: string; created_at: string; actor: string; message: string }>
  >([]);
  const [resyncTarget, setResyncTarget] = useState<ValueSet | null>(null);
  const [resyncLoading, setResyncLoading] = useState(false);
  const [resyncError, setResyncError] = useState<string | null>(null);
  const [resyncPreview, setResyncPreview] = useState<{
    total: number;
    type: "grouping" | "intensional" | "extensional";
    codes: Array<{ code: string; display: string; vocabulary: string }>;
    added: Array<{ code: string; display: string; vocabulary: string }>;
    removed: Array<{ code: string; display: string; vocabulary: string }>;
  } | null>(null);
  const [resyncApplying, setResyncApplying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data } = await supabase
        .from("terminology_activity_log" as any)
        .select("id, created_at, actor, message")
        .eq("feature", "library")
        .order("created_at", { ascending: false })
        .limit(50);
      if (!cancelled && data) setLog(data as any);
    };
    load();
    const ch = supabase
      .channel("terminology-activity-library")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "terminology_activity_log",
          filter: "feature=eq.library",
        },
        (payload) => setLog((l) => [payload.new as any, ...l].slice(0, 50)),
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(ch);
    };
  }, []);

  const logActivity = (action: string, message: string, ref_id?: string | null) => {
    void supabase.from("terminology_activity_log" as any).insert({
      feature: "library",
      actor: "S.P.E.H.R. Terminology Services",
      action,
      message,
      ref_id: ref_id ?? null,
    });
  };

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const { data, error } = await supabase
        .from("custom_value_sets")
        .select("*")
        .order("status", { ascending: true })
        .order("name", { ascending: true });
      if (!alive) return;
      if (!error && data) setRows(data as any);
      setLoadError(error ? error.message : null);
      setLoading(false);
    };
    load();
    const ch = supabase
      .channel("value-sets-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "custom_value_sets" }, load)
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(ch);
    };
  }, []);

  const refreshRows = async () => {
    const { data, error } = await supabase
      .from("custom_value_sets")
      .select("*")
      .order("status", { ascending: true })
      .order("name", { ascending: true });
    if (data) setRows(data as any);
    setLoadError(error ? error.message : null);
    setLoading(false);
  };

  const publishToFhirServer = async (row: ValueSet) => {
    setFhirPublishing(row.id);
    try {
      const { data, error } = await supabase.functions.invoke("fhir-publish-valueset", {
        body: { id: row.id },
      });
      if (error) {
        toast.error(`FHIR publish failed: ${error.message}`);
        return;
      }
      const result = Array.isArray((data as any)?.results) ? (data as any).results[0] : null;
      if (result && !result.ok) {
        toast.error(`FHIR publish failed: ${result.error ?? "unknown error"}`);
        return;
      }
      toast.success(`Published "${row.name}" to FHIR server`);
      logActivity(
        "published_to_fhir",
        `"${row.name}" pushed to FHIR server at ${result?.url ?? "upstream"}`,
        row.id,
      );
      await refreshRows();
    } catch (e: any) {
      toast.error(`FHIR publish failed: ${e?.message ?? e}`);
    } finally {
      setFhirPublishing(null);
    }
  };

  const handleVsacFetch = async () => {
    const oid = vsacOid.trim();
    if (!oid) return;
    setVsacDuplicate(null);
    // H16: reject an obviously-malformed OID (e.g. "not-a-valid-oid")
    // before spending 8-12s on a round trip to VSAC that can only ever
    // fail — same validation "Link VSAC OID" now applies.
    if (!isValidVsacOid(oid)) {
      setVsacError(
        `"${oid}" doesn't look like a VSAC OID — expected dot-separated numbers, e.g. 2.16.840.1.113883.3.464.1003.103.12.1001`,
      );
      return;
    }
    setVsacLoading(true);
    setVsacError(null);
    setVsacResult(null);
    try {
      const { data, error } = await supabase.functions.invoke("umls-proxy", {
        body: { action: "vsacExpand", params: { oid } },
      });
      if (error) {
        let detail = error.message ?? "Failed to reach VSAC";
        try {
          // supabase-js FunctionsHttpError exposes the raw Response on `.context`
          const ctx = (error as any).context;
          if (ctx && typeof ctx.json === "function") {
            const body = await ctx.json();
            if (body?.error) detail = body.error;
          }
        } catch {
          // ignore — fall back to generic message
        }
        setVsacError(detail);
        return;
      }
      if (data?.error) {
        setVsacError(String(data.error));
        return;
      }
      const result = {
        oid: data.oid,
        name: data.name ?? null,
        title: data.title ?? null,
        total: Number(data.total ?? 0),
        type: (data.type === "grouping" || data.type === "intensional"
          ? data.type
          : "extensional") as "grouping" | "intensional" | "extensional",
        codes: Array.isArray(data.codes) ? data.codes : [],
        publisher: data.publisher ?? null,
      };
      setVsacResult(result);
      setVsacName(result.title || result.name || `VSAC ${oid}`);
    } catch (e) {
      setVsacError((e as Error).message ?? "Fetch failed");
    } finally {
      setVsacLoading(false);
    }
  };

  const handleVsacImport = async (force = false) => {
    if (!vsacResult) return;
    // H16: a local value set already existing under this exact OID used to
    // go completely unmentioned — the insert either silently created a
    // confusing second row for the same real-world VSAC value set, or (if
    // this ran twice in quick succession, e.g. a double-click) the second
    // call's result could look like nothing happened at all. Either way,
    // the person importing never found out a value set for this OID
    // already exists. Surface it and let them choose, rather than
    // guessing on their behalf.
    if (!force) {
      const existing = rows.find((r) => r.oid === vsacResult.oid) ?? null;
      if (existing) {
        setVsacDuplicate(existing);
        return;
      }
    }
    setVsacDuplicate(null);
    const name = vsacName.trim() || `VSAC ${vsacResult.oid}`;
    setVsacImporting(true);
    try {
      // Shared with Auto Terminologist's one-click "Import Now" action —
      // see buildVsacImportInsert() in src/lib/value-set-registry.ts.
      const insert = buildVsacImportInsert(vsacResult, name);
      // `system` can legitimately be null (no codes yet) even though the
      // generated Insert type marks it required — same pre-existing gap
      // the old inline insert object here always needed `as any` for.
      const { data, error } = await supabase
        .from("custom_value_sets")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .insert(insert as any)
        .select("id")
        .single();
      if (error) {
        setVsacError(error.message);
        return;
      }
      const codesCount = insert.codes.length;
      const valueSetId = String((data as { id?: string } | null)?.id ?? "");
      // Close the loop: wire up any value_set_dependencies row that was
      // waiting on exactly this value set's name (see linkPendingDependencies
      // in src/lib/value-set-registry.ts) and surface it to the reviewer
      // instead of leaving the dependency silently dangling.
      const linked = valueSetId ? await linkPendingDependencies(insert.name, valueSetId) : [];
      // `buildVsacImportInsert` always returns "draft" today — this check is
      // defensive/future-proof so the confirmation never overclaims "active"
      // if that ever changes, rather than hardcoding false.
      const isPublished = (insert.status as string) === "published";
      toast.success(
        `Imported "${insert.name}" (${codesCount} codes) as draft${summarizeLinkedDependenciesForToast(linked, isPublished)}`,
      );
      logActivity(
        "imported_from_vsac",
        `Imported "${insert.name}" from VSAC (${codesCount} codes) — OID ${vsacResult.oid}`,
      );
      for (const msg of formatDependencyLinkedMessages(insert.name, linked, isPublished)) {
        logActivity("dependency_linked", msg, valueSetId || null);
      }
      setVsacOpen(false);
      setVsacOid("");
      setVsacResult(null);
      setVsacName("");
      setVsacError(null);
      setVsacDuplicate(null);
      await refreshRows();
    } finally {
      setVsacImporting(false);
    }
  };

  // Re-sync is only offered for rows whose OID was actually assigned by
  // real VSAC (via "Import from VSAC" above) — never for locally-authored
  // rows. That now covers two distinct cases, both handled by the shared
  // `isSpehrLocalOid()`: the Auto Terminologist's own
  // `2.16.840.1.113883.3.spehr.<timestamp>` draft placeholders, and spehr's
  // own permanent local-authoring root (see the
  // `fix_custom_value_set_oids_to_local_root` migration) that the 10
  // pre-existing custom value sets were moved onto after an audit found
  // them carrying fake or borrowed VSAC-looking OIDs. Without this, this
  // button used to call VSAC with those fake/borrowed OIDs and could have
  // silently overwritten a locally-authored value set's codes with an
  // unrelated real VSAC set's content.
  const isRealVsacOid = (oid: string | null): boolean => !!oid && !isSpehrLocalOid(oid);

  const openResync = async (row: ValueSet) => {
    if (!row.oid) return;
    setResyncTarget(row);
    setResyncError(null);
    setResyncPreview(null);
    setResyncLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("umls-proxy", {
        body: { action: "vsacExpand", params: { oid: row.oid } },
      });
      if (error) {
        let detail = error.message ?? "Failed to reach VSAC";
        try {
          const ctx = error.context;
          if (ctx && typeof ctx.json === "function") {
            const body = await ctx.json();
            if (body?.error) detail = body.error;
          }
        } catch {
          // ignore — fall back to generic message
        }
        setResyncError(detail);
        return;
      }
      if (data?.error) {
        setResyncError(String(data.error));
        return;
      }
      const freshCodes: Array<{ code: string; display: string; vocabulary: string }> =
        Array.isArray(data.codes) ? data.codes : [];
      const existingCodes: Array<{ code?: string; display?: string; system?: string }> =
        Array.isArray(row.codes) ? row.codes : [];
      const existingByCode = new Map(existingCodes.map((c) => [String(c?.code ?? "").trim(), c]));
      const freshByCode = new Map(freshCodes.map((c) => [c.code, c]));
      const added = freshCodes.filter((c) => !existingByCode.has(c.code));
      const removed = existingCodes
        .filter((c) => {
          const code = String(c?.code ?? "").trim();
          return code && !freshByCode.has(code);
        })
        .map((c) => ({
          code: String(c?.code ?? ""),
          display: String(c?.display ?? ""),
          vocabulary: String(c?.system ?? ""),
        }));
      setResyncPreview({
        total: Number(data.total ?? freshCodes.length),
        type: (data.type === "grouping" || data.type === "intensional"
          ? data.type
          : "extensional") as "grouping" | "intensional" | "extensional",
        codes: freshCodes,
        added,
        removed,
      });
    } catch (e) {
      setResyncError((e as Error).message ?? "Fetch failed");
    } finally {
      setResyncLoading(false);
    }
  };

  const confirmResync = async () => {
    if (!resyncTarget || !resyncPreview) return;
    setResyncApplying(true);
    try {
      const prevCount = Array.isArray(resyncTarget.codes) ? resyncTarget.codes.length : 0;
      const nextCount = resyncPreview.codes.length;
      const history = Array.isArray(resyncTarget.change_history) ? resyncTarget.change_history : [];
      const now = new Date().toISOString();
      const codes = resyncPreview.codes.map((c) => ({
        code: c.code,
        display: c.display,
        system: c.vocabulary,
      }));
      const { error } = await supabase
        .from("custom_value_sets")
        .update({
          codes,
          type: resyncPreview.type,
          change_history: [
            ...history,
            {
              at: now,
              actor: "S.P.E.H.R. Terminology Services",
              change: `Re-synced from VSAC — ${nextCount} codes, was ${prevCount} (${resyncPreview.added.length} added, ${resyncPreview.removed.length} removed)`,
            },
          ],
          updated_at: now,
        })
        .eq("id", resyncTarget.id);
      if (error) {
        toast.error(`Re-sync failed: ${error.message}`);
        return;
      }
      toast.success(
        `Re-synced "${resyncTarget.name}" from VSAC — ${nextCount} codes (was ${prevCount})`,
      );
      logActivity(
        "resynced_from_vsac",
        `Re-synced "${resyncTarget.name}" from VSAC (OID ${resyncTarget.oid}) — ${nextCount} codes, was ${prevCount}`,
        resyncTarget.id,
      );
      setResyncTarget(null);
      setResyncPreview(null);
      setResyncError(null);
      await refreshRows();
    } finally {
      setResyncApplying(false);
    }
  };

  // Status filter chips above the table — client-side, since `rows` above
  // already fetches every status unfiltered (no `status = 'published'`
  // scoping to broaden). Defaults to "published": that's what every
  // consumer (Safety Alerts, CDS, Billing, Population Health) actually
  // queries against, so it's the view a steward opens this panel for most.
  const statusFilteredRows = useMemo(
    () => rows.filter((r) => r.status === statusFilter),
    [rows, statusFilter],
  );

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return statusFilteredRows;
    // L14: a search used to only ever match within whatever status tab
    // happened to be active, so searching for a value set that's actually
    // in "draft" while the "published" tab was selected looked exactly
    // like zero results — nothing told the user their own tab was hiding
    // the match. Search across every status once there's a real query;
    // the Status column (see StatusBadge above) now always shows each
    // matched row's real status, so mixed-status results stay legible.
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.oid ?? "").toLowerCase().includes(q) ||
        (r.vocabulary ?? "").toLowerCase().includes(q),
    );
  }, [statusFilteredRows, rows, query]);

  const transitionStatus = async (
    row: ValueSet,
    next: ValueSet["status"],
    confirmMsg: string | null,
    successMsg: string,
    extra: Record<string, unknown> = {},
  ) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    const history = Array.isArray((row as any).change_history) ? (row as any).change_history : [];
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        status: next,
        ...extra,
        change_history: [
          ...history,
          {
            at: new Date().toISOString(),
            actor: "S.P.E.H.R. Terminology Services",
            change: `Status: ${row.status} → ${next}`,
          },
        ],
        updated_at: new Date().toISOString(),
      } as any)
      .eq("id", row.id);
    if (error) return toast.error(error.message);
    toast.success(successMsg);
    const actionKey =
      next === "review"
        ? "submitted_review"
        : next === "published"
          ? "published"
          : next === "draft"
            ? "returned_to_draft"
            : next === "deprecated"
              ? "deprecated"
              : `status_${next}`;
    logActivity(actionKey, `"${row.name}" ${row.status} → ${next}`, row.id);
    setRows((rs) =>
      rs.map((r) => (r.id === row.id ? { ...r, status: next, ...(extra as any) } : r)),
    );
    setSelected((s) => (s && s.id === row.id ? { ...s, status: next, ...(extra as any) } : s));
  };

  /**
   * The "Deprecate" button no longer mutates `custom_value_sets.status`
   * directly (that used to bypass the demand queue entirely — an instant,
   * unreviewed status flip with no audit trail). It now files a governed
   * `request_type: 'deprecate'` terminology_requests row via the shared
   * requestTerminologyUpdate() — the exact same path the automated
   * dormancy sweep in auto-terminologist-cycle.ts uses — so a
   * human-initiated deprecation goes through the same review step
   * (Auto Terminologist Activity's "Needs Your Review" → Approve/Dismiss)
   * as an automated one, with the same audit trail. The demand pass picks
   * this up on its next sweep (06:00 or 18:00 Irish time) and flags the target
   * "deprecation-suggested"; nothing here touches custom_value_sets.
   */
  const requestDeprecation = async (row: ValueSet) => {
    setDeprecateSubmitting(true);
    try {
      await requestTerminologyUpdate({
        requesting_consumer: "Value Set Library · Manual Deprecation Request",
        requested_name: row.name,
        justification: `Steward-initiated deprecation request for "${row.name}" via the Value Set Library's "Deprecate" action.`,
        priority: "normal",
        vocabulary: row.vocabulary ?? undefined,
        seed_codes: [],
        clinical_application: "Terminology Governance",
        request_type: "deprecate",
        target_value_set_id: row.id,
      });
      toast.success(
        `Deprecation requested for "${row.name}" — review it in Auto Terminologist's "Needs Your Review" queue once the next cycle flags it.`,
      );
      logActivity(
        "deprecation_requested",
        `Deprecation requested for "${row.name}" — awaiting Auto Terminologist review`,
        row.id,
      );
    } catch (e) {
      toast.error(
        `Failed to file deprecation request: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setDeprecateSubmitting(false);
    }
  };

  // How many live consumers reference this value set, across every table
  // that stores a `custom_value_sets.id` FK-by-convention (there is no real
  // FK — see value_set_dependencies/cross_reactivity_rules/drug_interaction_rules
  // schema — so a delete here otherwise leaves those rows pointing at nothing).
  // Mirrors the medical_terminology dependents check in MedicalDictionary's
  // `confirmedRemoveTerminology`; blocks the delete rather than orphaning
  // Safety Alerts / CDS / discharge-conformance consumers that resolve
  // through `loadPublishedValueSetsForConsumer`.
  const countValueSetDependents = async (id: string): Promise<number> => {
    try {
      const [deps, cross, drug] = await Promise.all([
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
      if (deps.error || cross.error || drug.error) return -1;
      return (deps.count ?? 0) + (cross.count ?? 0) + (drug.count ?? 0);
    } catch {
      return -1;
    }
  };

  const handleDelete = async (row: ValueSet) => {
    const depCount = await countValueSetDependents(row.id);
    if (depCount !== 0) {
      toast.error(
        depCount < 0 ? "Could not verify usage — delete blocked" : "Cannot delete — in use",
        {
          description:
            depCount < 0
              ? `Failed to check whether "${row.name}" is referenced by other consumers. Try again.`
              : `"${row.name}" is referenced by ${depCount} consumer registration${depCount === 1 ? "" : "s"} (value set dependencies / cross-reactivity / drug-interaction rules). Remove those references first.`,
        },
      );
      return;
    }
    const { error } = await supabase.from("custom_value_sets").delete().eq("id", row.id);
    if (error) return toast.error(error.message);
    toast.success(`Deleted "${row.name}"`);
    logActivity("deleted", `Deleted "${row.name}"`, row.id);
    setRows((rs) => rs.filter((r) => r.id !== row.id));
    setSelected((s) => (s && s.id === row.id ? null : s));
  };

  // A count is shown only once the rows have been read: "0 published" is a claim, not a placeholder.
  const countsReady = !loading && (rows.length > 0 || !loadError);

  return (
    <div className="space-y-4">
      <div className="rounded-md border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              📚 Value Set Library
              <InfoHint
                className="ml-1.5"
                text="VSAC-aligned value set repository — browse, import from VSAC, and publish extensional and intensional value sets. Currently spans SNOMED CT, ICD-10-CM, LOINC, and RxNorm (CPT and MedDRA are supported vocabularies for future value sets, none published yet). Every row here has a real, resolvable FHIR OID and is what Safety Alerts, CDS, Billing, and Population Health actually query against."
              />
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setVsacOpen(true);
                setVsacError(null);
                setVsacResult(null);
                setVsacDuplicate(null);
              }}
            >
              <Upload className="h-3.5 w-3.5" /> Import from VSAC
            </Button>
            <Button size="sm" variant="outline" onClick={() => exportBundle(rows)}>
              <Download className="h-3.5 w-3.5" /> Export FHIR Bundle
            </Button>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search value sets..."
              className="h-8 text-xs w-56"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          {STATUS_FILTER_CHIPS.map((chip) => {
            const active = statusFilter === chip.key;
            const count = rows.filter((r) => r.status === chip.key).length;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setStatusFilter(chip.key)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                  active
                    ? "border-[#0c2340] bg-[#0c2340] text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {chip.label}
                <span
                  className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                    active ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"
                  }`}
                >
                  {countsReady ? (
                    count
                  ) : (
                    <span
                      className="h-2 w-3 animate-pulse rounded bg-current opacity-30"
                      aria-label="loading"
                    />
                  )}
                </span>
              </button>
            );
          })}
          {query.trim() && (
            <span className="text-[11px] text-slate-500 italic">
              Searching all statuses — tab selection ignored while a search is active
            </span>
          )}
        </div>

        {loadError && (
          <div className="mb-3">
            <InlineError
              message={`Could not load the value sets: ${loadError}`}
              onRetry={() => {
                setLoading(rows.length === 0);
                void refreshRows();
              }}
            />
          </div>
        )}

        <div className="scroll-feed rounded border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-semibold">Value Set Name</th>
                <th className="text-left px-3 py-2 font-semibold">OID / Identifier</th>
                <th className="text-left px-3 py-2 font-semibold">Vocabulary</th>
                <th className="text-left px-3 py-2 font-semibold">Type</th>
                <th className="text-right px-3 py-2 font-semibold">Codes</th>
                <th className="text-left px-3 py-2 font-semibold">Status</th>
                <th className="text-left px-3 py-2 font-semibold">Last Updated</th>
                <th className="text-right px-3 py-2 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {loading && (
                <tr>
                  <td colSpan={8} className="p-3">
                    <TableSkeleton rows={6} columns={8} />
                  </td>
                </tr>
              )}
              {countsReady && filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                    No value sets match.
                  </td>
                </tr>
              )}
              {filtered.map((r) => (
                <tr
                  key={r.id}
                  className="hover:bg-slate-50 cursor-pointer"
                  onClick={() => setSelected(r)}
                >
                  <td className="px-3 py-2 font-semibold text-slate-900 max-w-[260px]">
                    {/*
                      L14: with no width/overflow constraint here, a long
                      value set name wrapped across whatever width the
                      browser's table auto-layout happened to leave this
                      column once the other 7 (mostly narrow, monospace or
                      badge) columns claimed their share — 5-6 lines for a
                      genuinely long name, blowing out every row's height.
                      Clamp to 2 lines with the full name always available
                      via `title` on hover, instead of letting it wrap
                      indefinitely.
                    */}
                    <span className="line-clamp-2 break-words" title={r.name}>
                      {r.name}
                    </span>
                    {r.steward && (
                      <span
                        className="ml-1.5 inline-flex items-center rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500 align-middle"
                        title={
                          isSpehrLocalOid(r.oid)
                            ? "Steward of record — locally authored by spehr under its own self-assigned OID root, not sourced from VSAC"
                            : "Steward of record, per VSAC's own publisher metadata"
                        }
                      >
                        Steward: {r.steward}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-[10px] text-slate-600">{r.oid ?? "—"}</td>
                  <td className="px-3 py-2 text-slate-700">{r.vocabulary ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold capitalize ${TYPE_STYLES[r.type] ?? ""}`}
                    >
                      {r.type}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {Array.isArray(r.codes) ? r.codes.length : 0}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      row={r}
                      onSubmit={() =>
                        transitionStatus(
                          r,
                          "review",
                          `Submit "${r.name}" for review?`,
                          "Submitted for review",
                        )
                      }
                      onOpenPublish={() => setPublishTarget(r)}
                      onOpenDeprecate={() => setDeprecateTarget(r)}
                    />
                  </td>
                  <td className="px-3 py-2 text-slate-500">{formatDate(r.updated_at)}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex items-center gap-1">
                      {r.status === "published" &&
                        (r.fhir_published_at ? (
                          <span
                            title={`On FHIR server since ${formatDateTime(r.fhir_published_at)}`}
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700"
                          >
                            <Check className="h-3 w-3" /> On FHIR ·{" "}
                            {formatDate(r.fhir_published_at)}
                          </span>
                        ) : (
                          <span
                            title="Local placeholder only — not pushed to real FHIR server"
                            className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700"
                          >
                            Not on FHIR
                          </span>
                        ))}
                      {r.status === "published" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={fhirPublishing === r.id}
                          title="Publish to FHIR server"
                          onClick={(e) => {
                            e.stopPropagation();
                            void publishToFhirServer(r);
                          }}
                        >
                          {fhirPublishing === r.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CloudUpload className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      )}
                      {isRealVsacOid(r.oid) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          {...stewardGate("dictionary.steward_approve", (e) => {
                            e.stopPropagation();
                            void openResync(r);
                          })}
                          title={
                            stewardAllowed
                              ? "Re-sync from VSAC — re-fetch this OID and preview what changed"
                              : DISABLED_MESSAGE
                          }
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(r);
                        }}
                      >
                        Open
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(r);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[10px]">
        <div className="font-semibold text-slate-600 mb-1">Library Activity Log</div>
        {log.length === 0 ? (
          <div className="text-slate-400">No activity yet.</div>
        ) : (
          <ul className="font-mono text-slate-700 space-y-0.5 max-h-40 overflow-y-auto">
            {log.map((e) => (
              <li key={e.id}>
                {/*
                  L15: time-only ("09:52") with no date made every entry
                  look like it happened today, no matter how old it
                  actually was — e.g. a batch of now-impossible "merged 0
                  new code(s) into existing draft value set" entries from
                  before the auto-drafting cycle was removed (commit
                  2d83aef, 2026-11-12) reads as an ongoing bug rather than
                  dead history, because nothing here says *when* they're
                  from. Full date + time, title has the exact instant.
                */}
                <span className="text-slate-400" title={formatDateTime(e.created_at)}>
                  {formatDateTime(e.created_at)}
                </span>
                {" · "}
                <span className="text-slate-500">{e.actor}</span>
                {" · "}
                <span>{e.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ValueSetDrawer
        vs={selected}
        onClose={() => setSelected(null)}
        onSubmitForReview={(r) =>
          transitionStatus(r, "review", `Submit "${r.name}" for review?`, "Submitted for review")
        }
        onApprove={(r) => setPublishTarget(r)}
        onRequestChanges={(r) =>
          transitionStatus(r, "draft", `Send "${r.name}" back to draft?`, "Returned to draft")
        }
        onDeprecate={(r) => setDeprecateTarget(r)}
      />

      <Dialog open={!!publishTarget} onOpenChange={(o) => !o && setPublishTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve & Publish</DialogTitle>
            <DialogDescription>
              This will publish <span className="font-semibold">{publishTarget?.name}</span> and
              make it available for clinical use. Confirm?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              {...stewardGate("dictionary.steward_approve", async () => {
                const t = publishTarget;
                if (!t) return;
                setPublishTarget(null);
                await transitionStatus(t, "draft", null, "Returned to draft for changes");
              })}
            >
              Request Changes
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              {...stewardGate("dictionary.steward_approve", async () => {
                const t = publishTarget;
                if (!t) return;
                setPublishTarget(null);
                await transitionStatus(t, "published", null, "Published successfully", {
                  published_at: new Date().toISOString(),
                });
              })}
            >
              Approve & Publish
            </Button>
          </DialogFooter>
          {!stewardAllowed && (
            <div className="text-[10px] text-amber-700 mt-1">{DISABLED_MESSAGE}</div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!deprecateTarget} onOpenChange={(o) => !o && setDeprecateTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request deprecation of this value set?</DialogTitle>
            <DialogDescription>
              This files a governed deprecation request for{" "}
              <span className="font-semibold">{deprecateTarget?.name}</span> — the same
              propose-then-review workflow as creating a value set. Nothing changes yet: the request
              appears under "To retire" on the Auto Terminologist page after its next cycle, where
              it is retired or kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeprecateTarget(null)}>
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-700 text-white"
              disabled={deprecateSubmitting}
              onClick={async () => {
                const t = deprecateTarget;
                if (!t) return;
                setDeprecateTarget(null);
                await requestDeprecation(t);
              }}
            >
              {deprecateSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                "Submit Deprecation Request"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete value set?</DialogTitle>
            <DialogDescription>
              <span className="font-semibold">{deleteTarget?.name}</span> will be permanently
              removed. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-700 text-white"
              onClick={async () => {
                const t = deleteTarget;
                if (!t) return;
                setDeleteTarget(null);
                await handleDelete(t);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={vsacOpen}
        onOpenChange={(o) => {
          if (!o) {
            setVsacOpen(false);
            setVsacError(null);
            setVsacDuplicate(null);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Import Value Set from VSAC</DialogTitle>
            <DialogDescription>
              Fetch a published value set from the NLM Value Set Authority Center by OID and import
              it as a draft.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="text-xs font-semibold text-slate-700 block mb-1">VSAC OID</label>
                <Input
                  value={vsacOid}
                  onChange={(e) => setVsacOid(e.target.value)}
                  placeholder="e.g. 2.16.840.1.113883.3.464.1003.103.12.1001"
                  className="font-mono text-xs"
                />
              </div>
              <Button onClick={handleVsacFetch} disabled={vsacLoading || !vsacOid.trim()}>
                {vsacLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Fetch from VSAC
              </Button>
            </div>

            {vsacError && (
              <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {vsacError}
              </div>
            )}

            {/* H16: previously, importing an OID that already has a local
                value set either silently created a confusing duplicate or
                looked like the click did nothing. Name the conflict and
                give the user a real choice instead. */}
            {vsacDuplicate && (
              <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 space-y-2">
                <div>
                  A value set already exists for this OID:{" "}
                  <span className="font-semibold">{vsacDuplicate.name}</span> (
                  {vsacDuplicate.status},{" "}
                  {Array.isArray(vsacDuplicate.codes) ? vsacDuplicate.codes.length : 0} codes).
                  Importing again would create a confusing duplicate — choose one:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => {
                      const existing = vsacDuplicate;
                      setVsacOpen(false);
                      setVsacDuplicate(null);
                      setSelected(existing);
                    }}
                  >
                    View it
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => {
                      const existing = vsacDuplicate;
                      setVsacOpen(false);
                      setVsacDuplicate(null);
                      void openResync(existing);
                    }}
                  >
                    Re-sync it
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 text-[11px] bg-amber-700 hover:bg-amber-800 text-white"
                    onClick={() => void handleVsacImport(true)}
                    disabled={vsacImporting}
                  >
                    Import as a new version anyway
                  </Button>
                </div>
              </div>
            )}

            {vsacResult && (
              <div className="space-y-2">
                <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <div>
                    <span className="font-semibold">Name:</span> {vsacResult.name ?? "—"}
                  </div>
                  <div>
                    <span className="font-semibold">Title:</span> {vsacResult.title ?? "—"}
                  </div>
                  <div>
                    <span className="font-semibold">Total codes:</span> {vsacResult.total}
                  </div>
                  <div>
                    <span className="font-semibold">Type:</span>{" "}
                    <span className="capitalize">{vsacResult.type}</span>
                  </div>
                  {vsacResult.publisher && (
                    <div>
                      <span className="font-semibold">Publisher:</span> {vsacResult.publisher}{" "}
                      <span className="text-slate-500">(will be recorded as steward)</span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Value Set Name (editable)
                  </label>
                  <Input value={vsacName} onChange={(e) => setVsacName(e.target.value)} />
                </div>

                <div>
                  <div className="text-xs font-semibold text-slate-700 mb-1">
                    Preview (first {Math.min(30, vsacResult.codes.length)} of{" "}
                    {vsacResult.codes.length})
                  </div>
                  <div className="max-h-64 overflow-auto rounded border border-slate-200">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 text-slate-600 sticky top-0">
                        <tr>
                          <th className="text-left px-2 py-1 font-semibold">Code</th>
                          <th className="text-left px-2 py-1 font-semibold">Display</th>
                          <th className="text-left px-2 py-1 font-semibold">Vocab</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {vsacResult.codes.slice(0, 30).map((c, i) => (
                          <tr key={i}>
                            <td className="px-2 py-1 font-mono text-[10px]">{c.code}</td>
                            <td className="px-2 py-1">{c.display}</td>
                            <td className="px-2 py-1 text-slate-600">{c.vocabulary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setVsacOpen(false);
                setVsacDuplicate(null);
              }}
            >
              Cancel
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              // Explicit no-arg call: a bare `onClick={handleVsacImport}`
              // would pass the click SyntheticEvent as `force`, which is
              // truthy and would silently skip the H16 duplicate-OID check
              // below every time this button is clicked.
              onClick={() => void handleVsacImport()}
              disabled={!vsacResult || vsacImporting || !vsacName.trim()}
            >
              {vsacImporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Import as Draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!resyncTarget}
        onOpenChange={(o) => {
          if (!o) {
            setResyncTarget(null);
            setResyncError(null);
            setResyncPreview(null);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Re-sync "{resyncTarget?.name}" from VSAC</DialogTitle>
            <DialogDescription>
              Re-fetches OID <span className="font-mono text-[11px]">{resyncTarget?.oid}</span> from
              the NLM Value Set Authority Center and previews what changed since this value set was
              last imported.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {resyncLoading && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Fetching current expansion from
                VSAC…
              </div>
            )}

            {resyncError && (
              <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {resyncError}
              </div>
            )}

            {resyncPreview && resyncTarget && (
              <div className="space-y-2">
                <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <div>
                    <span className="font-semibold">Codes now:</span>{" "}
                    {Array.isArray(resyncTarget.codes) ? resyncTarget.codes.length : 0}
                    {" → "}
                    <span className="font-semibold">after re-sync:</span>{" "}
                    {resyncPreview.codes.length}
                  </div>
                  <div>
                    <span className="font-semibold text-emerald-700">
                      +{resyncPreview.added.length} added
                    </span>
                    {"  ·  "}
                    <span className="font-semibold text-rose-700">
                      -{resyncPreview.removed.length} removed
                    </span>
                  </div>
                  <div>
                    <span className="font-semibold">Type:</span>{" "}
                    <span className="capitalize">{resyncPreview.type}</span>
                    {resyncPreview.type !== resyncTarget.type && (
                      <span className="text-slate-500"> (was {resyncTarget.type})</span>
                    )}
                  </div>
                </div>

                {resyncPreview.added.length === 0 && resyncPreview.removed.length === 0 ? (
                  <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                    No changes — this value set is already up to date with VSAC.
                  </div>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <div className="text-xs font-semibold text-emerald-700 mb-1">
                        Added ({resyncPreview.added.length})
                      </div>
                      <div className="max-h-40 overflow-auto rounded border border-slate-200">
                        {resyncPreview.added.length === 0 ? (
                          <div className="px-2 py-1.5 text-[11px] text-slate-400">None</div>
                        ) : (
                          <ul className="divide-y divide-slate-100">
                            {resyncPreview.added.slice(0, 50).map((c, i) => (
                              <li key={i} className="px-2 py-1 text-[11px]">
                                <span className="font-mono text-slate-700">{c.code}</span>{" "}
                                <span className="text-slate-600">{c.display}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-rose-700 mb-1">
                        Removed ({resyncPreview.removed.length})
                      </div>
                      <div className="max-h-40 overflow-auto rounded border border-slate-200">
                        {resyncPreview.removed.length === 0 ? (
                          <div className="px-2 py-1.5 text-[11px] text-slate-400">None</div>
                        ) : (
                          <ul className="divide-y divide-slate-100">
                            {resyncPreview.removed.slice(0, 50).map((c, i) => (
                              <li key={i} className="px-2 py-1 text-[11px]">
                                <span className="font-mono text-slate-700">{c.code}</span>{" "}
                                <span className="text-slate-600">{c.display}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setResyncTarget(null)}>
              Cancel
            </Button>
            <Button
              className="bg-violet-600 hover:bg-violet-700 text-white"
              {...stewardGate("dictionary.steward_approve", () => void confirmResync())}
              disabled={!stewardAllowed || !resyncPreview || resyncApplying || resyncLoading}
            >
              {resyncApplying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Apply Re-sync
            </Button>
          </DialogFooter>
          {!stewardAllowed && (
            <div className="text-[10px] text-amber-700 mt-1">{DISABLED_MESSAGE}</div>
          )}
        </DialogContent>
      </Dialog>

      <details className="rounded-md border border-emerald-200 bg-emerald-50/60 p-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">
          ⚡ FHIR Operation · ValueSet/$expand
        </summary>
        <p className="text-[11px] text-slate-600 mt-1 mb-3">
          Expand a value set from the library to its explicit list of concepts as a FHIR ValueSet
          expansion.
        </p>
        <ExpandCard />
      </details>
    </div>
  );
}

function StatusBadge({
  row,
  onSubmit,
  onOpenPublish,
  onOpenDeprecate,
}: {
  row: ValueSet;
  onSubmit: () => void;
  onOpenPublish: () => void;
  onOpenDeprecate: () => void;
}) {
  // L14: this used to render ONLY an action label ("Submit ▸" / "Decide ▸"
  // / "Request Deprecation ▸") in place of the actual status word, on the
  // assumption that "the active filter chip above the table already says
  // what status this row is" — true only when every visible row shares
  // one status. That assumption breaks the moment rows of mixed status
  // are shown together (e.g. a cross-tab search match, see the `filtered`
  // memo above), and even within one tab, "Request Deprecation ▸" reads
  // like a status ("pending deprecation") rather than a button that
  // FILES one for a published row — exactly the QA-reported confusion.
  // Always show the real status text; the action is now a small
  // secondary affordance next to it, not a replacement for it.
  const cls = `inline-block px-2 py-0.5 rounded border text-[10px] font-semibold capitalize ${STATUS_STYLES[row.status] ?? ""}`;
  const actionBtnCls =
    "inline-flex items-center rounded border border-slate-200 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500 hover:bg-slate-50 hover:text-slate-700";
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cls}>{row.status}</span>
      {row.status === "draft" && (
        <button
          className={actionBtnCls}
          onClick={(e) => {
            e.stopPropagation();
            onSubmit();
          }}
          title="Submit for review"
        >
          Submit ▸
        </button>
      )}
      {row.status === "review" && (
        <button
          className={actionBtnCls}
          onClick={(e) => {
            e.stopPropagation();
            onOpenPublish();
          }}
          title="Approve & publish or request changes"
        >
          Decide ▸
        </button>
      )}
      {row.status === "published" && (
        <button
          className={actionBtnCls}
          onClick={(e) => {
            e.stopPropagation();
            onOpenDeprecate();
          }}
          title="Request deprecation of this value set — files a governed request for a steward to review, same as authoring a new one"
        >
          Request Deprecation ▸
        </button>
      )}
    </span>
  );
}

function exportBundle(rows: ValueSet[]) {
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: rows.map((r) => ({ resource: toFhirValueSet(r) })),
  };
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/fhir+json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `spehr-value-sets-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`Exported ${rows.length} value sets`);
}

function toFhirValueSet(vs: ValueSet) {
  const systemUri = sysUri(vs.vocabulary ?? "");
  const base: any = {
    resourceType: "ValueSet",
    id: slug(vs.name),
    url: vs.fhir_url,
    identifier: vs.oid ? [{ system: "urn:ietf:rfc:3986", value: `urn:oid:${vs.oid}` }] : undefined,
    version: vs.version ?? "1.0.0",
    name: vs.name.replace(/[^A-Za-z0-9]/g, ""),
    title: vs.name,
    status: vs.status === "published" ? "active" : vs.status === "draft" ? "draft" : "active",
    experimental: vs.status !== "published",
    description: vs.description,
  };
  if (vs.type === "intensional" && vs.intensional_rule?.rootConcept) {
    base.compose = {
      include: [
        {
          system: systemUri,
          filter: [{ property: "concept", op: "is-a", value: vs.intensional_rule.rootConcept }],
        },
      ],
    };
  } else {
    base.compose = {
      include: [
        {
          system: systemUri,
          concept: (vs.codes ?? []).map((c: any) => ({ code: c.code, display: c.display })),
        },
      ],
    };
  }
  return base;
}

function sysUri(v: string): string {
  if (/snomed/i.test(v)) return "http://snomed.info/sct";
  if (/icd-?10/i.test(v)) return "http://hl7.org/fhir/sid/icd-10-cm";
  if (/loinc/i.test(v)) return "http://loinc.org";
  if (/rxnorm/i.test(v)) return "http://www.nlm.nih.gov/research/umls/rxnorm";
  if (/cpt/i.test(v)) return "http://www.ama-assn.org/go/cpt";
  if (/meddra/i.test(v)) return "http://terminology.hl7.org/CodeSystem/meddra";
  return "urn:oid:unknown";
}

function slug(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function ValueSetDrawer({
  vs,
  onClose,
  onSubmitForReview,
  onApprove,
  onRequestChanges,
  onDeprecate,
}: {
  vs: ValueSet | null;
  onClose: () => void;
  onSubmitForReview: (r: ValueSet) => void;
  onApprove: (r: ValueSet) => void;
  onRequestChanges: (r: ValueSet) => void;
  onDeprecate: (r: ValueSet) => void;
}) {
  const [expanding, setExpanding] = useState(false);
  const [expansion, setExpansion] = useState<any>(null);
  const [copied, setCopied] = useState(false);

  // "Member Of" — value sets of type=grouping that include this VS as a member.
  const [memberOf, setMemberOf] = useState<
    Array<{ id: string; name: string; oid: string | null; status: string }>
  >([]);
  const [memberOfLoading, setMemberOfLoading] = useState(false);

  // --- Editable Rule state (intensional) -----------------------------------
  const [ruleRoot, setRuleRoot] = useState("");
  const [ruleRootName, setRuleRootName] = useState("");
  const [ruleInclude, setRuleInclude] = useState<"descendants" | "children">("descendants");
  const [ruleExclude, setRuleExclude] = useState("");
  const [ruleActiveOnly, setRuleActiveOnly] = useState(true);
  const [savingRule, setSavingRule] = useState(false);
  const [previewCount, setPreviewCount] = useState<number | null>(null);

  // --- Editable Metadata state --------------------------------------------
  const [metaPurpose, setMetaPurpose] = useState("");
  const [metaBinding, setMetaBinding] = useState("preferred");
  const [metaApp, setMetaApp] = useState("");
  const [metaVersion, setMetaVersion] = useState("1.0.0");
  const [savingMeta, setSavingMeta] = useState(false);

  useEffect(() => {
    setExpansion(null);
    setPreviewCount(null);
    setCopied(false);
    setMemberOf([]);
    if (vs) {
      const r = vs.intensional_rule ?? {};
      setRuleRoot(r.rootConcept ?? "");
      setRuleRootName(r.rootDisplay ?? "");
      setRuleInclude(r.include === "children" ? "children" : "descendants");
      setRuleExclude(Array.isArray(r.exclude) ? r.exclude.join(", ") : (r.exclude ?? ""));
      setRuleActiveOnly(r.activeOnly !== false);
      setMetaPurpose(vs.description ?? "");
      setMetaBinding(vs.binding_strength ?? "preferred");
      setMetaApp(vs.clinical_application ?? "");
      setMetaVersion(vs.version ?? "1.0.0");
    }
  }, [vs?.id]);

  // Load "Member Of" whenever the drawer opens on a different value set.
  useEffect(() => {
    if (!vs) return;
    let cancelled = false;
    (async () => {
      setMemberOfLoading(true);
      const { data, error } = await supabase
        .from("custom_value_sets")
        .select("id, name, oid, status, grouping_members")
        .eq("type", "grouping");
      if (cancelled) return;
      if (error) {
        setMemberOf([]);
        setMemberOfLoading(false);
        return;
      }
      const matches = (data ?? [])
        .filter((r: any) => {
          const members = Array.isArray(r.grouping_members) ? r.grouping_members : [];
          return members.some((m: any) => m?.valueSetId === vs.id);
        })
        .map((r: any) => ({
          id: r.id,
          name: r.name,
          oid: r.oid ?? null,
          status: r.status ?? "draft",
        }));
      setMemberOf(matches);
      setMemberOfLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [vs?.id]);

  if (!vs) return null;

  const slugName = slug(vs.name);
  const autoFhirUrl = `http://spehr.live/fhir/ValueSet/${slugName}`;
  const fhir = toFhirValueSet({ ...vs, fhir_url: vs.fhir_url ?? autoFhirUrl });
  const fhirJson = JSON.stringify(fhir, null, 2);
  const changeHistory: any[] = Array.isArray((vs as any).change_history)
    ? (vs as any).change_history
    : [];

  const runExpand = async () => {
    setExpanding(true);
    try {
      const { data: row, error } = await supabase
        .from("custom_value_sets")
        .select("codes, status, name")
        .eq("name", vs.name)
        .maybeSingle();
      if (error) throw error;
      const codes = Array.isArray((row as any)?.codes) ? (row as any).codes : [];
      const sysFor = (v: string) =>
        v === "ICD-10-CM"
          ? "http://hl7.org/fhir/sid/icd-10-cm"
          : v === "SNOMED CT"
            ? "http://snomed.info/sct"
            : v === "LOINC"
              ? "http://loinc.org"
              : v === "RxNorm"
                ? "http://www.nlm.nih.gov/research/umls/rxnorm"
                : v === "CPT"
                  ? "http://www.ama-assn.org/go/cpt"
                  : "unknown";
      const expanded = {
        resourceType: "ValueSet",
        status: (row as any)?.status ?? "unknown",
        expansion: {
          timestamp: new Date().toISOString(),
          total: codes.length,
          contains: codes.map((c: any) => ({
            system: sysFor(c.vocabulary ?? vs.vocabulary),
            code: c.code,
            display: c.display,
          })),
        },
      };
      setExpansion(expanded);
      toast.success(`Expanded to ${codes.length} concepts`);
    } catch (e: any) {
      toast.error(`$expand failed: ${e.message}`);
    } finally {
      setExpanding(false);
    }
  };

  const previewRule = async () => {
    if (!ruleRoot && !ruleRootName) return toast.error("Set a root concept first");
    setExpanding(true);
    try {
      const { data } = await supabase.functions.invoke("umls-proxy", {
        body: {
          action: "search",
          params: { string: ruleRootName || ruleRoot, sabs: "SNOMEDCT_US", pageSize: 50 },
        },
      });
      const total = data?.result?.recCount ?? data?.result?.results?.length ?? 0;
      setPreviewCount(total);
      toast.success(`Rule expands to ${total} concepts in SNOMED CT`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setExpanding(false);
    }
  };

  const saveRule = async () => {
    setSavingRule(true);
    const rule = {
      rootConcept: ruleRoot,
      rootDisplay: ruleRootName,
      include: ruleInclude,
      exclude: ruleExclude
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      activeOnly: ruleActiveOnly,
    };
    const { error } = await supabase
      .from("custom_value_sets")
      .update({ intensional_rule: rule, updated_at: new Date().toISOString() })
      .eq("id", vs.id);
    setSavingRule(false);
    if (error) return toast.error(error.message);
    toast.success("Rule saved");
  };

  const saveMetadata = async () => {
    setSavingMeta(true);
    const history = [
      ...changeHistory,
      {
        at: new Date().toISOString(),
        actor: "S.P.E.H.R. Terminology Services",
        change: `Metadata updated (binding=${metaBinding}, version=${metaVersion})`,
      },
    ];
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        description: metaPurpose,
        binding_strength: metaBinding,
        clinical_application: metaApp,
        version: metaVersion,
        fhir_url: autoFhirUrl,
        change_history: history,
        updated_at: new Date().toISOString(),
      } as any)
      .eq("id", vs.id);
    setSavingMeta(false);
    if (error) return toast.error(error.message);
    toast.success("Metadata saved");
  };

  const copyJson = async () => {
    await navigator.clipboard.writeText(fhirJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const downloadJson = () => {
    const blob = new Blob([fhirJson], { type: "application/fhir+json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slugName}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Sheet open={!!vs} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            {vs.name}
            {vs.status === "draft" ? (
              <button
                className={`text-[10px] px-2 py-0.5 rounded border font-semibold hover:ring-2 hover:ring-slate-300 ${STATUS_STYLES[vs.status]}`}
                onClick={() => onSubmitForReview(vs)}
                title="Submit for review"
              >
                draft ▸ submit
              </button>
            ) : vs.status === "review" ? (
              <span className="inline-flex items-center gap-1">
                <span
                  className={`text-[10px] px-2 py-0.5 rounded border font-semibold ${STATUS_STYLES[vs.status]}`}
                >
                  In Review
                </span>
                <button
                  className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                  onClick={() => onApprove(vs)}
                >
                  Approve & Publish
                </button>
                <button
                  className="text-[10px] px-1.5 py-0.5 rounded bg-amber-600 text-white hover:bg-amber-700"
                  onClick={() => onRequestChanges(vs)}
                >
                  Request Changes
                </button>
              </span>
            ) : vs.status === "published" ? (
              <button
                className={`text-[10px] px-2 py-0.5 rounded border font-semibold capitalize cursor-pointer hover:ring-2 hover:ring-rose-300 ${STATUS_STYLES[vs.status]}`}
                onClick={() => onDeprecate(vs)}
                title="Request deprecation of this value set — files a governed request for a steward to review"
              >
                published ▸
              </button>
            ) : (
              <span
                className={`text-[10px] px-2 py-0.5 rounded border font-semibold ${STATUS_STYLES[vs.status] ?? ""}`}
              >
                {vs.status}
              </span>
            )}
            <span
              className={`text-[10px] px-2 py-0.5 rounded border font-semibold capitalize ${TYPE_STYLES[vs.type] ?? ""}`}
            >
              {vs.type}
            </span>
          </SheetTitle>
          <SheetDescription className="font-mono text-[10px]">
            OID {vs.oid}
            {isSpehrLocalOid(vs.oid) && (
              <span className="italic text-slate-400"> (spehr local — not VSAC-registered)</span>
            )}{" "}
            · v{vs.version ?? "1.0.0"} · updated {formatDateTime(vs.updated_at)}
          </SheetDescription>
        </SheetHeader>

        <Tabs defaultValue="members" className="mt-4">
          <TabsList className="grid grid-cols-5 w-full">
            <TabsTrigger value="members">Concept Members</TabsTrigger>
            <TabsTrigger value="memberOf">Member Of</TabsTrigger>
            <TabsTrigger value="rule" disabled={vs.type !== "intensional"}>
              Rule Editor
            </TabsTrigger>
            <TabsTrigger value="meta">Metadata</TabsTrigger>
            <TabsTrigger value="fhir">FHIR Preview</TabsTrigger>
          </TabsList>

          <TabsContent value="members" className="mt-3 space-y-2">
            {vs.type === "intensional" && (
              <div className="rounded border border-violet-200 bg-violet-50 px-3 py-2 text-[11px] text-violet-900">
                Rule-generated — expands dynamically. Use <strong>$expand</strong> below to
                materialize the current expansion.
              </div>
            )}
            <table className="w-full text-[11px] border border-slate-200">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="text-left px-2 py-1.5 font-semibold">Code</th>
                  <th className="text-left px-2 py-1.5 font-semibold">Display</th>
                  <th className="text-left px-2 py-1.5 font-semibold">Vocabulary</th>
                  <th className="text-left px-2 py-1.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(vs.codes ?? []).map((c: any, i: number) => (
                  <tr key={i} className="hover:bg-slate-50">
                    <td className="px-2 py-1.5 font-mono">{c.code}</td>
                    <td className="px-2 py-1.5">{c.display}</td>
                    <td className="px-2 py-1.5 text-slate-600">{c.vocabulary ?? vs.vocabulary}</td>
                    <td className="px-2 py-1.5">
                      <span className="text-emerald-700">● active</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TabsContent>

          <TabsContent value="memberOf" className="mt-3 space-y-2 text-xs">
            <div className="text-[11px] text-slate-600">
              Grouping value sets that embed <span className="font-semibold">{vs.name}</span> as a
              member. Editing or retiring this value set will affect them.
            </div>
            {memberOfLoading ? (
              <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin" /> Loading…
              </div>
            ) : memberOf.length === 0 ? (
              <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                Not a member of any grouping value set.
              </div>
            ) : (
              <ul className="border border-slate-200 rounded divide-y divide-slate-100 bg-white">
                {memberOf.map((m) => (
                  <li key={m.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-slate-900 truncate">{m.name}</div>
                      <div className="font-mono text-[10px] text-slate-500 truncate">
                        {m.oid ?? "—"}
                      </div>
                    </div>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded border font-semibold capitalize ${STATUS_STYLES[m.status] ?? ""}`}
                    >
                      {m.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="rule" className="mt-3 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  Root Concept Code
                </div>
                <Input
                  value={ruleRoot}
                  onChange={(e) => setRuleRoot(e.target.value)}
                  className="h-8 text-xs font-mono"
                  placeholder="e.g. 22298006"
                />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  Root Concept Name
                </div>
                <Input
                  value={ruleRootName}
                  onChange={(e) => setRuleRootName(e.target.value)}
                  className="h-8 text-xs"
                  placeholder="e.g. Myocardial infarction"
                />
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">Include</div>
              <Select value={ruleInclude} onValueChange={(v) => setRuleInclude(v as any)}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="descendants">All descendants</SelectItem>
                  <SelectItem value="children">Direct children only</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                Exclude concepts (comma-separated codes)
              </div>
              <Input
                value={ruleExclude}
                onChange={(e) => setRuleExclude(e.target.value)}
                className="h-8 text-xs font-mono"
                placeholder="e.g. 123456, 789012"
              />
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-700">
              <Checkbox checked={ruleActiveOnly} onCheckedChange={(v) => setRuleActiveOnly(!!v)} />
              Active concepts only
            </label>
            <div className="flex items-center gap-2 pt-1">
              <Button size="sm" variant="outline" onClick={previewRule} disabled={expanding}>
                {expanding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}{" "}
                Preview Expansion
              </Button>
              <Button
                size="sm"
                className="bg-[#0c2340] hover:bg-[#0c2340]/90"
                onClick={saveRule}
                disabled={savingRule}
              >
                {savingRule ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}{" "}
                Save Rule
              </Button>
            </div>
            {previewCount !== null && (
              <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
                This rule currently expands to <strong>{previewCount}</strong> concepts in SNOMED
                CT.
              </div>
            )}
          </TabsContent>

          <TabsContent value="meta" className="mt-3 space-y-3 text-xs">
            <div>
              <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                Purpose / Use Case
              </div>
              <Textarea
                value={metaPurpose}
                onChange={(e) => setMetaPurpose(e.target.value)}
                className="text-xs"
                rows={3}
              />
            </div>
            <div>
              <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                FHIR Value Set URL (auto)
              </div>
              <Input value={autoFhirUrl} readOnly className="h-8 text-xs font-mono bg-slate-50" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  HL7 Binding Strength
                </div>
                <Select value={metaBinding} onValueChange={setMetaBinding}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="required">Required</SelectItem>
                    <SelectItem value="preferred">Preferred</SelectItem>
                    <SelectItem value="extensible">Extensible</SelectItem>
                    <SelectItem value="example">Example</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  Clinical Application
                </div>
                <Select value={metaApp || "CDS"} onValueChange={setMetaApp}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CDS">CDS</SelectItem>
                    <SelectItem value="Quality Measure">Quality Measure</SelectItem>
                    <SelectItem value="Population Health">Population Health</SelectItem>
                    <SelectItem value="Billing">Billing</SelectItem>
                    <SelectItem value="Research">Research</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  Steward
                </div>
                <Input
                  value="S.P.E.H.R. Terminology Services"
                  readOnly
                  className="h-8 text-xs bg-slate-50"
                />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-500 mb-1">
                  Version
                </div>
                <Input
                  value={metaVersion}
                  onChange={(e) => setMetaVersion(e.target.value)}
                  className="h-8 text-xs font-mono"
                />
              </div>
            </div>
            <Button
              size="sm"
              className="bg-[#0c2340] hover:bg-[#0c2340]/90"
              onClick={saveMetadata}
              disabled={savingMeta}
            >
              {savingMeta ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}{" "}
              Save Metadata
            </Button>
            <div>
              <div className="text-[10px] uppercase font-semibold text-slate-500 mt-3 mb-1">
                Change History
              </div>
              {changeHistory.length === 0 ? (
                <div className="text-[11px] text-slate-500 italic">No changes recorded yet.</div>
              ) : (
                <ul className="space-y-1 text-[11px] text-slate-700 max-h-40 overflow-y-auto">
                  {changeHistory
                    .slice()
                    .reverse()
                    .map((h: any, i: number) => (
                      <li key={i} className="border-l-2 border-slate-200 pl-2">
                        <span className="font-mono text-[10px] text-slate-500">
                          {formatDateTime(h.at)}
                        </span>{" "}
                        — {h.change}
                        {h.actor && <span className="text-slate-500"> · {h.actor}</span>}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </TabsContent>

          <TabsContent value="fhir" className="mt-3 space-y-2">
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={copyJson}>
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copied ? "Copied!" : "Copy JSON"}
              </Button>
              <Button size="sm" variant="outline" onClick={downloadJson}>
                <Download className="h-3.5 w-3.5" /> Download .json
              </Button>
              <Button size="sm" variant="outline" onClick={runExpand} disabled={expanding}>
                <FileJson className="h-3.5 w-3.5" /> $expand via FHIR Server
              </Button>
            </div>
            <pre className="rounded border border-slate-200 bg-slate-900 text-emerald-300 p-3 text-[10px] overflow-x-auto max-h-96">
              {fhirJson}
            </pre>
            {expansion && (
              <div className="rounded border border-emerald-200 bg-emerald-50 p-3 text-[11px]">
                <div className="font-semibold mb-1">
                  $expand returned {expansion.expansion?.total ?? 0} concepts
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {(expansion.expansion?.contains ?? []).slice(0, 30).map((c: any, i: number) => (
                    <div key={i} className="font-mono">
                      {c.code} · {c.display}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
