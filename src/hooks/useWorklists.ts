import { useCallback, useEffect, useId, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useDebouncedRefresh } from "@/hooks/useDebouncedRefresh";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";
import { loadOpenCriticals } from "@/lib/worklist-data";
import type { CriticalResult } from "@/lib/worklists";

const POLL_MS = 30_000;

/** The time, moving every `stepMs`, for due timers. */
export function useNow(stepMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return now;
}

export interface LiveRead<T> {
  /** Null until the first successful read for this key. */
  data: T | null;
  /** Set while the latest read has failed; `data` is then out of date or missing, and the screen must say so. */
  error: string | null;
  refresh: () => Promise<void>;
}

/** Reads now, every `pollMs`, when the tab returns, and when one of `tables` changes. */
export function useLiveRead<T>(
  key: string,
  load: () => Promise<T>,
  tables: string[],
  pollMs = POLL_MS,
): LiveRead<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({
    key,
    data: null,
    error: null,
  });
  const loadRef = useRef(load);
  loadRef.current = load;
  const latest = useRef(0);
  const channelId = useId();

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const data = await loadRef.current();
      if (mine === latest.current) setState({ key, data, error: null });
    } catch (e) {
      const error = e instanceof Error ? e.message : "The read failed";
      if (mine === latest.current)
        setState((s) => ({ key, data: s.key === key ? s.data : null, error }));
    }
  }, [key]);

  const soon = useDebouncedRefresh(refresh, 400);
  useVisibilityRefetch(refresh);
  const tableKey = tables.join(",");
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), pollMs);
    const channel = supabase.channel(`worklist-${channelId}-${key}`);
    for (const table of tableKey.split(","))
      channel.on("postgres_changes", { event: "*", schema: "public", table }, soon);
    channel.subscribe();
    return () => {
      // A read still running for the old key must not land.
      latest.current++;
      clearInterval(id);
      supabase.removeChannel(channel);
    };
  }, [refresh, soon, key, tableKey, channelId, pollMs]);

  // The render between a key change and its first read must not show the previous facility.
  return state.key === key
    ? { data: state.data, error: state.error, refresh }
    : { data: null, error: null, refresh };
}

export function useOpenCriticals(facility: string): LiveRead<CriticalResult[]> {
  return useLiveRead(`criticals:${facility}`, () => loadOpenCriticals({ facility }), [
    "lab_results",
    "radiology_orders",
    "critical_result_acks",
  ]);
}
