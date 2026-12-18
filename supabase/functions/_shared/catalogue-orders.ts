/**
 * Catalogue orders: the Auto Terminologist ORDERS the value sets in the use catalogue (use-catalogue.ts).
 *
 * An order is a waiting `value_set_dependencies` row (consumer + set name, no set yet). The requirement pass
 * (requirement-packets.ts) already turns a waiting row into a brief, authors its content and offers it in To author;
 * with `useFor: catalogueUseFor` the brief also carries the use, so "Finish in SPEHR" wires it on import.
 *
 * Rules (`planCatalogueOrders`, pure):
 *   - In rank order (wave, then rank).
 *   - Work-in-progress cap: at most `cap` open orders in total. An open order is a requirement brief or a packet that
 *     carries a use, in draft .. authoring_in_vsac (not yet published), plus a catalogue dependency still waiting for
 *     its brief. Packets the proactive sweep drafted for no consumer are not orders and do not count.
 *   - Never placed twice: not when the consumer already has a dependency of that name (bound or waiting), not when a
 *     published set has the name, not when an open packet has the name (as its title or its use).
 *   - Adoption: where a draft packet for the same concept exists (`adopts`), it is advanced instead: it becomes the
 *     requirement brief for the new dependency and carries the use. No duplicate is drafted.
 *   - Repair: an adopted packet whose dependency row is missing (the insert failed last time) gets it, same id.
 *
 * `runCatalogueOrderPass` reads three tables and writes only: new dependency rows, and packet_update_fields on an
 * adopted packet. A failed write is logged and retried next cycle.
 */

import { USE_CATALOGUE, type CatalogueOrder } from "./use-catalogue.ts";
import type { MinimalUmlsClient } from "./value-set-registry.ts";
import { chooseVocabulary } from "./requirement-content.ts";
import { contentRequirementOf } from "./requirement-packets.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

const ACTOR = "auto-terminologist";
export const CATALOGUE_WIP_CAP = 10;
/** Statuses of an order still being worked on (not yet published in VSAC). */
export const OPEN_ORDER_STATUSES = [
  "draft",
  "needs_clinical_decision",
  "ready_to_author",
  "authoring_in_vsac",
];
/** Statuses in which a packet's fields can still be edited (packet_update_fields). */
const EDITABLE = ["draft", "needs_clinical_decision", "ready_to_author"];
const CLOSED = ["withdrawn", "rejected"];

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const isRequirement = (p: AnyRow) => {
  const id = p?.consumer_ref?.requirement?.dependency_id;
  return typeof id === "string" && id.trim() !== "";
};
const carriesUse = (p: AnyRow) => !!p?.consumer_ref?.use && typeof p.consumer_ref.use === "object";

export type CatalogueAction =
  | { kind: "place"; order: CatalogueOrder }
  | { kind: "adopt"; order: CatalogueOrder; packet: AnyRow }
  | { kind: "repair"; order: CatalogueOrder; packet: AnyRow; dependencyId: string };

export type CataloguePlan = {
  actions: CatalogueAction[];
  skipped: Array<{ name: string; reason: string }>;
  /** Open orders before this plan. */
  open: number;
  cap: number;
};

/** How many orders are open now. Pure. */
export function countOpenOrders(
  deps: AnyRow[],
  packets: AnyRow[],
  catalogue: readonly CatalogueOrder[] = USE_CATALOGUE,
): number {
  let n = 0;
  const covered = new Set<string>();
  for (const p of packets) {
    if (CLOSED.includes(String(p.status))) continue;
    for (const id of Array.isArray(p.consumer_ref?.dependency_ids)
      ? p.consumer_ref.dependency_ids
      : [])
      covered.add(String(id));
    if (!OPEN_ORDER_STATUSES.includes(String(p.status))) continue;
    if (isRequirement(p) || carriesUse(p)) n += 1;
  }
  // a catalogue dependency placed but not yet briefed is an open order too
  for (const d of deps) {
    if (d.value_set_id || covered.has(String(d.id))) continue;
    if (
      catalogue.some(
        (o) => o.use.consumer === d.consumer && norm(o.name) === norm(d.value_set_name),
      )
    )
      n += 1;
  }
  return n;
}

