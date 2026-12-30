import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/EmptyState";
import { InlineError } from "@/components/common/InlineError";
import { DetailSection, WorkQueue } from "@/components/common/WorkQueue";
import { SlaCountdown } from "@/components/patient/SlaCountdown";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { supabase } from "@/integrations/supabase/client";
import { useActiveStaff } from "@/lib/facility-context";
import {
  AUTO_DECIDER,
  OVERRIDE_PROMPT,
  SAFETY_AUTO_REJECT_THRESHOLD,
  autoDecisionFor,
  buildSafetyRationale,
  personRationale,
  resolveAlertSideEffects,
  type DbSafetyAlert,
} from "@/lib/safety-alert-resolution";
import { valueSetsIn } from "./code-systems";
import { DecisionPane, SafetyDecisions, type Decision } from "./SafetyDecisions";

const LIMIT = 15;
/** How long an alert waits for a person when the row itself does not say. */
const REVIEW_MS = 45_000;

type Counts = Record<"pending" | "overridden" | "rejected", number | null>;
const UNKNOWN: Counts = { pending: null, overridden: null, rejected: null };

const deadline = (a: DbSafetyAlert) =>
  a.auto_resolve_at ? Date.parse(a.auto_resolve_at) : Date.parse(a.created_at) + REVIEW_MS;

const KIND: Record<string, string> = {
  "Drug-Allergy": "Allergy",
  "Drug-Drug": "Interaction",
  "Clinical-Acuity": "Condition",
};

function what(a: DbSafetyAlert): string {
  if (a.kind === "Drug-Drug") return `${a.drug} with ${a.drug_b ?? "another drug"}`;
  if (a.kind === "Clinical-Acuity") return `${a.drug}: ${a.family}`;
  return `${a.drug} ordered, allergy to ${a.allergy_name ?? "a substance not recorded"}`;
}

/**
 * Alerts that stop an order, and what was decided about them. While this screen is open the simulation decides an alert
 * nobody reviewed in time, by its risk score; it signs as the simulation, never as a doctor.
 */
