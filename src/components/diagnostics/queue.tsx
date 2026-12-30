/** What the laboratory and the radiology queue have in common: reading the lists, their order and their columns. */
import type { DataTableColumn } from "@/components/ui/data-table";
import type { QueuePatient } from "@/hooks/useQueuePatients";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { formatDateTime, formatElapsed } from "@/lib/format";
import { priorityOf } from "@/lib/order-basket";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { PriorityWord } from "./parts";

export type PatientLookup = ReadonlyMap<string, QueuePatient> | undefined;

export interface QueueRow {
  patient_mrn: string;
  patient_name: string | null;
  priority?: string | null;
}

/** Height of a queue's list: it scrolls inside the window, so the views above it stay in reach. */
export const QUEUE_HEIGHT = "lg:max-h-[calc(100dvh-14rem)]";

/** "Anderson, Julia" from the patient record, else the name as it was written on the order. */
export const queueName = (o: QueueRow, patients: PatientLookup): string => {
  const p = patients?.get(o.patient_mrn);
  return p ? listName(p) : o.patient_name || "Name not recorded";
};

export const nameColumn = <T extends QueueRow>(patients: PatientLookup): DataTableColumn<T> => ({
  id: "patient",
  header: "Patient",
  value: (o) => queueName(o, patients),
  hideable: false,
  className: "whitespace-nowrap font-semibold text-ink",
});

/** Who the patient is, after what is to be done: the work must be in view on a phone, and the pane has these too. */
export function identityColumns<T extends QueueRow>(patients: PatientLookup): DataTableColumn<T>[] {
  const of = (o: T) => patients?.get(o.patient_mrn);
  return [
    {
      id: "agesex",
      header: "Age, sex",
      value: (o) => {
        const p = of(o);
        return p && bannerAgeSex(p.age, p.gender);
      },
      className: "whitespace-nowrap",
    },
    { id: "mrn", header: "MRN", value: (o) => o.patient_mrn, className: "whitespace-nowrap" },
    { id: "bed", header: "Bed", value: (o) => of(o)?.room, className: "whitespace-nowrap" },
  ];
}

export function waitColumn<T extends QueueRow>(
  header: string,
  since: (o: T) => string | null,
  now: number,
  verb: string,
): DataTableColumn<T> {
  return {
    id: "wait",
    header,
    value: (o) => -(Date.parse(since(o) ?? "") || 0),
    text: (o) => `${formatElapsed(since(o), now)} ${priorityOf(o.priority)}`,
    cell: (o) => (
      <span title={`${verb} ${formatDateTime(since(o), { empty: "at a time not recorded" })}`}>
        {formatElapsed(since(o), now)} <PriorityWord priority={o.priority} />
      </span>
    ),
    className: "whitespace-nowrap",
  };
}

const RANK = { STAT: 0, Urgent: 1, Routine: 2 };

/** STAT first, then urgent, then the longest wait. */
export const byUrgency =
  <T extends QueueRow>(since: (o: T) => string | null) =>
  (a: T, b: T) =>
    RANK[priorityOf(a.priority)] - RANK[priorityOf(b.priority)] ||
    (Date.parse(since(a) ?? "") || 0) - (Date.parse(since(b) ?? "") || 0);

export interface OrderList<T> {
  rows: T[];
  /** All there are in the database; more than `rows` when the list is capped. */
  total: number;
}

/** Several lists read together. Throws when one fails or takes too long: half a queue must not look like a whole one. */
export async function readLists<T>(
  reads: PromiseLike<{
    data: unknown[] | null;
    count: number | null;
    error: { message: string } | null;
  }>[],
): Promise<OrderList<T>[]> {
  const done = await fetchWithTimeout(() => Promise.all(reads), null);
  if (!done) throw new Error(DATABASE_TIMEOUT.message);
  return done.map(({ data, count, error }) => {
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    return { rows, total: count ?? rows.length };
  });
}

/** What a capped list says about itself, or null when it is complete. */
export const cappedNote = (list: OrderList<unknown> | undefined, which: string): string | null =>
  list && list.total > list.rows.length ? `${which} ${list.rows.length} of ${list.total}` : null;
