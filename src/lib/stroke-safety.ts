/**
 * Antithrombotic drugs in an acute stroke: nothing that thins the blood until a head CT has excluded a haemorrhage.
 * Pure. The database applies the same patterns to every order (medication_safety_gate, migration
 * 20261222160000_medication_safety.sql, then 20261223150000_order_safety_hardening.sql);
 * order-safety-hardening.db.test.ts keeps the two in step.
 */
export const STROKE_CT_RULE = "rule17-antithrombotic-before-ct";

const FOLLOW_UP = /follow[- ]?up/;
const NOT_CURRENT =
  /(heat ?|(history of|prior|previous|old|past) (an? )?(ischa?emic )?)(stroke|cva)/g;
const ACUTE_STROKE =
  /(^|[^a-z])(stroke|cva|cerebrovascular accident|cerebral infarct|slurr[a-z]* (of )?speech|speech (is )?slurr|(facial|face) droop|hemipar|hemipleg|aphasia|((right|left|one)[- ]sided|unilateral) (weakness|numbness|paralysis))/;
const ANTITHROMBOTIC =
  /(^|[^a-z])(aspirin|acetylsalicylic|asa([^a-z]|$)|ecotrin|excedrin|aggrenox|clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient|cangrelor|eptifibatide|tirofiban|abciximab|dipyridamole|cilostazol|apixaban|eliquis|rivaroxaban|xarelto|edoxaban|savaysa|dabigatran|pradaxa|warfarin|coumadin|jantoven|heparin|enoxaparin|lovenox|dalteparin|fragmin|tinzaparin|fondaparinux|arixtra|argatroban|bivalirudin|alteplase|activase|tenecteplase|tnkase|reteplase)/;
/** Aspirin, clopidogrel, ticagrelor, prasugrel, dipyridamole, cilostazol (RxNorm). Anticoagulants: the value set. */
const ANTIPLATELET_CODES = new Set(["1191", "32968", "1116632", "613391", "3521", "21107"]);

export const isFollowUpVisit = (text: string | null | undefined): boolean =>
  FOLLOW_UP.test((text ?? "").toLowerCase());

/** An acute stroke by its presenting words; a follow-up visit or a past stroke is not one. */
export function isAcuteStrokeComplaint(text: string | null | undefined): boolean {
  const t = (text ?? "").toLowerCase();
  return !FOLLOW_UP.test(t) && ACUTE_STROKE.test(t.replace(NOT_CURRENT, " "));
}

/** Antiplatelet, anticoagulant or thrombolytic, by name or RxNorm code. */
export function isAntithrombotic(code: string | null | undefined, name: string): boolean {
  return ANTIPLATELET_CODES.has((code ?? "").trim()) || ANTITHROMBOTIC.test(name.toLowerCase());
}

/**
 * Does a CT impression describe a bleed? A "no ..." covers what follows it up to a stop, a "but", or a new finding after
 * a comma or a "with" ("No shift, acute hemorrhage" is a bleed). What it misreads is read as a bleed, never as clear.
 */
export function ctShowsHaemorrhage(text: string | null | undefined): boolean {
  const t = (text ?? "")
    .toLowerCase()
    .replace(/,? +(but|however|although|there (is|are)|shows?|demonstrates?) /g, ". ")
    .replace(
      /(,| with) *(?=(an?|acute|new|large|small|moderate|tiny|trace|left|right|bilateral|subtle) )/g,
      ". ",
    )
    .replace(/(^|[^a-z])(no|without|negative for|absence of)[^a-z][^.;]*/g, " ");
  return /ha?emorrhag|ha?ematoma|bleed|(subarachnoid|intraventricular|subdural|epidural) blood|(^|[^a-z])(ich|sah|sdh|edh)([^a-z]|$)/.test(
    t,
  );
}

/** What a head CT found, or "" when it has no report yet: a study without a report clears nobody. */
export function ctFindings(r: { impression?: string | null; report_text?: string | null }): string {
  const impression = (r.impression ?? "").trim();
  return /^(see (the )?report.?)?$/i.test(impression)
    ? (r.report_text ?? "").replace(/indication:[^\n]*/gi, "").trim()
    : impression;
}
