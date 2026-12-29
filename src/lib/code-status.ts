/**
 * What every screen says about resuscitation. The value is always shown as it was written: "DNR/DNI" is a limit, a
 * value nobody recognises is unknown, and neither is ever turned into "Full Code".
 */
export interface CodeStatusInfo {
  /**
   * "full": recorded, with no limit. "limited": any limit on resuscitation. "unknown": something is written that this
   * list cannot read, so someone must. "missing": nothing is recorded.
   */
  state: "full" | "limited" | "unknown" | "missing";
  /** As written, or "Not recorded". */
  text: string;
  /** Staff must see it at once: a limit, or a value nobody can be sure about. */
  alert: boolean;
}

const LIMIT =
  /\b(dnr|dni|dnar|no cpr|comfort|hospice|palliative|limited|partial|no intubation|do not|polst|molst)\b/i;

export function codeStatus(raw: string | null | undefined): CodeStatusInfo {
  const text = (raw ?? "").trim();
  if (!text || /^(not recorded|n\/a|-|\u2014)$/i.test(text))
    return { state: "missing", text: "Not recorded", alert: false };
  // The limit is looked for first: "Full Code, no intubation" is not a full code.
  if (LIMIT.test(text)) return { state: "limited", text, alert: true };
  if (/^full([ -]?(code|resuscitation|treatment))?$/i.test(text))
    return { state: "full", text, alert: false };
  return { state: "unknown", text, alert: true };
}
