/**
 * What each line of a suggested order set orders. A data-defined set carries its own coded items; the built-in sets
 * (src/lib/cds-order-sets.ts) are plain text, so their orderable lines are coded here. Pure.
 */
import { orderSetItemLine } from "@/lib/cds-order-sets";
import { ORDER_ROUTES } from "@/lib/drug-defaults";
import type { OrderSetItem } from "../../supabase/functions/_shared/value-set-uses";

const lab = (display: string, code: string): OrderSetItem => ({ kind: "lab", display, code });
const xray: OrderSetItem = { kind: "imaging", display: "Chest X-ray", code: "399208008" };

const BUILT_IN: Record<string, OrderSetItem[]> = {
  "Blood cultures x2": [lab("Blood Culture", "600-7")],
  "Blood cultures x2 before antibiotics": [lab("Blood Culture", "600-7")],
  "Serum lactate": [lab("Lactate", "2524-7")],
  "IV fluid bolus (30 ml/kg)": [
    {
      kind: "med",
      display: "Sodium Chloride 0.9%",
      code: "9863",
      dose: "30 mL/kg",
      route: "IV",
      frequency: "Once",
    },
  ],
  "Troponin I + Troponin T": [lab("Troponin I", "10839-9"), lab("Troponin T", "6598-7")],
  "Aspirin 300 mg": [
    {
      kind: "med",
      display: "Aspirin",
      code: "1191",
      dose: "300 mg",
      route: "PO",
      frequency: "Once",
    },
  ],
  "Chest X-ray": [xray],
  "FBC, CRP, Procalcitonin": [
    lab("Complete Blood Count (CBC)", "58410-2"),
    lab("C-Reactive Protein", "1988-5"),
    lab("Procalcitonin", "33959-8"),
  ],
  "Urine MC&S": [lab("Urine Culture", "630-4")],
};

/** The orders behind one line; empty for a care task (nursing, a consult, "antibiotics per protocol"). */
export function ordersForLine(line: string, coded: OrderSetItem[]): OrderSetItem[] {
  const item = coded.find((i) => orderSetItemLine(i) === line);
  if (item) return item.kind === "nursing" ? [] : [item];
  if (BUILT_IN[line]) return BUILT_IN[line];
  // The set changed since this line was suggested: its own code still says what it orders.
  const m = /^(.*) · (LOINC|RxNorm|SNOMED CT) (\S+)$/.exec(line);
  if (!m) return [];
  const [display, ...rest] = m[1].split(" · ");
  const code = m[3];
  if (m[2] === "LOINC") return [{ kind: "lab", display, code }];
  if (m[2] === "SNOMED CT") return [{ kind: "imaging", display, code }];
  const dose = rest.find((x) => /^[\d.]/.test(x));
  const route = rest.find((x) => ORDER_ROUTES.includes(x));
  return [{ kind: "med", display, code, ...(dose ? { dose } : {}), ...(route ? { route } : {}) }];
}

/** "Aspirin once haemorrhage is excluded" -> "Aspirin": the condition is an instruction, not part of the name. */
export const drugNameOf = (item: OrderSetItem): string =>
  item.display.replace(/\s+(once|if|when|unless|before|after)\s.*$/i, "").trim();
