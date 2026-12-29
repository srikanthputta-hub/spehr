import { useSyncExternalStore } from "react";

/* ------------------------------------------------------------------ */
/* Pending Signature Store                                             */
/* ------------------------------------------------------------------ */
/* Any edit in the chart that the user "Saves" is queued here as an    */
/* unsigned change. The toolbar Sign button flushes the queue after    */
/* PIN 1234 is verified, persisting every change to Supabase.          */
/* ------------------------------------------------------------------ */
/** Whoever is signed in when the changes are signed, which may not be who drafted them. */
export type Signer = { name: string; role: string };
export type PendingChange = {
  id: string;
  label: string;
  commit: (signer: Signer) => Promise<void>;
};
export const pendingStore = (() => {
  let items: PendingChange[] = [];
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((s) => s());
  return {
    add(c: Omit<PendingChange, "id">) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      items = [...items, { ...c, id }];
      emit();
      return id;
    },
    remove(id: string) {
      items = items.filter((i) => i.id !== id);
      emit();
    },
    clear() {
      items = [];
      emit();
    },
    get(): PendingChange[] {
      return items;
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
})();
export function usePendingChanges(): PendingChange[] {
  return useSyncExternalStore(
    (cb) => pendingStore.subscribe(cb),
    () => pendingStore.get(),
    () => pendingStore.get(),
  );
}
