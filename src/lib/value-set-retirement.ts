/**
 * "To retire": published value sets the Auto Terminologist proposes retiring because nothing uses them.
 *
 * A proposal is a terminology_requests row with request_type 'deprecate' that is still open. The set itself is
 * untouched until someone presses Retire (retire_value_set): that marks it deprecated in SPEHR and detaches any
 * consumer that was bound to it. Keep (keep_value_set) closes the request and snoozes the set for 30 days.
 */
import { supabase } from "@/integrations/supabase/client";

export const OPEN_RETIREMENT_STATUSES = ["pending", "awaiting_steward", "drafted"] as const;

export type RetirementProposal = {
  requestId: string;
  setId: string;
  name: string;
  oid: string | null;
  reason: string;
  proposedAt: string | null;
  /** Consumers still bound to the set: retiring it detaches them. */
  boundTo: string[];
};

type RequestRow = {
  id: string;
  requested_name: string | null;
  justification: string | null;
  created_at: string | null;
  target_value_set_id: string | null;
};
type SetRow = { id: string; name: string; oid: string | null; status: string };
type DepRow = { value_set_id: string | null; consumer: string };

/** Pure: join the three reads into the rows the board shows. Proposals whose set is gone or no longer published are dropped. */
export function buildRetirementProposals(
  requests: RequestRow[],
  sets: SetRow[],
  deps: DepRow[],
): RetirementProposal[] {
  const setById = new Map(sets.map((s) => [s.id, s]));
  const out: RetirementProposal[] = [];
  for (const r of requests) {
    const set = r.target_value_set_id ? setById.get(r.target_value_set_id) : undefined;
    if (!set || set.status !== "published") continue;
    const boundTo = Array.from(
      new Set(deps.filter((d) => d.value_set_id === set.id).map((d) => d.consumer)),
    );
    out.push({
      requestId: r.id,
      setId: set.id,
      name: set.name,
      oid: set.oid,
      reason: (r.justification ?? "").trim(),
      proposedAt: r.created_at,
      boundTo,
    });
  }
  return out.sort((a, b) => (a.proposedAt ?? "").localeCompare(b.proposedAt ?? ""));
}

export async function listRetirementProposals(): Promise<RetirementProposal[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any;
  const reqs = await db
    .from("terminology_requests")
    .select("id, requested_name, justification, created_at, target_value_set_id")
    .eq("request_type", "deprecate")
    .in("status", [...OPEN_RETIREMENT_STATUSES]);
  if (reqs.error) throw new Error(reqs.error.message);
  const requests = (reqs.data ?? []) as RequestRow[];
  const ids = Array.from(
    new Set(requests.map((r) => r.target_value_set_id).filter((x): x is string => !!x)),
  );
  if (ids.length === 0) return [];
  const [sets, deps] = await Promise.all([
    db.from("custom_value_sets").select("id, name, oid, status").in("id", ids),
    db.from("value_set_dependencies").select("value_set_id, consumer").in("value_set_id", ids),
  ]);
  if (sets.error) throw new Error(sets.error.message);
  if (deps.error) throw new Error(deps.error.message);
  return buildRetirementProposals(
    requests,
    (sets.data ?? []) as SetRow[],
    (deps.data ?? []) as DepRow[],
  );
}

export async function retireValueSet(requestId: string, actor: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("retire_value_set", {
    p_request_id: requestId,
    p_actor: actor,
  });
  if (error) throw new Error(error.message);
}

export async function keepValueSet(requestId: string, actor: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("keep_value_set", {
    p_request_id: requestId,
    p_actor: actor,
  });
  if (error) throw new Error(error.message);
}
