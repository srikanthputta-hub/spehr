import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  AUTOMATION_STORAGE_KEY,
  setLocalAutomationEnabled,
  setVitalsSimulationEnabled,
  useAutomationEnabled,
  useVitalsSimulationEnabled,
} from "@/hooks/useAutomationEnabled";
import { supabase } from "@/integrations/supabase/client";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { updateSystemSettings } from "@/lib/auto-api.functions";
import { dischargePatientViaWorker } from "@/lib/discharge-patient";
import { FACILITIES } from "@/lib/facility-context";

/** How many patients are discharged at once, so the worker is not flooded. */
const DISCHARGES_AT_ONCE = 4;

/** Settings that act on every facility at once, whichever one is being configured below them. */
export function NetworkSettings({ adminName }: { adminName: string }) {
  const automation = useAutomationEnabled();
  const [automationSaving, setAutomationSaving] = useState(false);
  const vitalsSim = useVitalsSimulationEnabled();
  const [vitalsSaving, setVitalsSaving] = useState(false);
  const [discharging, setDischarging] = useState(false);

  const toggleAutomation = async () => {
    if (automation === null || automationSaving) return;
    const next = !automation;
    setLocalAutomationEnabled(next);
    setAutomationSaving(true);
    const { ok } = await fetchWithTimeout(
      () => updateSystemSettings({ data: { automation_enabled: next, author_id: adminName } }),
      { ok: false, error: "system_settings write timeout" },
    );
    setAutomationSaving(false);
    if (!ok) {
      try {
        window.localStorage.setItem(AUTOMATION_STORAGE_KEY, String(next));
      } catch {
        /* storage blocked */
      }
      supabase.functions
        .invoke("apply-grants", { body: { reason: "automation-write-failed" } })
        .catch(() => {});
      toast.warning(`Automation is ${next ? "on" : "off"} in this browser only`, {
        description: "The setting could not be saved for the network. Try again in a moment.",
      });
      return;
    }
    toast.success(next ? "Automation is on" : "Automation is off", {
      description: next
        ? "The simulation acts by itself again."
        : "Every order, result and task now needs a person.",
    });
  };

  const toggleVitals = async () => {
    if (vitalsSaving) return;
    const next = !vitalsSim;
    setVitalsSaving(true);
    const ok = await setVitalsSimulationEnabled(next);
    setVitalsSaving(false);
    if (!ok) {
      toast.error("Could not change the vitals simulation", {
        description: "The setting was not saved. Try again in a moment.",
      });
      return;
    }
    toast.success(next ? "Vitals simulation is on" : "Vitals simulation is off", {
      description: next
        ? "Admitted patients at every facility now get simulated vital signs."
        : "No more vital signs are written after the next minute.",
    });
  };

  const dischargeAll = async () => {
    if (discharging) return;
    if (
      !window.confirm(
        "Discharge ALL admitted patients across every facility? This will free all beds.",
      )
    )
      return;
    setDischarging(true);
    try {
      const { data, error } = await supabase
        .from("patients")
        .select("mrn")
        .eq("status", "Admitted");
      if (error) throw error;
      const mrns = data.map((r) => r.mrn).filter(Boolean);
      let succeeded = 0;
      for (let i = 0; i < mrns.length; i += DISCHARGES_AT_ONCE) {
        // Each one goes through the discharge worker, which writes the summary, the invoice and the bed release together.
        const results = await Promise.all(
          mrns
            .slice(i, i + DISCHARGES_AT_ONCE)
            .map((mrn) => dischargePatientViaWorker({ mrn }).catch(() => ({ ok: false }))),
        );
        succeeded += results.filter((r) => r.ok).length;
      }
      const failed = mrns.length - succeeded;
      toast[failed ? "warning" : "success"](
        failed ? "Some patients were not discharged" : "All patients discharged",
        { description: `${succeeded} discharged, ${failed} failed, ${mrns.length} in total` },
      );
    } catch (e) {
      toast.error("Discharge failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setDischarging(false);
    }
  };

  return (
    <section aria-labelledby="network-settings">
      <h2
        id="network-settings"
        className="border-b border-line bg-surface-2 px-3 py-1 text-xs font-semibold text-ink-2"
      >
        Whole network ({FACILITIES.length} facilities)
      </h2>
      <table className="w-full border-separate border-spacing-0 bg-surface text-left text-sm text-ink-2">
        <caption className="sr-only">Settings for the whole network</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Setting</th>
            <th scope="col">State</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          <Setting
            name="Automation"
            description="The simulation admits and discharges patients, collects and results lab orders, and moves medication orders on. When it is off, every step needs a person. Records already made stay."
            state={automation === null ? "Checking" : automation ? "On" : "Off"}
          >
            <Switch
              aria-label="Automation for the whole network"
              checked={automation === true}
              disabled={automation === null || automationSaving}
              onCheckedChange={() => void toggleAutomation()}
            />
          </Setting>
          <Setting
            name="Vitals simulation"
            description="Writes made-up vital signs for every admitted patient, which every open Status Board shows as they arrive."
            state={vitalsSim ? "On" : "Off"}
          >
            <Switch
              aria-label="Vitals simulation for the whole network"
              checked={vitalsSim}
              disabled={vitalsSaving}
              onCheckedChange={() => void toggleVitals()}
            />
          </Setting>
          <Setting
            name="Discharge all patients"
            description="Discharges every admitted patient at every facility, with a discharge summary and an invoice for each, and sends the beds to cleaning. This cannot be undone."
          >
            <Button
              size="sm"
              variant="outline"
              className="text-critical hover:text-critical max-sm:h-auto max-sm:whitespace-normal"
              onClick={() => void dischargeAll()}
              disabled={discharging}
            >
              {discharging ? "Discharging…" : "Discharge all patients"}
            </Button>
          </Setting>
        </tbody>
      </table>
    </section>
  );
}

function Setting({
  name,
  description,
  state,
  children,
}: {
  name: string;
  description: string;
  state?: string;
  children: ReactNode;
}) {
  return (
    <tr>
      <td className="border-b border-line px-3 py-1.5">
        <div className="font-semibold text-ink">{name}</div>
        <div className="max-w-4xl text-xs">{description}</div>
      </td>
      <td className="w-20 border-b border-line px-2 text-right text-ink max-sm:w-8 max-sm:px-0">
        {state}
      </td>
      <td className="w-44 border-b border-line px-3 text-right max-sm:w-28">{children}</td>
    </tr>
  );
}
