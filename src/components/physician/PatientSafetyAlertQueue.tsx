import { useEffect, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/common/InlineError";
import { SlaCountdown } from "@/components/patient/SlaCountdown";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLiveRead } from "@/hooks/useWorklists";
import { supabase } from "@/integrations/supabase/client";
import { heldReason } from "@/lib/pharmacy-review";
import {
  autoDecisionFor,
  OVERRIDE_PROMPT,
  personRationale,
  resolveAlertSideEffects,
  type DbSafetyAlert,
} from "@/lib/safety-alert-resolution";

async function loadPending(mrn: string): Promise<DbSafetyAlert[]> {
  const { data, error } = await supabase
    .from("clinical_safety_alerts")
    .select("*")
    .eq("mrn", mrn)
    .eq("status", "Pending Review")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as DbSafetyAlert[];
}

/** The medication alerts of one patient that wait for a decision. Nothing at all when there are none. */
export function PatientSafetyAlertQueue({
  mrn,
  physicianName,
}: {
  mrn: string;
  physicianName: string;
}) {
  const { data, error, refresh } = useLiveRead(`patient-alerts:${mrn}`, () => loadPending(mrn), [
    "clinical_safety_alerts",
  ]);
  const actor = physicianName.trim() || "Human Clinician";
  if (error)
    return (
      <div className="border-b border-line p-3">
        <InlineError
          message="Medication safety alerts could not be read. There may be one that waits for you."
          onRetry={() => void refresh()}
        />
      </div>
    );
  if (!data?.length) return null;
  return (
    <section
      aria-label="Medication alerts to decide"
      className="border-b border-l-[3px] border-line border-l-critical text-sm"
    >
      <h3 className="px-3 pt-2 text-xs font-semibold text-critical">
        {data.length === 1
          ? "1 medication alert waits for your decision"
          : `${data.length} medication alerts wait for your decision`}
      </h3>
      <ul className="divide-y divide-line">
        {data.map((a) => (
          <AlertItem key={a.id} alert={a} actor={actor} onDecided={refresh} />
        ))}
      </ul>
    </section>
  );
}

function AlertItem({
  alert,
  actor,
  onDecided,
}: {
  alert: DbSafetyAlert;
  actor: string;
  onDecided: () => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [overriding, setOverriding] = useState(false);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const decide = async (status: "Overridden" | "Rejected") => {
    const rationale = personRationale(alert, status, actor, status === "Overridden" ? words : "");
    if (rationale === null) {
      toast.error("Not overridden", { description: "Write why this order is safe to give." });
      return;
    }
    setBusy(true);
    // Only while it still waits: somebody else, or the simulation, may have decided meanwhile.
    const { data: updated, error } = await supabase
      .from("clinical_safety_alerts")
      .update({
        status,
        decided_by: actor,
        decided_at: new Date().toISOString(),
        rationale,
      })
      .eq("id", alert.id)
      .eq("status", "Pending Review")
      .select("id");
    if (error) toast.error("The decision was not saved", { description: error.message });
    else if (!updated?.length) toast.info("This alert was already decided");
    else {
      await resolveAlertSideEffects(alert, status, actor, rationale);
      toast.success(status === "Overridden" ? "Alert overridden" : "Order rejected");
    }
    await onDecided();
    setBusy(false);
  };

  const reasonId = `override-${alert.id}`;
  return (
    <li className="space-y-1 px-3 py-1.5" data-testid="safety-alert">
      <p>
        <strong className="font-semibold">
          {alert.drug}
          {alert.drug_b && ` with ${alert.drug_b}`}
        </strong>{" "}
        <span className="text-critical">{heldReason(alert)}</span>
        {alert.severity && <span className="text-ink-2"> ({alert.severity.toLowerCase()})</span>}
      </p>
      <p className="text-xs text-ink-2">
        <SlaCountdown
          autoResolveAt={alert.auto_resolve_at}
          createdAt={alert.created_at}
          nowTs={now}
        />
        . The simulation will{" "}
        {autoDecisionFor(alert) === "Rejected" ? "reject the order" : "override the alert"} if
        nobody decides.
      </p>
      {overriding ? (
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void decide("Overridden");
          }}
        >
          <Label htmlFor={reasonId}>{OVERRIDE_PROMPT}</Label>
          <Textarea
            id={reasonId}
            autoFocus
            rows={2}
            value={words}
            onChange={(e) => setWords(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={busy || !words.trim()}>
              Override alert
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setOverriding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("Rejected")}
          >
            Reject order
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setOverriding(true)}>
            Override…
          </Button>
        </div>
      )}
    </li>
  );
}
