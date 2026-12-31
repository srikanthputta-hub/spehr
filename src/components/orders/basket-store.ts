/**
 * Unsigned orders, one basket per patient, kept while the tab is open: closing the order window or moving to another
 * patient never loses or mixes them. Outside React so that signing goes on if the window is closed meanwhile.
 */
import { useSyncExternalStore } from "react";
import {
  itemKey,
  itemName,
  lineProblems,
  signAll,
  type BasketLine,
  type OrderItem,
  type OrderWarning,
  type SignOptions,
  type SignResult,
} from "@/lib/order-basket";
import {
  chartWarnings,
  duplicateDrug,
  loadOrderChart,
  medicationWarnings,
  type OrderChart,
} from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import { readFailed } from "@/lib/read-error";

export type Basket = {
  lines: BasketLine[];
  chart: OrderChart | null;
  chartError: string | null;
  signing: boolean;
  /** What happened to each line the last time this basket was signed. */
  results: SignResult[];
};

export type AddLine = {
  item: OrderItem;
  group?: string;
  note?: string;
  ref?: string;
  override?: BasketLine["override"];
};
export type Added = { added: string[]; inBasket: string[]; onOrder: string[] };

const EMPTY: Basket = { lines: [], chart: null, chartError: null, signing: false, results: [] };
const baskets = new Map<string, Basket>();
const listeners = new Set<() => void>();
const chartLoads = new Map<string, Promise<OrderChart | null>>();
/** The question last asked for a line. A slower answer to an older question is dropped. */
const asked = new Map<string, string>();

export const getBasket = (mrn: string): Basket => baskets.get(mrn) ?? EMPTY;

function set(mrn: string, patch: Partial<Basket>) {
  baskets.set(mrn, { ...getBasket(mrn), ...patch });
  listeners.forEach((l) => l());
}

const setLine = (mrn: string, id: string, patch: Partial<BasketLine>) =>
  set(mrn, {
    lines: getBasket(mrn).lines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
  });

export function useBasket(mrn: string): Basket {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => getBasket(mrn),
    () => EMPTY,
  );
}

/** Every warning on a line, the interruptive ones first. */
export const warningsOf = (b: Basket, line: BasketLine): OrderWarning[] =>
  [
    ...(line.check === "failed" ? [NOT_CHECKED] : line.safety),
    ...chartWarnings(line.item, b.chart),
    ...basketDuplicates(b, line),
  ].sort((x, y) => Number(x.tier === "passive") - Number(y.tier === "passive"));

/** The database holds an allergy conflict by itself; interactions are checked nowhere else, so this needs an answer. */
const NOT_CHECKED: OrderWarning = {
  id: "not-checked",
  tier: "interruptive",
  title: "Not checked",
  message: "The allergy and interaction check could not run. Check the chart yourself and say so.",
};

/** The same drug twice in one signature under two names ("heparin", "heparin sodium"). */
function basketDuplicates(b: Basket, line: BasketLine): OrderWarning[] {
  const { item } = line;
  if (item.kind !== "med") return [];
  const drug = (i: OrderItem) => ({
    name: itemName(i),
    code: i.kind === "med" ? (i.code ?? "") : "",
  });
  const other = b.lines.find(
    (l) => l.id !== line.id && l.item.kind === "med" && duplicateDrug(drug(item), drug(l.item)),
  );
  return other
    ? [
        {
          id: `basket-duplicate|${itemName(other.item).toLowerCase()}`,
          tier: "interruptive",
          title: "Twice in the basket",
          message: `${itemName(other.item)} contains the same drug. Remove one, or say why both are needed.`,
        },
      ]
    : [];
}

/** Our own sentence for a patient who is not there; for anything else the reason, not the database's wording. */
function chartErrorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return /^Patient \S+ was not found\.$/.test(text) ? text : readFailed("The chart", text);
}

/** Read the chart (again). Never rejects: the basket says when it could not be read. */
export function refreshChart(mrn: string): Promise<OrderChart | null> {
  const load: Promise<OrderChart | null> = loadOrderChart(mrn)
    .then((chart) => {
      if (chartLoads.get(mrn) === load) set(mrn, { chart, chartError: null });
      return chart;
    })
    .catch((e) => {
      // An old chart must not pass for the current one.
      if (chartLoads.get(mrn) === load) set(mrn, { chart: null, chartError: chartErrorText(e) });
      return null;
    });
  chartLoads.set(mrn, load);
  return load;
}

const chartFor = (mrn: string) =>
  (getBasket(mrn).chart && chartLoads.get(mrn)) || refreshChart(mrn);

/** Check the medications against the chart and against each other. `force`: even those already answered. */
export async function checkMedications(mrn: string, force = false): Promise<void> {
  const meds = getBasket(mrn).lines.filter((l) => l.item.kind === "med");
  const drug = (l: BasketLine) => ({
    name: itemName(l.item),
    code: l.item.kind === "med" ? l.item.code : undefined,
  });
  await Promise.all(
    meds.map(async (line) => {
      const others = meds.filter((o) => o.id !== line.id).map(drug);
      const question = JSON.stringify([drug(line), others]) + (force ? crypto.randomUUID() : "");
      const current = asked.get(line.id);
      if (!force && line.check !== "failed" && current?.startsWith(question)) return;
      asked.set(line.id, question);
      setLine(mrn, line.id, { check: "checking" });
      let answer: Partial<BasketLine>;
      try {
        const chart = await chartFor(mrn);
        // Without the chart the conditions are unknown, not absent.
        if (!chart) throw new Error("the chart could not be read");
        const safety = await medicationWarnings(mrn, drug(line), others, chart.conditions);
        answer = { check: "checked", safety };
      } catch (e) {
        console.warn("[order-basket] safety check failed", e);
        answer = { check: "failed" };
      }
      if (asked.get(line.id) === question) setLine(mrn, line.id, answer);
    }),
  );
}

