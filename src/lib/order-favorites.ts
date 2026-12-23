/** A clinician's starred orders (table order_favorites) and what they ordered lately. */
import { supabase } from "@/integrations/supabase/client";
import {
  favoriteKey,
  imagingItem,
  itemName,
  labItem,
  medItem,
  priorityOf,
  type OrderItem,
} from "@/lib/order-basket";
import { chartOrder, type ChartOrder } from "@/lib/order-chart";
import { imagingExamFor } from "@/lib/order-placement";
import type { Json } from "@/integrations/supabase/types";

/** A favourite is a template: the clinical reason belongs to the patient it was typed for. */
export const asTemplate = (i: OrderItem): OrderItem =>
  i.kind === "lab" ? { ...i, source: undefined } : { ...i, indication: "" };

/** A stored favourite is data: only a complete order is offered. */
function readItem(raw: unknown): OrderItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  if (r.kind === "imaging") {
    const e = (r.exam ?? {}) as { snomed?: string; exam?: string };
    const exam = imagingExamFor(e.snomed, String(e.exam ?? ""));
    return exam
      ? imagingItem(exam, {
          priority: priorityOf(s("priority")),
          contrast: typeof r.contrast === "boolean" ? r.contrast : null,
        })
      : null;
  }
  if (!s("name")) return null;
  if (r.kind === "lab")
    return labItem(s("name"), {
      loinc: s("loinc") || undefined,
      codingSource: s("codingSource") || undefined,
      priority: priorityOf(s("priority")),
      ...(s("specimen") ? { specimen: s("specimen") } : {}),
    });
  if (r.kind !== "med") return null;
  return medItem(s("name"), {
    code: s("code") || undefined,
    codingSource: s("codingSource") || undefined,
    dose: s("dose"),
    route: s("route"),
    frequency: s("frequency"),
    duration: s("duration"),
  });
}

export async function loadFavorites(clinician: string): Promise<OrderItem[]> {
  const { data, error } = await supabase
    .from("order_favorites")
    .select("item")
    .eq("clinician_name", clinician)
    .order("label");
  if (error) throw error;
  return (data ?? []).flatMap((r) => readItem(r.item) ?? []);
}

export async function saveFavorite(clinician: string, item: OrderItem): Promise<void> {
  const t = asTemplate(item);
  const { error } = await supabase.from("order_favorites").upsert(
    {
      clinician_name: clinician,
      item_key: favoriteKey(t),
      label: itemName(t),
      item: t as unknown as Json,
    },
    { onConflict: "clinician_name,item_key" },
  );
  if (error) throw error;
}

export async function removeFavorite(clinician: string, item: OrderItem): Promise<void> {
  const { error } = await supabase
    .from("order_favorites")
    .delete()
    .eq("clinician_name", clinician)
    .eq("item_key", favoriteKey(item));
  if (error) throw error;
}

/** An order on some chart as a fresh one; null when the exam is no longer offered. Pure. */
export function itemFromChart(o: ChartOrder): OrderItem | null {
  if (o.kind === "med")
    return medItem(o.name, {
      code: o.code ?? undefined,
      codingSource: o.code ? "cpoe-recent" : undefined,
      dose: o.dose,
      route: o.route,
      frequency: o.frequency,
      duration: o.duration,
    });
  if (o.kind === "lab")
    return labItem(o.name, {
      loinc: o.code ?? undefined,
      codingSource: o.code ? "cpoe-recent" : undefined,
      ...(o.specimen ? { specimen: o.specimen } : {}),
    });
  const exam = imagingExamFor(o.code ?? undefined, o.name);
  return exam ? imagingItem(exam, { contrast: o.contrast }) : null;
}

/** The last orders this clinician placed themselves, any patient, newest first, each once. */
export async function loadRecentOrders(clinician: string, max = 8): Promise<OrderItem[]> {
  const recent = (t: "medication_orders" | "lab_orders" | "radiology_orders", by: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- column names differ per table
    (supabase.from(t) as any).select("*").eq(by, clinician);
  const last = { ascending: false };
  const [meds, labs, images] = await Promise.all([
    // Orders the simulation signs with an attending's name are not that person's own.
    recent("medication_orders", "ordering_physician")
      .in("ordered_by", ["Human", clinician])
      .order("created_at", last)
      .limit(20),
    recent("lab_orders", "requested_by")
      .eq("ordered_by", "Human")
      .order("created_at", last)
      .limit(20),
    recent("radiology_orders", "requested_by")
      .eq("created_by_type", "human")
      .order("created_at", last)
      .limit(20),
  ]);
  for (const r of [meds, labs, images]) if (r.error) throw r.error;
  const all = [
    ...meds.data.map((r: Record<string, unknown>) => chartOrder("med", r)),
    ...labs.data.map((r: Record<string, unknown>) => chartOrder("lab", r)),
    ...images.data.map((r: Record<string, unknown>) => chartOrder("imaging", r)),
  ] as ChartOrder[];
  const seen = new Set<string>();
  const out: OrderItem[] = [];
  for (const o of all.sort((a, b) => b.at.localeCompare(a.at))) {
    const item = itemFromChart(o);
    if (!item || seen.has(favoriteKey(item))) continue;
    seen.add(favoriteKey(item));
    out.push(item);
  }
  return out.slice(0, max);
}
