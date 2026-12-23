import { useSyncExternalStore } from "react";

/**
 * A value kept in this browser's localStorage and shared by every component that reads it. Blocked or full storage
 * never throws: the value then lives for this page only. `parse` turns whatever was stored into a valid value.
 */
export interface LocalStore<T> {
  get: () => T;
  set: (next: T | ((prev: T) => T)) => void;
  subscribe: (fn: () => void) => () => void;
  /** The value before the browser's storage can be read (server render, hydration). */
  initial: T;
}

export function createLocalStore<T>(key: string, parse: (raw: unknown) => T): LocalStore<T> {
  const initial = parse(undefined);
  const listeners = new Set<() => void>();
  let cached: { value: T } | null = null;

  const read = (): T => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initial : parse(JSON.parse(raw));
    } catch {
      return initial;
    }
  };
  const get = () => (cached ??= { value: read() }).value;
  const notify = () => listeners.forEach((fn) => fn());
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== key) return;
    cached = null;
    notify();
  };

  return {
    initial,
    get,
    set(next) {
      const value = typeof next === "function" ? (next as (prev: T) => T)(get()) : next;
      cached = { value };
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* storage blocked or full: kept in memory */
      }
      notify();
    },
    subscribe(fn) {
      if (listeners.size === 0) window.addEventListener("storage", onStorage);
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0) window.removeEventListener("storage", onStorage);
      };
    },
  };
}

export function useLocalStore<T>(store: LocalStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, () => store.initial);
}
