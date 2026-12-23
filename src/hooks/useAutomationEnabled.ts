import { useEffect, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { updateSystemSettings } from "@/lib/auto-api.functions";

export const AUTOMATION_STORAGE_KEY = "spehr_automation_enabled";
const AUTOMATION_EVENT = "automation-toggle";

function readStoredAutomation(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(AUTOMATION_STORAGE_KEY);
    if (stored === null) return null;
    return stored !== "false";
  } catch {
    return null;
  }
}

function persistStoredAutomation(v: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTOMATION_STORAGE_KEY, String(v));
  } catch {
    /* ignore */
  }
}

/**
 * Global System Automation flag (system_settings.automation_enabled).
 *
 * When ON  → all background AI engines run (ghost admissions, auto
 *            discharge, ghost labs, vitals simulation, med cascades).
 * When OFF → entire hospital network is in MANUAL mode. Clinicians
 *            drive admissions, lab ordering, pharmacy and discharge by
 *            hand. No simulated fluctuations, no auto seeding.
 *
 * The hook subscribes to realtime updates so flipping the master switch
 * in /system-admin instantly propagates across every open dashboard.
 */
let cached: boolean | null = null;
const listeners = new Set<() => void>();
let channelStarted = false;

async function fetchFlag(): Promise<boolean> {
  const fallback = readStoredAutomation() ?? true;
  const { data, error } = await fetchWithTimeout(
    async () => {
      const res = await supabase
        .from("system_settings")
        .select("automation_enabled")
        .eq("id", 1)
        .maybeSingle();
      return { data: res.data, error: res.error as Error | null };
    },
    { data: null, error: new Error("system_settings timeout") },
  );
  if (error) return fallback;
  const v = data?.automation_enabled;
  return v === false ? false : true;
}

function broadcast(v: boolean) {
  cached = v;
  persistStoredAutomation(v);
  listeners.forEach((cb) => cb());
}

export function setLocalAutomationEnabled(v: boolean) {
  broadcast(v);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTOMATION_EVENT, { detail: { enabled: v } }));
  }
}

function ensureChannel() {
  if (channelStarted) return;
  channelStarted = true;
  supabase
    .channel("system-settings-automation")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "system_settings" },
      (payload) => {
        const next = Boolean(
          (payload.new as { automation_enabled?: boolean } | null)?.automation_enabled,
        );
        broadcast(next);
      },
    )
    .subscribe();
}

/** Adds a re-render callback to one flag's listeners. */
const subscribeTo = (set: Set<() => void>) => (fn: () => void) => {
  set.add(fn);
  return () => {
    set.delete(fn);
  };
};

// The three flags below are read with useSyncExternalStore because a page can hydrate after the flag is known (from
// storage, or from a request another component made). The server's value has to be used for that first render, or the
// markup differs from the server's and React throws the page away (error #418).
const subscribeAutomation = subscribeTo(listeners);
// Default to true so first paint doesn't disable engines for a flicker.
const readAutomation = () => cached ?? readStoredAutomation() ?? true;

export function useAutomationEnabled(): boolean {
  const enabled = useSyncExternalStore(subscribeAutomation, readAutomation, () => true);

  useEffect(() => {
    let mounted = true;
    ensureChannel();
    const eventHandler = (e: Event) => {
      const next = Boolean((e as CustomEvent<{ enabled: boolean }>).detail?.enabled);
      broadcast(next);
    };
    window.addEventListener(AUTOMATION_EVENT, eventHandler as EventListener);
    if (cached === null) {
      fetchFlag()
        .then((v) => {
          if (!mounted) return;
          broadcast(v);
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
      window.removeEventListener(AUTOMATION_EVENT, eventHandler as EventListener);
    };
  }, []);

  return enabled;
}

/* ----------------------------------------------------------------
 * Vitals Simulation flag (system_settings.vitals_simulation_enabled).
 *
 * Gates the server-side pg_cron job (`vitals-simulation-tick-1min`) that
 * drives simulate_vitals_tick(): when OFF (the column default) that job is
 * a cheap no-op, so no UPDATEs/INSERTs are written for "Admitted" patients
 * and nothing is broadcast over Supabase Realtime to any open Nursing
 * Board. This is a GLOBAL, server-side switch (one row, all facilities,
 * every open tab) — unlike the purely client-side "Live Vitals Simulation"
 * toggle on the patient chart page, flipping this one actually starts or
 * stops real database writes for the whole system.
 *
 * Defaults to false (matching the column default) so a tab that hasn't
 * fetched the flag yet never assumes simulation is running.
 * ---------------------------------------------------------------- */
let cachedVitalsSim: boolean | null = null;
const vitalsSimListeners = new Set<() => void>();
let vitalsSimChannelStarted = false;

async function fetchVitalsSimFlag(): Promise<boolean> {
  const { data } = await fetchWithTimeout(
    async () => {
      const res = await supabase
        .from("system_settings")
        .select("vitals_simulation_enabled")
        .eq("id", 1)
        .maybeSingle();
      return { data: res.data, error: res.error };
    },
    { data: null, error: null },
  );
  // Default false if the column is missing/unreadable — never assume the
  // server-side simulation is running when we can't confirm it.
  return Boolean(
    (data as { vitals_simulation_enabled?: boolean } | null)?.vitals_simulation_enabled,
  );
}

function ensureVitalsSimChannel() {
  if (vitalsSimChannelStarted) return;
  vitalsSimChannelStarted = true;
  supabase
    .channel("system-settings-vitals-simulation")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "system_settings" },
      (payload) => {
        const next = Boolean(
          (payload.new as { vitals_simulation_enabled?: boolean } | null)
            ?.vitals_simulation_enabled,
        );
        cachedVitalsSim = next;
        vitalsSimListeners.forEach((cb) => cb());
      },
    )
    .subscribe();
}

