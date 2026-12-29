/**
 * Radiology reports in the structure a radiologist dictates: exam, indication, comparison, technique, findings,
 * impression. The read is chosen from the diagnosis scenario's possible outcomes, deterministically per patient and
 * study, so a pulmonary embolus work-up usually shows an embolus and a sprain usually shows no fracture. A study with
 * no scenario gets the exam's normal read.
 *
 * Pure: the same inputs always give the same report, in the browser and on the server. The radiologist's signature is
 * added by the database when the report is released.
 */

import type { ImagingOutcome, ImagingTemplate } from "./auto-doc-catalog";
import { hashString } from "./medical-staff";

const TECHNIQUE: Record<string, string> = {
  "Chest X-ray": "Frontal and lateral views of the chest.",
  "CT Head":
    "Axial CT of the head without intravenous contrast, with sagittal and coronal reformats.",
  "CT Chest": "Helical CT of the chest without intravenous contrast.",
  "CT Abdomen/Pelvis":
    "Helical CT of the abdomen and pelvis with intravenous and oral contrast, portal venous phase.",
  "MRI Brain": "Multiplanar, multisequence MRI of the brain without and with gadolinium.",
  "MRI Spine": "Multiplanar, multisequence MRI of the spine without gadolinium.",
  "Abdominal Ultrasound": "Real-time grayscale and color Doppler ultrasound of the abdomen.",
  "Knee X-ray": "Weight-bearing anteroposterior, lateral and sunrise views of the knee.",
  "Wrist X-ray": "Posteroanterior, lateral and oblique views of the wrist.",
  "Hip X-ray": "Anteroposterior pelvis and cross-table lateral view of the hip.",
  "Ankle X-ray": "Anteroposterior, mortise and lateral views of the ankle.",
  "Shoulder X-ray": "Anteroposterior, scapular Y and axillary views of the shoulder.",
  "Rib X-ray": "Frontal and oblique views of the ribs with a dedicated frontal chest radiograph.",
  "Lumbar Spine X-ray": "Anteroposterior and lateral views of the lumbar spine.",
  "CT Angiography Chest":
    "Helical CT of the chest during the pulmonary arterial phase after intravenous contrast, with multiplanar reformats.",
  Echocardiogram:
    "Transthoracic echocardiogram with two-dimensional, M-mode, spectral and color Doppler imaging.",
  "Venous Doppler Lower Extremity":
    "Grayscale compression ultrasound with spectral and color Doppler of the deep veins of the lower extremity.",
  "CT Neck": "Helical CT of the neck with intravenous contrast.",
  "Breast Ultrasound":
    "Real-time high-frequency ultrasound of the breast with targeted evaluation of the area of concern.",
};

/** The exam's normal read, for studies ordered outside a diagnosis scenario. */
const NORMAL: Record<string, ImagingOutcome> = {
  "Chest X-ray": {
    p: 1,
    findings:
      "The lungs are clear. The cardiomediastinal silhouette is normal in size and contour. No pleural effusion or pneumothorax. The visualized osseous structures are intact.",
    impression: "No acute cardiopulmonary abnormality.",
  },
  "CT Head": {
    p: 1,
    findings:
      "No acute intracranial hemorrhage, mass effect or midline shift. Gray-white differentiation is preserved. The ventricles and sulci are normal for age. The visualized paranasal sinuses and mastoids are clear.",
    impression: "No acute intracranial abnormality.",
  },
  "CT Chest": {
    p: 1,
    findings:
      "The lungs are clear without nodule, consolidation or effusion. The central airways are patent. No mediastinal or hilar adenopathy. The heart is normal in size.",
    impression: "No acute abnormality in the chest.",
  },
  "CT Abdomen/Pelvis": {
    p: 1,
    findings:
      "The liver, gallbladder, spleen, pancreas, adrenal glands and kidneys are unremarkable. The bowel is normal in caliber without wall thickening. The appendix is normal. No free fluid, free air or adenopathy.",
    impression: "No acute abdominal or pelvic abnormality.",
  },
  "MRI Brain": {
    p: 1,
    findings:
      "No acute infarct on diffusion-weighted imaging. No mass, hemorrhage or abnormal enhancement. The ventricles and extra-axial spaces are normal for age.",
    impression: "Normal MRI of the brain.",
  },
  "MRI Spine": {
    p: 1,
    findings:
      "Vertebral body height and alignment are maintained. The discs are normally hydrated. No canal or foraminal stenosis. The conus medullaris terminates at a normal level.",
    impression: "No significant abnormality of the imaged spine.",
  },
  "Abdominal Ultrasound": {
    p: 1,
    findings:
      "The liver is normal in size and echotexture. The gallbladder is without stones or wall thickening. The common bile duct is normal in caliber. The kidneys are normal without hydronephrosis. No free fluid.",
    impression: "Normal abdominal ultrasound.",
  },
  "Knee X-ray": {
    p: 1,
    findings:
      "No fracture or dislocation. Joint spaces are preserved. No joint effusion. The soft tissues are unremarkable.",
    impression: "No acute osseous abnormality of the knee.",
  },
};

const GENERIC_NORMAL: ImagingOutcome = {
  p: 1,
  findings: "No acute abnormality is identified within the imaged field of view.",
  impression: "No acute abnormality.",
};

/** The read for this patient and study: drawn from the outcomes by their stated likelihoods, stable per key. */
export function pickOutcome(
  img: Pick<ImagingTemplate, "examType" | "outcomes">,
  seed: string,
): ImagingOutcome {
  const outcomes = img.outcomes ?? [];
  if (outcomes.length === 0) return NORMAL[img.examType] ?? GENERIC_NORMAL;
  const u = hashString(`${seed}|${img.examType}|read`) / 0x100000000;
  let acc = 0;
  for (const o of outcomes) {
    acc += o.p;
    if (u < acc) return o;
  }
  return outcomes[outcomes.length - 1];
}

export interface ComposedReport {
  report: string;
  impression: string;
  critical: boolean;
}

/**
 * The report text for a study. `orderingPhysician` is named when a result is critical, because the radiologist calls
 * it to them directly.
 */
export function composeReport(input: {
  img: Pick<ImagingTemplate, "examType" | "outcomes">;
  seed: string;
  indication: string;
  orderingPhysician: string;
  comparison?: string | null;
}): ComposedReport {
  const read = pickOutcome(input.img, input.seed);
  const technique = TECHNIQUE[input.img.examType] ?? "Standard protocol.";
  const lines = [
    `EXAM: ${input.img.examType}`,
    `CLINICAL INDICATION: ${input.indication}`,
    `COMPARISON: ${input.comparison?.trim() || "None available."}`,
    `TECHNIQUE: ${technique}`,
    "",
    "FINDINGS:",
    read.findings,
    "",
    "IMPRESSION:",
    read.impression,
  ];
  if (read.critical) {
    lines.push(
      "",
      `CRITICAL RESULT: communicated directly to ${input.orderingPhysician} by the reporting radiologist.`,
    );
  }
  return { report: lines.join("\n"), impression: read.impression, critical: !!read.critical };
}

/** Who signed a released report, from the line the database adds to it; null when the report names nobody. */
export function reportSigner(report: string | null | undefined): string | null {
  return /Electronically signed by (.+?), Radiology\b/.exec(report ?? "")?.[1]?.trim() || null;
}