/**
 * Add orders. One that is already in the basket is not added twice; a panel's or set's line that is already on order
 * for the patient is left out.
 */
export async function addLines(mrn: string, add: AddLine[]): Promise<Added> {
  const chart = await chartFor(mrn);
  const out: Added = { added: [], inBasket: [], onOrder: [] };
  const lines = getBasket(mrn).lines;
  const fresh: BasketLine[] = [];
  for (const a of add) {
    const name = itemName(a.item);
    if ([...lines, ...fresh].some((l) => itemKey(l.item) === itemKey(a.item))) {
      out.inBasket.push(name);
      continue;
    }
    if (
      a.group &&
      chartWarnings(a.item, chart).some((w) =>
        ["duplicate-active", "duplicate-drug", "duplicate-pending"].includes(w.id),
      )
    ) {
      out.onOrder.push(name);
      continue;
    }
    fresh.push({
      ...a,
      id: crypto.randomUUID(),
      check: a.item.kind === "med" ? "checking" : "checked",
      safety: [],
    });
    out.added.push(name);
  }
  if (out.added.length > 0) {
    // Newest on top, next to the search box, where the orderer is looking.
    set(mrn, { lines: [...fresh, ...lines], results: [] });
    void checkMedications(mrn);
  }
  return out;
}

export function updateItem(mrn: string, id: string, patch: Partial<OrderItem>) {
  const line = getBasket(mrn).lines.find((l) => l.id === id);
  if (line) setLine(mrn, id, { item: { ...line.item, ...patch } as OrderItem, error: undefined });
}

/** The reason counts for the warnings on screen now; one that turns up later asks again. */
export function setOverride(mrn: string, id: string, reason: string) {
  const b = getBasket(mrn);
  const line = b.lines.find((l) => l.id === id);
  if (!line) return;
  const ids = warningsOf(b, line)
    .filter((w) => w.tier === "interruptive")
    .map((w) => w.id);
  setLine(mrn, id, { override: { reason, ids } });
}

export function removeLines(mrn: string, ids: string[]) {
  const b = getBasket(mrn);
  if (b.signing) return;
  ids.forEach((id) => asked.delete(id));
  set(mrn, { lines: b.lines.filter((l) => !ids.includes(l.id)) });
  void checkMedications(mrn);
}

export const clearResults = (mrn: string) => set(mrn, { results: [] });

/** Read the chart and run every check again: the review step must not rest on what was true when a line was added. */
export async function recheck(mrn: string): Promise<void> {
  const meds = getBasket(mrn).lines.filter((l) => l.item.kind === "med");
  meds.forEach((l) => setLine(mrn, l.id, { check: "checking" }));
  await refreshChart(mrn);
  await checkMedications(mrn, true);
}

/** Lines that cannot be signed yet. */
export const openProblems = (b: Basket) =>
  b.lines.filter((l) => lineProblems(l, warningsOf(b, l)).length > 0);

/** Every warning on screen, with the line it is on. */
const warningKeys = (b: Basket) =>
  b.lines.flatMap((l) =>
    warningsOf(b, l).map((w) => ({
      key: `${l.id}|${w.id}`,
      name: itemName(l.item),
      message: w.message,
    })),
  );

/** Sign everything. What reached the database leaves the basket; what failed stays, with the reason. */
export async function signBasket(
  patient: OrderPatient,
  o: Pick<SignOptions, "clinician" | "medStatus">,
): Promise<SignResult[]> {
  const mrn = patient.mrn;
  if (getBasket(mrn).signing || getBasket(mrn).lines.length === 0) return [];
  set(mrn, { signing: true, results: [] });
  try {
    // The review may have been open for an hour: an allergy charted since, or an order placed by someone else, has to
    // be seen before the signature, so nothing is placed while a warning is new.
    const seen = new Set(warningKeys(getBasket(mrn)).map((w) => w.key));
    await recheck(mrn);
    const b = getBasket(mrn);
    if (!b.chart)
      throw new Error(`Nothing was signed. ${b.chartError ?? "The chart could not be read."}`);
    const fresh = warningKeys(b).find((w) => !seen.has(w.key));
    if (fresh)
      throw new Error(
        `Nothing was signed: the chart has changed. ${fresh.name}: ${fresh.message} Check it and sign again.`,
      );
    const results = await signAll(b.lines, patient, {
      ...o,
      warningsOf: (l) => warningsOf(b, l),
      onResult: (r) => set(mrn, { results: [...getBasket(mrn).results, r] }),
    });
    const failed = new Map(
      results.filter((r) => r.outcome === "failed").map((r) => [r.lineId, r.message]),
    );
    const signed = new Set(results.filter((r) => r.outcome !== "failed").map((r) => r.lineId));
    set(mrn, {
      results,
      lines: getBasket(mrn)
        .lines.filter((l) => !signed.has(l.id))
        .map((l) => (failed.has(l.id) ? { ...l, error: failed.get(l.id) } : l)),
    });
    return results;
  } finally {
    set(mrn, { signing: false });
    void refreshChart(mrn).then(() => checkMedications(mrn));
  }
}
