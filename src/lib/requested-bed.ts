/** The bed typed on the admission form: use it when it is free, and otherwise say why not. Pure. */

export interface BedOption {
  id: string;
  room_number: string;
  bed_letter: string;
  status: string | null;
  current_patient_mrn: string | null;
}

export const bedLabel = (b: Pick<BedOption, "room_number" | "bed_letter">) =>
  `${b.room_number}-${b.bed_letter}`;

const key = (s: string) =>
  s
    .toUpperCase()
    .replace(/^\s*(?:ROOM|RM|BED)\b/, "")
    .replace(/[^A-Z0-9]/g, "");

export const isFree = (b: BedOption) =>
  (b.status ?? "").trim().toLowerCase() === "available" && !b.current_patient_mrn;

export type BedChoice =
  { bed: BedOption; problem?: undefined } | { bed?: undefined; problem: string; free: string[] };

/** "101-A", "101a" and "Room 101-A" name a bed; "101" alone means any free bed of that room. */
export function chooseBed(beds: readonly BedOption[], requested: string): BedChoice {
  const wanted = key(requested);
  const exact = beds.filter((b) => key(bedLabel(b)) === wanted);
  const named =
    exact.length > 0 ? exact : beds.filter((b) => key(String(b.room_number)) === wanted);
  const bed = named.find(isFree);
  if (bed) return { bed };
  const free = beds.filter(isFree).map(bedLabel);
  const why =
    named.length === 0
      ? "is not a bed at this facility"
      : exact.length === 0
        ? "has no free bed"
        : `is not free (${(exact[0].status ?? "status not recorded").toLowerCase()})`;
  return { problem: `${requested.trim()} ${why}.`, free };
}
