/**
 * The codes of an imaging study as the order form, the radiology queue and the invoice show them: SNOMED CT for the
 * order and CPT for the charge. The CPT comes from the lookup billing uses, so the screens cannot disagree with it.
 */
import { deriveContrastFromText, lookupImagingCpt } from "./billing-pricing";

export type ImagingOrder = {
  snomed_code?: string | null;
  exam_type?: string | null;
  contrast?: boolean | null;
  report_text?: string | null;
  impression?: string | null;
};

const cptFor = (o: ImagingOrder, contrast: boolean | null) =>
  lookupImagingCpt({
    snomed: o.snomed_code ?? null,
    exam_type: o.exam_type ?? null,
    contrast,
    report_text: o.report_text ?? null,
  });

/** The recorded contrast flag, else what the exam name or report says, else null (not stated yet). */
export function statedContrast(o: ImagingOrder): boolean | null {
  if (typeof o.contrast === "boolean") return o.contrast;
  return deriveContrastFromText(o.exam_type, o.report_text, o.impression);
}

export function contrastLabel(contrast: boolean | null): string {
  if (contrast === null) return "Contrast not stated";
  return contrast ? "With contrast" : "Without contrast";
}

/**
 * "CPT 71046", or both codes while the contrast that decides between them is not stated, or null when billing has no
 * CPT for the exam (no charge line is made for it).
 */
export function imagingCptLabel(o: ImagingOrder): string | null {
  const contrast = statedContrast(o);
  const now = cptFor(o, contrast);
  if (!now) return null;
  if (contrast === null) {
    const withContrast = cptFor(o, true);
    const without = cptFor(o, false);
    if (withContrast && without && withContrast.cpt !== without.cpt)
      return `CPT ${without.cpt} without or ${withContrast.cpt} with contrast`;
  }
  return `CPT ${now.cpt}`;
}

/** Contrast is worth a word for CT and MRI, and whenever it was recorded. */
export const showsContrast = (o: ImagingOrder & { modality?: string | null }) =>
  statedContrast(o) !== null || ["CT", "MRI"].includes(String(o.modality ?? "").toUpperCase());

/** "SNOMED 169071000 · CPT 74177 · With contrast" */
export function imagingCodesLine(o: ImagingOrder & { modality?: string | null }): string {
  return [
    o.snomed_code ? `SNOMED ${o.snomed_code}` : null,
    imagingCptLabel(o) ?? "No CPT mapped (not billed)",
    showsContrast(o) ? contrastLabel(statedContrast(o)) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** CPT code of an invoice line -> the SNOMED codes of this patient's orders that bill as it. */
export function snomedByCpt(orders: readonly ImagingOrder[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const o of orders) {
    const hit = cptFor(o, statedContrast(o));
    if (!hit || !o.snomed_code) continue;
    const list = out.get(hit.cpt) ?? [];
    if (!list.includes(o.snomed_code)) out.set(hit.cpt, [...list, o.snomed_code]);
  }
  return out;
}