export function SafetyAlerts({ facility }: { facility: string }) {
  // The database refuses an override that no named person signs.
  const clinician = useActiveStaff("MD").name;
  const [alerts, setAlerts] = useState<DbSafetyAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts>(UNKNOWN);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<"review" | "decided">("review");
  const [alertId, setAlertId] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(async () => {
    const count = async (status: string) => {
      const q = supabase
        .from("clinical_safety_alerts")
        .select("*", { count: "exact", head: true })
        .eq("status", status);
      const r = await (facility === "all" ? q : q.eq("facility_name", facility));
      return r.error ? null : r.count;
    };
    const latest = supabase
      .from("clinical_safety_alerts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(LIMIT);
    const [list, pending, overridden, rejected] = await Promise.all([
      facility === "all" ? latest : latest.eq("facility_name", facility),
      count("Pending Review"),
      count("Overridden"),
      count("Rejected"),
    ]);
    setError(list.error ? `Could not load the safety alerts: ${list.error.message}` : null);
    if (!list.error) setAlerts(list.data as DbSafetyAlert[]);
    setCounts({ pending, overridden, rejected });
  }, [facility]);

  useEffect(() => {
    void refresh();
    const channel = supabase
      .channel("safety-alerts-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "clinical_safety_alerts" },
        () => void refresh(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [refresh]);

  useEffect(() => {
    if (!alerts) return;
    const inflight = new Set<string>();
    const decideOverdue = async () => {
      const due = alerts.filter(
        (a) => a.status === "Pending Review" && !inflight.has(a.id) && Date.now() >= deadline(a),
      );
      for (const a of due) {
        inflight.add(a.id);
        const score = a.risk_score ?? 50;
        const status = autoDecisionFor(a);
        const rationale = `Risk score ${score}/100 (threshold: score >= ${SAFETY_AUTO_REJECT_THRESHOLD} = auto-Reject, < ${SAFETY_AUTO_REJECT_THRESHOLD} = auto-Override; allergy = always Reject) → ${status}. [SLA auto-resolved by the simulation, no clinician reviewed it — 45s review window expired] ${buildSafetyRationale(a, status)}`;
        const decided = {
          status,
          decided_by: AUTO_DECIDER,
          decided_at: new Date().toISOString(),
          rationale,
        };
        setAlerts((rows) => rows?.map((r) => (r.id === a.id ? { ...r, ...decided } : r)) ?? null);
        const { data: updated, error } = await supabase
          .from("clinical_safety_alerts")
          .update(decided)
          .eq("id", a.id)
          .eq("status", "Pending Review")
          .select("id");
        inflight.delete(a.id);
        // No row changed means that another screen decided it first, and the order must not be acted on twice.
        if (!error && (updated?.length ?? 0) > 0) {
          await resolveAlertSideEffects(a, status, AUTO_DECIDER, rationale);
          toast.success(`${status} by ${AUTO_DECIDER}: ${a.patient_name ?? a.mrn}`, {
            description: rationale,
          });
        }
      }
    };
    const id = setInterval(() => void decideOverdue(), 1000);
    void decideOverdue();
    return () => clearInterval(id);
  }, [alerts]);

  const act = async (a: DbSafetyAlert, status: "Overridden" | "Rejected") => {
    const words = status === "Overridden" ? window.prompt(OVERRIDE_PROMPT) : "";
    if (words === null) return;
    const rationale = personRationale(a, status, clinician, words);
    if (rationale === null) {
      toast.error("Not overridden", { description: "Write why this order is safe to give." });
      return;
    }
    const { data: updated, error } = await supabase
      .from("clinical_safety_alerts")
      .update({
        status,
        decided_by: clinician,
        decided_at: new Date().toISOString(),
        rationale,
      })
      .eq("id", a.id)
      .eq("status", "Pending Review")
      .select("id");
    if (error) {
      toast.error("Update failed", { description: error.message });
      return;
    }
    if (!updated || updated.length === 0) {
      toast.info("Alert already resolved");
      void refresh();
      return;
    }
    await resolveAlertSideEffects(a, status, clinician, rationale);
    toast.success(`Alert ${status.toLowerCase()}`);
    void refresh();
  };

  const pending = (alerts ?? []).filter((a) => a.status === "Pending Review");
  const selected = tab === "review" ? pending.find((a) => a.id === alertId) : undefined;
  const shownDecision = tab === "decided" ? decision : null;
  const number = (n: number | null) => n ?? "not known";

  const columns: DataTableColumn<DbSafetyAlert>[] = [
    {
      id: "alert",
      header: "Alert",
      value: what,
      hideable: false,
      className: "min-w-56 font-semibold text-critical",
    },
    {
      id: "kind",
      header: "Kind",
      value: (a) => KIND[a.kind] ?? a.kind,
      className: "whitespace-nowrap",
    },
    {
      id: "patient",
      header: "Patient",
      value: (a) => a.patient_name,
      hideable: false,
      className: "whitespace-nowrap text-ink",
    },
    { id: "mrn", header: "MRN", value: (a) => a.mrn, className: "whitespace-nowrap" },
    { id: "facility", header: "Facility", value: (a) => a.facility_name },
    {
      id: "risk",
      header: "Risk",
      align: "right",
      value: (a) => a.risk_score,
      text: (a) => (a.risk_score === null ? "Not scored" : `${a.risk_score} of 100`),
      cell: (a) => (a.risk_score === null ? "Not scored" : `${a.risk_score} of 100`),
      className: "whitespace-nowrap",
    },
    {
      id: "nobody",
      header: "If nobody decides",
      value: (a) =>
        autoDecisionFor(a) === "Rejected" ? "Simulation rejects" : "Simulation overrides",
      cell: (a) => (
        <span className="block whitespace-nowrap">
          {autoDecisionFor(a) === "Rejected" ? "Simulation rejects" : "Simulation overrides"}
          {", "}
          <SlaCountdown
            compact
            autoResolveAt={a.auto_resolve_at}
            createdAt={a.created_at}
            nowTs={now}
          />
        </span>
      ),
    },
    {
      id: "act",
      header: "Decision",
      align: "right",
      cell: (a) => (
        <span className="flex justify-end gap-1.5">
          <Button size="sm" variant="outline" onClick={() => void act(a, "Overridden")}>
            Override
          </Button>
          <Button size="sm" onClick={() => void act(a, "Rejected")}>
            Reject
          </Button>
        </span>
      ),
    },
  ];

  return (
    <WorkQueue
      label="Safety alerts"
      tabs={[
        { id: "review", label: "To review", count: counts.pending },
        { id: "decided", label: "Decided" },
      ]}
      tab={tab}
      onTab={(id) => setTab(id as typeof tab)}
      note={
        tab === "decided"
          ? `Overridden ${number(counts.overridden)}, rejected ${number(counts.rejected)}`
          : counts.pending !== null && counts.pending > pending.length
            ? `Only those among the latest ${LIMIT} alerts are listed`
            : `Deciding as ${clinician}`
      }
      detailLabel={selected ? `Alert: ${what(selected)}` : "Decision"}
      onCloseDetail={() => {
        setAlertId(null);
        setDecision(null);
      }}
      detail={
        selected ? (
          <AlertPane alert={selected} />
        ) : (
          shownDecision && <DecisionPane decision={shownDecision} />
        )
      }
    >
      {tab === "decided" ? (
        <SafetyDecisions selectedId={decision?.id ?? null} onSelect={setDecision} />
      ) : (
        <>
          {alerts && error && (
            <div className="p-2">
              <InlineError message={error} onRetry={() => void refresh()} />
            </div>
          )}
          <DataTable
            id="safety-alerts"
            label="Alerts to review"
            columns={columns}
            rows={pending}
            rowKey={(a) => a.id}
            loading={!alerts}
            error={alerts ? null : error}
            onRetry={() => void refresh()}
            onRowActivate={(a) => setAlertId(a.id)}
            selectedKey={selected?.id}
            severity={() => "critical"}
            empty={
              <EmptyState
                className="border-0"
                description="No alert waits for a decision. Those already decided are under Decided."
              />
            }
          />
        </>
      )}
    </WorkQueue>
  );
}

function AlertPane({ alert }: { alert: DbSafetyAlert }) {
  const sets = valueSetsIn(alert.family);
  return (
    <div>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{what(alert)}</h2>
        <p className="text-xs text-ink-2">
          {alert.patient_name}, {alert.mrn}
        </p>
      </div>
      <DetailSection title="Why it was raised">
        <p className="break-words">{alert.family || "Not recorded"}</p>
      </DetailSection>
      <DetailSection title="Value sets that matched">
        {sets.length > 0 ? (
          <ul>
            {sets.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-3">Not recorded on this alert</p>
        )}
      </DetailSection>
      <DetailSection title="What happens to it">
        <p>
          A clinician overrides or rejects it within 45 seconds. After that the simulation decides:
          an allergy alert is always rejected, any other is rejected at a risk of{" "}
          {SAFETY_AUTO_REJECT_THRESHOLD} or more and overridden below that.
        </p>
      </DetailSection>
    </div>
  );
}
