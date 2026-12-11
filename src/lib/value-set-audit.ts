/**
 * "To wire": what stands between a published value set and being used.
 * The Auto Terminologist's usage audit keeps these findings current (refresh_value_set_audit); the engineering
 * audit's findings are written by hand. A finding is closed as "done" (fixed) or "dismissed" (not needed).
 */
import { supabase } from "@/integrations/supabase/client";

export type AuditFinding = {
  id: string;
  kind: string;
  valueSetName: string | null;
  headline: string;
  detail: string | null;
  suggestedAction: string | null;
  evidence: Record<string, unknown>;
  source: string;
  priority: number;
};

type Row = {
  id: string;
  kind: string;
  value_set_name: string | null;
  headline: string;
  detail: string | null;
  suggested_action: string | null;
  evidence: Record<string, unknown> | null;
  source: string;
  priority: number;
  status: string;
};

/** Pure: open findings only, most important first (then by headline so the order is stable). */
export function toWireList(rows: Row[]): AuditFinding[] {
  return rows
    .filter((r) => r.status === "open")
    .sort((a, b) => b.priority - a.priority || a.headline.localeCompare(b.headline))
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      valueSetName: r.value_set_name,
      headline: r.headline,
      detail: r.detail,
      suggestedAction: r.suggested_action,
      evidence: r.evidence ?? {},
      source: r.source,
      priority: r.priority,
    }));
}

/** "conditions: 39 · lab orders: 4", or "" when there is no evidence. */
export function evidenceLine(evidence: Record<string, unknown>): string {
  return Object.entries(evidence)
    .filter(([, v]) => typeof v === "number" || typeof v === "string")
    .map(([k, v]) => `${k}: ${v}`)
    .join(" · ");
}

export async function listAuditFindings(): Promise<AuditFinding[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any)
    .from("value_set_audit_findings")
    .select(
      "id, kind, value_set_name, headline, detail, suggested_action, evidence, source, priority, status",
    )
    .eq("status", "open");
  if (error) throw new Error(error.message);
  return toWireList((data ?? []) as Row[]);
}

export async function closeAuditFinding(
  id: string,
  status: "done" | "dismissed",
  actor: string,
  note?: string,
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("close_audit_finding", {
    p_id: id,
    p_status: status,
    p_actor: actor,
    p_note: note ?? null,
  });
  if (error) throw new Error(error.message);
}