/** What to do for each catalogue order this cycle. Pure. */
export function planCatalogueOrders(input: {
  deps: AnyRow[];
  packets: AnyRow[];
  publishedNames: Set<string>;
  catalogue?: readonly CatalogueOrder[];
  cap?: number;
}): CataloguePlan {
  const catalogue = input.catalogue ?? USE_CATALOGUE;
  const cap = input.cap ?? CATALOGUE_WIP_CAP;
  const published = new Set([...input.publishedNames].map(norm));
  const depIds = new Set(input.deps.map((d) => String(d.id)));
  let open = countOpenOrders(input.deps, input.packets, catalogue);
  const plan: CataloguePlan = { actions: [], skipped: [], open, cap };
  const skip = (name: string, reason: string) => plan.skipped.push({ name, reason });

  const ordered = [...catalogue].sort((a, b) => a.wave - b.wave || a.rank - b.rank);
  for (const order of ordered) {
    const n = norm(order.name);
    const adoptable = input.packets.filter((p) => (order.adopts ?? []).includes(String(p.slug)));

    // an adopted packet that lost its dependency row: put it back (does not open a new order)
    const orphan = adoptable.find(
      (p) =>
        isRequirement(p) &&
        OPEN_ORDER_STATUSES.includes(String(p.status)) &&
        !depIds.has(String(p.consumer_ref.requirement.dependency_id)),
    );
    if (orphan) {
      plan.actions.push({
        kind: "repair",
        order,
        packet: orphan,
        dependencyId: String(orphan.consumer_ref.requirement.dependency_id),
      });
      continue;
    }

    const dep = input.deps.find(
      (d) => d.consumer === order.use.consumer && norm(d.value_set_name) === n,
    );
    if (dep) {
      skip(order.name, dep.value_set_id ? "already bound to its consumer" : "already ordered");
      continue;
    }
    if (published.has(n)) {
      skip(order.name, "a published set already has this name: bind it instead of authoring");
      continue;
    }
    const openSame = input.packets.find(
      (p) =>
        !CLOSED.includes(String(p.status)) &&
        String(p.status) !== "bound" &&
        (norm(p.title) === n || norm(p.consumer_ref?.use?.value_set_name) === n),
    );
    if (openSame) {
      skip(order.name, `packet ${openSame.slug} already has this name (${openSame.status})`);
      continue;
    }

    const live = adoptable.filter((p) => !CLOSED.includes(String(p.status)));
    const editable = live.find((p) => EDITABLE.includes(String(p.status)) && !isRequirement(p));
    if (!editable && live.length > 0) {
      skip(
        order.name,
        `the draft it adopts (${live[0].slug}) is ${live[0].status}${isRequirement(live[0]) ? " and already serves a consumer" : ""}`,
      );
      continue;
    }
    const vocabProblem = catalogueVocabularyProblem(order);
    if (vocabProblem) {
      skip(order.name, vocabProblem);
      continue;
    }
    if (open >= cap) {
      skip(order.name, `work-in-progress cap: ${open} of ${cap} orders open`);
      continue;
    }
    plan.actions.push(
      editable ? { kind: "adopt", order, packet: editable } : { kind: "place", order },
    );
    open += 1;
  }
  return plan;
}

/**
 * How the dependency row says the set is looked up (the content author picks its vocabulary from it): a drug set as
 * "drug" (RxNorm), a lab set as "lab" (LOINC), an ICD-10-CM set as "icd10", a CPT set as "cpt"; a SNOMED CT set by
 * name. Pure.
 */
export function lookupModeOf(order: Pick<CatalogueOrder, "vocabulary">): string {
  switch (order.vocabulary) {
    case "RxNorm":
      return "drug";
    case "LOINC":
      return "lab";
    case "ICD-10-CM":
      return "icd10";
    case "CPT":
      return "cpt";
    default:
      return "by_name";
  }
}

/**
 * Why an order's vocabulary would be mis-read, or null. Pure.
 *   - The content author must read the order's vocabulary from its dependency row (lookup mode, name and purpose).
 *   - An ICD-10-CM or CPT order must ALSO read right from its name and purpose alone (as if it were looked up by name):
 *     a set whose name says "CT" is read as CPT, so an ICD-10-CM set must say "ICD-10" in its name, and a CPT set must
 *     say CPT or procedure(s).
 * planCatalogueOrders skips an order with a problem instead of placing it.
 */
export function catalogueVocabularyProblem(order: CatalogueOrder): string | null {
  const row = catalogueDependencyRow(order);
  const read = chooseVocabulary(contentRequirementOf(row));
  if (read !== order.vocabulary)
    return `vocabulary would be read as ${read}, not ${order.vocabulary}`;
  if (order.vocabulary === "ICD-10-CM" && !/ICD-10/.test(order.name))
    return 'an ICD-10-CM order must say "ICD-10" in its name';
  if (order.vocabulary === "ICD-10-CM" || order.vocabulary === "CPT") {
    const byName = chooseVocabulary(contentRequirementOf({ ...row, lookup_mode: "by_name" }));
    if (byName !== order.vocabulary)
      return `by name alone the vocabulary would be read as ${byName}, not ${order.vocabulary}`;
  }
  return null;
}

