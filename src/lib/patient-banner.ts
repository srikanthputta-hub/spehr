/** "67 F", "54 M"; a missing age stays visibly missing. */
export function bannerAgeSex(
  age: number | null | undefined,
  gender: string | null | undefined,
): string {
  const g = (gender ?? "").trim();
  const sex = /^f/i.test(g) ? "F" : /^m/i.test(g) ? "M" : g || "sex —";
  return `${age && age > 0 ? age : "age —"} ${sex}`;
}
