import { useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, Loader2, Send, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { listValueSets } from "@/lib/auto-api.functions";
import { supabase } from "@/integrations/supabase/client";
import { useAutoApiEnabled } from "@/hooks/useAutomationEnabled";
import { InfoHint } from "@/components/ui/info-hint";
import { loadConsumerSets, loadValueSetUses } from "@/lib/value-set-uses";
import {
  ORDER_PANEL_CONSUMER,
  buildOrderPanels,
  panelsToOffer,
  submitOrderPanel,
  truncationNote,
  type OrderPanel,
  type PanelSetRow,
} from "@/lib/order-panels";

interface Props {
  mrn: string;
  patientName: string | null;
  facility: string | null;
  diagnosis: string | null;
  physicianName?: string;
}

/**
 * Value-set–driven physician order panel.
 * Lists the published LOINC sets that have an enabled `order_panel` use for "Physician Order Panels" (label,
 * category, order and member cap from the use), then every other published LOINC/Mixed set as before (or the
 * built-in panels when there is neither), and
 * one-click stages the members as PENDING lab_orders pre-coded with their LOINC concept. At most the panel's
 * member cap is ordered, and members the patient already has an active order for are skipped
 * (src/lib/order-panels.ts).
 */
export function OrderPanelPicker({ mrn, patientName, facility, diagnosis, physicianName }: Props) {
  const autoApi = useAutoApiEnabled();
  const [open, setOpen] = useState(false);
  const [sets, setSets] = useState<OrderPanel[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  // Synchronous re-entrancy lock (H2 QA fix) — a ref, not the
  // `submittingId` state, so a near-simultaneous second click on the same
  // panel can't slip through before React re-renders the disabled button.
  const submitLockRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!open || sets.length > 0) return;
    setLoading(true);
    Promise.all([
      listValueSets().then((r) => (r.items ?? []) as unknown as PanelSetRow[]),
      loadValueSetUses().catch(() => null),
      loadConsumerSets(ORDER_PANEL_CONSUMER).catch(() => new Map()),
    ])
      .then(([library, snap, bound]) => {
        setSets(
          panelsToOffer(
            buildOrderPanels({
              library,
              snap,
              bound: bound as unknown as Map<string, PanelSetRow>,
            }),
          ),
        );
      })
      // The library could not be read: the built-in panels can still be ordered.
      .catch(() => setSets(panelsToOffer([])))
      .finally(() => {
        setLoading(false);
        setFetched(true);
      });
  }, [open, sets.length]);

  const submitPanel = async (panel: OrderPanel) => {
    if (submitLockRef.current.has(panel.setId)) return;
    submitLockRef.current.add(panel.setId);
    setSubmittingId(panel.setId);
    try {
      // One lab order per member (up to the panel's cap), pre-coded; members already on order are skipped.
      const r = await submitOrderPanel(supabase, panel, {
        mrn,
        patientName,
        facility,
        diagnosis,
        physicianName,
      });
      const skipped = r.skipped.length
        ? ` ${r.skipped.length} already on order: ${r.skipped.map((c) => c.display).join(", ")}.`
        : "";
      const capped = r.notOrdered
        ? ` ${r.notOrdered} codes beyond the panel's cap not ordered.`
        : "";
      if (r.ordered === 0)
        toast.info(`Nothing new to order: ${panel.label}`, {
          description: `${skipped}${capped}`.trim(),
        });
      else
        toast.success(`Panel staged: ${panel.label}`, {
          description: `${r.ordered} lab orders routed to the lab queue.${skipped}${capped}`,
        });
    } catch (e) {
      toast.error("Failed to stage panel", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      submitLockRef.current.delete(panel.setId);
      setSubmittingId(null);
    }
  };

  const headerHint = useMemo(() => {
    if (loading) return "Loading order panels…";
    if (!fetched) return "Click to view order panels.";
    if (sets[0]?.source === "builtin")
      return `${sets.length} built-in panels. Panels published in the Value Set Library replace them.`;
    if (!autoApi) return "AUTO API engine OFF — published panels cannot be ordered.";
    return `${sets.length} published panel${sets.length === 1 ? "" : "s"} available.`;
  }, [autoApi, loading, fetched, sets]);

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 hover:bg-slate-50"
      >
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-violet-600" />
          <div className="text-left">
            <div className="text-sm font-semibold text-slate-900 inline-flex items-center gap-1">
              Lab Order Panels
              <InfoHint text="Lab bundles published in System Admin → Medical Dictionary → Value Set Library, or the built-in ones when none is published. Clicking a panel one-shot submits every member LOINC code as an individual PENDING lab order, each already pre-coded — no separate auto-coder round trip needed." />
            </div>
            <div className="text-[11px] text-slate-500">{headerHint}</div>
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="p-4 space-y-2">
          {loading && (
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          )}
          {sets.map((panel) => (
            <div
              key={panel.setId}
              className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {panel.label}
                  {panel.category && (
                    <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                      {panel.category}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500">
                  {panel.system} · {panel.members.length} codes
                  {panel.description ? ` · ${panel.description}` : ""}
                </div>
                {truncationNote(panel) && (
                  <div className="text-[11px] text-amber-700">{truncationNote(panel)}</div>
                )}
                <div className="mt-1 flex flex-wrap gap-1">
                  {panel.members.slice(0, 6).map((c) => (
                    <span
                      key={c.display}
                      className="inline-flex items-center gap-1 rounded-full bg-violet-100 text-violet-800 border border-violet-200 px-1.5 py-0.5 text-[10px]"
                    >
                      <span className="font-mono">{c.code}</span>
                      <span className="truncate max-w-[120px]">{c.display}</span>
                    </span>
                  ))}
                  {panel.members.length > 6 && (
                    <span className="text-[10px] text-slate-500">
                      +{panel.members.length - 6} more
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={(panel.source !== "builtin" && !autoApi) || submittingId === panel.setId}
                onClick={() => submitPanel(panel)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#0c2340] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0c2340]/90 disabled:opacity-50 shrink-0"
              >
                {submittingId === panel.setId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Order Panel
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