const subscribeVitalsSim = subscribeTo(vitalsSimListeners);
const readVitalsSim = () => cachedVitalsSim ?? false;

export function useVitalsSimulationEnabled(): boolean {
  // Default to false (unlike automation/auto-api) — this flag's column
  // default is false, and first paint should never imply the server-side
  // simulation is already running before we've confirmed it.
  const enabled = useSyncExternalStore(subscribeVitalsSim, readVitalsSim, () => false);

  useEffect(() => {
    let mounted = true;
    ensureVitalsSimChannel();
    if (cachedVitalsSim === null) {
      fetchVitalsSimFlag()
        .then((v) => {
          if (!mounted) return;
          cachedVitalsSim = v;
          vitalsSimListeners.forEach((cb) => cb());
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
    };
  }, []);

  return enabled;
}

/**
 * Writes `{ vitals_simulation_enabled: v }` to system_settings (id = 1).
 * `system_settings` only grants anon SELECT / authenticated UPDATE, so —
 * same as the System Automation and AUTO API toggles — this routes through
 * the `updateSystemSettings` service-role server function rather than
 * writing via the anon Supabase client directly, which would be rejected
 * by RLS. Resolves to whether the write succeeded so callers can roll the
 * UI back and surface a toast on failure, exactly like the other two
 * toggles.
 */
export async function setVitalsSimulationEnabled(v: boolean): Promise<boolean> {
  const { ok } = await fetchWithTimeout(
    () => updateSystemSettings({ data: { vitals_simulation_enabled: v } }),
    { ok: false, error: "system_settings write timeout" },
  );
  if (ok) {
    cachedVitalsSim = v;
    vitalsSimListeners.forEach((cb) => cb());
  }
  return ok;
}

/** One-shot read (no subscription) — useful inside event handlers. */
export async function getAutomationEnabled(): Promise<boolean> {
  if (cached !== null) return cached;
  const v = await fetchFlag();
  cached = v;
  return v;
}

/* ----------------------------------------------------------------
 * Per-engine AUTO API toggle (system_settings.auto_api_enabled).
 * When OFF: Medical Dictionary shows Manual Mode, CPOE Semantic
 * Autocomplete disables, MySpehr CHV sub-lines hide, and the 400 ms
 * FHIR live sync pauses.
 *
 * NOTE — this flag ALSO silently gates drug-disease and drug-allergy
 * contraindication alerting in CdsHookAlert.tsx, even though that is
 * outside the scope described above (toggling autocomplete off was never
 * meant to also turn off safety alerting). CdsHookAlert.tsx renders a
 * visible disclosure banner and writes an auto_doc_logs entry whenever it
 * suppresses a contraindication check for this reason, so the gap is at
 * least never silent — but a clinician flipping this OFF for autocomplete
 * reasons should know it also disables those checks. Prefer introducing a
 * dedicated `cds_contraindication_alerts_enabled` flag if this coupling
 * ever needs to be fully removed.
 * ---------------------------------------------------------------- */
let cachedApi: boolean | null = null;
const apiListeners = new Set<() => void>();
let apiChannelStarted = false;

async function fetchApiFlag(): Promise<boolean> {
  const { data } = await fetchWithTimeout(
    async () => {
      const res = await supabase
        .from("system_settings")
        .select("auto_api_enabled")
        .eq("id", 1)
        .maybeSingle();
      return { data: res.data, error: res.error };
    },
    { data: null, error: null },
  );
  // Default true if the column is missing (older deployments).
  const v = data?.auto_api_enabled;
  return v === false ? false : true;
}

function ensureApiChannel() {
  if (apiChannelStarted) return;
  apiChannelStarted = true;
  supabase
    .channel("system-settings-auto-api")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "system_settings" },
      (payload) => {
        const v = (payload.new as { auto_api_enabled?: boolean } | null)?.auto_api_enabled;
        const next = v === false ? false : true;
        cachedApi = next;
        apiListeners.forEach((cb) => cb());
      },
    )
    .subscribe();
}

const subscribeApi = subscribeTo(apiListeners);
const readApi = () => cachedApi ?? true;

export function useAutoApiEnabled(): boolean {
  const enabled = useSyncExternalStore(subscribeApi, readApi, () => true);
  useEffect(() => {
    let mounted = true;
    ensureApiChannel();
    if (cachedApi === null) {
      fetchApiFlag()
        .then((v) => {
          if (!mounted) return;
          cachedApi = v;
          apiListeners.forEach((cb) => cb());
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
    };
  }, []);
  return enabled;
}
