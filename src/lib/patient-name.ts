/**
 * A patient's name as lists and the chart banner write it: "Anderson, Julia". Family name first, because lists are
 * scanned and sorted by it.
 */
export function listName(
  p: { first_name?: string | null; last_name?: string | null } | null | undefined,
  empty = "Unknown patient",
): string {
  const parts = [p?.last_name?.trim(), p?.first_name?.trim()].filter(Boolean);
  return parts.length ? parts.join(", ") : empty;
}

/** The same for a name stored as one text, "Julia Anderson": admission writes the first name as its first word. */
export function listNameOf(full: string | null | undefined, empty = "Unknown patient"): string {
  const [first, ...rest] = (full ?? "").trim().split(/\s+/);
  return listName({ first_name: first, last_name: rest.join(" ") }, empty);
}
