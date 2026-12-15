/**
 * Frontend wrapper for `value_set_uses` (see supabase/functions/_shared/value-set-uses.ts for the use types, their
 * config and the fallback rules). Defaults to the app's browser client, caches for 5 minutes, and never throws.
 */
import { supabase } from "@/integrations/supabase/client";
import {
  createUsesCache,
  resolveUses,
  resolveUsesOfType,
  type UseType,
  type UsesClient,
  type UsesSnapshot,
  type ValueSetUseOf,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  loadPublishedValueSetsForConsumer,
  type PublishedValueSetRow,
} from "@/lib/value-set-registry";

export * from "../../supabase/functions/_shared/value-set-uses";

const usesCache = createUsesCache();

export function loadValueSetUses(client: UsesClient = supabase): Promise<UsesSnapshot> {
  return usesCache.load(client);
}

/** The enabled uses of `type` for `consumer`, or `defaults` when the table cannot speak for them. Never throws. */
export async function usesFor<T extends UseType>(
  type: T,
  consumer: string,
  defaults: ValueSetUseOf<T>[],
  client: UsesClient = supabase,
): Promise<ValueSetUseOf<T>[]> {
  try {
    return resolveUses(await loadValueSetUses(client), type, consumer, defaults);
  } catch {
    return defaults;
  }
}

/** Every enabled use of `type`, across consumers, with the same per-consumer fallback as `usesFor`. */
export async function usesOfType<T extends UseType>(
  type: T,
  defaults: ValueSetUseOf<T>[],
  client: UsesClient = supabase,
): Promise<ValueSetUseOf<T>[]> {
  try {
    return resolveUsesOfType(await loadValueSetUses(client), type, defaults);
  } catch {
    return defaults;
  }
}

/* ------------------------------------------------------------------ */
/*  Published sets per consumer, cached (name -> row)                  */
/* ------------------------------------------------------------------ */

const SETS_TTL_MS = 5 * 60_000;
const setsCache = new Map<string, { at: number; sets: Map<string, PublishedValueSetRow> }>();
const setsInflight = new Map<string, Promise<Map<string, PublishedValueSetRow>>>();

/**
 * Every published set bound to `consumer`, by dependency name. Fresh for 5 minutes once it has something; an empty
 * answer is retried on the next call (as the safety-alert cache always did).
 */
export async function loadConsumerSets(
  consumer: string,
): Promise<Map<string, PublishedValueSetRow>> {
  const hit = setsCache.get(consumer);
  if (hit && hit.sets.size > 0 && Date.now() - hit.at < SETS_TTL_MS) return hit.sets;
  const inflight = setsInflight.get(consumer);
  if (inflight) return inflight;
  const p = (async () => {
    const hits = await loadPublishedValueSetsForConsumer({ consumer });
    const sets = new Map<string, PublishedValueSetRow>();
    for (const { value_set_name, row } of hits) sets.set(value_set_name, row);
    setsCache.set(consumer, { at: Date.now(), sets });
    return sets;
  })().finally(() => {
    setsInflight.delete(consumer);
  });
  setsInflight.set(consumer, p);
  return p;
}
