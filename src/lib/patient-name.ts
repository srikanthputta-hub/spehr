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
