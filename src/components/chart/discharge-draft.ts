/**
 * The unsigned discharge note of each patient, kept for this browser tab: acknowledging a critical result leaves the
 * chart, and the text must still be there on return. It is cleared once the patient is discharged.
 */
const key = (mrn: string) => `spehr.dischargeDraft.${mrn}`;

export function readDraft(mrn: string): string {
  try {
    return window.sessionStorage.getItem(key(mrn)) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(mrn: string, text: string): void {
  try {
    if (text.trim()) window.sessionStorage.setItem(key(mrn), text);
    else window.sessionStorage.removeItem(key(mrn));
  } catch {
    /* storage blocked: the text lasts as long as the dialog */
  }
}
