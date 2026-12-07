/**
 * Which published value sets are in use. A set is "in use" when at least one consumer (a place in the app that reads it) is
 * bound to it; the rest are idle. Pure, so the panel and the tests share it.
 */

export interface UsageSet {
  id: string;
  name: string;
  oid: string | null;
  codeCount: number;
}

export interface UsageDependency {
  value_set_id: string | null;
  consumer: string;
}

export interface UsageRow extends UsageSet {
  consumers: string[];
  inUse: boolean;
}

export function usageRows(sets: UsageSet[], deps: UsageDependency[]): UsageRow[] {
  const by = new Map<string, Set<string>>();
  for (const d of deps) {
    if (!d.value_set_id) continue;
    if (!by.has(d.value_set_id)) by.set(d.value_set_id, new Set());
    by.get(d.value_set_id)!.add(d.consumer);
  }
  return sets
    .map((s) => {
      const consumers = [...(by.get(s.id) ?? [])].sort();
      return { ...s, consumers, inUse: consumers.length > 0 };
    })
    .sort((a, b) => Number(a.inUse) - Number(b.inUse) || a.name.localeCompare(b.name));
}

export function usageSummary(rows: UsageRow[]): { total: number; inUse: number; idle: number } {
  const inUse = rows.filter((r) => r.inUse).length;
  return { total: rows.length, inUse, idle: rows.length - inUse };
}
