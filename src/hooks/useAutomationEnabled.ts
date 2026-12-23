import { useEffect, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { fetchWithTimeout } from "@/lib/async-timeout";
import { updateSystemSettings } from "@/lib/auto-api.functions";

export const AUTOMATION_STORAGE_KEY = "spehr_automation_enabled";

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
 * null     → not read yet, or it could not be read. Nothing may act on
 *            this: an engine that starts now changes orders in a hospital
 *            that may have automation off.
 *
 * The hook subscribes to realtime updates so flipping the master switch
 * in /system-admin instantly propagates across every open dashboard.
 */
let cached: boolean | null = null;
const listeners = new Set<() => void>();
let channelStarted = false;
let reading: Promise<boolean | null> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const RETRY_MS = 15_000;

/** The saved setting, or null when it could not be read. */
async function fetchFlag(): Promise<boolean | null> {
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
  return error ? null : (data?.automation_enabled ?? null);
}

function broadcast(v: boolean) {
  cached = v;
  persistStoredAutomation(v);
  listeners.forEach((cb) => cb());
}

export function setLocalAutomationEnabled(v: boolean) {
  broadcast(v);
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

/** One-shot read (no subscription) — useful inside event handlers. Null means unknown: do not act on it. */
export async function getAutomationEnabled(): Promise<boolean | null> {
  if (cached !== null) return cached;
  reading ??= fetchFlag()
    .catch(() => null)
    .finally(() => {
      reading = null;
    });
  const v = await reading;
  // The switch may have been flipped while the read was under way; that is newer.
  if (cached === null && v !== null) broadcast(v);
  return cached;
}

/** Reads the setting, and again every 15 seconds while it cannot be read and someone is waiting for it. */
async function readUntilKnown() {
  if ((await getAutomationEnabled()) !== null || listeners.size === 0) return;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void readUntilKnown(), RETRY_MS);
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
/**
 * Until the setting is read, a browser that remembers "off" may already show it: off starts nothing. A remembered
 * "on" may be out of date, so it stays unknown.
 */
const readAutomation = () => cached ?? (readStoredAutomation() === false ? false : null);

/** True only when automation is known to be on; null while unknown, and always in the server's markup. */
export function useAutomationEnabled(): boolean | null {
  const enabled = useSyncExternalStore(subscribeAutomation, readAutomation, () => null);

  useEffect(() => {
    ensureChannel();
    void readUntilKnown();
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

/* ----------------------------------------------------------------
 * Per-engine AUTO API toggle (system_settings.auto_api_enabled).
 * When OFF: Medical Dictionary shows Manual Mode, CPOE Semantic
 * Autocomplete disables, MySpehr CHV sub-lines hide, and the 400 ms
 * FHIR live sync pauses.
 *
 * It never turns off a safety check: the order basket checks allergies,
 * interactions and contraindications whatever this flag says.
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
