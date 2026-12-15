/**
 * Usage History: where and how value sets are used, as a log.
 *
 * Three kinds of entry, newest first:
 *   used      a safety rule fired and named the value set (runtime evidence: when, for which patient, which rule);
 *   bound     a consumer in spehr was bound to the value set (where it reads it, and for what);
 *   lifecycle the value set was authored, imported, published or changed (from its own change history).
 *
 * Pure: the panel loads the rows and this builds the log, so the rules are testable.
 */

export type UsageKind = "used" | "bound" | "lifecycle";

export interface UsageEvent {
  id: string;
  at: string;
  kind: UsageKind;
  setName: string;
  /** Where in spehr (consumer and file). */
  where: string;
  /** How: what it was used for, or what happened. */
  how: string;
  mrn?: string | null;
}

export interface UsageSetRow {
  id: string;
  name: string;
  oid: string | null;
  status: string;
  published_at?: string | null;
  change_history?: unknown;
}

export interface UsageDependencyRow {
  id: string;
  consumer: string;
  consumer_file: string | null;
  purpose: string | null;
  lookup_mode: string | null;
  value_set_name: string;
  value_set_id: string | null;
  updated_at: string | null;
  created_at: string | null;
  custom_value_sets?: { id: string; name: string } | { id: string; name: string }[] | null;
}

export interface UsageAlertRow {
  id: string;
  created_at: string;
  mrn: string | null;
  kind: string | null;
  rule_id: string | null;
  family: string | null;
}

/** The value set names an alert's `family` text cites: "... · Value Sets: A, B [rule:code] (display)". */
export function valueSetsInAlert(family: string | null | undefined): string[] {
  const m = /Value Sets:\s*([^\[]+?)\s*\[/.exec(String(family ?? ""));
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The message part of an alert's family text, without the value-set and rule suffixes. */
export function alertHeadline(family: string | null | undefined): string {
  return String(family ?? "")
    .split(" · Value Sets:")[0]
    .replace(/\s*\[[^\]]*\]\s*(\(.*\))?$/, "")
    .trim();
}

const RULE_LABEL: Record<string, string> = {
  "rule2-anticoag-bleed": "Anticoagulant and NSAID bleeding risk",
  "rule3-high-acuity": "High-acuity presentation",
  "rule4-sepsis": "Sepsis indicator",
  "rule5-stroke-signs": "Stroke warning sign",
  "rule6-acute-confusion": "Acute confusion",
  "rule7-hyperglycaemic-crisis": "Hyperglycaemic crisis",
};

function ruleLabel(rule: string | null | undefined): string {
  const r = String(rule ?? "");
  return RULE_LABEL[r] ?? (r ? r : "safety rule");
}

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export function buildUsageEvents(input: {
  sets: UsageSetRow[];
  deps: UsageDependencyRow[];
  alerts: UsageAlertRow[];
}): UsageEvent[] {
  const out: UsageEvent[] = [];
  const key = (s: string) => s.trim().toLowerCase();

  // names a consumer may call a value set (its dependency name) -> the library name
  const alias = new Map<string, string>();
  for (const d of input.deps) {
    const joined = one(d.custom_value_sets);
    if (joined) alias.set(key(d.value_set_name), joined.name);
  }
  for (const s of input.sets) alias.set(key(s.name), s.name);
  const known = (n: string) => alias.get(key(n)) ?? n;

  for (const a of input.alerts) {
    for (const n of valueSetsInAlert(a.family)) {
      out.push({
        id: `used:${a.id}:${key(n)}`,
        at: a.created_at,
        kind: "used",
        setName: known(n),
        where: `Safety Alerts Engine · ${ruleLabel(a.rule_id)}`,
        how: alertHeadline(a.family) || "A safety rule fired",
        mrn: a.mrn,
      });
    }
  }

  for (const d of input.deps) {
    const joined = one(d.custom_value_sets);
    if (!d.value_set_id || !joined) continue;
    out.push({
      id: `bound:${d.id}`,
      at: d.updated_at ?? d.created_at ?? "",
      kind: "bound",
      setName: joined.name,
      where: `${d.consumer}${d.consumer_file ? ` · ${d.consumer_file}` : ""}`,
      how: `${d.purpose ?? "used by this consumer"}${d.lookup_mode ? ` (looked up ${d.lookup_mode.replace(/_/g, " ")})` : ""}`,
    });
  }

  for (const s of input.sets) {
    const hist = Array.isArray(s.change_history)
      ? (s.change_history as Array<Record<string, unknown>>)
      : [];
    hist.forEach((h, i) => {
      const at = typeof h.at === "string" ? h.at : "";
      if (!at) return;
      out.push({
        id: `life:${s.id}:${i}`,
        at,
        kind: "lifecycle",
        setName: s.name,
        where: typeof h.actor === "string" ? h.actor : "Value Set Library",
        how: typeof h.change === "string" ? h.change : "Changed",
      });
    });
  }

  return out.filter((e) => e.at).sort((a, b) => b.at.localeCompare(a.at));
}

export interface WhereUsedRow {
  setName: string;
  oid: string | null;
  consumers: Array<{ where: string; how: string }>;
  runtimeUses: number;
  lastUsed: string | null;
}

/** One row per published value set: every place that reads it, how often a rule has fired on it, and when last. */
export function whereUsed(input: {
  sets: UsageSetRow[];
  events: UsageEvent[];
  deps: UsageDependencyRow[];
}): WhereUsedRow[] {
  const rows = new Map<string, WhereUsedRow>();
  for (const s of input.sets) {
    if (s.status !== "published") continue;
    rows.set(s.name, {
      setName: s.name,
      oid: s.oid,
      consumers: [],
      runtimeUses: 0,
      lastUsed: null,
    });
  }
  const seen = new Set<string>();
  for (const d of input.deps) {
    const joined = one(d.custom_value_sets);
    const row = joined ? rows.get(joined.name) : undefined;
    if (!row) continue;
    const where = `${d.consumer}${d.consumer_file ? ` · ${d.consumer_file}` : ""}`;
    const how = d.purpose ?? "used by this consumer";
    const k = `${row.setName}|${where}|${how}`;
    if (seen.has(k)) continue;
    seen.add(k);
    row.consumers.push({ where, how });
  }
  for (const e of input.events) {
    if (e.kind !== "used") continue;
    const row = rows.get(e.setName);
    if (!row) continue;
    row.runtimeUses += 1;
    if (!row.lastUsed || e.at > row.lastUsed) row.lastUsed = e.at;
  }
  return [...rows.values()].sort(
    (a, b) =>
      Number(a.consumers.length > 0) - Number(b.consumers.length > 0) ||
      b.runtimeUses - a.runtimeUses ||
      a.setName.localeCompare(b.setName),
  );
}
