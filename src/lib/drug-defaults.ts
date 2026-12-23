/**
 * Usual adult dose, route and frequency offered when a drug is picked in order entry. A starting point the prescriber
 * can change, never a dosing rule.
 */
export const ORDER_ROUTES = ["PO", "IV", "IM", "SubQ", "SL", "Inhaled", "Topical", "PR"];
export const ORDER_FREQUENCIES = [
  "Once",
  "Daily",
  "BID",
  "TID",
  "QID",
  "QHS",
  "Q4H",
  "Q6H",
  "Q8H",
  "Q12H",
  "Q4H PRN",
  "Q6H PRN",
  "Q8H PRN",
  "Continuous",
];

export type DrugDefaults = { dose: string; route: string; frequency: string };

/** name | dose | route | frequency. The first name the drug starts with wins, so longer names come first. */
const TABLE = `
acetaminophen|650 mg|PO|Q6H PRN
albuterol|2.5 mg|Inhaled|Q4H
amlodipine|5 mg|PO|Daily
amoxicillin / clavulanate|875 mg|PO|BID
amoxicillin|500 mg|PO|TID
ampicillin|1 g|IV|Q6H
apixaban|5 mg|PO|BID
aspirin|81 mg|PO|Daily
atorvastatin|40 mg|PO|QHS
azithromycin|500 mg|PO|Daily
cefazolin|2 g|IV|Q8H
cefepime|2 g|IV|Q8H
ceftriaxone|1 g|IV|Daily
cephalexin|500 mg|PO|QID
clopidogrel|75 mg|PO|Daily
dexamethasone|10 mg|IV|Once
diphenhydramine|25 mg|IV|Q6H PRN
enoxaparin|40 mg|SubQ|Daily
famotidine|20 mg|PO|BID
furosemide|40 mg|IV|BID
gabapentin|300 mg|PO|TID
heparin|5000 units|SubQ|Q8H
hydralazine|10 mg|IV|Q6H PRN
ibuprofen|600 mg|PO|Q8H
ketorolac|15 mg|IV|Q6H PRN
labetalol|20 mg|IV|Once
lisinopril|10 mg|PO|Daily
metformin|500 mg|PO|BID
methylprednisolone|125 mg|IV|Once
metoprolol|25 mg|PO|BID
metronidazole|500 mg|IV|Q8H
morphine|2 mg|IV|Q4H PRN
naloxone|0.4 mg|IV|Once
nitrofurantoin|100 mg|PO|BID
nitroglycerin|0.4 mg|SL|Once
omeprazole|20 mg|PO|Daily
ondansetron|4 mg|IV|Q8H PRN
oxycodone|5 mg|PO|Q4H PRN
pantoprazole|40 mg|IV|Daily
piperacillin|4.5 g|IV|Q6H
potassium chloride|20 mEq|PO|Once
prednisone|40 mg|PO|Daily
sodium chloride 0.9%|1000 mL|IV|Once
tramadol|50 mg|PO|Q6H PRN
vancomycin|1 g|IV|Q12H
warfarin|5 mg|PO|Daily`
  .trim()
  .split("\n")
  .map((l) => l.split("|"));

export const drugDefaultNames = TABLE.map(([n]) => n);

/** "Amoxicillin-Clavulanate", "amoxicillin and clavulanate" -> "amoxicillin / clavulanate". */
const spelled = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/\s*[/+]\s*|\s+and\s+|(?<=[a-z]{4})-(?=[a-z]{5})/g, " / ");
/** Long-acting forms have their own dose and interval. */
const LONG_ACTING =
  /\b(er|xr|xl|sr|cr|la|cd)\b|extended|sustained|controlled|delayed|succinate|\bcontin\b/i;

/** "amoxicillin (Oral Pill)" -> { name: "amoxicillin", form: "Oral Pill" }. Pure. */
export function splitDrugForm(display: string): { name: string; form: string } {
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(display.trim());
  return m && m[1] ? { name: m[1], form: m[2] } : { name: display.trim(), form: "" };
}

function routeOfForm(form: string): string | null {
  const f = form.toLowerCase();
  if (/sublingual/.test(f)) return "SL";
  if (/oral|chew|pill/.test(f)) return "PO";
  if (/inject|intraven/.test(f)) return "IV";
  if (/inhal/.test(f)) return "Inhaled";
  if (/rectal/.test(f)) return "PR";
  if (/topical|transdermal/.test(f)) return "Topical";
  return null;
}

/**
 * Defaults for a drug: its usual ones, else the first strength listed for it ("250 mg Cap"). A combination or a
 * long-acting form never takes the dose of the plain drug its name starts with, and a drug this list does not know gets
 * no frequency: "Daily" is the wrong guess for methotrexate. The prescriber has to choose. Pure.
 */
export function drugDefaults(name: string, form = "", strengths: string[] = []): DrugDefaults {
  const n = spelled(name);
  const found = TABLE.find(([d]) => n.startsWith(d) && !/^[a-z]/.test(n.slice(d.length)));
  const other =
    LONG_ACTING.test(`${name} ${form}`) ||
    (n.includes(" / ") && !found?.[0].includes(" / ") && !/^piperacillin \/ tazobactam/.test(n));
  const row = other ? undefined : found;
  const formRoute = routeOfForm(form);
  // The usual dose belongs to the usual route: another form keeps its own listed strength.
  if (row && (!formRoute || formRoute === row[2]))
    return { dose: row[1], route: row[2], frequency: row[3] };
  const strength = /[\d.,]+\s*(mg|mcg|g|mEq|units?|mL)\b/i.exec(strengths[0] ?? "")?.[0] ?? "";
  return { dose: strength, route: formRoute ?? row?.[2] ?? "", frequency: row?.[3] ?? "" };
}