/** The dependency row an order stands for. Pure. */
export function catalogueDependencyRow(order: CatalogueOrder, id?: string): AnyRow {
  return {
    ...(id ? { id } : {}),
    consumer: order.use.consumer,
    consumer_file: order.consumer_file,
    value_set_name: order.name,
    value_set_id: null,
    // a drug set is looked up as one (the content author then writes RxNorm), a lab set as "lab" (LOINC), an
    // ICD-10-CM set as "icd10", a CPT set as "cpt"; a SNOMED CT set by name
    lookup_mode: lookupModeOf(order),
    required: false,
    purpose: order.purpose,
    notes: `Ordered by the Auto Terminologist from the use catalogue (wave ${order.wave}, rank ${order.rank}). On import it drives: ${order.use.use_type} for ${order.use.consumer}.`,
    created_by_type: "automation",
  };
}

/** The consumer_ref an adopted packet gets: the requirement for the new dependency, and the use. Pure. */
export function adoptedConsumerRef(
  packet: AnyRow,
  order: CatalogueOrder,
  dependencyId: string,
): AnyRow {
  const cref: AnyRow = { ...((packet.consumer_ref as AnyRow) ?? {}) };
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const add = (arr: string[], v: string) => (arr.includes(v) ? arr : [...arr, v]);
  return {
    ...cref,
    requirement: {
      dependency_id: dependencyId,
      consumer: order.use.consumer,
      consumer_file: order.consumer_file,
      lookup_mode: lookupModeOf(order),
      required: false,
      purpose: order.purpose,
    },
    dependency_ids: add(list(cref.dependency_ids), dependencyId),
    dependency_names: add(list(cref.dependency_names), order.name),
    files: add(list(cref.files), order.consumer_file),
    use: { ...order.use, config: { ...order.use.config } },
  };
}

export type CatalogueOrderResult = {
  placed: number;
  adopted: number;
  repaired: number;
  skipped: number;
  open: number;
  errors: number;
  stopped?: string;
};

/** Place this cycle's catalogue orders. Never throws on a failed write; a failed read places nothing. */
export async function runCatalogueOrderPass(
  client: MinimalUmlsClient,
  opts: { catalogue?: readonly CatalogueOrder[]; cap?: number; newId?: () => string } = {},
): Promise<CatalogueOrderResult> {
  const out: CatalogueOrderResult = {
    placed: 0,
    adopted: 0,
    repaired: 0,
    skipped: 0,
    open: 0,
    errors: 0,
  };
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const { data: deps, error: e1 } = await client
    .from("value_set_dependencies")
    .select("id, consumer, value_set_name, value_set_id");
  if (e1 || !Array.isArray(deps)) return { ...out, stopped: "dependency-lookup-failed" };
  const { data: packets, error: e2 } = await client
    .from("vsac_authoring_packets")
    .select("id, slug, title, status, consumer, consumer_ref");
  if (e2 || !Array.isArray(packets)) return { ...out, stopped: "packet-lookup-failed" };
  const { data: sets, error: e3 } = await client
    .from("custom_value_sets")
    .select("name")
    .eq("status", "published");
  if (e3 || !Array.isArray(sets)) return { ...out, stopped: "value-set-lookup-failed" };

  const plan = planCatalogueOrders({
    deps: deps as AnyRow[],
    packets: packets as AnyRow[],
    publishedNames: new Set((sets as AnyRow[]).map((s) => String(s.name ?? ""))),
    catalogue: opts.catalogue,
    cap: opts.cap,
  });
  out.skipped = plan.skipped.length;
  out.open = plan.open;

  const insertDep = async (order: CatalogueOrder, id?: string): Promise<boolean> => {
    const { error } = await client
      .from("value_set_dependencies")
      .insert(catalogueDependencyRow(order, id));
    if (error) {
      out.errors += 1;
      console.warn("[auto-term] catalogue: could not place order", order.name, error.message);
      if (error.code === "42501") out.stopped = "no-write-access";
      return false;
    }
    return true;
  };

  for (const a of plan.actions) {
    if (out.stopped) break;
    if (a.kind === "place") {
      if (await insertDep(a.order)) {
        out.placed += 1;
        out.open += 1;
      }
    } else if (a.kind === "repair") {
      if (await insertDep(a.order, a.dependencyId)) out.repaired += 1;
    } else {
      // The packet first (it names the dependency id), then the row: a failed row insert is repaired next cycle, and
      // a failed packet write leaves nothing behind.
      const id = newId();
      const wrote = await client.rpc!("packet_update_fields", {
        p_packet_id: a.packet.id,
        p_patch: {
          consumer: a.order.use.consumer,
          consumer_ref: adoptedConsumerRef(a.packet, a.order, id),
        },
        p_actor: ACTOR,
      });
      if (wrote?.error) {
        out.errors += 1;
        console.warn("[auto-term] catalogue: could not adopt", a.packet.slug, wrote.error.message);
        continue;
      }
      out.adopted += 1;
      out.open += 1;
      await insertDep(a.order, id);
    }
  }
  return out;
}
