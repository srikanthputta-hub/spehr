/** What the patient banner says about allergies, code status and sex. Pure, so the wording is testable. */

import { allergyList, allergySummary } from "@/lib/allergies";

export interface BannerAllergies {
  /** Short text for the banner. */
  text: string;
  /** "alert": allergies on file. "clear": a clinician recorded none. "unknown": nothing recorded, which is not "none". */
  tone: "alert" | "clear" | "unknown";
}

export function bannerAllergies(
  drug: string | null | undefined,
  environmental?: string | null,
): BannerAllergies {
  const source = { allergies: drug, environmental_allergies: environmental };
  if (allergyList(source).length > 0) return { text: allergySummary(source), tone: "alert" };
  return drug?.trim() ? { text: "NKDA", tone: "clear" } : { text: "Not recorded", tone: "unknown" };
}

export interface BannerCodeStatus {
  text: string;
  /** True for any limit on resuscitation (DNR, DNI, comfort care), which staff must see at once. */
  limited: boolean;
}

export function bannerCodeStatus(raw: string | null | undefined): BannerCodeStatus {
  const s = (raw ?? "").trim();
  if (!s) return { text: "Not recorded", limited: false };
  return { text: s, limited: !/^full\b/i.test(s) };
}

/** "67 F", "54 M"; a missing age stays visibly missing. */
export function bannerAgeSex(
  age: number | null | undefined,
  gender: string | null | undefined,
): string {
  const g = (gender ?? "").trim();
  const sex = /^f/i.test(g) ? "F" : /^m/i.test(g) ? "M" : g || "sex —";
  return `${age && age > 0 ? age : "age —"} ${sex}`;
}
