/** Text search over a census row. Every word must appear somewhere, in any order and any case. */
export function matchesCensus(
  fields: ReadonlyArray<string | null | undefined>,
  query: string,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = fields.filter(Boolean).join(" \n ").toLowerCase();
  return words.every((w) => text.includes(w));
}
