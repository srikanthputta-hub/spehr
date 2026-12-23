/**
 * One search box over everything that can be ordered. The hospital's own lists (formulary, common tests, imaging,
 * panels, order sets) answer at once; RxTerms and LOINC at the National Library of Medicine add the rest.
 */
import { LAB_CATALOG } from "@/constants/clinical-catalog";
import { supabase } from "@/integrations/supabase/client";
import { listValueSets } from "@/lib/auto-api.functions";
import { dataOrderSetsFrom, ORDER_SETS } from "@/lib/cds-order-sets";
import { drugDefaults, splitDrugForm } from "@/lib/drug-defaults";
import { LAB_LOINC, lookupLabLoinc } from "@/lib/lab-loinc-map";
import {
  imagingCodes,
  imagingItem,
  itemDetail,
  itemFromOrderSet,
  itemKey,
  itemName,
  labItem,
  medItem,
  type OrderItem,
} from "@/lib/order-basket";
import {
  buildOrderPanels,
  DEFAULT_ORDER_PANELS,
  ORDER_PANEL_CONSUMER,
  panelsToOffer,
  type OrderPanel,
  type PanelSetRow,
} from "@/lib/order-panels";
import { RADIOLOGY_CATALOG } from "@/lib/order-placement";
import { ordersForLine } from "@/lib/order-set-lines";
import { loadConsumerSets, loadValueSetUses, usesOfType } from "@/lib/value-set-uses";

export type NewLine = { item: OrderItem; note?: string };
export type SearchHit = {
  key: string;
  type: "Medication" | "Lab" | "Imaging" | "Panel" | "Order set";
  label: string;
  detail: string;
  /** One line for a single order, several for a panel or set. */
  lines: NewLine[];
  /** Lines of a set that are care tasks, not orders. */
  tasks?: string[];
  keywords?: string;
};

const TYPE = { med: "Medication", lab: "Lab", imaging: "Imaging" } as const;

export const hitFor = (item: OrderItem, keywords = ""): SearchHit => ({
  key: itemKey(item),
  type: TYPE[item.kind],
  label: itemName(item),
  detail: item.kind === "imaging" ? imagingCodes(item) : itemDetail(item),
  lines: [{ item }],
  keywords,
});

/** A panel's members as orders, coded with the panel they came from (value set usage is counted by it). Pure. */
export const panelLines = (panel: OrderPanel): NewLine[] =>
  panel.members.map((m) => ({
    item: labItem(m.display, {
      loinc: m.code,
      codingSource: `${panel.source === "builtin" ? "built-in-panel" : "value-set"}:${panel.setName}`,
      source: "physician-order-panel",
    }),
  }));

const panelHit = (p: OrderPanel): SearchHit => ({
  key: `panel|${p.setId}`,
  type: "Panel",
  label: p.label,
  detail: `${p.members.length} tests: ${p.members.map((m) => m.display).join(", ")}`,
  lines: panelLines(p),
  keywords: `${p.category ?? ""} ${p.description}`,
});

