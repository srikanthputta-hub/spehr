import { createLocalStore } from "./local-store";

export const MAX_RECENT_PATIENTS = 10;
export const MAX_RECENT_ACTIONS = 5;

export interface RecentPatient {
  mrn: string;
  name: string;
  dob: string | null;
  facility: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** Stored rows that are not patients, and repeats of one MRN, are dropped. */
export function parseRecentPatients(raw: unknown): RecentPatient[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentPatient[] = [];
  for (const r of raw as Array<Record<string, unknown> | null>) {
    const mrn = text(r?.mrn);
    if (!mrn || out.some((p) => p.mrn === mrn)) continue;
    out.push({ mrn, name: text(r?.name) ?? mrn, dob: text(r?.dob), facility: text(r?.facility) });
  }
  return out.slice(0, MAX_RECENT_PATIENTS);
}

/** Newest first, one entry per item, at most `max`. */
export function pushRecent<T>(list: T[], item: T, key: (t: T) => string, max: number): T[] {
  return [item, ...list.filter((t) => key(t) !== key(item))].slice(0, max);
}

export const recentPatientsStore = createLocalStore("spehr.recentPatients", parseRecentPatients);

export function rememberPatient(p: RecentPatient) {
  recentPatientsStore.set((l) => pushRecent(l, p, (x) => x.mrn, MAX_RECENT_PATIENTS));
}

/** Ids of the pages opened and commands run last (see commands in CommandPalette). */
export const recentActionsStore = createLocalStore("spehr.recentActions", (raw) =>
  Array.isArray(raw)
    ? [...new Set(raw.filter((x): x is string => typeof x === "string"))].slice(
        0,
        MAX_RECENT_ACTIONS + 1,
      )
    : [],
);

/** One more than is shown is kept, because the page that is open now is left out of the list. */
export function rememberAction(id: string) {
  recentActionsStore.set((l) => pushRecent(l, id, (x) => x, MAX_RECENT_ACTIONS + 1));
}