const labHits = (): SearchHit[] => {
  const named = [
    ...LAB_CATALOG.map((l) => l.name),
    ...DEFAULT_ORDER_PANELS.flatMap((p) => p.members.map((m) => m.display)),
  ].filter((n) => !/\(/.test(n));
  const out = new Map<string, SearchHit>();
  const codes = new Set<string>();
  for (const name of named) {
    const hit = lookupLabLoinc(name);
    if (hit) codes.add(hit.code);
    const h = hitFor(
      labItem(name, hit ? { loinc: hit.code, codingSource: "cpoe-picker" } : {}),
      hit?.display,
    );
    out.set(h.key, h);
  }
  for (const l of LAB_LOINC) {
    if (codes.has(l.code)) continue;
    const h = hitFor(labItem(l.display, { loinc: l.code, codingSource: "cpoe-picker" }));
    if (!out.has(h.key)) out.set(h.key, h);
  }
  return [...out.values()];
};

/** What is always there, before anything is read from the database. */
export const BUILT_IN_HITS: SearchHit[] = [
  ...DEFAULT_ORDER_PANELS.map(panelHit),
  ...RADIOLOGY_CATALOG.map((e) => hitFor(imagingItem(e), `${e.modality} ${e.snomedDisplay}`)),
  ...labHits(),
];

export async function loadOrderPanels(): Promise<OrderPanel[]> {
  try {
    const [library, snap, bound] = await Promise.all([
      listValueSets().then((r) => (r.items ?? []) as unknown as PanelSetRow[]),
      loadValueSetUses().catch(() => null),
      loadConsumerSets(ORDER_PANEL_CONSUMER).catch(() => new Map()),
    ]);
    return panelsToOffer(
      buildOrderPanels({ library, snap, bound: bound as unknown as Map<string, PanelSetRow> }),
    );
  } catch {
    // The library could not be read: the built-in panels can still be ordered.
    return panelsToOffer([]);
  }
}

const plain = (label: string) => label.replace(/^[^A-Za-z0-9]+/, "");

async function orderSetHits(): Promise<SearchHit[]> {
  const uses = await usesOfType("order_set_suggestion", []).catch(() => []);
  const sets = [
    ...Object.values(ORDER_SETS).map((s) => ({ ...s, codedItems: [] })),
    ...dataOrderSetsFrom(uses).values(),
  ];
  return sets.map((s) => {
    const lines: NewLine[] = [];
    const tasks: string[] = [];
    for (const line of s.items) {
      const made = ordersForLine(line, s.codedItems).flatMap((o) => itemFromOrderSet(o) ?? []);
      if (made.length) lines.push(...made);
      else tasks.push(line);
    }
    return {
      key: `set|${s.id}`,
      type: "Order set",
      label: plain(s.label),
      detail: `${lines.length} orders: ${lines.map((l) => itemName(l.item)).join(", ")}`,
      lines,
      tasks,
    };
  });
}

/** The hospital's formulary, published panels and order sets. Each part that cannot be read is simply absent. */
async function readCatalog(publishedPanels: boolean): Promise<SearchHit[]> {
  const [formulary, panels, sets] = await Promise.all([
    supabase
      .from("formulary_catalog")
      .select("rxnorm_code, drug_name, strength, typical_route, typical_frequency, drug_class")
      .order("drug_name")
      .limit(1000)
      .then(({ data }) => data ?? []),
    publishedPanels ? loadOrderPanels() : [],
    orderSetHits(),
  ]);
  const published = panels.filter((p) => p.source !== "builtin");
  const names = new Set(published.map((p) => p.label.toLowerCase()));
  return [
    ...sets,
    ...published.map(panelHit),
    ...formulary
      .filter((f) => f.drug_name)
      .map((f) =>
        hitFor(
          medItem(
            f.drug_name!,
            { code: f.rxnorm_code, codingSource: "cpoe-picker" },
            { dose: f.strength, route: f.typical_route, frequency: f.typical_frequency },
          ),
          f.drug_class ?? "",
        ),
      ),
    ...BUILT_IN_HITS.filter((h) => h.type !== "Panel" || !names.has(h.label.toLowerCase())),
  ];
}

const CATALOG_TTL_MS = 5 * 60_000;
const catalogs = new Map<boolean, { at: number; hits: Promise<SearchHit[]> }>();

/** The catalogue, read at most every five minutes. */
export function loadCatalog(publishedPanels: boolean): Promise<SearchHit[]> {
  const known = catalogs.get(publishedPanels);
  if (known && Date.now() - known.at < CATALOG_TTL_MS) return known.hits;
  const hits = readCatalog(publishedPanels);
  catalogs.set(publishedPanels, { at: Date.now(), hits });
  hits.catch(() => catalogs.delete(publishedPanels));
  return hits;
}

/** Every typed word must start a word of the entry; names that start with the text come first. Pure. */
export function searchHits(hits: SearchHit[], query: string, max = 12): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const words = q.split(/\s+/);
  const starts = (text: string, w: string) =>
    text.startsWith(w) || new RegExp(`[^a-z0-9]${w.replace(/[^a-z0-9]/g, "\\$&")}`).test(text);
  const rank = (h: SearchHit): number => {
    const label = h.label.toLowerCase();
    if (label === q) return 0;
    if (label.startsWith(q)) return 1;
    if (words.every((w) => starts(label, w))) return 2;
    const all = `${label} ${(h.keywords ?? "").toLowerCase()} ${h.type.toLowerCase()}`;
    return words.every((w) => starts(all, w)) ? 3 : -1;
  };
  return hits
    .map((h, i) => ({ h, i, r: rank(h) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, max)
    .map((x) => x.h);
}

type Clinical = [number, string[], { STRENGTHS_AND_FORMS?: unknown[] } | null, string[][]];

/** Drugs (RxTerms) and tests (LOINC) from the National Library of Medicine. */
export async function searchRemote(query: string, signal: AbortSignal): Promise<SearchHit[]> {
  const base = "https://clinicaltables.nlm.nih.gov/api";
  const q = encodeURIComponent(query.trim());
  const get = async (path: string): Promise<Clinical | null> => {
    const r = await fetch(`${base}/${path}`, { signal });
    return r.ok ? ((await r.json()) as Clinical) : null;
  };
  const [drugs, labs] = await Promise.allSettled([
    get(`rxterms/v3/search?terms=${q}&ef=STRENGTHS_AND_FORMS&maxList=8`),
    get(`loinc_items/v3/search?terms=${q}&df=LOINC_NUM,LONG_COMMON_NAME&maxList=8`),
  ]);
  const d = drugs.status === "fulfilled" ? drugs.value : null;
  const l = labs.status === "fulfilled" ? labs.value : null;
  if (!d && !l) throw new Error("The drug and test search could not be reached.");
  const out: SearchHit[] = [];
  (d?.[1] ?? []).forEach((code, i) => {
    const { name, form } = splitDrugForm(d?.[3]?.[i]?.[0] ?? code);
    const strengths = d?.[2]?.STRENGTHS_AND_FORMS?.[i];
    const list = Array.isArray(strengths) ? strengths.map(String) : [];
    const h = hitFor(medItem(name, drugDefaults(name, form, list)));
    out.push({
      ...h,
      key: `${h.key}|${form}`,
      detail: [form, h.detail].filter(Boolean).join(" · "),
    });
  });
  for (const [loinc, name] of l?.[3] ?? [])
    if (loinc && name) out.push(hitFor(labItem(name, { loinc, codingSource: "cpoe-picker" })));
  return out;
}

/** What was typed, as an uncoded order, for something no list knows. It is coded after it is placed. */
export const freeTextHits = (query: string): SearchHit[] => {
  const name = query.trim();
  if (name.length < 3) return [];
  return [hitFor(medItem(name)), hitFor(labItem(name))].map((h) => ({
    ...h,
    key: `free|${h.key}`,
    detail: "Not in the lists. Ordered as typed.",
  }));
};
